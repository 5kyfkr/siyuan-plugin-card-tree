import test from "node:test";
import assert from "node:assert/strict";
import {JSDOM} from "jsdom";
import {KernelAPI} from "../src/api.js";
import {CardTreeStore} from "../src/store.js";
import {executeShelfOperation, resolveShelfItems} from "../src/shelf-ops.js";
import {CARD_MIME, SHELF_MIME, ShelfDnd, shelfCursorPlacement, shelfEditorPlacement, shelfTransferItems, writeDrag} from "../src/shelf-dnd.js";
import {ShelfDialog} from "../src/shelf-dialog.js";

const doc = (id, path = "/" + id + ".sy", box = "box") => ({rootID: id, rootTitle: id, path, box});
const markup = (id, type = "NodeParagraph", text = "段落") =>
    '<div data-node-id="' + id + '" data-type="' + type + '">' + text + '</div>';
const execute = (api, items, operation, targetId = "target", notebooks) =>
    executeShelfOperation({api, items, operation, targetId, notebooks});

function browser(t, html = "") {
    const dom = new JSDOM("<!doctype html><body>" + html, {url: "http://localhost/"});
    let serial = 0;
    const globals = {document: dom.window.document, window: dom.window, AbortController: dom.window.AbortController,
        Lute: {NewNodeID: () => "20270101120000-copy00" + ++serial}};
    const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
    Object.assign(globalThis, globals);
    t.after(() => {
        dom.window.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    });
}

test("shelf stores only stable identities, deduplicates and never persists synced data again", () => {
    const writes = [];
    const store = new CardTreeStore({}, {shelfItems: ["a", null, "a", {}]}, data => writes.push(data.shelfItems));
    assert.equal(store.addShelfItems(["a", {id: "b", kind: "block", content: "private", title: "name"}, "b"]), 1);
    assert.equal(store.addShelfItems(["b"]), 0);
    assert.deepEqual(writes[0], [{id: "a", kind: "unknown"}, {id: "b", kind: "block"}]);
    assert.equal(store.removeShelfItems("a"), 1);
    assert.equal(store.removeShelfItems("a"), 0);
    assert.equal(store.applySyncedShelfItems(writes[1]), false);
    assert.equal(store.applySyncedShelfItems(["remote"]), true);
    assert.equal(writes.length, 2);
    store.dispose();
});

test("reads resolve live kinds, preserve order and reject locked or missing sources", async () => {
    const api = {async blockInfo(id) {
        if (id === "missing") throw Error();
        if (id === "locked") return doc(id, "/locked.sy", "other");
        return doc("root");
    }};
    const rows = await resolveShelfItems(api, [{id: "root", kind: "block"}, "child", "missing", "locked"], undefined, [{id: "box"}]);
    assert.deepEqual(rows.map(row => row.unavailable || row.kind), ["doc", "block", true, true]);
    assert.equal(rows[3].title, undefined);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(resolveShelfItems(api, ["root"], controller.signal), {name: "AbortError"});
});

test("block copies replace all block IDs while retaining inline references, attributes and code", async t => {
    browser(t);
    const writes = [];
    const body = '<span data-type="block-ref" data-id="inner">引用</span><code>inner</code>';
    const dom = markup("outer", "NodeSuperBlock", markup("inner", "NodeParagraph", body))
        .replace("data-node-id", 'custom-name="保留" custom-avs="old" custom-riff-decks="deck" parent-heading="old" data-node-id');
    const api = {
        async blockInfo(id) { return doc(id === "target" ? id : "root"); },
        async blockDOMs(ids) { assert.deepEqual(ids, ["outer"]); return {outer: dom}; },
        async refText(id) { return id === "inner" ? "段落" : "文档标题"; },
        async appendBlock(data, id, signal, dataType = "markdown") { writes.push([data, id, dataType]); },
    };
    await execute(api, ["outer", "outer"], "copy");
    const content = document.createElement("template");
    content.innerHTML = writes[0][0];
    assert.deepEqual([...content.content.querySelectorAll("[data-node-id]")].map(node => node.dataset.nodeId),
        ["20270101120000-copy001", "20270101120000-copy002"]);
    assert.equal(content.content.firstElementChild.getAttribute("custom-name"), "保留");
    assert.equal(content.content.querySelector("[parent-heading],[custom-avs],[custom-riff-decks]"), null);
    assert.ok(writes[0][0].includes(body));
    assert.deepEqual(writes[0].slice(1), ["target", "dom"]);
    await execute(api, ["inner", "root"], "ref");
    assert.deepEqual(writes.slice(1), [["((inner '段落'))", "target", "markdown"], ["((root '文档标题'))", "target", "markdown"]]);
});

test("references use fresh kernel anchors, preserve escaped text and report a failed anchor lookup", async () => {
    const calls = [];
    const controller = new AbortController();
    const anchors = {named: "块命名", document: "文档标题", paragraph: "Tom&#39;s &amp; &lt;文本&gt; ))", empty: "empty"};
    const api = {
        async blockInfo(id) { return doc(["target", "document"].includes(id) ? id : "root"); },
        async refText(id, signal) {
            assert.equal(signal, controller.signal);
            calls.push(["read", id]);
            if (id === "unavailable") throw Error("无法读取引用锚文本");
            if (id === "cancelled") controller.abort();
            return anchors[id];
        },
        async appendBlock(data, id, signal) {
            assert.equal(signal, controller.signal);
            calls.push(["append", data, id]);
        },
    };
    assert.deepEqual(await executeShelfOperation({api, items: Object.keys(anchors), targetId: "target",
        operation: "ref", signal: controller.signal}), Object.keys(anchors));
    assert.deepEqual(calls, Object.entries(anchors).flatMap(([id, text]) =>
        [["read", id], ["append", "((" + id + " '" + text + "'))", "target"]]));
    calls.length = 0;
    await assert.rejects(executeShelfOperation({api, items: ["named", "unavailable", "document"], targetId: "target",
        operation: "ref", signal: controller.signal}), error => {
        assert.deepEqual(error.completed, ["named"]);
        return /锚文本/.test(error.message);
    });
    assert.deepEqual(calls, [["read", "named"], ["append", "((named '块命名'))", "target"], ["read", "unavailable"]]);
    calls.length = 0;
    await assert.rejects(executeShelfOperation({api, items: ["cancelled"], targetId: "target",
        operation: "ref", signal: controller.signal}), {name: "AbortError"});
    assert.deepEqual(calls, [["read", "cancelled"]]);
});

