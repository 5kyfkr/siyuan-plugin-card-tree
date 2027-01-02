import test from "node:test";
import assert from "node:assert/strict";
import {KernelAPI} from "../src/api.js";

test("reference text uses SiYuan's endpoint, preserves native escaping and rejects missing anchors", async () => {
    const requests = [];
    const values = ["文档标题", "Tom&#39;s &amp; &lt;段落&gt;", "empty-block", null, ""];
    const controller = new AbortController();
    const api = new KernelAPI(async (endpoint, options) => {
        requests.push([endpoint, JSON.parse(options.body)]);
        assert.equal(options.signal.aborted, false);
        return {ok: true, json: async () => ({code: 0, data: values.shift()})};
    });
    assert.equal(await api.refText("document", controller.signal), "文档标题");
    assert.equal(await api.refText("paragraph", controller.signal), "Tom&#39;s &amp; &lt;段落&gt;");
    assert.equal(await api.refText("empty-block", controller.signal), "empty-block");
    await assert.rejects(api.refText("missing"), /锚文本/);
    await assert.rejects(api.refText("invalid"), /锚文本/);
    assert.deepEqual(requests, ["document", "paragraph", "empty-block", "missing", "invalid"]
        .map(id => ["/api/block/getRefText", {id}]));
});

test("document actions and location use the matching kernel endpoints", async () => {
    const requests = [];
    const api = new KernelAPI(async (endpoint, options) => {
        requests.push({endpoint, body: JSON.parse(options.body)});
        const data = endpoint === "/api/storage/getRecentDocs" ? [] : {box: "box", path: "/note.sy"};
        return {ok: true, async json() { return {code: 0, data}; }};
    });

    await api.blockInfo("doc-id");
    await api.blockInfo("doc-id", undefined, "box");
    await api.renameDoc("box", "/note.sy", "Renamed");
    await api.removeDoc("box", "/note.sy");
    await api.updatePinnedDoc("doc-id", true);
    await api.updatePinnedDoc("doc-id", false);
    await api.openNotebook("closed-box");
    await api.encryptedNotebookStatus();
    await api.createEncryptedNotebook("私人", "secret");
    await api.setDocumentSortMode("doc-id", 6);
    await api.setNotebookSortMode("box", 15);
    await api.setGlobalTreeSortMode(4);
    await api.recentDocs(undefined, "updated");
    await api.recentDocs(undefined, "invalid");

    assert.deepEqual(requests, [
        {endpoint: "/api/block/getBlockInfo", body: {id: "doc-id"}},
        {endpoint: "/api/block/getBlockInfo", body: {id: "doc-id", notebook: "box"}},
        {endpoint: "/api/filetree/renameDoc", body: {notebook: "box", path: "/note.sy", title: "Renamed"}},
        {endpoint: "/api/filetree/removeDoc", body: {notebook: "box", path: "/note.sy"}},
        {endpoint: "/api/filetree/updatePinnedDocs", body: {ids: ["doc-id"], action: "pin"}},
        {endpoint: "/api/filetree/updatePinnedDocs", body: {ids: ["doc-id"], action: "unpin"}},
        {endpoint: "/api/notebook/openNotebook", body: {notebook: "closed-box"}},
        {endpoint: "/api/notebook/getEncryptedNotebookStatus", body: {}},
        {endpoint: "/api/notebook/createEncryptedNotebook", body: {name: "私人", password: "secret"}},
        {endpoint: "/api/filetree/setDocSortMode", body: {id: "doc-id", sortMode: 6}},
        {endpoint: "/api/notebook/setNotebookConf", body: {notebook: "box", conf: {sortMode: 15}}},
        {endpoint: "/api/setting/patch", body: {fileTree: {sort: 4}}},
        {endpoint: "/api/storage/getRecentDocs", body: {sortBy: "updated"}},
        {endpoint: "/api/storage/getRecentDocs", body: {sortBy: "viewedAt"}},
    ]);
});