test("moves use the last direct child, chain the previous ID and report only completed items", async t => {
    browser(t);
    const calls = [];
    const api = {
        async blockInfo(id) { return doc(id === "target" ? id : "root"); },
        async blockDOMs(ids) { return Object.fromEntries(ids.map(id => [id, markup(id)])); },
        async tailBlock(id) { assert.equal(id, "target"); return "last"; },
        async moveBlock(id, parent, signal, previous) {
            calls.push([id, parent, previous]);
            if (id === "b") throw Error("failed");
        },
    };
    await assert.rejects(execute(api, ["a", "b", "c"], "move"), error => {
        assert.deepEqual(error.completed, ["a"]);
        return error.message === "failed";
    });
    assert.deepEqual(calls, [["a", "target", "last"], ["b", "target", "a"]]);
});

test("copy, move and reference operations honor an editor insertion point and preserve item order", async t => {
    browser(t);
    const calls = [];
    const position = {editorId: "target", parentID: "container", previousID: "before", anchorID: "after", nextID: "after", before: true};
    const api = {
        async blockInfo(id) { return doc(id === "target" ? id : "root"); },
        async blockDOMs(ids) { return Object.fromEntries(ids.map(id => [id, markup(id)])); },
        async refText(id) { return "锚文本-" + id; },
        async insertBlock(data, point, signal, type = "markdown") { calls.push(["insert", data, {...point}, type]); },
        async moveBlock(id, parent, signal, previous) { calls.push(["move", id, parent, previous]); },
    };
    await executeShelfOperation({api, items: ["a", "b"], targetId: "target", operation: "copy", position});
    assert.deepEqual(calls.map(call => call[0]), ["insert", "insert"]);
    assert.match(calls[0][1], /data-node-id="20270101120000-copy001"/);
    assert.match(calls[1][1], /data-node-id="20270101120000-copy002"/);
    assert.deepEqual(calls[0][2], position);
    assert.equal(calls[0][3], "dom");
    calls.length = 0;
    await executeShelfOperation({api, items: ["a", "b"], targetId: "target", operation: "ref", position});
    assert.deepEqual(calls.map(call => call[1]), ["((a '锚文本-a'))", "((b '锚文本-b'))"]);
    calls.length = 0;
    await executeShelfOperation({api, items: ["a", "b"], targetId: "target", operation: "move", position: {...position, nextID: undefined}});
    assert.deepEqual(calls, [["move", "a", "container", "before"], ["move", "b", "container", "a"]]);
    await assert.rejects(executeShelfOperation({api, items: ["after"], targetId: "target", operation: "move", position}), /插入位置已变化/);
});

test("editor drag positions use the block under the pointer and cursor positions use the current block", t => {
    browser(t, '<div class="protyle-wysiwyg"><div data-node-id="before"><div contenteditable="true">先前</div></div>' +
        '<div data-node-id="current"><div contenteditable="true">当前内容</div></div>' +
        '<div data-node-id="empty"><div contenteditable="true">\u200b</div></div></div>');
    const editor = document.querySelector(".protyle-wysiwyg");
    const blocks = [...editor.querySelectorAll("[data-node-id]")];
    blocks.forEach((block, index) => block.getBoundingClientRect = () => ({top: index * 30, height: 20}));
    const editorId = () => "target";
    assert.deepEqual(shelfEditorPlacement(editor, blocks[1].firstElementChild, 35, editorId), {
        editorId: "target", parentID: "target", previousID: "before", nextID: "current", anchorID: "current", before: true, empty: false,
    });
    const point = document.createRange();
    point.selectNodeContents(blocks[1].firstElementChild);
    point.collapse(false);
    document.getSelection().removeAllRanges();
    document.getSelection().addRange(point);
    assert.equal(shelfCursorPlacement(editorId).previousID, "current");
    point.selectNodeContents(blocks[2].firstElementChild);
    point.collapse(false);
    document.getSelection().removeAllRanges();
    document.getSelection().addRange(point);
    assert.equal(shelfCursorPlacement(editorId).nextID, "empty");
});

test("document copies relocate the new tree only, including same-parent and failed relocation cases", async () => {
    const calls = [];
    const api = {
        async blockInfo(id) { return id === "child" ? doc(id, "/target/child.sy") : doc(id); },
        async duplicateDoc(id, deep) { calls.push(["duplicate", id, deep]); return {id: id + "-copy"}; },
        async moveDocsByID(id, to) { calls.push(["move", id, to]); if (id === "bad-copy") throw Error("failed"); },
    };
    assert.deepEqual(await executeShelfOperation({api, items: ["doc", "child"], targetId: "target",
        operation: "copy", includeChildren: true}), ["doc", "child"]);
    await execute(api, ["doc"], "move");
    assert.deepEqual(calls, [["duplicate", "doc", true], ["move", "doc-copy", "target"], ["duplicate", "child", true], ["move", "doc", "target"]]);
    await assert.rejects(execute(api, ["bad"], "copy"), /副本已创建.*bad-copy/);
});

test("document copies use the returned path while the new tree index is catching up", async () => {
    const calls = [];
    const api = {
        async blockInfo(id) { return doc(id === "target" ? id : "source", id === "target" ? "/target.sy" : "/source.sy"); },
        async duplicateDoc() { return {id: "source-copy", notebook: "box", path: "/source-copy.sy"}; },
        async moveDocs(paths, notebook, path) { calls.push([paths, notebook, path]); },
        async moveDocsByID() { throw Error("should use the path API"); },
    };
    await execute(api, ["source"], "copy", "target");
    assert.deepEqual(calls, [[["/source-copy.sy"], "box", "/target.sy"]]);
});

test("document moves use the already resolved source path", async () => {
    const calls = [];
    const api = {
        async blockInfo(id) { return doc(id === "target" ? id : "source", id === "target" ? "/target.sy" : "/source.sy"); },
        async moveDocs(paths, notebook, path) { calls.push([paths, notebook, path]); },
        async moveDocsByID() { throw Error("should use the path API"); },
    };
    await execute(api, ["source"], "move", "target");
    assert.deepEqual(calls, [[["/source.sy"], "box", "/target.sy"]]);
});

test("a copy waits for the native tree row before relocation and references only the relocated copy", async t => {
    browser(t, '<ul class="file-tree__items"></ul>');
    t.mock.timers.enable({apis: ["setTimeout", "Date"]});
    const calls = [];
    const position = {editorId: "target", parentID: "target", previousID: "p", anchorID: "p", before: false};
    const api = {
        async blockInfo(id) { return doc(id); },
        async duplicateDoc(id, deep) { calls.push(["copy", id, deep]); return {id: "copy", path: "/copy.sy"}; },
        async moveDocs(paths, box, path) { calls.push(["move", ...paths, box, path]); },
        async refText(id) { calls.push(["text", id]); return "Tom&#39;s 副本"; },
        async insertBlock(data, point) { calls.push(["insert", data, point]); },
    };
    const pending = executeShelfOperation({api, items: ["original"], targetId: "target", operation: "copy",
        includeChildren: true, position});
    await new Promise(setImmediate);
    assert.deepEqual(calls, [["copy", "original", true]]);
    t.mock.timers.tick(40);
    await new Promise(setImmediate);
    assert.equal(calls.length, 1);
    document.querySelector("ul").innerHTML = '<li class="file-tree__row" data-node-id="copy"></li>';
    t.mock.timers.tick(40);
    await new Promise(setImmediate);
    assert.equal(calls.length, 1);
    t.mock.timers.tick(60);
    assert.deepEqual(await pending, ["original"]);
    assert.deepEqual(calls.slice(1), [["move", "/copy.sy", "box", "/target.sy"], ["text", "copy"],
        ["insert", "((copy 'Tom&#39;s 副本'))", position]]);
});

test("copying a direct child references its new sibling, while reference mode only links the original", async () => {
    const calls = [];
    const position = {editorId: "target", parentID: "container", nextID: "empty", anchorID: "empty", before: true};
    const api = {
        async blockInfo(id) { return id === "child" ? doc(id, "/target/child.sy") : doc(id); },
        async duplicateDoc(id) { calls.push(["copy", id]); return {id: "copy", path: "/target/copy.sy"}; },
        async refText(id) { return id === "copy" ? "副本" : "原文"; },
        async insertBlock(data, point) { calls.push(["insert", data, point]); },
    };
    for (const operation of ["copy", "ref"]) {
        await executeShelfOperation({api, items: ["child"], targetId: "target", operation, position});
    }
    assert.deepEqual(calls, [["copy", "child"], ["insert", "((copy '副本'))", position],
        ["insert", "((child '原文'))", position]]);
});

test("mixed block and child document placements preserve shelf order on either side of a block", async t => {
    browser(t);
    const items = ["first", "doc", "last"];
    for (const operation of ["copy", "move"]) for (const before of [true, false]) {
        const body = ["a", "b"];
        const position = {editorId: "target", parentID: "container", previousID: "a", before,
            nextID: before ? "b" : undefined, anchorID: before ? "b" : "a"};
        const refId = operation === "copy" ? "copy" : "doc";
        const insert = (id, {parentID, previousID, nextID}) => {
            assert.equal(parentID, "container");
            const index = nextID ? body.indexOf(nextID) : body.indexOf(previousID) + 1;
            body.splice(index, 0, id);
        };
        const api = {
            async blockInfo(id) { return doc(["doc", "target"].includes(id) ? id : "root"); },
            async blockDOMs(ids) { return Object.fromEntries(ids.map(id => [id, markup(id, "NodeParagraph", id)])); },
            async duplicateDoc() { return {id: "copy", path: "/copy.sy"}; },
            async moveDocs(paths) { assert.deepEqual(paths, ["/" + refId + ".sy"]); },
            async refText(id) { assert.equal(id, refId); return "标题"; },
            async insertBlock(data, point, signal, type) {
                if (type === "dom") return insert(data.match(/>(first|last)</)[1], point);
                assert.equal(data, "((" + refId + " '标题'))");
                insert("reference", point);
                return [{doOperations: [{action: "insert", id: "reference"}]}];
            },
            async moveBlock(id, parentID, signal, previousID) { insert(id, {parentID, previousID}); },
        };
        assert.deepEqual(await executeShelfOperation({api, items, targetId: "target", operation, position}), items);
        assert.deepEqual(body, ["a", "first", "reference", "last", "b"]);
    }
});