test("empty child creation uses a generated storage path and blank title", async t => {
    const previousLute = globalThis.Lute;
    globalThis.Lute = {NewNodeID: () => "new-document-id"};
    t.after(() => {
        if (previousLute === undefined) delete globalThis.Lute;
        else globalThis.Lute = previousLute;
    });
    const requests = [];
    const api = new KernelAPI(async (endpoint, options) => {
        requests.push({endpoint, body: JSON.parse(options.body)});
        return {ok: true, async json() { return {code: 0, data: {id: "new-document-id"}}; }};
    });
    assert.equal(await api.createDoc("box", "/parent.sy"), "new-document-id");
    assert.deepEqual(requests, [{
        endpoint: "/api/filetree/createDoc",
        body: {notebook: "box", path: "/parent/new-document-id.sy", title: "", md: ""},
    }]);
});

test("missing diary endpoints explain version requirements without masking other errors", async () => {
    const api = new KernelAPI(async () => ({ok: false, status: 404}));
    await assert.rejects(api.dailyNoteInfo("box", "2026-11-03"), /3\.8\.7/);
    await assert.rejects(api.createDailyNote("box", "2026-11-03"), /3\.8\.7/);
    await assert.rejects(api.notebooks(), /HTTP 404/);
    const offline = new KernelAPI(async () => ({ok: false, status: 503}));
    await assert.rejects(offline.dailyNoteInfo("box", "2026-11-03"), /HTTP 503/);
    const invalid = new KernelAPI(async () => ({ok: true, json: async () => ({code: 0, data: null})}));
    await assert.rejects(invalid.dailyNoteInfo("box", "2026-11-03"), /日记/);
});

test("deletion can wait for an interactive confirmation, while other requests still time out", async t => {
    t.mock.timers.enable({apis: ["setTimeout"]});
    const api = new KernelAPI(async (endpoint, {signal}) => {
        await Promise.resolve();
        t.mock.timers.tick(25000);
        signal.throwIfAborted();
        return {ok: true, json: async () => ({code: 0, data: null})};
    });
    await api.removeDoc("box", "/note.sy");
    await assert.rejects(api.renameDoc("box", "/note.sy", "Renamed"), /请求超时/);
    const controller = new AbortController();
    const pending = api.removeDoc("box", "/note.sy", controller.signal);
    controller.abort();
    await assert.rejects(pending, {name: "AbortError"});
});

test("sorting reuses folder metadata and rereads attributes only if the document set changed", async () => {
    const api = new KernelAPI();
    const requests = [];
    let files = [{id: "b"}, {id: "a"}];
    api.post = async endpoint => {
        requests.push(endpoint);
        return endpoint === "/api/filetree/listDocsByPath" ? {files} : {};
    };
    const docs = [{id: "a", folder: true}, {id: "b", folder: false}];
    const sorted = await api.children("box", "/", undefined, docs);
    assert.equal(sorted[1], docs[0]);
    assert.deepEqual(requests, ["/api/filetree/listDocsByPath"]);
    files = [{id: "b"}, {id: "c"}];
    const changed = await api.children("box", "/", undefined, docs);
    assert.equal(changed[1].id, "c");
    assert.equal(requests.at(-1), "/api/attr/batchGetBlockAttrs");
});

test("document branches preserve effective sorting metadata, including empty branches", async () => {
    const api = new KernelAPI();
    api.post = async () => ({effectiveSortMode: 6, files: [{id: "a"}, {id: "b"}]});
    const previous = [{id: "b", folder: true}, {id: "a", folder: false}];
    const result = await api.childrenWithMetadata("box", "/", undefined, previous);
    assert.deepEqual(result, {docs: [previous[1], previous[0]], effectiveSortMode: 6});
    api.post = async () => ({effectiveSortMode: 6, files: []});
    assert.deepEqual(await api.childrenWithMetadata("box", "/empty.sy"), {docs: [], effectiveSortMode: 6});
});

test("native document reorder previews conflicts before applying a sibling move", async () => {
    const requests = [];
    const api = new KernelAPI();
    api.post = async (endpoint, body) => {
        requests.push({endpoint, body});
        return body.preview ? {changed: true, conflict: false} : {changed: true, notebook: "box", parentPath: "/"};
    };
    await api.reorderDocuments("a", "b", true);
    assert.deepEqual(requests, [
        {endpoint: "/api/filetree/reorderDocs", body: {
            sourceIDs: ["a"], targetID: "b", position: "after", respectSort: true, preview: true,
        }},
        {endpoint: "/api/filetree/reorderDocs", body: {
            sourceIDs: ["a"], targetID: "b", position: "after", respectSort: true,
        }},
    ]);
    api.post = async () => ({changed: false, conflict: true});
    await assert.rejects(api.reorderDocuments("a", "b", false), /排序规则已变化/);
});