test("a failed reference reports the already placed document and never repeats a write", async () => {
    for (const operation of ["copy", "move"]) {
        const paths = [];
        const api = {
            async blockInfo(id) { return doc(id); },
            async duplicateDoc() { return {id: "copy", path: "/copy.sy"}; },
            async moveDocs(from) { paths.push(...from); },
            async refText() { return "标题"; },
            async insertBlock() { throw Error("位置失效"); },
        };
        const position = {editorId: "target", parentID: "target", nextID: "p", anchorID: "p", before: true};
        await assert.rejects(executeShelfOperation({api, items: ["first", "last"], targetId: "target", operation, position}), error => {
            assert.deepEqual(error.completed, ["first"]);
            assert.match(error.message, /子文档已(创建|移动).*插入引用失败.*位置失效/);
            return true;
        });
        assert.deepEqual(paths, [operation === "copy" ? "/copy.sy" : "/first.sy"]);
    }
});

test("write preflight rejects hierarchy conflicts, read-only and unavailable documents before any write", async () => {
    let writes = 0;
    const api = {
        async blockInfo(id) {
            if (id === "missing") return null;
            if (id === "child") return doc(id, "/parent/child.sy");
            if (id === "block") return doc("parent");
            if (id === "secret") return doc(id, "/secret.sy", "other");
            return doc(id);
        },
        async moveDocsByID() { writes++; },
    };
    await assert.rejects(execute(api, ["a", "parent", "child"], "move"), /父文档/);
    await assert.rejects(execute(api, ["parent", "block"], "copy"), /正文块/);
    await assert.rejects(execute(api, ["target"], "move"), /自身/);
    await assert.rejects(execute(api, ["parent"], "copy", "child"), /自己的子文档/);
    await assert.rejects(execute(api, ["child"], "move", "parent"), /已有内容/);
    await assert.rejects(execute(api, ["block"], "move", "parent"), /已有内容/);
    await assert.rejects(execute(api, ["a", "missing"], "move"), /失效/);
    await assert.rejects(execute(api, ["a"], "move", "block"), /目标文档/);
    await assert.rejects(execute(api, ["a"], "move", "target", [{id: "box", readonly: true}]), /只读/);
    await assert.rejects(execute(api, ["secret"], "move", "target", [{id: "box"}, {id: "other", encrypted: true}]), /加密/);
    assert.equal(writes, 0);
});

test("nested, folded and special blocks are checked before any mixed batch is written", async t => {
    browser(t);
    const api = {
        async blockInfo(id) { return doc(["target", "doc"].includes(id) ? id : "root"); },
        async blockDOMs() { return {
            list: markup("list", "NodeList", markup("inner")), inner: markup("inner"),
            heading: markup("heading", "NodeHeading").replace("<div", '<div fold="1"'),
            item: markup("item", "NodeListItem"), db: markup("db", "NodeAttributeView"),
        }; },
    };
    await assert.rejects(execute(api, ["doc", "inner", "list"], "move"), /内部块/);
    await assert.rejects(execute(api, ["doc", "heading"], "copy"), /折叠标题/);
    await assert.rejects(execute(api, ["item"], "move"), /完整的列表/);
    await assert.rejects(execute(api, ["db"], "copy"), /引用/);
    await assert.rejects(execute(api, ["absent"], "copy"), /原块/);
});

test("shelf requests use SiYuan document and block payloads including an empty target", async () => {
    const calls = [];
    const api = new KernelAPI(async (url, options) => {
        calls.push([url, JSON.parse(options.body)]);
        return {ok: true, async json() { return {code: 0, data: []}; }};
    });
    await api.duplicateDoc("a", false);
    await api.duplicateDoc("a", true);
    await api.moveDocsByID("a-copy", "b");
    await api.moveDocs(["/a-copy.sy"], "box", "/b.sy");
    await api.blockDOMs(["p"]);
    const tail = await api.tailBlock("b");
    await api.moveBlock("p", "b", undefined, tail);
    await api.moveBlock("q", "b", undefined, "p");
    await api.appendBlock("((q))", "b");
    await api.appendBlock("<div/>", "b", undefined, "dom");
    await api.insertBlock("<div/>", {parentID: "b", previousID: "p"}, undefined, "dom");
    assert.deepEqual(calls, [
        ["/api/filetree/duplicateDoc", {id: "a"}],
        ["/api/filetree/duplicateDocTree", {id: "a"}],
        ["/api/filetree/moveDocsByID", {fromIDs: ["a-copy"], toID: "b"}],
        ["/api/filetree/moveDocs", {fromPaths: ["/a-copy.sy"], toNotebook: "box", toPath: "/b.sy"}],
        ["/api/block/getBlockDOMs", {ids: ["p"]}],
        ["/api/block/getTailChildBlocks", {id: "b", n: 1}],
        ["/api/block/moveBlock", {id: "p", parentID: "b"}],
        ["/api/block/moveBlock", {id: "q", parentID: "b", previousID: "p"}],
        ["/api/block/appendBlock", {dataType: "markdown", data: "((q))", parentID: "b"}],
        ["/api/block/appendBlock", {dataType: "dom", data: "<div/>", parentID: "b"}],
        ["/api/block/insertBlock", {dataType: "dom", data: "<div/>", parentID: "b", previousID: "p"}],
    ]);
});

function transfer() {
    const values = new Map();
    return {get types() { return [...values.keys()]; },
        setData(type, value) { values.set(type, value); }, getData(type) { return values.get(type); }};
}

function drag(node, type, dataTransfer) {
    const event = new window.Event(type, {bubbles: true, cancelable: true});
    Object.defineProperty(event, "dataTransfer", {value: dataTransfer});
    node.dispatchEvent(event);
    return event.defaultPrevented;
}

test("cross-view drags use types until drop, keep card sorting separate and place items only once", t => {
    browser(t, '<div id="tab"><article data-shelf-id="a" data-shelf-target-id="a"></article></div>' +
        '<div id="dock"><button data-shelf-dropzone></button></div><aside data-shelf-dropzone><li data-shelf-id="b"></li></aside>' +
        '<div class="protyle-wysiwyg"></div><div class="sy__file"><li data-type="navigation-file" data-node-id="file"><span class="b3-list-item__text"></span></li></div>');
    const el = selector => document.querySelector(selector);
    const calls = [];
    const actions = {onAdd: items => calls.push(items), itemsFor: row => [{id: row.dataset.shelfId, kind: "doc"}],
        onPlace: (items, id) => calls.push(id)};
    const views = [new ShelfDnd(el("#tab"), actions), new ShelfDnd(el("#dock"), actions),
        new ShelfDnd(el("aside"), {...actions, fromShelf: true, editorId: () => "editor"})];
    const card = transfer(), row = transfer();
    drag(el("article"), "dragstart", card);
    assert.deepEqual(card.types, [CARD_MIME]);
    assert.equal(drag(el("article"), "dragover", card), false);
    assert.ok(drag(el("button"), "dragover", {types: card.types, getData() { assert.fail(); }}));
    assert.ok(el("[data-shelf-drop]"));
    drag(el("button"), "drop", card);
    assert.equal(el("[data-shelf-drop]"), null);
    drag(el("aside li"), "dragstart", row);
    assert.deepEqual(row.types, [SHELF_MIME]);
    for (const sel of ["article", ".protyle-wysiwyg", ".b3-list-item__text"]) drag(el(sel), "drop", row);
    assert.deepEqual(calls, [[{id: "a", kind: "doc"}], "a", "editor", "file"]);
    views.forEach(view => view.dispose());
    assert.equal(drag(el(".protyle-wysiwyg"), "drop", row), false);
});

test("document tabs can pass through the native split mask only at bookmark and tray targets", t => {
    browser(t, '<div class="layout-tab-container"><div class="layout-tab-container__drag"></div><main data-host="tab">' +
        '<button data-shelf-dropzone></button><div data-bookmark-drop-group="g"></div></main></div>');
    const main = document.querySelector("main"), mask = main.previousElementSibling;
    const id = "20270101120000-bbbbbbb";
    const data = transfer();
    data.setData("application/siyuan-tab", "{}");
    data.setData("application/siyuan-document-tab", JSON.stringify({rootId: id}));
    const calls = [];
    const dnd = new ShelfDnd(main, {onAdd: items => calls.push(items), onBookmark: (group, ids) => calls.push([group, ids])});
    document.elementsFromPoint = () => [mask, main];
    assert.equal(drag(mask, "drop", data), false);
    for (const node of main.children) {
        document.elementsFromPoint = () => [mask, node, main];
        assert.ok(drag(mask, "dragover", {types: data.types}));
        assert.ok(drag(mask, "drop", data));
    }
    assert.deepEqual(calls, [[{id}], ["g", [id]]]);
    dnd.dispose();
});

test("drag hover still reveals the full shelf when the visible floating ball keeps the tray active", t => {
    browser(t, '<main><button class="ct-shelf-toggle" data-shelf-dropzone aria-expanded="true"></button></main>');
    t.mock.timers.enable({apis: ["setTimeout"]});
    let opened = 0;
    const dnd = new ShelfDnd(document.querySelector("main"), {onHover: () => opened++});
    const card = transfer();
    writeDrag(card, [{id: "a"}]);
    const tray = document.querySelector("button");
    drag(tray, "dragover", card);
    t.mock.timers.tick(499);
    assert.equal(opened, 0);
    t.mock.timers.tick(1);
    assert.equal(opened, 1);
    drag(tray, "dragleave", card);
    drag(tray, "dragover", card);
    dnd.dispose();
    t.mock.timers.tick(500);
    assert.equal(opened, 1);
});

test("gutter block drags deduplicate and foreign workspaces are ignored", t => {
    browser(t);
    window.siyuan = {config: {system: {workspaceDir: "/work"}}};
    const id = "20270101120000-aaaaaaa";
    const gutter = name => ({types: [["application/siyuan-gutternodeparagraph", "", id + "," + id, name].join("\u200b")]});
    assert.deepEqual(shelfTransferItems(gutter("/work")), [{id}]);
    assert.deepEqual(shelfTransferItems(gutter("/another")), []);
    const local = transfer();
    writeDrag(local, [{id}]);
    window.siyuan.config.system.workspaceDir = "/different";
    assert.deepEqual(shelfTransferItems(local), []);
});

test("dropping a shelf block on editor content reports its exact insertion point", t => {
    browser(t, '<div class="protyle-wysiwyg"><div data-node-id="anchor"><div contenteditable="true">内容</div></div></div>');
    const editor = document.querySelector(".protyle-wysiwyg");
    const block = editor.firstElementChild;
    block.getBoundingClientRect = () => ({top: 10, height: 20});
    const calls = [];
    const dnd = new ShelfDnd(document.body, {fromShelf: true, editorId: () => "target", onPlace: (...args) => calls.push(args)});
    const payload = transfer();
    writeDrag(payload, [{id: "block", kind: "block"}], true);
    const dragAt = type => {
        const event = new window.Event(type, {bubbles: true, cancelable: true});
        Object.defineProperties(event, {dataTransfer: {value: payload}, clientY: {value: 15}});
        block.firstElementChild.dispatchEvent(event);
        return event.defaultPrevented;
    };
    assert.equal(dragAt("dragover"), true);
    assert.equal(block.classList.contains("dragover__top"), true);
    assert.equal(dragAt("drop"), true);
    assert.equal(block.classList.contains("dragover__top"), false);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0][2].location, {
        editorId: "target", parentID: "target", previousID: undefined, nextID: "anchor", anchorID: "anchor", before: true, empty: false,
    });
    dnd.dispose();
});