test("folder metadata shares Folio's attribute and ordinary branches survive a read failure", async () => {
    const requests = [];
    let unavailable = false;
    const api = new KernelAPI(async (endpoint, options) => {
        const body = JSON.parse(options.body);
        requests.push({endpoint, body});
        const data = endpoint === "/api/filetree/listDocsByPath"
            ? {files: [{id: "folder", name: "目录", subFileCount: 0}, {id: "doc", name: "文档"}]}
            : {folder: {"custom-nn-folder": "1"}};
        return {ok: true, async json() {
            return {code: unavailable && endpoint === "/api/attr/batchGetBlockAttrs" ? -1 : 0, data};
        }};
    });
    await api.markFolder("folder");
    const docs = await api.children("box", "/");
    assert.deepEqual(docs.map(item => [item.id, item.folder]), [["folder", true], ["doc", false]]);
    assert.deepEqual(requests[0], {
        endpoint: "/api/attr/setBlockAttrs", body: {id: "folder", attrs: {"custom-nn-folder": "1"}},
    });
    assert.deepEqual(requests[2], {
        endpoint: "/api/attr/batchGetBlockAttrs", body: {ids: ["folder", "doc"]},
    });
    unavailable = true;
    assert.equal((await api.children("box", "/")).length, 2);
});

test("block bookmarks preview and locate the exact block using read-only endpoints", async () => {
    const requests = [];
    const api = new KernelAPI(async (endpoint, options) => {
        requests.push([endpoint, JSON.parse(options.body)]);
        const data = endpoint.endsWith("getBlockDOM") ? {dom: "<p>目标块</p>"} : {isFolded: true};
        return {ok: true, async json() { return {code: 0, data}; }};
    });
    assert.deepEqual(await api.preview({id: "block", notebookId: "box", bookmarkBlock: true}), {content: "<p>目标块</p>"});
    assert.deepEqual(await api.blockFold("block"), {isFolded: true});
    assert.deepEqual(requests, [
        ["/api/block/getBlockDOM", {id: "block", notebook: "box"}],
        ["/api/block/checkBlockFold", {id: "block"}],
    ]);
});


test("bookmark document metadata requests direct-child counts and decodes local update times", async () => {
    const api = new KernelAPI(async (endpoint, options) => {
        assert.equal(endpoint, "/api/block/getDocsInfo");
        assert.deepEqual(JSON.parse(options.body), {ids: ["note", "unknown"], refCount: false, av: false});
        return {ok: true, json: async () => ({code: 0, data: [
            {id: "note", subFileCount: 3, ial: {created: "20261201120304", updated: "20261210175634"}},
            {id: "unknown", subFileCount: 0, ial: {}},
        ]})};
    });
    const docs = await api.docsInfo(["note", "unknown"]);
    assert.deepEqual(docs.get("note"), {
        subFileCount: 3,
        mtime: new Date(2026, 11, 10, 17, 56, 34).getTime() / 1000,
        ctime: new Date(2026, 11, 1, 12, 3, 4).getTime() / 1000,
    });
    assert.deepEqual(docs.get("unknown"), {subFileCount: 0, mtime: undefined});
});

test("notebook document metadata includes direct-child count and local timestamps", async () => {
    const api = new KernelAPI(async (endpoint, options) => {
        assert.equal(endpoint, "/api/block/getDocInfo");
        assert.deepEqual(JSON.parse(options.body), {id: "box", notebook: "box"});
        return {ok: true, json: async () => ({code: 0, data: {
            id: "box", rootID: "box", name: "知识库", subFileCount: 2,
            ial: {created: "20260102030405", updated: "20261210175634"},
        }})};
    });
    assert.deepEqual(await api.docInfo("box", "box"), {
        subFileCount: 2,
        mtime: new Date(2026, 11, 10, 17, 56, 34).getTime() / 1000,
        ctime: new Date(2026, 0, 2, 3, 4, 5).getTime() / 1000,
    });
});