test("editor shelf drags use native top and bottom indicators and clear stale indicators", t => {
    browser(t, '<div class="protyle-wysiwyg"><div data-node-id="first"><div contenteditable="true">第一</div></div>' +
        '<div data-node-id="second"><div contenteditable="true">第二</div></div></div>');
    const editor = document.querySelector(".protyle-wysiwyg");
    const [first, second] = [...editor.children];
    first.getBoundingClientRect = () => ({top: 10, height: 20, bottom: 30});
    second.getBoundingClientRect = () => ({top: 40, height: 20, bottom: 60});
    const dnd = new ShelfDnd(document.body, {fromShelf: true, editorId: () => "target", onPlace() {}});
    const payload = transfer();
    writeDrag(payload, [{id: "block", kind: "block"}], true);
    const dragAt = (node, y, type = "dragover") => {
        const event = new window.Event(type, {bubbles: true, cancelable: true});
        Object.defineProperties(event, {dataTransfer: {value: payload}, clientX: {value: 30}, clientY: {value: y}});
        node.firstElementChild.dispatchEvent(event);
        return event.defaultPrevented;
    };
    assert.equal(dragAt(first, 15), true);
    assert.equal(first.classList.contains("dragover__top"), true);
    assert.equal(first.classList.contains("dragover__bottom"), false);
    assert.equal(dragAt(first, 28), true);
    assert.equal(first.classList.contains("dragover__top"), false);
    assert.equal(first.classList.contains("dragover__bottom"), true);
    assert.equal(dragAt(second, 45), true);
    assert.equal(first.classList.contains("dragover__bottom"), false);
    assert.equal(second.classList.contains("dragover__top"), true);
    assert.equal(dragAt(second, 55, "drop"), true);
    assert.equal(second.classList.contains("dragover__top"), false);
    dnd.dispose();
});

class TestDialog {
    constructor(options) {
        this.element = document.createElement("div");
        this.element.className = "b3-dialog--open";
        this.element.innerHTML = '<div class="b3-dialog"><div class="b3-dialog__container"><div class="b3-dialog__header"></div>' + options.content + '</div></div>';
        window.siyuan.dialogs.push(this);
        document.body.append(this.element);
        this.destroy = () => {
            assert.ok(this.element.querySelector(".b3-dialog"), "SiYuan reads the overlay z-index on destroy");
            this.element.remove();
            options.destroyCallback();
        };
    }
}

test("empty shelf guidance does not advertise document tabs as draggable", async t => {
    browser(t);
    window.siyuan = {dialogs: []};
    const store = new CardTreeStore({});
    const shelf = new ShelfDialog(TestDialog, store, {current: () => "", closed() {}});
    await new Promise(setImmediate);
    assert.equal(shelf.list.querySelector(".ct-shelf-empty span").textContent, "拖入卡片、文档树节点或正文块");
    assert.doesNotMatch(shelf.list.textContent, /页签/);
    shelf.destroy();
    store.dispose();
});

test("shelf jump buttons open documents and locate blocks, while unavailable items stay disabled", async t => {
    browser(t);
    window.siyuan = {dialogs: []};
    const opened = [];
    const store = new CardTreeStore({
        async blockInfo(id) {
            if (id === "missing") return null;
            if (id === "block") return {...doc("document"), rootID: "document", rootTitle: "文档"};
            return doc(id);
        },
        async blockDOMs(ids) { return Object.fromEntries(ids.map(id => [id, markup(id)])); },
    }, {shelfItems: ["document", "block", "missing"]});
    store.setNotebooks([{id: "box"}]);
    const shelf = new ShelfDialog(TestDialog, store, {
        current: () => "", open: id => opened.push(["doc", id]), openBlock: id => opened.push(["block", id]), closed() {},
    });
    await new Promise(setImmediate);
    const rows = [...shelf.list.querySelectorAll("[data-shelf-id]")];
    assert.deepEqual(rows.map(row => row.dataset.shelfKind), ["doc", "block", "unknown"]);
    assert.deepEqual([...rows[0].children].map(button => button.className),
        ["ct-shelf-label", "ct-button ct-shelf-item-open", "ct-button ct-shelf-item-remove"]);
    assert.equal(rows[0].querySelector(".ct-shelf-item-open").getAttribute("aria-label"), "打开笔记");
    assert.equal(rows[1].querySelector(".ct-shelf-item-open").getAttribute("aria-label"), "定位块");
    assert.equal(rows[2].querySelector(".ct-shelf-item-open").disabled, true);
    rows[0].querySelector(".ct-shelf-item-open").click();
    rows[1].querySelector(".ct-shelf-item-open").click();
    rows[2].querySelector(".ct-shelf-item-open").click();
    assert.deepEqual(opened, [["doc", "document"], ["block", "block"]]);
    shelf.destroy();
    store.dispose();
});

test("the minimized shelf receives drops, keeps the panel state and leaves the desktop dock free to hide", async t => {
    browser(t);
    window.siyuan = {dialogs: []};
    const store = new CardTreeStore({async blockInfo(id) { return doc(id); }}, {shelfItems: ["a"]});
    store.setNotebooks([{id: "box"}]);
    let closed = 0;
    const shelf = new ShelfDialog(TestDialog, store, {
        current: () => "target", add: items => store.addShelfItems(items), closed: () => closed++,
    });
    await new Promise(setImmediate);
    const ball = document.querySelector(".ct-shelf-ball");
    const frame = document.querySelector(".ct-shelf-dialog");
    const minimize = document.querySelector(".ct-shelf-minimize");
    assert.ok(ball.hidden);
    assert.equal(document.querySelector(".b3-dialog, .b3-dialog--open"), null);
    document.querySelector(".ct-shelf-label").click();
    minimize.click();
    assert.ok(frame.hidden && !ball.hidden && !shelf.expanded);
    assert.equal(document.activeElement, ball);
    assert.equal(ball.closest(".b3-dialog, .b3-dialog--open"), null);
    assert.equal(ball.textContent, "1");
    const card = transfer();
    writeDrag(card, [{id: "b", kind: "doc"}]);
    assert.equal(drag(ball.firstElementChild, "dragover", card), true);
    assert.equal(document.querySelector("[data-shelf-drop]"), ball);
    assert.equal(drag(ball, "drop", card), true);
    assert.equal(document.querySelector("[data-shelf-drop]"), null);
    assert.equal(drag(ball, "drop", card), true);
    assert.equal(ball.textContent, "2");
    assert.equal(shelf.expanded, false);
    assert.equal(drag(frame, "drop", card), false);
    ball.click();
    assert.ok(shelf.expanded && ball.hidden);
    assert.equal(document.activeElement, minimize);
    assert.equal(shelf.targetId, "target");
    assert.deepEqual(shelf.items().map(item => item.id), ["a"]);
    minimize.click();
    ball.dispatchEvent(new window.KeyboardEvent("keydown", {key: "Escape", bubbles: true}));
    shelf.destroy();
    assert.equal(closed, 1);
    assert.equal(document.querySelector(".ct-shelf-overlay"), null);
    assert.equal(drag(ball, "drop", card), false);
    store.dispose();
});

test("a revealed dock only yields to incoming shelf drops, never over a modal or an outgoing drag", t => {
    browser(t, '<section class="layout--float" style="z-index:10"><div></div></section>');
    window.siyuan = {dialogs: [], zIndex: 10};
    const store = new CardTreeStore({});
    const shelf = new ShelfDialog(TestDialog, store, {closed() {}});
    const overlay = document.querySelector(".ct-shelf-overlay");
    const target = document.querySelector(".layout--float div");
    overlay.style.zIndex = "5";
    const card = transfer(), row = transfer();
    writeDrag(card, [{id: "a"}]);
    writeDrag(row, [{id: "b"}], true);
    drag(target, "dragenter", row);
    drag(target, "dragenter", {types: ["Files"]});
    assert.equal(overlay.style.zIndex, "5");
    window.siyuan.dialogs.push({});
    drag(target, "dragenter", card);
    assert.equal(overlay.style.zIndex, "5");
    window.siyuan.dialogs.pop();
    drag(target, "dragenter", card);
    drag(target, "dragenter", card);
    assert.equal(overlay.style.zIndex, "11");
    shelf.setVisible(false);
    target.parentElement.style.zIndex = "12";
    drag(target, "dragenter", card);
    assert.equal(overlay.style.zIndex, "11");
    shelf.destroy();
    target.parentElement.style.zIndex = "12";
    drag(target, "dragenter", card);
    assert.equal(window.siyuan.zIndex, 11);
    store.dispose();
});

for (const mobile of [false, true]) test(`shelf visibility preserves both forms and state on ${mobile ? "mobile" : "desktop"}`, async t => {
    browser(t);
    window.siyuan = {dialogs: [], zIndex: 10};
    const store = new CardTreeStore({async blockInfo(id) { return doc(id); }}, {shelfItems: ["a"]});
    store.setNotebooks([{id: "box"}]);
    const changes = [];
    let closed = 0;
    const shelf = new ShelfDialog(TestDialog, store, {
        mobile, current: () => "target", add: items => store.addShelfItems(items),
        onVisibilityChange: () => changes.push(shelf.visible), closed: () => closed++,
    });
    await new Promise(setImmediate);
    const {frame, overlay} = shelf.floating;
    const ball = overlay.querySelector(".ct-shelf-ball");
    const row = shelf.list.firstElementChild;
    row.querySelector(".ct-shelf-label").click();
    shelf.list.scrollTop = 52;
    shelf.input.setSelectionRange(2, 2);
    Object.assign(frame.style, {left: "144px", top: "160px", width: "340px", height: "360px"});
    for (const [element, width, height] of [[frame, 340, 360], [ball, 44, 44]]) {
        Object.defineProperties(element, {
            offsetWidth: {get: () => element.closest("[hidden]") ? 0 : width},
            offsetHeight: {get: () => element.closest("[hidden]") ? 0 : height},
        });
        element.getBoundingClientRect = () => {
            const left = parseFloat(element.style.left) || 0, top = parseFloat(element.style.top) || 0;
            return element.closest("[hidden]") ? {left: 0, top: 0, width: 0, height: 0} :
                {left, top, width, height, right: left + width, bottom: top + height};
        };
    }
    const card = transfer();
    writeDrag(card, [{id: "b", kind: "doc"}]);
    for (const minimized of [false, true]) {
        if (minimized) {
            shelf.minimize();
            Object.assign(ball.style, {left: "390px", top: "350px"});
        }
        const element = minimized ? ball : frame;
        const position = element.style.cssText;
        assert.equal(drag(element, "dragover", card), true);
        shelf.setVisible(false);
        shelf.setVisible(false);
        assert.equal(shelf.visible, false);
        assert.equal(shelf.expanded, !minimized);
        assert.equal(overlay.hidden, true);
        assert.equal(overlay.querySelector("[data-shelf-drop]"), null);
        assert.equal(overlay.contains(document.activeElement), false);
        for (const target of [frame, ball]) assert.equal(drag(target, "drop", card), false);
        window.dispatchEvent(new window.Event("resize"));
        shelf.floating.remember();
        assert.equal(element.style.cssText, position);
        shelf.setVisible(true);
        assert.equal(shelf.visible, true);
        assert.equal(shelf.expanded, !minimized);
        assert.equal(frame.hidden, minimized);
        assert.equal(ball.hidden, !minimized);
        assert.equal(element.style.cssText, position);
        assert.equal(shelf.list.firstElementChild, row);
        assert.equal(shelf.list.scrollTop, 52);
        assert.equal(shelf.input.selectionStart, 2);
        assert.equal(shelf.targetId, "target");
        assert.deepEqual([...shelf.selected], ["a"]);
    }
    assert.deepEqual(changes, [false, true, false, true]);
    shelf.setVisible(false);
    store.addShelfItems(["b"]);
    await new Promise(setImmediate);
    assert.equal(ball.textContent, "2");
    shelf.expand();
    assert.equal(shelf.visible, true);
    assert.equal(shelf.expanded, true);
    shelf.setVisible(false);
    shelf.expand();
    assert.equal(shelf.visible, true);
    assert.equal(shelf.expanded, true);
    shelf.setVisible(false);
    Object.defineProperties(window, {innerWidth: {value: 400}, innerHeight: {value: 400}});
    window.dispatchEvent(new window.Event("resize"));
    shelf.floating.remember();
    assert.equal(frame.style.left, "144px");
    assert.equal(frame.style.top, "160px");
    assert.equal(window.localStorage.getItem("siyuan-plugin-card-tree.shelf-position"), null);
    shelf.setVisible(true);
    assert.equal(frame.style.left, "60px");
    assert.equal(frame.style.top, "40px");
    shelf.setVisible(false);
    shelf.destroy();
    shelf.setVisible(true);
    shelf.expand();
    assert.equal(closed, 1);
    assert.equal(shelf.visible, false);
    assert.equal(store.listeners.size, 0);
    assert.equal(document.querySelector(".ct-shelf-overlay"), null);
    store.dispose();
});

test("the mobile shelf retains native touch resize hooks through minimize and expand", t => {
    browser(t);
    window.siyuan = {dialogs: []};
    const store = new CardTreeStore({});
    const shelf = new ShelfDialog(TestDialog, store, {mobile: true, closed() {}});
    document.querySelector(".ct-shelf-minimize").click();
    shelf.expand();
    assert.ok(document.querySelector(".b3-dialog--open > .b3-dialog > .ct-shelf-dialog"));
    shelf.destroy();
    store.dispose();
});

test("one non-modal shelf keeps selection and cached rows on local edits, clears sensitive labels on lock and cleans up on close", async t => {
    browser(t);
    const otherDialog = {};
    window.siyuan = {dialogs: [otherDialog]};
    const reads = [];
    const store = new CardTreeStore({async blockInfo(id) { reads.push(id); return doc(id); }}, {shelfItems: ["a", "b"]});
    store.setNotebooks([{id: "box"}]);
    let closed = false;
    const shelf = new ShelfDialog(TestDialog, store, {current: () => "target", closed: () => { closed = true; }});
    await new Promise(setImmediate);
    assert.deepEqual(window.siyuan.dialogs, [otherDialog]);
    assert.equal(document.querySelector(".ct-shelf-dialog").getAttribute("aria-modal"), "false");
    const header = document.querySelector(".b3-dialog__header");
    header.setPointerCapture = () => {};
    let bridged = 0;
    document.addEventListener("touchstart", () => bridged++);
    header.dispatchEvent(new window.PointerEvent("pointerdown", {pointerType: "touch", isPrimary: true, pointerId: 1}));
    header.dispatchEvent(new window.Event("touchstart", {bubbles: true}));
    assert.equal(bridged, 0);
    header.dispatchEvent(new window.Event("lostpointercapture"));
    header.parentElement.dispatchEvent(new window.Event("touchstart", {bubbles: true}));
    assert.equal(bridged, 1);
    assert.equal(shelf.targetId, "target");
    assert.equal(shelf.items().length, 2);
    shelf.input.value = "年度计划";
    shelf.input.setSelectionRange(2, 2);
    shelf.input.dispatchEvent(new window.Event("input"));
    assert.equal(shelf.input.selectionStart, 2);
    assert.equal(shelf.targetId, undefined);
    assert.equal(shelf.root.querySelector("[data-operation]").disabled, true);
    await shelf.current();
    document.querySelector(".ct-shelf-label").click();
    store.addShelfItems(["c"]);
    await new Promise(setImmediate);
    assert.equal(reads.filter(id => id === "a").length, 1);
    assert.deepEqual(shelf.items().map(item => item.id), ["a"]);
    assert.deepEqual(shelf.items("b").map(item => item.id), ["b"]);
    store.setNotebooks([]);
    store.emit({readable: new Set()});
    await new Promise(setImmediate);
    assert.equal(shelf.targetId, undefined);
    assert.equal(document.querySelector(".ct-shelf-item-label").textContent, "内容暂不可用");
    document.querySelector(".ct-shelf-close").click();
    assert.equal(closed, true);
    assert.equal(store.listeners.size, 0);
    store.dispose();
});
