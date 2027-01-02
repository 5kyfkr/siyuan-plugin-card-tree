import test from "node:test";
import assert from "node:assert/strict";
import {JSDOM} from "jsdom";
import {CardTreeStore} from "../src/store.js";
import {CardTreeView} from "../src/view.js";
import {PLUGIN_ICON} from "../src/plugin-icon.js";

function mount(t, branches, host = "tab", settings = {}, actions = {open() {}}, intersectionObserver) {
    const dom = new JSDOM("<!doctype html><div id='app'></div>", {pretendToBeVisual: true});
    const globals = {
        window: dom.window, document: dom.window.document, AbortController: dom.window.AbortController,
        requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
        cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
        IntersectionObserver: intersectionObserver,
        ResizeObserver: class {
            constructor(callback) { this.callback = callback; }
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    };
    const original = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    Object.assign(globalThis, globals);
    const store = new CardTreeStore({
        async notebooks() { return [{id: "box", name: "知识库"}]; },
        async children(notebook, path) { return branches[path] || []; },
        async preview() { return {content: "摘要"}; },
    }, settings, () => {}, content => ({excerpt: content}));
    const root = dom.window.document.querySelector("#app");
    const view = new CardTreeView(root, store, actions, host);
    t.after(() => {
        view.destroy();
        store.dispose();
        dom.window.close();
        for (const [key, descriptor] of original) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    });
    return {store, view, root};
}

function doc(id, path, title, subFileCount = 0) {
    return {id, path, title, subFileCount, notebookId: "box", mtime: 1};
}

function choose(root, name, value) {
    const select = root.querySelector(`.ct-${name}-select`);
    assert.ok(!select.closest("[hidden]"), name + " must be visible");
    select.value = value;
    select.dispatchEvent(new window.Event("change", {bubbles: true}));
}

function chooseGrouping(root, mode) {
    if (root.querySelector(".ct-mobile-options-panel").hidden) root.querySelector(".ct-more-toggle").click();
    choose(root, "grouping", mode);
    root.querySelector(".ct-more-toggle").click();
}

function touchPointer(target, type, x, y, pointerId) {
    const event = new window.Event(type, {bubbles: true, cancelable: true});
    Object.defineProperties(event, {
        pointerType: {value: "touch"},
        pointerId: {value: pointerId},
        isPrimary: {value: true},
        button: {value: 0},
        clientX: {value: x},
        clientY: {value: y},
    });
    target.dispatchEvent(event);
    return event;
}

test("an entirely locked library shows just the locked root in the read-only mobile tree", async t => {
    const {store, root} = mount(t, {}, "mobile");
    window.siyuan = {config: {fileTree: {showLockedNotebooks: true}, readonly: true}};
    store.api.notebooks = async () => [{id: "box", name: "私人", encrypted: true, unlocked: false}];
    await store.start();
    const row = root.querySelector('[data-tree-key="box:/"]');
    assert.equal(row.querySelector(".ct-tree-text").textContent, "私人");
    assert.equal(row.getAttribute("aria-disabled"), "true");
    assert.equal(store.selection, null);
    assert.equal(root.querySelector(".ct-card, .ct-tree-loading"), null);
    assert.match(root.textContent, /没有已打开的笔记本/);
});

test("locking the selected notebook keeps the mobile tree open and hides previously expanded children", async t => {
    const {store, view, root} = mount(t, {}, "mobile");
    window.siyuan = {config: {fileTree: {showLockedNotebooks: true}}};
    let locked = false;
    store.api.notebooks = async () => [
        {id: "box", name: "私人", encrypted: true, closed: locked, unlocked: !locked},
        {id: "next", name: "工作"},
    ];
    store.api.children = async id => id === "box" ? [doc("secret", "/secret.sy", "机密文档")] : [];
    await store.start();
    view.setTreeVisible(true);
    assert.match(root.textContent, /机密文档/);
    locked = true;
    await store.refresh();
    assert.equal(store.selection.notebookId, "next");
    assert.equal(view.treeVisible, true);
    assert.ok(root.querySelector('[data-tree-key="box:/"] use[href="#iconLock"]'));
    assert.equal(root.querySelector('[data-tree-key="box:/"] .ct-tree-create-child'), null);
    assert.doesNotMatch(root.textContent, /机密文档/);
});

test("locking a bookmarked notebook removes stale cards without fetching their previews again", async t => {
    const {store, view, root} = mount(t, {}, "tab", {bookmarkGroups: [{id: "g", name: "书签", docs: ["secret"]}]});
    let locked = false;
    store.api.notebooks = async () => [{id: "box", name: "私人", encrypted: true, closed: locked, unlocked: !locked}];
    store.api.blockInfo = async id => ({rootID: id, box: "box", path: "/secret.sy", rootTitle: "机密文档"});
    await store.start();
    await view.selectBookmarkGroup("g");
    assert.match(root.textContent, /机密文档/);
    const reads = [];
    store.api.preview = async doc => { reads.push(doc.id); return {content: ""}; };
    locked = true;
    await store.refresh();
    await new Promise(setImmediate);
    assert.deepEqual(reads, []);
    assert.doesNotMatch(root.textContent, /机密文档/);
    assert.equal(view.bookmarkGroupId, "g");
});

test("tree nodes show notebook and document icons, with a fallback for invalid or missing images", async t => {
    const icons = {
        emoji: "1f469-200d-1f4bb",
        custom: "目录/文档 图标.svg",
        dynamic: "api/icon/getDynamicIcon?type=1&amp;color=blue",
        network: "https://example.invalid/icons/doc.png",
        invalid: "110000",
        missing: "",
    };
    const entries = Object.entries(icons).map(([id, icon]) => ({...doc(id, `/${id}.sy`, id), icon}));
    const {store, root} = mount(t, {"/": entries});
    store.api.notebooks = async () => [{id: "box", name: "知识库", icon: "1f4da"}];
    await store.start();

    const treeRow = path => root.querySelector(`[data-tree-key="box:${path}"]`);
    const treeIcon = id => treeRow(`/${id}.sy`).querySelector(".ct-tree-icon");
    assert.equal(treeRow("/").querySelector(".ct-tree-icon").textContent, "📚");
    assert.equal(treeIcon("emoji").textContent, "👩‍💻");
    assert.equal(root.querySelector('[data-doc-id="emoji"] .ct-card-title > .ct-tree-icon').textContent, "👩‍💻");
    for (const id of ["missing", "invalid"]) {
        assert.equal(root.querySelector(`[data-doc-id="${id}"] .ct-card-title`).childElementCount, 1);
    }
    assert.equal(treeIcon("emoji").getAttribute("aria-hidden"), "true");
    assert.equal(treeIcon("custom").getAttribute("src"), "/emojis/%E7%9B%AE%E5%BD%95/%E6%96%87%E6%A1%A3%20%E5%9B%BE%E6%A0%87.svg");
    assert.equal(treeIcon("dynamic").getAttribute("src"), "/api/icon/getDynamicIcon?type=1&color=blue");
    assert.equal(treeIcon("network").getAttribute("src"), icons.network);

    treeIcon("network").dispatchEvent(new window.Event("error"));
    for (const id of ["network", "invalid", "missing"]) {
        assert.ok(treeRow(`/${id}.sy`).querySelector('svg > use[href="#iconFile"]'));
    }
});

test("the sidebar uses kernel pins and recent documents and keeps its pin menu in sync", async t => {
    const parent = doc("parent", "/parent.sy", "Parent", 1);
    const child = doc("child", "/parent/child.sy", "Child");
    const other = doc("other", "/other.sy", "Other");
    let pins = [other, parent];
    const opened = [];
    const {store, root} = mount(t, {"/": [parent, other], [parent.path]: [child]}, "tab", {}, {
        open: id => opened.push(id),
        pin: (document, pinned) => store.setPinned(document, pinned),
    });
    store.api.pinnedDocs = async () => pins;
    store.api.updatePinnedDoc = async (id, pinned) => {
        assert.equal(id, other.id);
        pins = pinned ? [other, ...pins] : pins.filter(item => item.id !== id);
    };
    store.api.recentDocs = async () => [{rootID: child.id, title: child.title, icon: "1f4dd"}];
    await store.start();

    const pinnedTitles = () => [...root.querySelectorAll(".ct-pinned-tree .ct-tree-text")].map(node => node.textContent);
    assert.deepEqual(pinnedTitles(), ["Other", "Parent"]);
    root.querySelector('[data-tree-key="pin:other:box:/other.sy"] .ct-tree-text').click();
    assert.deepEqual(opened, [other.id]);
    assert.equal(store.selection.path, "/");
    const pinnedParent = root.querySelector('[data-tree-key="pin:parent:box:/parent.sy"]');
    assert.equal(pinnedParent.hasAttribute("aria-expanded"), false);
    assert.equal(pinnedParent.querySelector(".ct-tree-arrow, .ct-tree-count, .ct-tree-open-indicator"), null);
    pinnedParent.dispatchEvent(new window.KeyboardEvent("keydown", {key: "ArrowRight", bubbles: true}));
    assert.equal(store.expanded.has("box:/parent.sy"), false);
    pinnedParent.querySelector(".ct-tree-text").click();
    assert.deepEqual(opened, [other.id, parent.id]);
    assert.equal(store.selection.path, "/");
    pinnedParent.dispatchEvent(new window.KeyboardEvent("keydown", {key: "Enter", bubbles: true}));
    assert.deepEqual(opened, [other.id, parent.id, parent.id]);
    await store.toggle("box", parent.path);
    assert.ok(root.querySelector('.ct-notebook-tree [data-tree-key="box:/parent/child.sy"]'));
    assert.deepEqual(pinnedTitles(), ["Other", "Parent"]);
    const recent = root.querySelector(".ct-recent-open");
    assert.equal(recent.querySelector(".ct-tree-text").textContent, "Child");
    opened.length = 0;
    recent.click();
    assert.deepEqual(opened, [child.id]);

    const pin = root.querySelector('[data-doc-id="other"] .ct-card-pin');
    assert.equal(pin.hidden, false);
    assert.ok(pin.querySelector('use[href="#iconPin"]'));
    const menu = root.querySelector('[data-doc-id="other"] .ct-card-menu');
    menu.click();
    root.querySelector('[data-menu-action="unpin"]').click();
    await new Promise(setImmediate);
    assert.deepEqual(pinnedTitles(), ["Parent"]);
    assert.equal(pin.hidden, true);
    menu.click();
    root.querySelector('[data-menu-action="pin"]').click();
    await new Promise(setImmediate);
    assert.deepEqual(pinnedTitles(), ["Other", "Parent"]);
    assert.equal(pin.hidden, false);
    pins = [];
    await store.loadPinnedDocs();
    assert.equal(pin.hidden, true);
    assert.equal(root.querySelector(".ct-pinned").hidden, true);
    assert.equal(root.querySelector(".ct-recent").hidden, false);
});

test("the pinned layout switches between flat tiles and a persistent multi-level tree", async t => {
    const parent = doc("a", "/a.sy", "Parent", 1);
    const child = doc("b", "/a/b.sy", "Child", 1);
    const leaf = doc("c", "/a/b/c.sy", "Leaf");
    const opened = [];
    const {root, store} = mount(t, {"/": [parent], [parent.path]: [child], [child.path]: [leaf]},
        "tab", {treeSections: {pinned: true}, minCardEntryDepth: 3}, {open: id => opened.push(id)});
    store.api.pinnedDocs = async () => [parent];
    await store.start();
    const list = root.querySelector(".ct-pinned-tree");
    const toggle = root.querySelector(".ct-pinned-layout");
    const notebookRow = root.querySelector('[data-tree-key="box:/a.sy"]');
    const titles = () => [...list.querySelectorAll(".ct-tree-text")].map(node => node.textContent);
    assert.ok(list.classList.contains("ct-pinned-tiles"));
    assert.equal(list.querySelector(".ct-tree-create-child"), null);
    assert.equal(toggle.textContent, "");
    toggle.click();
    assert.equal(list.classList.contains("ct-pinned-tiles"), false);
    assert.equal(store.treeSections.pinned, true);
    assert.ok(notebookRow.isConnected);
    list.querySelector(".ct-tree-arrow").click();
    await new Promise(setImmediate);
    assert.equal(notebookRow.getAttribute("aria-expanded"), "true");
    list.querySelector('[aria-level="2"]').dispatchEvent(new window.KeyboardEvent("keydown", {key: "ArrowRight"}));
    await new Promise(setImmediate);
    assert.deepEqual(titles(), ["Parent", "Child", "Leaf"]);
    assert.equal(list.querySelector(".ct-tree-create-child"), null);
    list.querySelector('[aria-level="3"] .ct-tree-text').click();
    assert.deepEqual(opened, ["c"]);
    assert.equal(store.selection.path, "/");
    const restored = new CardTreeStore(store.api, store.settings());
    assert.equal(restored.pinnedLayout, "tree");
    restored.dispose();
    toggle.click();
    assert.deepEqual(titles(), ["Parent"]);
    assert.equal(list.querySelector(".ct-tree-arrow, .ct-tree-group"), null);
    toggle.click();
    assert.deepEqual(titles(), ["Parent", "Child", "Leaf"]);
    notebookRow.querySelector(".ct-tree-arrow").click();
    assert.deepEqual(titles(), ["Parent"]);
});

test("documents below the card entry depth open their body while documents at the threshold keep tree navigation", async t => {
    const parent = doc("parent", "/parent.sy", "Parent", 2);
    const shallowLeaf = doc("shallow-leaf", "/single.sy", "Shallow leaf");
    const nestedLeaf = doc("nested-leaf", "/parent/leaf.sy", "Nested leaf");
    const nestedBranch = doc("nested-branch", "/parent/branch.sy", "Nested branch", 1);
    const deepLeaf = doc("deep-leaf", "/parent/branch/deep.sy", "Deep leaf");
    const opened = [];
    const {store, view, root} = mount(t, {
        "/": [parent, shallowLeaf],
        [parent.path]: [nestedLeaf, nestedBranch],
        [nestedBranch.path]: [deepLeaf],
    }, "tab", {minCardEntryDepth: 2}, {open: (...args) => opened.push(args)});
    await store.start();

    root.querySelector('[data-tree-key="box:/parent.sy"] .ct-tree-text').click();
    await new Promise(setImmediate);
    assert.deepEqual(opened, [[parent.id, false]]);
    assert.equal(store.selection.path, "/");

    root.querySelector('[data-tree-key="box:/parent.sy"] .ct-tree-arrow').click();
    await new Promise(setImmediate);
    root.querySelector('[data-tree-key="box:/single.sy"] .ct-tree-text').click();
    await new Promise(setImmediate);
    assert.deepEqual(opened, [[parent.id, false], [shallowLeaf.id, false]]);
    assert.equal(store.selection.path, "/");

    await view.selectTreeDoc(nestedBranch);
    assert.equal(store.selection.path, nestedBranch.path);
    await view.selectTreeDoc(nestedLeaf);
    assert.equal(store.selection.path, parent.path);
    assert.equal(root.querySelector(".ct-card--target")?.dataset.docId, nestedLeaf.id);
    assert.deepEqual(opened, [[parent.id, false], [shallowLeaf.id, false]]);
});

test("Ctrl-clicking a document name opens its body without changing tree navigation", async t => {
    const parent = doc("parent", "/parent.sy", "Parent", 1);
    const child = doc("child", "/parent/child.sy", "Child");
    const opened = [];
    const {store, root} = mount(t, {"/": [parent], [parent.path]: [child]}, "dock", {minCardEntryDepth: 1}, {
        open: (...args) => opened.push(args),
    });
    await store.start();
    const row = root.querySelector('[data-tree-key="box:/parent.sy"]');
    const text = row.querySelector(".ct-tree-text");
    assert.match(text.title, /Ctrl/);
    text.dispatchEvent(new window.MouseEvent("click", {bubbles: true, ctrlKey: true}));
    assert.deepEqual(opened, [[parent.id, true]]);
    assert.equal(store.selection.path, "/");

    row.querySelector(".ct-tree-arrow").dispatchEvent(new window.MouseEvent("click", {bubbles: true, ctrlKey: true}));
    await new Promise(setImmediate);
    assert.equal(row.getAttribute("aria-expanded"), "true");
    assert.deepEqual(opened, [[parent.id, true]]);
});

test("Command-click uses the same direct-open behavior on macOS", async t => {
    const target = doc("target", "/target.sy", "Target");
    const opened = [];
    const {store, root} = mount(t, {"/": [target]}, "tab", {}, {open: (...args) => opened.push(args)});
    await store.start();
    root.querySelector('[data-tree-key="box:/target.sy"] .ct-tree-text')
        .dispatchEvent(new window.MouseEvent("click", {bubbles: true, metaKey: true}));
    assert.deepEqual(opened, [[target.id, false]]);
    assert.equal(store.selection.path, "/");
});

for (const host of ["tab", "dock", "mobile"]) {
    test(`${host} tree enforces the third-level threshold for parents, leaves and keyboard activation`, async t => {
        const parent = doc("parent", "/parent.sy", "Parent", 2);
        const branch = doc("branch", "/parent/branch.sy", "Branch", 2);
        const shallowLeaf = doc("shallow", "/parent/shallow.sy", "Shallow leaf");
        const deepBranch = doc("deep", "/parent/branch/deep.sy", "Deep branch", 1);
        const deepLeaf = doc("leaf", "/parent/branch/leaf.sy", "Leaf");
        const descendant = doc("descendant", "/parent/branch/deep/descendant.sy", "Descendant");
        const opened = [];
        const {store, view, root} = mount(t, {
            "/": [parent], [parent.path]: [branch, shallowLeaf],
            [branch.path]: [deepBranch, deepLeaf], [deepBranch.path]: [descendant],
        }, host, {minCardEntryDepth: 3}, {open: (...args) => opened.push(args)});
        await store.start();
        await store.toggle("box", parent.path);
        await store.toggle("box", branch.path);
        const expanded = [...store.expanded];
        const initialSelection = store.selection;
        const initialCards = store.cards;
        for (const value of [parent, branch, shallowLeaf]) {
            const row = root.querySelector(`[data-tree-key="box:${value.path}"]`);
            row.dispatchEvent(new window.KeyboardEvent("keydown", {key: "Enter", bubbles: true}));
            await new Promise(setImmediate);
        }
        assert.deepEqual(opened, [parent, branch, shallowLeaf].map(value => [value.id, host === "dock"]));
        assert.equal(store.selection, initialSelection);
        assert.equal(store.cards, initialCards);
        assert.deepEqual([...store.expanded], expanded);

        await view.selectTreeDoc(deepBranch);
        assert.equal(store.selection.path, deepBranch.path);
        await view.selectTreeDoc(deepLeaf);
        assert.equal(store.selection.path, branch.path);
        assert.equal(root.querySelector(".ct-card--target")?.dataset.docId, deepLeaf.id);
        await view.selectTreeDoc(descendant);
        assert.equal(store.selection.path, deepBranch.path);
        assert.equal(root.querySelector(".ct-card--target")?.dataset.docId, descendant.id);
        assert.equal(opened.length, 3);

        await view.selectTreeDoc({id: "box", notebookId: "box", path: "/"});
        assert.equal(store.selection.path, "/");
        assert.equal(opened.length, 3);
    });
}

test("recent documents open the shared context menu with their current notebook and path", async t => {
    const target = doc("recent", "/moved/recent.sy", "Current title");
    const calls = [];
    const {store, root} = mount(t, {}, "tab", {}, {
        open: id => calls.push(["open", id]),
        pin: (value, pinned) => calls.push(["pin", value, pinned]),
        rename: value => calls.push(["rename", value]),
        delete: value => calls.push(["delete", value]),
        nativeMenu: value => calls.push(["native", value]),
    });
    store.api.recentDocs = async () => [{rootID: target.id, title: "Old title"}];
    store.api.pinnedDocs = async () => [target];
    store.api.blockInfo = async id => {
        assert.equal(id, target.id);
        return {box: target.notebookId, path: target.path, rootID: target.id, rootTitle: target.title};
    };
    await store.start();
    assert.deepEqual([...root.querySelectorAll(".ct-tree-heading > .ct-tree-section-toggle")].map(node => node.textContent), ["置顶文档", "最近浏览", "书签", "笔记本"]);

    const row = root.querySelector(".ct-recent-row");
    const menu = root.querySelector(".ct-context-menu");
    const menuButton = row.querySelector(".ct-tree-menu");
    assert.ok(menuButton);
    menuButton.click();
    await new Promise(setImmediate);
    assert.equal(menu.hidden, false);
    const rightClick = () => {
        const event = new window.MouseEvent("contextmenu", {bubbles: true, cancelable: true, clientX: 40, clientY: 60});
        row.dispatchEvent(event);
        assert.equal(event.defaultPrevented, true);
    };
    rightClick();
    await new Promise(setImmediate);
    assert.equal(menu.hidden, false);
    assert.ok(menu.firstElementChild.matches(".ct-card-color-picker"));
    assert.deepEqual([...menu.querySelectorAll("[role=menuitem]")].map(item => item.dataset.menuAction), [
        "create-child", "bookmark-add", "unpin", "rename", "delete", "native-menu",
    ]);
    menu.querySelector('[data-menu-action="delete"]').click();
    assert.deepEqual(calls, [["delete", {id: target.id, notebookId: target.notebookId, path: target.path, title: target.title}]]);

    rightClick();
    row.dispatchEvent(new window.KeyboardEvent("keydown", {key: "Escape", bubbles: true}));
    await new Promise(setImmediate);
    assert.equal(menu.hidden, true);
});

test("the sidebar calendar defaults to a week, switches to month, and today selects without opening", async t => {
    const opened = [];
    const created = [];
    const today = new Date();
    const pad = value => String(value).padStart(2, "0");
    const todayKey = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    const diary = {id: "diary", notebookId: "box", path: "", title: "今天的日记", subFileCount: 0};
    const {store, root, view} = mount(t, {}, "tab", {calendar: {visible: true, week: true, lastMode: "diary"}}, {
        open() {},
        calendarPrototype: {
            notebook: "box",
            mode: "diary",
            week: true,
            onLoad: async () => ({
                existing: new Set([todayKey]),
                documents: new Map([[todayKey, diary]]),
                activity: new Map(),
                activityDocuments: new Map(),
            }),
            onOpen: (...args) => {
                opened.push(args);
                return {doc: args[2]?.doc || diary, created: Boolean(args[2]?.created)};
            },
            onCreate: (...args) => {
                created.push(args);
                return {id: "created", notebookId: "box", path: "", title: "新日记", subFileCount: 0};
            },
        },
    });
    await store.start();
    await new Promise(setImmediate);
    const calendar = root.querySelector(".ct-calendar");
    const grid = calendar.querySelector(".ct-calendar-grid");
    const monthToggle = calendar.querySelector(".ct-calendar-month-label");
    assert.equal(root.querySelector(".ct-tree-scroll").firstElementChild, calendar);
    assert.equal(calendar.hidden, false);
    const dayCount = () => grid.querySelectorAll(".ct-calendar-day").length;
    assert.equal(dayCount(), 7);
    assert.equal(calendar.querySelector('[aria-label="下周"]')?.title, "下周");

    monthToggle.click();
    assert.ok([28, 35, 42].includes(dayCount()));
    assert.equal(calendar.querySelector('[aria-label="下个月"]')?.title, "下个月");
    monthToggle.click();
    assert.equal(dayCount(), 7);

    const expectedNext = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 7);
    calendar.querySelector(".ct-calendar-next").click();
    assert.equal(view.calendarPrototype.cursor.toDateString(), expectedNext.toDateString());

    view.calendarPrototype.cursor = new Date(2020, 0, 1);
    view.calendarPrototype.render();
    const openedBeforeToday = opened.length;
    const createdBeforeToday = created.length;
    calendar.querySelector(".ct-calendar-today").click();
    await new Promise(setImmediate);
    assert.equal(view.calendarPrototype.cursor.toDateString(), today.toDateString());
    assert.equal(view.calendarPrototype.selected.toDateString(), today.toDateString());
    assert.equal(opened.length, openedBeforeToday);
    assert.equal(created.length, createdBeforeToday);

    grid.querySelector(`[data-date="${todayKey}"]`).click();
    await new Promise(setImmediate);
    assert.equal(opened.at(-1)[0], todayKey);
    assert.equal(opened.at(-1)[2].created, false);
    assert.equal(created.length, 0);

    const missingDay = grid.querySelector(".ct-calendar-day:not(.ct-calendar-day--existing):not(.ct-calendar-day--outside)");
    const missingDate = missingDay.dataset.date;
    missingDay.click();
    await new Promise(setImmediate);
    assert.deepEqual(created[0], [missingDate, "box"]);
    assert.equal(opened.at(-1)[0], missingDate);
    assert.equal(opened.at(-1)[2].created, true);
});

test("synced calendar settings update the mounted calendar without a reload", async t => {
    const {store, view, root} = mount(t, {}, "tab", {
        calendar: {enabled: true, visible: false, lastMode: "diary", week: true},
        diary: {notebookId: "box"},
    }, {
        open() {},
        calendarPrototype: {
            notebook: "box",
            mode: "diary",
            week: true,
            onLoad: async () => ({existing: new Set(), documents: new Map(), activity: new Map(), activityDocuments: new Map()}),
        },
    });
    await store.start();
    assert.equal(view.calendarVisible, false);
    assert.equal(root.querySelector(".ct-calendar").hidden, true);

    assert.equal(store.applySyncedCalendarSettings({
        calendar: {enabled: true, visible: true, lastMode: "activity", week: false},
        diary: {notebookId: "daily"},
    }), true);
    await new Promise(setImmediate);
    assert.equal(view.calendarVisible, true);
    assert.equal(root.querySelector(".ct-calendar").hidden, false);
    assert.equal(view.calendarPrototype.mode, "activity");
    assert.equal(view.calendarPrototype.week, false);
});

test("tree row click suppresses stale hover until the pointer moves", async t => {
    const parent = doc("parent", "/parent.sy", "Parent", 1);
    const {store, root} = mount(t, {"/": [parent], "/parent.sy": []});
    await store.start();
    const row = root.querySelector('[data-tree-key="box:/parent.sy"]');
    const click = new window.MouseEvent("click", {bubbles: true, detail: 1});
    row.dispatchEvent(click);
    assert.equal(root.querySelector(".ct-tree-pane").hasAttribute("data-hover-paused"), true);
    await new Promise(setImmediate);
    const selectedRow = root.querySelector('[data-tree-key="box:/parent.sy"]');
    assert.equal(selectedRow.classList.contains("ct-tree-row--selected"), false);
    assert.equal(selectedRow.getAttribute("aria-selected"), "true");

    root.querySelector(".ct-tree-pane").dispatchEvent(new window.Event("pointermove", {bubbles: true}));
    assert.equal(root.querySelector(".ct-tree-pane").hasAttribute("data-hover-paused"), false);
    selectedRow.dispatchEvent(new window.MouseEvent("click", {bubbles: true, detail: 1}));
    root.querySelector(".ct-tree-pane").dispatchEvent(new window.Event("pointerleave"));
    assert.equal(root.querySelector(".ct-tree-pane").hasAttribute("data-hover-paused"), false);
});

test("active-tab tree following waits for a hidden narrow tree and preserves editor focus", async t => {
    const parent = doc("parent", "/parent.sy", "Parent", 1);
    const child = doc("child", "/parent/child.sy", "Child");
    const {store, view, root} = mount(t, {"/": [parent], "/parent.sy": [child]}, "mobile");
    await store.start();
    await store.loadBranch("box", "/parent.sy");
    store.expanded.add("box:/parent.sy");
    view.renderTree();
    view.setTreeVisible(false);

    const editor = document.createElement("input");
    document.body.append(editor);
    editor.focus();
    view.focusTreeDocument(child, {focus: false});
    assert.equal(view.pendingTreeDocument.doc, child);
    assert.equal(document.activeElement, editor);

    view.setTreeVisible(true);
    assert.equal(root.querySelector('[data-tree-key="box:/parent/child.sy"]').classList.contains("ct-tree-row--target"), true);
    assert.equal(view.pendingTreeDocument, null);
    assert.equal(document.activeElement, editor);
});

test("sidebar sections save their collapse states independently", async t => {
    const parent = doc("parent", "/parent.sy", "Parent");
    const {store, root} = mount(t, {"/": [parent]}, "tab", {treeSections: {pinned: true, bookmarks: true}});
    let settings;
    store.persist = value => { settings = value; };
    store.api.pinnedDocs = async () => [parent];
    store.api.recentDocs = async () => [{rootID: parent.id, title: parent.title}];
    await store.start();

    assert.equal(root.querySelector(".ct-closed-notebooks"), null);
    const pinned = root.querySelector(".ct-pinned .ct-tree-section-toggle");
    const recent = root.querySelector(".ct-recent .ct-tree-section-toggle");
    const notebooks = root.querySelector(".ct-notebooks .ct-tree-section-toggle");
    const sidebar = root.querySelector(".ct-sidebar-scroll");
    assert.deepEqual([...root.querySelectorAll(".ct-tree-scroll")], [sidebar]);
    assert.equal(sidebar.querySelectorAll(":scope > section").length, 4);
    const assertOpen = (toggle, open) => {
        assert.equal(toggle.getAttribute("aria-expanded"), String(open));
        assert.equal(toggle.closest("section").querySelector(".ct-tree-section-content").hidden, !open);
    };
    assertOpen(pinned, true);
    assertOpen(recent, true);
    pinned.click();
    assertOpen(pinned, false);
    assertOpen(recent, true);
    notebooks.click();
    assertOpen(notebooks, false);
    assert.deepEqual(settings.treeSections, {pinned: false, recent: true, bookmarks: true, notebooks: false});

    recent.click();
    pinned.click();
    assertOpen(pinned, true);
    assertOpen(recent, false);
    const restored = new CardTreeStore(store.api, settings);
    assert.deepEqual(restored.treeSections, {pinned: true, recent: false, bookmarks: true, notebooks: false});
    restored.dispose();

    assert.equal(root.querySelector(".ct-collapse").hidden, true);
    root.querySelector(".ct-collapse-tree").click();
    assertOpen(pinned, false);
    assertOpen(recent, false);
    assert.deepEqual(settings.treeSections, {pinned: false, recent: false, bookmarks: false, notebooks: false});
});

test("notebook toggle restores just the open roots and keeps pinned documents flat", async t => {
    const parent = doc("a", "/a.sy", "Parent", 1);
    const leaf = doc("b", "/a/b.sy", "Leaf");
    const {root, store} = mount(t, {"/": [parent], [parent.path]: [leaf]}, "tab", {
        treeSections: {pinned: true, bookmarks: true},
    });
    store.api.notebooks = async () => [{id: "box", name: "A"}, {id: "other", name: "B"}];
    store.api.pinnedDocs = async () => [parent];
    await store.start();
    await store.toggle("box", parent.path);
    const toggle = root.querySelector(".ct-collapse");
    const sections = {...store.treeSections};
    const leafIn = section => root.querySelector(section + ' [data-branch-key="box:/a/b.sy"]');
    assert.match(toggle.title, /折叠/);
    toggle.click();
    assert.equal(leafIn(".ct-notebook-tree"), null);
    assert.ok(root.querySelector('.ct-pinned-tree [data-tree-key="pin:a:box:/a.sy"]'));
    assert.equal(leafIn(".ct-pinned-tree"), null);
    assert.deepEqual(store.treeSections, sections);
    assert.match(toggle.title, /展开/);
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    toggle.click();
    assert.ok(leafIn(".ct-notebook-tree"));
    assert.equal(leafIn(".ct-pinned-tree"), null);
    assert.equal(store.expanded.has("other:/"), false);
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    root.querySelector('[data-tree-key="box:/"] .ct-tree-arrow').click();
    assert.match(toggle.title, /展开/);
});

test("closed notebooks appear in a collapsible group and reopen from the tree", async t => {
    const {store, root} = mount(t, {}, "tab", {closedNotebooksExpanded: false});
    let notebooks = [
        {id: "box", name: "知识库"},
        {id: "closed", name: "归档笔记本", closed: true},
    ];
    const opened = [];
    store.api.notebooks = async () => notebooks;
    store.api.openNotebook = async id => {
        opened.push(id);
        notebooks = notebooks.map(notebook => notebook.id === id ? {...notebook, closed: false} : notebook);
    };
    await store.start();

    let group = root.querySelector('[data-tree-key="closed-notebooks"]');
    assert.ok(group);
    assert.equal(group.getAttribute("aria-expanded"), "false");
    assert.equal(root.querySelector(".ct-closed-notebook-list").hidden, true);
    group.click();
    group = root.querySelector('[data-tree-key="closed-notebooks"]');
    assert.equal(group.getAttribute("aria-expanded"), "true");
    assert.equal(root.querySelector(".ct-closed-notebook-list").hidden, false);

    const closedRow = root.querySelector('[data-tree-key="closed-notebook:closed"]');
    closedRow.click();
    assert.deepEqual(opened, []);
    const open = closedRow.querySelector(".ct-closed-notebook-open");
    assert.equal(open.textContent, "打开");
    assert.equal(open, closedRow.lastElementChild);
    open.click();
    await new Promise(setImmediate);
    assert.deepEqual(opened, ["closed"]);
    assert.equal(store.selection.notebookId, "closed");
    assert.equal(root.querySelector(".ct-closed-notebooks"), null);
});

test("sidebar motion starts at the current height, ignores stale finishes and respects reduced motion", async t => {
    const {root, view, store} = mount(t, {"/": []});
    await store.start();
    const button = root.querySelector(".ct-notebooks .ct-tree-section-toggle");
    const list = view.tree;
    const motions = [];
    let visibleHeight;
    Object.defineProperty(list, "offsetHeight", {get: () => list.hidden ? 0 : visibleHeight ?? 120});
    list.animate = frames => {
        const motion = {frames, cancel() { visibleHeight = undefined; }};
        motions.push(motion);
        return motion;
    };
    button.click();
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.equal(list.hidden, false);
    assert.ok(list.hasAttribute("inert"));
    assert.deepEqual(motions[0].frames.map(frame => frame.height), ["120px", "0px"]);
    visibleHeight = 48;
    button.click();
    assert.deepEqual(motions[1].frames.map(frame => frame.height), ["48px", "120px"]);
    motions[0].onfinish();
    assert.equal(view.sectionAnimations.size, 1);
    motions[1].onfinish();
    assert.equal(list.hidden, false);
    assert.equal(list.hasAttribute("inert"), false);
    assert.equal(view.sectionAnimations.size, 0);

    window.matchMedia = () => ({matches: true});
    button.click();
    assert.equal(list.hidden, true);
    button.click();
    assert.equal(list.hidden, false);
    assert.equal(motions.length, 2);
});

function mockBranchMotion() {
    const motions = [];
    Object.defineProperty(window.HTMLUListElement.prototype, "offsetHeight", {get() {
        return this.hidden || this.closest("[hidden]") ? 0 : this.visibleHeight ?? this.childElementCount * 32;
    }});
    window.HTMLUListElement.prototype.animate = function (frames) {
        const motion = {list: this, frames, cancel() { delete this.list.visibleHeight; }};
        motions.push(motion);
        return motion;
    };
    return motions;
}

test("notebook, pinned and nested document arrows animate in place and skip closing rows on keyboard navigation", async t => {
    const parent = doc("a", "/a.sy", "A", 1);
    const child = doc("c", "/a/c.sy", "C");
    const {store, view} = mount(t, {"/": [parent, doc("b", "/b.sy", "B")], [parent.path]: [child]}, "tab", {
        treeSections: {pinned: true}, pinnedLayout: "tree",
    });
    store.api.pinnedDocs = async () => [parent];
    const motions = mockBranchMotion();
    await store.start();
    const notebook = view.tree.querySelector(".ct-tree-row");
    const row = view.tree.querySelector('[data-tree-key="box:/a.sy"]');
    const arrow = row.querySelector(".ct-tree-arrow");
    const pin = view.pinnedTree.querySelector(".ct-tree-row");
    const key = key => row.dispatchEvent(new window.KeyboardEvent("keydown", {key, bubbles: true}));
    assert.equal(motions.length, 0);
    row.focus();
    key("ArrowRight");
    await new Promise(setImmediate);
    assert.equal(motions.length, 2);
    for (const motion of motions) {
        assert.deepEqual(motion.frames.map(frame => frame.height), ["0px", "32px"]);
        motion.onfinish();
    }
    assert.equal(document.activeElement, row);
    assert.equal(arrow.title, "折叠");
    assert.equal(pin.getAttribute("aria-expanded"), "true");
    key("ArrowLeft");
    assert.ok(row.nextElementSibling.hasAttribute("inert"));
    key("ArrowDown");
    assert.equal(document.activeElement.dataset.treeKey, "box:/b.sy");
    motions.slice(2).forEach(motion => motion.onfinish());
    assert.equal(pin.nextElementSibling, null);
    assert.equal(row.nextElementSibling, null);
    notebook.querySelector(".ct-tree-arrow").click();
    assert.deepEqual(motions.at(-1).frames.map(frame => frame.height), ["64px", "0px"]);
    motions.at(-1).onfinish();
    assert.equal(notebook.nextElementSibling, null);
    window.matchMedia = () => ({matches: true});
    notebook.querySelector(".ct-tree-arrow").click();
    assert.equal(notebook.nextElementSibling.children.length, 2);
    assert.equal(motions.length, 5);
});

test("bookmark subgroups reverse from their visible height and retain the focused arrow", async t => {
    const bookmarkGroups = [
        {id: "a", name: "A", parentId: null, docs: []}, {id: "b", name: "B", parentId: "a", docs: []},
        {id: "c", name: "C", parentId: "b", docs: []},
    ];
    const {store, view} = mount(t, {"/": []}, "tab", {bookmarkGroups, treeSections: {bookmarks: true}});
    await store.start();
    const motions = mockBranchMotion();
    view.bookmarkTree.querySelector(".ct-tree-arrow").click();
    motions[0].onfinish();
    const arrow = view.bookmarkTree.querySelector('[data-bookmark-drop-group="b"] .ct-tree-arrow');
    arrow.focus();
    arrow.click();
    assert.equal(arrow.getAttribute("aria-expanded"), "true");
    const list = motions[1].list;
    list.visibleHeight = 12;
    arrow.click();
    assert.deepEqual(motions[2].frames.map(frame => frame.height), ["12px", "0px"]);
    list.visibleHeight = 5;
    arrow.click();
    assert.deepEqual(motions[3].frames.map(frame => frame.height), ["5px", "32px"]);
    motions[2].onfinish();
    motions[3].onfinish();
    assert.equal(document.activeElement, arrow);
    assert.equal(arrow.title, "折叠子组");
    assert.ok(list.isConnected && !list.hasAttribute("inert"));
    arrow.click();
    store.emit({tree: true});
    assert.equal(view.branchAnimations.size, 0);
    assert.equal(view.bookmarkTree.querySelector('[data-bookmark-group="c"]'), null);
});

test("late branch responses cannot reopen a closed document or replay a pending expansion", async t => {
    const parent = doc("a", "/a.sy", "A", 1);
    const {store, view} = mount(t, {"/": [parent]});
    await store.start();
    const motions = mockBranchMotion();
    const row = view.tree.querySelector('[data-tree-key="box:/a.sy"]');
    const failed = Promise.withResolvers();
    store.api.children = () => failed.promise;
    const pending = store.toggle("box", parent.path);
    assert.equal(row.getAttribute("aria-busy"), "true");
    await store.toggle("box", parent.path);
    failed.reject(new Error("stale error"));
    await pending;
    assert.equal(store.error, "");
    assert.equal(row.nextElementSibling, null);
    assert.equal(row.hasAttribute("aria-busy"), false);
    const load = Promise.withResolvers();
    store.api.children = () => load.promise;
    const first = store.toggle("box", parent.path);
    await store.toggle("box", parent.path);
    const last = store.toggle("box", parent.path);
    load.resolve([doc("b", "/a/b.sy", "B")]);
    await Promise.all([first, last]);
    assert.equal(motions.length, 1);
    assert.equal(row.nextElementSibling.children.length, 1);
    assert.equal(row.getAttribute("aria-expanded"), "true");
});

test("collapse all keeps nested rows until the section has finished closing", async t => {
    const {root, view, store} = mount(t, {"/": [doc("one", "/one.sy", "One")]}, "tab", {expanded: ["box:/"]});
    await store.start();
    const list = view.tree;
    const count = () => list.querySelectorAll(".ct-tree-row").length;
    assert.equal(count(), 2);
    Object.defineProperty(list, "offsetHeight", {get: () => list.hidden ? 0 : count() * 32});
    let motion;
    list.animate = () => (motion = {cancel() {}});
    root.querySelector(".ct-collapse-tree").click();
    assert.equal(store.treeSections.notebooks, false);
    assert.equal(count(), 2);
    motion.onfinish();
    assert.equal(list.hidden, true);
    assert.equal(count(), 1);
});

test("the toolbar shows the notebook icon in the breadcrumb and compact title", async t => {
    const notebook = {id: "box", name: "Notebook", icon: "1f4da"};
    const parent = doc("parent", "/parent.sy", "Parent document");
    const {store, view, root} = mount(t, {"/": [parent]}, "dock");
    store.api.notebooks = async () => [notebook];
    await store.start();
    const assertNotebookIcon = node => {
        assert.equal(node.querySelector(".ct-context-text")?.textContent, notebook.name);
        assert.equal(node.querySelector('.ct-tree-icon[aria-hidden="true"]')?.textContent, String.fromCodePoint(0x1f4da));
    };

    assertNotebookIcon(root.querySelector(".ct-crumb-current"));
    await store.select(store.documentSelection(parent));
    const notebookCrumb = root.querySelector(".ct-crumb-ancestors .ct-crumb");
    assertNotebookIcon(notebookCrumb);
    notebookCrumb.click();
    await new Promise(setImmediate);
    assert.equal(store.selection.path, "/");

    view.layoutObserver.callback([{contentRect: {width: 320}}]);
    const title = root.querySelector(".ct-mobile-title");
    assert.equal(title.hidden, false);
    assertNotebookIcon(title);

    notebook.icon = "";
    await store.refresh();
    assert.ok(title.querySelector('svg > use[href="#iconFilesRoot"]'));
});

test("the current document title shows its icon after restoring a collapsed branch", async t => {
    const current = {...doc("nested", "/parent/nested.sy", "Nested document"), icon: "folder/custom.png"};
    const selection = {id: current.id, notebookId: current.notebookId, path: current.path, title: current.title};
    const opened = [];
    const {store, view, root} = mount(t, {"/parent.sy": [current]}, "dock", {selection}, {open: id => opened.push(id)});
    await store.start();
    assert.equal(store.expanded.size, 0);

    const breadcrumb = root.querySelector(".ct-crumb-current");
    assert.equal(breadcrumb.textContent, current.title);
    assert.equal(breadcrumb.querySelector("img")?.getAttribute("src"), "/emojis/folder/custom.png");
    assert.equal(breadcrumb.querySelector("img").alt, "");
    breadcrumb.click();
    assert.deepEqual(opened, [current.id]);

    view.layoutObserver.callback([{contentRect: {width: 320}}]);
    const title = root.querySelector(".ct-mobile-title");
    assert.equal(title.hidden, false);
    assert.equal(title.textContent, current.title);
    assert.equal(title.querySelector("img")?.getAttribute("src"), "/emojis/folder/custom.png");
    title.querySelector("img").dispatchEvent(new window.Event("error"));
    assert.ok(title.querySelector('svg[aria-hidden="true"] > use[href="#iconFile"]'));

    current.icon = "1f4da";
    await store.refresh();
    assert.equal(title.querySelector(".ct-tree-icon")?.textContent, String.fromCodePoint(0x1f4da));
    root.querySelector(".ct-tree-toggle").click();
    assert.equal(title.querySelector(".ct-tree-icon"), null);
});

test("desktop Dock preserves internal card and tree clicks while allowing outside clicks to close it", async t => {
    const folder = doc("folder", "/folder.sy", "父文档", 1);
    const child = doc("child", "/folder/child.sy", "子文档");
    const {store, root} = mount(t, {"/": [folder], "/folder.sy": [child]}, "dock");
    const floatingDock = document.createElement("aside");
    floatingDock.className = "layout--float";
    root.before(floatingDock);
    floatingDock.append(root);
    await store.start();

    let windowClicks = 0;
    window.addEventListener("click", event => {
        windowClicks++;
        // SiYuan checks the target's current DOM ancestors even if it was detached by a handler.
        if (floatingDock.classList.contains("layout--float") && !event.target.closest(".layout--float")) {
            floatingDock.hidden = true;
        }
    });

    root.querySelector(".ct-card-children span").click();
    await new Promise(setImmediate);
    assert.equal(store.selection.id, folder.id);
    assert.ok(root.querySelector('[data-doc-id="child"]'));
    assert.equal(floatingDock.hidden, false);

    root.querySelector(".ct-up").click();
    await new Promise(setImmediate);
    root.querySelector(".ct-tree-toggle").click();
    root.querySelector('[data-tree-key="box:/folder.sy"] .ct-tree-text').click();
    await new Promise(setImmediate);
    assert.equal(store.selection.id, folder.id);
    assert.equal(floatingDock.hidden, false);

    document.body.click();
    assert.equal(floatingDock.hidden, true);

    floatingDock.classList.remove("layout--float");
    floatingDock.hidden = false;
    root.querySelector(".ct-up").click();
    await new Promise(setImmediate);
    const beforePinnedClick = windowClicks;
    root.querySelector(".ct-card-children span").click();
    assert.equal(windowClicks, beforePinnedClick + 1);
});

test("card menus open by button and desktop right-click and create under the selected card", async t => {
    const parent = doc("parent", "/parent.sy", "???", 1);
    const leaf = doc("leaf", "/leaf.sy", "????");
    const branches = {"/": [parent, leaf]};
    const opened = [];
    const {store, root} = mount(t, branches, "tab", {}, {open: id => opened.push(id)});
    const requests = [];
    store.api.createDoc = async (notebook, parentPath, title) => {
        requests.push({notebook, parentPath, title});
        branches[parentPath] = [doc("new-child", `${parentPath.replace(/\.sy$/, "")}/new-child.sy`, "未命名文档")];
        return "new-child";
    };
    await store.start();
    const menu = root.querySelector(".ct-context-menu");
    const [first, second] = root.querySelectorAll(".ct-card-menu");
    assert.equal(root.querySelectorAll(".ct-card-footer > .ct-card-menu").length, 2);
    first.click();
    assert.equal(menu.hidden, false);
    assert.equal(first.getAttribute("aria-expanded"), "true");
    menu.querySelector('[role="menuitem"]').dispatchEvent(new window.KeyboardEvent("keydown", {key: "Escape", bubbles: true}));
    assert.equal(menu.hidden, true);
    assert.equal(document.activeElement, first);

    first.click();
    menu.querySelector('[data-menu-action="create-child"]').click();
    await new Promise(setImmediate);
    assert.deepEqual(requests, [{notebook: "box", parentPath: "/parent.sy", title: ""}]);

    const event = new window.MouseEvent("contextmenu", {button: 2, bubbles: true, cancelable: true, clientX: 200, clientY: 100});
    second.closest(".ct-card").querySelector(".ct-card-main").dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    assert.equal(menu.hidden, false);
    assert.equal(second.getAttribute("aria-expanded"), "true");
    assert.deepEqual(opened, ["new-child"]);
    menu.querySelector('[data-menu-action="create-child"]').click();
    await new Promise(setImmediate);
    assert.deepEqual(requests, [
        {notebook: "box", parentPath: "/parent.sy", title: ""},
        {notebook: "box", parentPath: "/leaf.sy", title: ""},
    ]);
    assert.equal(store.selection.path, "/");
    assert.deepEqual(opened, ["new-child", "new-child"]);
});

test("the document tree and ordinary card share their saved card color", async t => {
    const target = doc("target", "/target.sy", "目标文档");
    const {store, root} = mount(t, {"/": [target]}, "tab", {documentColors: {target: "orange"}});
    await store.start();

    const row = root.querySelector('[data-tree-key="box:/target.sy"]');
    const card = root.querySelector('[data-doc-id="target"]');
    const menu = root.querySelector(".ct-context-menu");
    const color = key => menu.querySelector('[data-color="' + key + '"]');
    assert.equal(row.dataset.cardColor, "orange");
    assert.equal(card.dataset.cardColor, "orange");
    row.dispatchEvent(new window.MouseEvent("contextmenu", {bubbles: true, cancelable: true}));
    assert.equal(color("orange").getAttribute("aria-checked"), "true");
    assert.ok(menu.firstElementChild.contains(color("orange")));
    color("green").click();
    assert.equal(menu.hidden, true);
    assert.equal(row.dataset.cardColor, "green");
    assert.equal(card.dataset.cardColor, "green");
    assert.deepEqual(store.settings().documentColors, {target: "green"});

    card.querySelector(".ct-card-menu").click();
    assert.equal(color("green").getAttribute("aria-checked"), "true");
    assert.ok(menu.firstElementChild.contains(color("green")));
    color("").click();
    assert.equal(row.dataset.cardColor, undefined);
    assert.equal(card.dataset.cardColor, undefined);
    assert.deepEqual(store.settings().documentColors, {});
});

test("card menus expose rename, confirmed delete action and the native document menu", async t => {
    const target = doc("target", "/target.sy", "目标文档");
    const calls = [];
    let pendingNativeMenu = false;
    let nativeMenuOpened = false;
    const actions = {
        open() {},
        rename: value => calls.push(["rename", value.id]),
        delete: value => calls.push(["delete", value.id]),
        async nativeMenu(value, position) {
            calls.push(["native", value.id, position]);
            pendingNativeMenu = true;
            await Promise.resolve();
            nativeMenuOpened = pendingNativeMenu;
        },
    };
    const {store, root} = mount(t, {"/": [target]}, "tab", {}, actions);
    await store.start();

    const menu = root.querySelector(".ct-context-menu");
    const trigger = root.querySelector(".ct-card-menu");
    trigger.click();
    assert.deepEqual([...menu.querySelectorAll("[role=menuitem]")].map(item => item.dataset.menuAction), [
        "create-child", "bookmark-add", "rename", "delete", "native-menu",
    ]);
    menu.querySelector('[data-menu-action="rename"]').click();
    assert.deepEqual(calls, [["rename", "target"]]);

    trigger.click();
    menu.querySelector('[data-menu-action="delete"]').click();
    assert.deepEqual(calls.at(-1), ["delete", "target"]);

    // The host treats this click as outside its own menu and cancels any pending publication.
    window.addEventListener("click", () => { pendingNativeMenu = false; });
    trigger.click();
    menu.querySelector('[data-menu-action="native-menu"]').dispatchEvent(new window.MouseEvent("click", {
        bubbles: true, clientX: 41, clientY: 73,
    }));
    await Promise.resolve();
    assert.deepEqual(calls.at(-1), ["native", "target", {x: 41, y: 73}]);
    assert.equal(menu.hidden, true);
    assert.equal(nativeMenuOpened, true);
});

// SiYuan shares the same menu object between invocations and clears removeCB on reuse.
function installTreeMenu(view) {
    const element = document.createElement("div");
    const list = document.createElement("div");
    list.className = "b3-menu__items";
    element.append(list);
    document.body.append(element);
    const requests = [];
    const clicked = [];
    function makeItem(item) {
        const node = document.createElement("button");
        if (item.id) node.dataset.id = item.id;
        node.className = item.type === "separator" ? "b3-menu__separator" : "b3-menu__item";
        node.innerHTML = '<svg class="b3-menu__icon"></svg><span class="b3-menu__label">' + (item.label || "") + '</span>';
        item.bind?.(node);
        node.disabled = Boolean(item.disabled);
        if (item.click) node.onclick = () => { if (!item.click()) menu.remove(); };
        for (const sub of item.submenu || []) node.append(makeItem(sub));
        return node;
    }
    const menu = {
        element, resetPosition() {},
        addItem(item) {
            const node = makeItem(item);
            list.append(node);
            return node;
        },
        remove() {
            const release = menu.removeCB;
            menu.removeCB = menu.data = undefined;
            release?.();
            list.replaceChildren();
        },
    };
    window.siyuan = {menus: {menu}, config: {fileTree: {boxDocEnabled: true}}};
    view.actions.nativeMenu = async (doc, position) => {
        menu.remove();
        menu.data = document.body;
        const request = {doc, position};
        requests.push(request);
        await Promise.resolve();
        if (!menu.data || requests.at(-1) !== request) return false;
        element.dataset.from = doc.id ? "tree-doc" : "tree-notebook";
        for (const id of ["copy", "delete", "rename", "unpinDoc", "openDocument"]) {
            menu.addItem({id, click: () => { clicked.push([id, doc.id]); }});
        }
        menu.addItem({id: "plugin", submenu: [{id: "delete", label: "第三方插件"}]});
        return true;
    };
    return {menu, list, requests, clicked, tick: () => new Promise(resolve => setImmediate(resolve))};
}

test("desktop card menus promote commands once, preserving native callbacks and other plugins", async t => {
    const entry = {...doc("item", "/item.sy", "目录"), folder: true};
    const deleted = [];
    const {view, store, root} = mount(t, {"/": [entry]}, "dock", {
        bookmarkGroups: [{id: "g", name: "<em>我的收藏</em>", icon: "1f4da", docs: []}],
    }, {pin() {}, rename() {}, delete: doc => deleted.push(doc.id)});
    await store.start();
    store.pinnedDocsSupported = true;
    const {list, requests, clicked, tick} = installTreeMenu(view);
    const button = root.querySelector(".ct-card-menu");
    const show = async () => { button.click(); await tick(); };
    await show();
    assert.equal(view.contextMenu.hidden, true);
    assert.equal(button.getAttribute("aria-expanded"), "true");
    assert.equal(requests[0].doc.id, "item");
    assert.ok(list.firstChild.matches(".ct-card-color-picker"));
    assert.deepEqual([...list.children].slice(1).map(node => node.dataset.id || node.className), [
        "card-tree-create-child", "card-tree-open-folder-doc", "card-tree-bookmark-add", "unpinDoc",
        "b3-menu__separator", "copy", "delete", "rename", "plugin",
    ]);
    assert.equal(list.querySelector('[data-id="plugin"] [data-id="delete"]').textContent, "第三方插件");
    list.querySelector('[data-id="rename"]').click();
    assert.deepEqual(clicked, [["rename", "item"]]);
    assert.equal(button.getAttribute("aria-expanded"), "false");
    await show();
    list.querySelector(':scope > [data-id="delete"]').click();
    assert.deepEqual(deleted, []);
    assert.deepEqual(clicked.at(-1), ["delete", "item"]);
    await show();
    list.querySelector('[data-color="blue"]').click();
    assert.equal(store.documentColor("item"), "blue");
    await show();
    const target = list.querySelector('[data-id="card-tree-bookmark-add"] button');
    assert.equal(target.querySelector(".b3-menu__label").textContent, "<em>我的收藏</em>");
    assert.equal(target.querySelector(".b3-menu__icon").textContent, "📚");
    target.click();
    assert.deepEqual(store.bookmarkGroup("g").docs, ["item"]);
});

test("the desktop focus shortcut target exists only while the matching combined tree menu is open", async t => {
    const target = doc("a", "/a.sy", "A");
    const {view, store, root} = mount(t, {"/": [target]});
    await store.start();
    const {menu, list, tick} = installTreeMenu(view);
    const trigger = root.querySelector('[data-tree-key="box:/a.sy"] .ct-tree-menu');
    trigger.click();
    assert.ok(!view.treeMenuDoc);
    await tick();
    assert.ok(list.querySelector('[data-id="card-tree-focus-tree"]'));
    assert.equal(view.treeMenuDoc.id, "a");
    menu.remove();
    assert.equal(view.treeMenuDoc, null);
    root.querySelector(".ct-card-menu").click();
    await tick();
    assert.equal(view.treeMenuDoc, null);
    menu.remove();
    trigger.click();
    await tick();
    view.hideContextMenu();
    assert.equal(view.treeMenuDoc, null);
    assert.equal(list.childElementCount, 0);
});

test("notebook root keeps its notebook menu and empty space stays local", async t => {
    const {view, store, root} = mount(t, {"/": []});
    await store.start();
    const {list, requests, tick} = installTreeMenu(view);
    const rightClick = () => new window.MouseEvent("contextmenu", {bubbles: true, clientX: 12, clientY: 42});
    root.querySelector(".ct-notebook-tree .ct-tree-row").dispatchEvent(rightClick());
    await tick();
    assert.deepEqual(requests[0].position, {x: 12, y: 42});
    assert.equal(requests[0].doc.id, "");
    assert.equal(list.querySelector('[data-id="card-tree-create-folder"]'), null);
    assert.ok(list.querySelector(':scope > [data-id="delete"]'));
    assert.equal(list.querySelector('[data-id="card-tree-delete"]'), null);
    assert.equal(list.querySelector('[data-id="card-tree-notebook-document-menu"]'), null);
    view.showContextMenu({id: "b", notebookId: "box", bookmarkReference: "g", bookmarkBlock: true}, rightClick());
    assert.ok(view.contextMenu.querySelector('[data-menu-action="bookmark-remove"]'));
    view.showContextMenu(store.selection, rightClick(), null, true);
    assert.equal(view.contextMenu.querySelector('[data-menu-action="create-folder"]'), null);
    assert.equal(requests.length, 1);
});

test("index rebuild is available from the toolbar menu and absent from document menus", async t => {
    let rebuilds = 0;
    const {store, root} = mount(t, {"/": [doc("a", "/a.sy", "A")]}, "dock", {}, {
        open() {}, rebuildIndex() { rebuilds++; },
    });
    await store.start();
    root.querySelector(".ct-notebook-tree .ct-tree-row").dispatchEvent(
        new window.MouseEvent("contextmenu", {bubbles: true, cancelable: true}),
    );
    assert.equal(root.querySelector('[data-menu-action="rebuild-index"]'), null);
    root.querySelector(".ct-more-toggle").click();
    const rebuild = root.querySelector(".ct-rebuild-index");
    assert.equal(rebuild.hidden, false);
    rebuild.click();
    assert.equal(rebuilds, 1);
});

test("notebook root click opens cards, while its document is available from the menu and top bar", async t => {
    const opened = [];
    const {view, store, root} = mount(t, {"/": [doc("a", "/a.sy", "A")]}, "tab", {}, {
        open(id, dock) { opened.push({id, dock}); },
    });
    window.siyuan = {config: {fileTree: {boxDocEnabled: true}}};
    await store.start();
    let row = root.querySelector(".ct-notebook-tree .ct-tree-row");
    row.querySelector(".ct-tree-arrow").click();
    await new Promise(setImmediate);
    row = root.querySelector(".ct-notebook-tree .ct-tree-row");
    row.dispatchEvent(new window.MouseEvent("dblclick", {bubbles: true}));
    assert.deepEqual(opened, []);
    row.click();
    assert.deepEqual(opened, []);
    assert.equal(store.selection.path, "/");
    const notebookCrumb = root.querySelector(".ct-notebook-crumb");
    assert.equal(notebookCrumb.title, "打开笔记本正文：知识库");
    notebookCrumb.click();
    assert.deepEqual(opened, [{id: "box", dock: false}]);
    row.querySelector(".ct-tree-menu").click();
    view.contextMenu.querySelector('[data-menu-action="open-notebook-document"]').click();
    assert.deepEqual(opened, [{id: "box", dock: false}, {id: "box", dock: false}]);
});

test("notebook roots show a hover preview when box documents are enabled", async t => {
    const previews = [];
    const metadataRequests = [];
    const {store, root} = mount(t, {"/": [doc("a", "/a.sy", "A")]}, "tab", {}, {open() {}});
    window.siyuan = {config: {fileTree: {boxDocEnabled: true}}};
    await store.start();
    store.api.preview = async target => {
        previews.push(target);
        return {content: "<p>笔记本正文</p>"};
    };
    store.api.docInfo = async (id, notebook) => {
        metadataRequests.push([id, notebook]);
        return {subFileCount: 1, mtime: 1798400000, ctime: 1795800000};
    };
    t.mock.timers.enable({apis: ["setTimeout"]});
    const row = root.querySelector(".ct-notebook-tree .ct-tree-row");
    row.dispatchEvent(new window.Event("pointerenter"));
    t.mock.timers.tick(250);
    await new Promise(setImmediate);
    const hover = document.querySelector(".ct-tree-hover-card");
    assert.ok(hover);
    assert.equal(previews.length, 1);
    assert.equal(previews[0].id, "box");
    assert.equal(previews[0].notebookId, "box");
    assert.equal(previews[0].notebookDocument, true);
    assert.deepEqual(metadataRequests, [["box", "box"]]);
    const date = value => {
        const day = new Date(value * 1000);
        return `${day.getFullYear()}/${String(day.getMonth() + 1).padStart(2, "0")}/${String(day.getDate()).padStart(2, "0")}`;
    };
    assert.equal(hover.querySelector(".ct-tree-hover-meta").textContent,
        `1 篇子文档 · 更新于 ${date(1798400000)} · 创建于 ${date(1795800000)}`);
    assert.match(hover.textContent, /知识库.*笔记本正文/s);
});

test("notebook roots do not show a hover preview when box documents are disabled", async t => {
    const {store, root} = mount(t, {"/": [doc("a", "/a.sy", "A")]}, "tab", {}, {open() {}});
    window.siyuan = {config: {fileTree: {boxDocEnabled: false}}};
    await store.start();
    t.mock.timers.enable({apis: ["setTimeout"]});
    const row = root.querySelector(".ct-notebook-tree .ct-tree-row");
    row.dispatchEvent(new window.Event("pointerenter"));
    t.mock.timers.tick(250);
    await new Promise(setImmediate);
    assert.equal(document.querySelector(".ct-tree-hover-card"), null);
});

test("an empty notebook root has no document count or expand arrow", async t => {
    const {store, root} = mount(t, {"/": []});
    await store.start();
    const row = root.querySelector('[data-tree-key="box:/"]');
    assert.equal(row.querySelector(".ct-tree-count"), null);
    assert.equal(row.querySelector(".ct-tree-arrow"), null);
});

test("the narrow root-card title opens its notebook document", async t => {
    const opened = [];
    const {store, root} = mount(t, {"/": [doc("a", "/a.sy", "A")]}, "mobile", {}, {
        open(id, dock) { opened.push({id, dock}); },
    });
    window.siyuan = {config: {fileTree: {boxDocEnabled: true}}};
    await store.start();
    const title = root.querySelector(".ct-mobile-title");
    assert.equal(title.getAttribute("role"), "button");
    assert.equal(title.getAttribute("aria-label"), "打开笔记本正文：知识库");
    title.click();
    assert.deepEqual(opened, [{id: "box", dock: false}]);
});

test("failed native lookups fall back to the local commands unless canceled", async t => {
    const {view, store, root} = mount(t, {"/": [doc("a", "/a.sy", "A")]});
    await store.start();
    const {menu, tick} = installTreeMenu(view);
    const button = root.querySelector(".ct-card-menu");
    view.actions.nativeMenu = async () => {
        menu.data = document.body;
        await Promise.resolve();
        menu.remove();
        return false;
    };
    button.click();
    await tick();
    assert.equal(view.closeNativeMenu, null);
    assert.equal(view.contextMenu.hidden, false);
    view.contextMenu.querySelector('[data-color="green"]').click();
    assert.equal(store.documentColor("a"), "green");
    button.click();
    window.dispatchEvent(new window.Event("pointerdown"));
    await tick();
    assert.equal(view.contextMenu.hidden, true);
    assert.equal(button.getAttribute("aria-expanded"), "false");
    view.actions.nativeMenu = async () => false;
    button.click();
    await tick();
    assert.equal(view.contextMenu.hidden, false);
});

test("late menu results cannot affect a different card, Escape or a replacement menu", async t => {
    const {view, store, root} = mount(t, {"/": [doc("a", "/a.sy", "A"), doc("b", "/b.sy", "B")]});
    await store.start();
    const {menu, list, tick, clicked} = installTreeMenu(view);
    const [a, b] = root.querySelectorAll(".ct-card-menu");
    a.click();
    b.click();
    await tick();
    assert.equal(list.querySelectorAll(".ct-card-color-picker").length, 1);
    list.querySelector('[data-id="copy"]').click();
    assert.deepEqual(clicked, [["copy", "b"]]);
    a.click();
    window.dispatchEvent(new window.KeyboardEvent("keydown", {key: "Escape"}));
    await tick();
    assert.equal(list.children.length, 0);
    assert.equal(view.contextMenu.hidden, true);
    assert.equal(a.getAttribute("aria-expanded"), "false");
    b.click();
    await view.actions.nativeMenu({id: "b"}, {x: 1, y: 2});
    await tick();
    assert.equal(list.querySelector(".ct-native-command"), null);
    assert.ok(list.querySelector('[data-id="delete"]'));
    assert.equal(menu.removeCB, undefined);
});

test("card density toggles persistently and updates the card presentation", async t => {
    const {store, root} = mount(t, {"/": [doc("one", "/one.sy", "One")]});
    await store.start();
    assert.equal(root.dataset.cardDensity, "standard");
    root.querySelector(".ct-density-toggle").click();
    assert.equal(store.cardDensity, "compact");
    assert.equal(root.dataset.cardDensity, "compact");
    assert.equal(root.style.getPropertyValue("--ct-card-height"), "180px");
    assert.equal(root.hasAttribute("data-short-cards"), true);
});

test("compact locating stays in the More menu on mobile", async t => {
    const located = [];
    const mobile = mount(t, {"/": [doc("two", "/two.sy", "Two")]}, "mobile", {}, {
        open() {}, locate() { located.push(true); },
    });
    await mobile.store.start();
    mobile.view.layoutObserver.callback([{contentRect: {width: 320}}]);
    assert.equal(mobile.root.querySelector(".ct-locate-current").hidden, true);
    mobile.root.querySelector(".ct-more-toggle").click();
    choose(mobile.root, "density", "compact");
    assert.equal(mobile.store.cardDensity, "compact");
    mobile.root.querySelector(".ct-locate-current-mobile").click();
    assert.deepEqual(located, [true]);
});

test("card modification dates show a compact date and keep the full time accessible", async t => {
    const year = new Date().getFullYear();
    const sameYear = new Date();
    sameYear.setHours(0, 5, 48, 0);
    const previousYear = new Date(year - 1, 10, 21, 17, 9, 12);
    const entries = [
        {...doc("current", "/current.sy", "Current"), mtime: sameYear.getTime() / 1000},
        {...doc("old", "/old.sy", "Old"), mtime: previousYear.getTime() / 1000},
        {...doc("missing", "/missing.sy", "Missing"), mtime: 0},
    ];
    const {store, root} = mount(t, {"/": entries});
    await store.start();

    const date = id => root.querySelector(`.ct-card[data-doc-id="${id}"] time`);
    assert.equal(date("current").textContent, "00:05");
    assert.equal(date("old").textContent, `${String(year - 1).slice(-2)}/11/21`);
    assert.match(date("old").getAttribute("aria-label"), /17:09/);
    assert.equal(date("old").dateTime, previousYear.toISOString());
    assert.equal(date("missing").textContent, "");
});

test("sidebar document cards bind the hover preview and close it after the pointer leaves", async t => {
    const {store, root} = mount(t, {"/": [doc("a", "/a.sy", "Alpha")]}, "dock");
    await store.start();
    const card = root.querySelector('.ct-card[data-doc-id="a"]');
    t.mock.timers.enable({apis: ["setTimeout"]});
    card.dispatchEvent(new window.Event("pointerenter"));
    t.mock.timers.tick(250);
    const hover = document.querySelector(".ct-tree-hover-card");
    assert.ok(hover);
    assert.match(hover.textContent, /Alpha/);
    card.dispatchEvent(new window.Event("pointerleave"));
    t.mock.timers.tick(180);
    assert.equal(document.querySelector(".ct-tree-hover-card"), null);
});

test("tab document cards do not bind the hover preview", async t => {
    const {store, root} = mount(t, {"/": [doc("a", "/a.sy", "Alpha")]}, "tab");
    await store.start();
    const card = root.querySelector('.ct-card[data-doc-id="a"]');
    t.mock.timers.enable({apis: ["setTimeout"]});
    card.dispatchEvent(new window.Event("pointerenter"));
    t.mock.timers.tick(250);
    assert.equal(document.querySelector(".ct-tree-hover-card"), null);
});

test("the desktop timeline groups cards by the local update day and preserves the previous sort and filter", async t => {
    const timed = (id, title, date) => ({...doc(id, `/${id}.sy`, title), mtime: date / 1000});
    const year = new Date().getFullYear();
    const entries = [
        timed("older", "A 笔记", new Date(year - 1, 11, 31, 23, 59)),
        timed("second", "B 笔记", new Date(year, 0, 1, 0, 1)),
        timed("later", "C 笔记", new Date(year, 0, 1, 23, 59)),
        timed("other", "另一篇", new Date(year, 0, 2, 0, 1)),
        timed("invalid", "D 笔记", Infinity),
    ];
    const {store, root} = mount(t, {"/": entries}, "tab", {sort: "title"});
    await store.start();
    root.querySelector(".ct-search-toggle").click();
    const filter = root.querySelector(".ct-search-input");
    filter.value = "笔记";
    filter.dispatchEvent(new window.Event("input"));
    const ids = (container = root) => [...container.querySelectorAll(".ct-card")].map(card => card.dataset.docId);
    assert.deepEqual(ids(), ["older", "second", "later", "invalid"]);

    chooseGrouping(root, "day");
    const groups = [...root.querySelectorAll(".ct-card-group")];
    assert.deepEqual(groups.map(group => ids(group)), [["later", "second"], ["older"], ["invalid"]]);
    assert.match(groups[0].querySelector(".ct-card-group-label").textContent, /^1月1日/);
    assert.match(groups[1].querySelector(".ct-card-group-label").textContent, new RegExp(`^${year - 1}年12月31日`));
    assert.equal(groups[2].querySelector(".ct-card-group-label").textContent, "日期未知");
    assert.equal(root.querySelector(".ct-sort-select").parentElement.hidden, true);
    assert.equal(root.querySelector(".ct-sort-select").value, "title");
    assert.equal(root.dataset.layout, undefined);
    root.querySelector(".ct-more-toggle").click();
    const gridView = root.querySelector('.ct-layout-select option[value="grid"]');
    const singleView = root.querySelector('.ct-layout-select option[value="list"]');
    assert.equal(gridView.hidden, false);
    assert.equal(singleView.hidden, false);
    choose(root, "layout", "list");
    assert.equal(root.dataset.layout, "list");
    assert.equal(root.querySelectorAll(".ct-card-group").length, 3);
    choose(root, "layout", "grid");
    assert.equal(root.dataset.layout, undefined);
    assert.equal(root.querySelectorAll(".ct-card-group").length, 3);
    assert.equal(store.settings().wideCardGrouping, "day");
    assert.equal(store.sort, "title");
    assert.equal(root.querySelector(".ct-tree-pane").hidden, false);

    chooseGrouping(root, "none");
    assert.equal(root.querySelector(".ct-card-group"), null);
    assert.equal(root.querySelector(".ct-sort-select").parentElement.hidden, false);
    assert.deepEqual(ids(), ["older", "second", "later", "invalid"]);
    assert.equal(filter.value, "笔记");
    assert.equal(store.selection.path, "/");
});

test("reaching the card list end appends pages without resetting cards or scroll", async t => {
    class IntersectionObserver {
        constructor(callback) { this.callback = callback; }
        observe() {}
        unobserve() {}
        disconnect() {}
    }
    const entries = Array.from({length: 85}, (_, index) => doc(`doc-${index}`, `/doc-${index}.sy`, `Doc ${index}`));
    const {view, store, root} = mount(t, {"/": entries}, "tab", {}, {open() {}}, IntersectionObserver);
    await store.start();
    const count = () => root.querySelectorAll(".ct-card").length;
    const first = root.querySelector(".ct-card");
    assert.equal(count(), 40);
    view.scroller.scrollTop = 500;
    view.pageObserver.callback([{isIntersecting: false}]);
    assert.equal(count(), 40);
    view.pageObserver.callback([{isIntersecting: true}]);
    assert.equal(count(), 80);
    assert.equal(view.scroller.scrollTop, 500);
    assert.equal(root.querySelector(".ct-card"), first);
    view.pageObserver.callback([{isIntersecting: true}]);
    assert.equal(count(), 85);
    assert.equal(view.moreCards.hidden, true);
});

test("a restored timeline groups across pagination and locates a leaf by its timeline order", async t => {
    const date = new Date(2026, 10, 23, 12, 0) / 1000;
    const entries = Array.from({length: 45}, (_, index) => ({...doc(`doc-${index}`, `/doc-${index}.sy`, `笔记 ${index}`), mtime: date + index}));
    const {view, store, root} = mount(t, {"/": entries}, "dock", {timeline: true, mobileLayout: "masonry"});
    const size = width => view.layoutObserver.callback([{contentRect: {width}}]);
    size(360);
    await store.start();
    assert.equal(root.dataset.layout, "masonry");
    assert.equal(root.querySelector(".ct-grouping-select").value, "day");
    assert.equal(root.querySelectorAll(".ct-card").length, 40);
    assert.equal(root.querySelector('[data-doc-id="doc-0"]'), null);

    root.querySelector(".ct-tree-toggle").click();
    root.querySelector('[data-tree-key="box:/doc-0.sy"] .ct-tree-text').click();
    await new Promise(setImmediate);
    assert.equal(root.querySelector(".ct-card--target")?.dataset.docId, "doc-0");
    assert.equal(root.querySelectorAll(".ct-card-group").length, 1);
    assert.equal(root.querySelectorAll(".ct-card").length, 45);
    const card = root.querySelector(".ct-card");
    size(700);
    assert.equal(root.dataset.layout, "list");
    assert.equal(root.querySelector(".ct-card"), card);
    chooseGrouping(root, "none");
    size(360);
    assert.equal(root.dataset.layout, "masonry");
    assert.equal(root.querySelector(".ct-grouping-select").value, "day");
    chooseGrouping(root, "none");
    assert.equal(root.dataset.layout, "masonry");
});

test("clicking a nested leaf selects its parent cards and highlights it without expanding the tree", async t => {
    const parent = doc("parent", "/parent.sy", "父文档", 1);
    const branch = doc("branch", "/parent/branch.sy", "子文档", 1);
    const leaf = doc("leaf", "/parent/branch/leaf.sy", "叶子文档");
    const opened = [];
    const {store, root} = mount(t, {"/": [parent], "/parent.sy": [branch], "/parent/branch.sy": [leaf]}, "tab", {}, {open: id => opened.push(id)});
    await store.start();
    await store.toggle("box", parent.path);
    await store.toggle("box", branch.path);
    const expanded = [...store.expanded];
    root.querySelector('[data-tree-key="box:/parent/branch/leaf.sy"] .ct-tree-text').click();
    await new Promise(setImmediate);
    assert.equal(store.selection.id, "branch");
    const trail = root.querySelector(".ct-toolbar .ct-breadcrumb");
    assert.deepEqual([...trail.querySelectorAll("button")].map(crumb => crumb.textContent), ["知识库", "父文档", "子文档"]);
    const current = trail.querySelector('[aria-current="page"]');
    current.click();
    assert.deepEqual(opened, ["branch"]);
    assert.equal(store.selection.id, "branch");
    assert.deepEqual(store.cards.map(item => item.id), ["leaf"]);
    assert.equal(root.querySelector(".ct-card--target")?.dataset.docId, "leaf");
    assert.deepEqual([...store.expanded], expanded);
    trail.querySelector('[aria-label="父文档"]').click();
    await new Promise(setImmediate);
    assert.equal(store.selection.id, "parent");
});

test("a leaf beyond the first page is located after clearing the title filter", async t => {
    const parent = doc("parent", "/parent.sy", "父文档", 45);
    const children = Array.from({length: 45}, (_, i) => doc(`leaf-${i}`, `/parent/leaf-${i}.sy`, `笔记 ${i}`));
    const {store, root} = mount(t, {"/": [parent], "/parent.sy": children});
    await store.start();
    await store.toggle("box", parent.path);
    await store.select(store.documentSelection(parent));
    const input = root.querySelector(".ct-search-input");
    input.value = "笔记 1";
    input.dispatchEvent(new window.Event("input"));
    root.querySelector('[data-tree-key="box:/parent/leaf-44.sy"] .ct-tree-text').click();
    await new Promise(setImmediate);
    assert.equal(input.value, "");
    assert.equal(root.querySelectorAll(".ct-card").length, 45);
    assert.equal(root.querySelector(".ct-card--target")?.dataset.docId, "leaf-44");
});

test("clicking a root leaf shows notebook cards and highlights the leaf", async t => {
    const leaf = doc("leaf", "/leaf.sy", "一级叶子文档");
    const {store, root} = mount(t, {"/": [leaf]});
    await store.start();
    root.querySelector('[data-tree-key="box:/leaf.sy"] .ct-tree-text').click();
    await new Promise(setImmediate);
    assert.equal(store.selection.path, "/");
    assert.equal(root.querySelector(".ct-card--target")?.dataset.docId, "leaf");
});

test("compact navigation returns from the tree to cards without expanding the selected document", async t => {
    const parent = doc("parent", "/parent.sy", "父文档", 1);
    const leaf = doc("leaf", "/parent/leaf.sy", "子文档");
    const {store, view, root} = mount(t, {"/": [parent], "/parent.sy": [leaf]});
    await store.start();
    view.compact = true;
    root.querySelector('[data-tree-key="box:/parent.sy"] .ct-tree-text').click();
    await new Promise(setImmediate);
    assert.equal(root.dataset.treeVisible, "false");
    assert.equal(root.querySelector(".ct-tree-pane").hidden, true);
    assert.equal(root.querySelector(".ct-card").dataset.docId, "leaf");
    assert.equal(store.expanded.has("box:/parent.sy"), false);
    root.querySelector(".ct-tree-toggle").click();
    root.querySelector('[data-tree-key="box:/parent.sy"] .ct-tree-menu').click();
    assert.equal(root.querySelector(".ct-context-menu").hidden, false);
    assert.equal(store.selection.id, "parent");
});


test("a narrow view slides in only after the destination cards are ready", async t => {
    const slow = doc("slow", "/slow.sy", "慢目录", 1);
    const fast = doc("fast", "/fast.sy", "另一目录", 1);
    const leaf = doc("leaf", "/fast/leaf.sy", "子文档");
    const {store, view, root} = mount(t, {"/": [slow, fast]}, "mobile");
    await store.start();
    const slowBranch = Promise.withResolvers();
    const fastBranch = Promise.withResolvers();
    const children = store.api.children;
    store.api.children = (box, path) => path === slow.path ? slowBranch.promise : path === fast.path ? fastBranch.promise : children(box, path);
    const firstCard = root.querySelector(".ct-card");
    const animations = [];
    view.main.animate = (frames, options) => {
        animations.push({frames, options, id: root.querySelector(".ct-card")?.dataset.docId});
        return {cancel() {}};
    };
    view.setTreeVisible(true);
    const first = store.select(store.documentSelection(slow));
    const next = store.select(store.documentSelection(fast));
    assert.equal(root.dataset.treeVisible, "true");
    assert.equal(root.querySelector(".ct-card"), firstCard);
    assert.equal(root.querySelector(".ct-skeleton"), null);
    assert.equal(root.hasAttribute("data-navigation-pending"), false);
    assert.equal(animations.length, 0);

    fastBranch.resolve([leaf]);
    await next;
    assert.equal(root.dataset.treeVisible, "false");
    assert.equal(root.hasAttribute("data-navigation-pending"), false);
    assert.equal(animations[0].id, "leaf");
    assert.equal(animations[0].options.duration, 220);
    assert.ok(animations[0].frames.every(frame => !Object.hasOwn(frame, "opacity")));
    slowBranch.resolve([]);
    await first;
    assert.equal(store.selection.id, "fast");
    assert.equal(animations.length, 1);

    view.setTreeVisible(true);
    const cached = store.select(store.documentSelection(fast));
    assert.equal(animations[1].id, "leaf");
    assert.equal(root.querySelector(".ct-skeleton"), null);
    assert.equal(root.hasAttribute("data-navigation-pending"), false);
    await cached;
});

test("returning from the narrow tree preserves the existing cards even during a refresh", async t => {
    const leaf = doc("leaf", "/leaf.sy", "文档");
    const {store, view, root} = mount(t, {"/": [leaf]}, "mobile");
    await store.start();
    const card = root.querySelector(".ct-card");
    const branch = Promise.withResolvers();
    store.api.children = () => branch.promise;
    view.scroller.scrollTop = 150;
    view.setTreeVisible(true);
    const refreshing = store.refresh();
    root.querySelector(".ct-tree-toggle").click();
    assert.equal(root.dataset.treeVisible, "false");
    assert.equal(root.querySelector(".ct-card"), card);
    assert.equal(view.scroller.scrollTop, 150);
    assert.equal(root.querySelector(".ct-skeleton"), null);
    branch.resolve([leaf]);
    await refreshing;
});

test("masonry rows are measured before a narrow branch is revealed", async t => {
    const parent = doc("parent", "/parent.sy", "父文档", 2);
    const leaves = [doc("first", "/parent/first.sy", "星图"), doc("second", "/parent/second.sy", "书摘")];
    const {store, view, root} = mount(t, {"/": [parent], "/parent.sy": leaves}, "mobile", {narrowCardLayout: "masonry"});
    await store.start();
    const testWindow = window;
    const originalBounds = testWindow.Element.prototype.getBoundingClientRect;
    testWindow.Element.prototype.getBoundingClientRect = function () {
        if (this.classList?.contains("ct-card")) return {...originalBounds.call(this), height: 220};
        return originalBounds.call(this);
    };
    t.after(() => { testWindow.Element.prototype.getBoundingClientRect = originalBounds; });

    view.setTreeVisible(true);
    await view.selectDoc(parent);

    assert.equal(root.dataset.layout, "masonry");
    assert.equal(root.dataset.treeVisible, "false");
    const spans = [...root.querySelectorAll(".ct-card")].map(card => card.style.getPropertyValue("--ct-card-span"));
    assert.deepEqual(spans, ["220", "220"]);
});

test("returning from the narrow tree cancels a selection that is still loading", async t => {
    const leaf = doc("leaf", "/leaf.sy", "文档");
    const {store, view, root} = mount(t, {"/": [leaf]}, "mobile");
    await store.start();
    const card = root.querySelector(".ct-card");
    const branch = Promise.withResolvers();
    store.api.children = () => branch.promise;
    view.setTreeVisible(true);
    const selecting = store.select(store.documentSelection(leaf));
    assert.equal(root.hasAttribute("data-navigation-pending"), false);

    root.querySelector(".ct-tree-toggle").click();
    assert.equal(root.dataset.treeVisible, "false");
    assert.equal(root.querySelector(".ct-card"), card);
    assert.equal(root.hasAttribute("data-navigation-pending"), false);

    branch.resolve([]);
    assert.equal(await selecting, false);
    assert.equal(store.selection.id, "");
});

test("choosing a bookmark group waits for its cards before revealing them in a narrow view", async t => {
    const leaf = doc("leaf", "/leaf.sy", "文档");
    const group = {id: "group", name: "书签目录", parentId: null, docs: [leaf.id]};
    const {store, view, root} = mount(t, {"/": [leaf]}, "mobile", {bookmarkGroups: [group]});
    await store.start();
    const current = root.querySelector(".ct-card");
    const info = Promise.withResolvers();
    store.api.blockInfo = () => info.promise;
    view.setTreeVisible(true);
    const selecting = view.selectBookmarkGroup(group.id);
    assert.equal(root.dataset.treeVisible, "true");
    assert.equal(root.querySelector(".ct-card"), current);
    assert.equal(root.querySelector(".ct-skeleton"), null);
    assert.equal(store.activeBookmarkGroupId, group.id);
    info.resolve({box: "box", rootID: leaf.id, rootTitle: "书签文档", path: leaf.path});
    await selecting;
    assert.equal(root.dataset.treeVisible, "false");
    assert.equal(root.querySelector(".ct-card-title").textContent, "书签文档");
    assert.equal(root.hasAttribute("data-navigation-pending"), false);
});

test("mobile view switches preserve the card nodes, local filter and current branch", async t => {
    const parent = doc("parent", "/parent.sy", "父文档", 2);
    const leaves = [doc("first", "/parent/first.sy", "星图"), doc("second", "/parent/second.sy", "书摘")];
    const opened = [];
    const {store, root} = mount(t, {"/": [parent], "/parent.sy": leaves}, "mobile", {}, {open: id => opened.push(id)});
    await store.start();
    assert.equal(root.dataset.layout, "list");
    root.querySelector(".ct-card-children").click();
    await new Promise(setImmediate);
    assert.equal(root.querySelector(".ct-mobile-title").textContent, "父文档");
    root.querySelector(".ct-search-toggle").click();
    const input = root.querySelector(".ct-search-input");
    input.value = "星图";
    input.dispatchEvent(new window.Event("input"));
    const moreToggle = root.querySelector(".ct-more-toggle");
    moreToggle.click();
    const sort = root.querySelector(".ct-sort-select");
    assert.equal(sort.value, "tree");
    choose(root, "sort", "updated");
    assert.equal(store.settings().sort, "updated");
    assert.equal(sort.selectedOptions[0].textContent, "最近更新");
    assert.equal(moreToggle.getAttribute("aria-expanded"), "true");
    sort.dispatchEvent(new window.KeyboardEvent("keydown", {key: "Escape", bubbles: true}));
    assert.equal(document.activeElement, moreToggle);
    assert.equal(moreToggle.getAttribute("aria-expanded"), "false");
    const card = root.querySelector(".ct-card");
    const choice = root.querySelector('.ct-layout-select option[value="masonry"]');
    root.querySelector(".ct-tree-toggle").click();
    assert.equal(root.dataset.treeVisible, "true");
    assert.equal(root.querySelector(".ct-breadcrumb").hidden, true);
    assert.equal(root.querySelector(".ct-tree-pane .ct-breadcrumb"), null);
    assert.equal(root.querySelector(".ct-mobile-options").hidden, false);
    moreToggle.click();
    assert.equal(moreToggle.getAttribute("aria-expanded"), "true");
    assert.equal(root.querySelector(".ct-card-options").hidden, true);
    assert.equal(root.querySelector(".ct-tree-options").hidden, false);
    root.querySelector(".ct-tree-toggle").click();
    moreToggle.click();
    choose(root, "layout", "masonry");
    moreToggle.click();
    assert.equal(root.dataset.treeVisible, "false");
    assert.equal(root.querySelector(".ct-breadcrumb").hidden, true);
    assert.equal(root.querySelector(".ct-mobile-title").textContent, "父文档");
    assert.equal(choice.selected, true);
    assert.equal(moreToggle.getAttribute("aria-expanded"), "false");
    assert.equal(root.querySelector(".ct-mobile-options-panel").hidden, true);
    assert.equal(card.querySelector(".ct-card-title").textContent, "星图");
    assert.equal(card.querySelector(".ct-card-main").textContent.includes("打开"), false);
    assert.equal(root.dataset.layout, "masonry");
    assert.equal(store.settings().narrowCardLayout, "masonry");
    store.setFontSize(true, 11);
    assert.equal(root.style.getPropertyValue("--ct-font-size"), "11px");
    assert.equal(store.selection.id, "parent");
    assert.equal(store.sort, "updated");
    assert.equal(root.querySelector(".ct-card"), card);
    await store.refresh();
    assert.equal(input.value, "星图");
    assert.equal(root.querySelectorAll(".ct-card").length, 1);
    root.querySelector(".ct-card-main").click();
    assert.deepEqual(opened, ["first"]);
    root.querySelector(".ct-up").click();
    await new Promise(setImmediate);
    assert.equal(root.querySelector(".ct-mobile-title").textContent, "知识库");
    const back = root.querySelector(".ct-up");
    assert.equal(back.hidden, true);
    root.querySelector(".ct-tree-toggle").click();
    assert.equal(root.dataset.treeVisible, "true");
    assert.equal(back.hidden, true);
    assert.equal(input.value, "");
    assert.equal(root.dataset.layout, "masonry");
});


test("a desktop dock switches layouts at the width boundary without replacing cards or losing its filter", async t => {
    const parent = doc("parent", "/parent.sy", "父文档", 1);
    const leaf = doc("leaf", "/parent/leaf.sy", "星图");
    const {view, store, root} = mount(t, {"/": [parent], "/parent.sy": [leaf]}, "dock", {desktopFontSize: 15, mobileFontSize: 11, cardHeight: 290, compactCardHeight: 120});
    await store.start();
    await store.select(store.documentSelection(parent));
    const menu = root.querySelector(".ct-mobile-options");
    const input = root.querySelector(".ct-search-input");
    const size = width => view.layoutObserver.callback([{contentRect: {width}}]);
    root.querySelector(".ct-search-toggle").click();
    assert.equal(input.parentElement.hidden, false);
    input.value = "星图";
    input.dispatchEvent(new window.Event("input"));
    const card = root.querySelector(".ct-card");
    assert.equal(root.style.getPropertyValue("--ct-card-height"), "290px");

    size(560);
    assert.equal(root.style.getPropertyValue("--ct-card-height"), "120px");
    const sort = menu.querySelector(".ct-sort-select");
    assert.equal(sort.value, "tree");
    assert.equal(root.querySelector(".ct-breadcrumb").hidden, true);
    assert.equal(menu.hidden, false);
    assert.equal(root.dataset.layout, "list");
    assert.equal(input.parentElement.hidden, false);
    assert.equal(root.style.getPropertyValue("--ct-font-size"), "15px");
    const masonry = menu.querySelector('.ct-layout-select option[value="masonry"]');
    menu.querySelector(".ct-more-toggle").click();
    choose(root, "layout", "masonry");
    assert.equal(root.dataset.layout, "masonry");
    assert.equal(root.querySelector(".ct-expand-workspace").closest(".ct-mobile-options"), menu);
    size(0);
    assert.equal(menu.hidden, false);

    size(561);
    assert.equal(root.style.getPropertyValue("--ct-card-height"), "290px");
    assert.equal(menu.hidden, false);
    assert.equal(menu.querySelector('.ct-layout-select option[value="grid"]').hidden, false);
    assert.equal(menu.querySelector('.ct-layout-select option[value="masonry"]').hidden, true);
    assert.equal(menu.querySelector(".ct-grouping-select").value, "none");
    assert.equal(root.hasAttribute("data-compact-layout"), false);
    assert.equal(root.dataset.layout, undefined);
    assert.equal(root.querySelector(".ct-sort-select").closest(".ct-mobile-options"), menu);
    assert.equal(root.querySelector(".ct-expand-workspace").closest(".ct-mobile-options"), menu);
    assert.equal(root.querySelector(".ct-breadcrumb").closest(".ct-toolbar"), root.firstElementChild);
    assert.equal(root.querySelector(".ct-breadcrumb").hidden, false);
    assert.equal(input.value, "星图");
    assert.equal(root.querySelector(".ct-card"), card);
    assert.equal(store.selection.id, "parent");

    size(320);
    assert.equal(root.dataset.layout, "masonry");
    assert.equal(masonry.selected, true);
    assert.equal(root.querySelector(".ct-card"), card);
});

test("a desktop tab closes the tree on entering narrow mode and restores its wide state", async t => {
    const {view, root} = mount(t, {"/": []}, "tab");
    const resize = width => view.layoutObserver.callback([{contentRect: {width}}]);
    const toggle = root.querySelector(".ct-tree-toggle");
    const tree = root.querySelector(".ct-tree-pane");
    assert.equal(toggle.querySelector("use")?.getAttribute("href"), "#" + PLUGIN_ICON);
    assert.equal(root.querySelector(".ct-arke-mast > svg use")?.getAttribute("href"), "#" + PLUGIN_ICON);

    resize(561);
    assert.equal(tree.hidden, false);
    resize(560);
    assert.equal(tree.hidden, true);
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(toggle.querySelector("use")?.getAttribute("href"), "#" + PLUGIN_ICON);
    toggle.click();
    resize(500);
    assert.equal(tree.hidden, false);
    toggle.click();
    resize(0);
    assert.equal(tree.hidden, true);
    resize(561);
    assert.equal(tree.hidden, false);
    assert.equal(toggle.getAttribute("aria-expanded"), "true");

    toggle.click();
    resize(560);
    toggle.click();
    resize(561);
    assert.equal(tree.hidden, true);
});

test("a desktop tab restores the view chosen for each width", async t => {
    const entries = [doc("first", "/first.sy", "First"), doc("second", "/second.sy", "Second")];
    const {view, store, root} = mount(t, {"/": entries}, "tab");
    const resize = width => view.layoutObserver.callback([{contentRect: {width}}]);
    const option = layout => root.querySelector(`.ct-layout-select option[value="${layout}"]`);
    const select = layout => {
        if (root.querySelector(".ct-mobile-options-panel").hidden) root.querySelector(".ct-more-toggle").click();
        assert.equal(option(layout).hidden, false);
        choose(root, "layout", layout);
    };
    await store.start();
    chooseGrouping(root, "day");
    assert.equal(root.querySelectorAll(".ct-card-group").length, 1);
    root.querySelector(".ct-search-toggle").click();
    const filter = root.querySelector(".ct-search-input");
    filter.value = "First";
    filter.dispatchEvent(new window.Event("input"));

    resize(560);
    assert.equal(option("grid").hidden, true);
    assert.equal(option("list").selected, true);
    assert.equal(root.querySelectorAll(".ct-card-group").length, 0);
    assert.equal(root.querySelector(".ct-sort-select").parentElement.hidden, false);
    select("masonry");
    assert.equal(root.hasAttribute("data-compact-cards"), true);

    resize(561);
    assert.equal(option("masonry").hidden, true);
    assert.equal(root.querySelector(".ct-grouping-select").value, "day");
    assert.equal(root.querySelectorAll(".ct-card-group").length, 1);
    assert.equal(root.querySelector(".ct-sort-select").parentElement.hidden, true);
    assert.equal(option("grid").hidden, false);
    assert.equal(option("list").hidden, false);
    select("list");
    assert.equal(root.dataset.layout, "list");
    assert.equal(root.querySelectorAll(".ct-card-group").length, 1);
    select("grid");
    assert.equal(root.dataset.layout, undefined);
    assert.equal(root.querySelectorAll(".ct-card-group").length, 1);
    assert.equal(filter.value, "First");
    assert.equal(root.querySelectorAll(".ct-card").length, 1);

    resize(560);
    resize(0);
    assert.equal(option("masonry").selected, true);
    assert.equal(root.querySelectorAll(".ct-card-group").length, 0);
    assert.equal(store.settings().wideCardGrouping, "day");
    assert.equal(store.settings().narrowCardLayout, "masonry");
});

test("notebook roots and ordinary documents support creating documents", async t => {
    const parent = doc("p", "/p.sy", "父文档", 1);
    const branches = {"/": [parent], [parent.path]: [doc("old", "/p/old.sy", "原有子文档")]};
    const opened = [];
    const created = [];
    const {store, root} = mount(t, branches, "dock", {}, {open: (...args) => opened.push(args)});
    store.api.createDoc = async (box, parentPath, title) => {
        const id = `created-${created.length}`;
        created.push({box, parentPath, title});
        branches[parentPath].push(doc(id, `${parentPath === "/" ? "" : "/p"}/${id}.sy`, "未命名文档"));
        return id;
    };
    await store.start();

    const more = root.querySelector(".ct-more-toggle");
    more.click();
    assert.equal(root.querySelector(".ct-create-folder"), null);
    root.querySelector('[data-doc-id="p"] .ct-card-menu').click();
    assert.equal(root.querySelector('[data-menu-action="create-child"]').textContent, "新建子文档");
    assert.equal(root.querySelector('[data-menu-action="create-folder"]'), null);
    root.querySelector(".ct-tree-toggle").click();
    const notebookCreate = root.querySelector('[data-tree-key="box:/"] .ct-tree-create-child');
    assert.ok(notebookCreate);
    assert.equal(notebookCreate.getAttribute("aria-label"), "新建文档");
    notebookCreate.click();
    await new Promise(setImmediate);
    assert.deepEqual(created, [{box: "box", parentPath: "/", title: ""}]);
    assert.deepEqual(opened, [["created-0", true]]);
    root.querySelector('[data-tree-key="box:/"] .ct-tree-menu').click();
    assert.equal(root.querySelector('[data-menu-action="create-folder"]'), null);
    assert.equal(root.querySelector('[data-menu-action="create-child"]').textContent, "新建文档");
    root.querySelector('[data-menu-action="create-child"]').click();
    await new Promise(setImmediate);
    assert.deepEqual(opened, [["created-0", true], ["created-1", true]]);

    await store.select(store.documentSelection(parent));
    more.click();
    assert.equal(root.querySelector(".ct-create-folder"), null);
    more.click();
    const create = root.querySelector(".ct-create-document");
    assert.equal(create.querySelector("span").textContent, "新建子文档");
    assert.equal(create.querySelector("small").textContent, "父文档");
    create.click();
    await new Promise(setImmediate);
    assert.deepEqual(created, [
        {box: "box", parentPath: "/", title: ""},
        {box: "box", parentPath: "/", title: ""},
        {box: "box", parentPath: "/p.sy", title: ""},
    ]);
    assert.equal(root.querySelector('[data-doc-id="created-2"] .ct-card-title').textContent, "未命名文档");
});

test("new child buttons are scoped to notebook document rows and sit before the child count", async t => {
    const parent = doc("parent", "/parent.sy", "父文档", 2);
    const leaf = doc("leaf", "/leaf.sy", "叶文档");
    const branches = {"/": [parent, leaf], [parent.path]: []};
    const opened = [];
    const requests = [];
    const {store, root} = mount(t, branches, "tab", {}, {open: id => opened.push(id)});
    store.api.createDoc = async (notebook, parentPath, title) => {
        requests.push({notebook, parentPath, title});
        branches[parentPath].push(doc("created", "/parent/created.sy", "未命名文档"));
        return "created";
    };
    await store.start();
    const parentRow = root.querySelector('[data-tree-key="box:/parent.sy"]');
    const create = parentRow.querySelector(".ct-tree-create-child");
    assert.ok(create);
    assert.equal(store.expanded.has("box:/parent.sy"), false);
    assert.equal(create.nextElementSibling.className, "ct-tree-count");
    assert.ok(create.nextElementSibling.nextElementSibling.matches(".ct-tree-menu"));
    const notebookCreate = root.querySelector('[data-tree-key="box:/"] .ct-tree-create-child');
    assert.ok(notebookCreate);
    assert.equal(notebookCreate.getAttribute("aria-label"), "新建文档");
    assert.ok(notebookCreate.nextElementSibling.matches(".ct-tree-count"));
    assert.ok(root.querySelector('[data-tree-key="box:/leaf.sy"] .ct-tree-create-child + .ct-tree-menu'));
    create.click();
    await new Promise(setImmediate);
    assert.deepEqual(requests, [{notebook: "box", parentPath: "/parent.sy", title: ""}]);
    assert.deepEqual(opened, ["created"]);
    assert.equal(store.selection.path, "/");
    assert.equal(store.expanded.has("box:/parent.sy"), false);

    store.setShowCreateChildButton(false);
    assert.equal(root.querySelector(".ct-tree-create-child"), null);
    assert.ok(root.querySelector('[data-tree-key="box:/"] .ct-tree-menu'));
    store.setShowCreateChildButton(true);
    assert.equal(root.querySelectorAll(".ct-tree-create-child").length, 3);
    window.siyuan = {config: {readonly: true}};
    await store.refresh();
    assert.equal(root.querySelector(".ct-tree-create-child"), null);
});

test("mobile notebook document rows keep the new child button visible", async t => {
    const parent = doc("parent", "/parent.sy", "父文档", 0);
    const {store, root} = mount(t, {"/": [parent]}, "mobile");
    await store.start();
    assert.equal(root.dataset.mobile, "true");
    assert.ok(root.querySelector('[data-tree-key="box:/"] .ct-tree-create-child'));
    assert.ok(root.querySelector('[data-tree-key="box:/parent.sy"] .ct-tree-create-child'));
});

test("card menus add directly to existing bookmark groups or create the first group", async t => {
    const {store, view, root} = mount(t, {"/": [doc("p", "/p.sy", "文档")]}, "dock");
    await store.start();
    view.updateLayout(310);
    const openCardMenu = () => root.querySelector(".ct-card-menu").click();
    const add = () => root.querySelector('[data-menu-action="bookmark-add"]');
    const dialog = root.querySelector(".ct-create-dialog");
    const menu = root.querySelector(".ct-context-menu");
    const submenu = root.querySelector(".ct-bookmark-submenu");
    const groupItem = id => submenu.querySelector(`[data-group-id="${id}"]`);

    openCardMenu();
    assert.equal(add().querySelector("svg").getAttribute("aria-hidden"), "true");
    assert.equal(add().hasAttribute("aria-haspopup"), false);
    add().click();
    assert.equal(dialog.hidden, false);
    root.querySelector(".ct-create-dialog-input").value = "索引";
    root.querySelector(".ct-create-confirm").click();
    await new Promise(setImmediate);
    const group = store.bookmarkGroups[0];
    assert.deepEqual(group.docs, ["p"]);
    const nested = store.createBookmarkGroup("资料", group.id);

    openCardMenu();
    assert.equal(add().getAttribute("aria-haspopup"), "menu");
    const focus = document.activeElement;
    add().dispatchEvent(new window.MouseEvent("pointerover", {bubbles: true}));
    assert.equal(dialog.hidden, true);
    assert.equal(menu.hidden, false);
    assert.equal(submenu.hidden, false);
    assert.equal(document.activeElement, focus);
    assert.equal(groupItem(group.id).getAttribute("aria-disabled"), "true");
    groupItem(group.id).click();
    assert.equal(submenu.hidden, false);
    assert.equal(groupItem(nested.id).textContent, "索引 / 资料");
    groupItem(nested.id).dispatchEvent(new window.KeyboardEvent("keydown", {key: "Escape", bubbles: true}));
    assert.equal(submenu.hidden, true);
    assert.equal(menu.hidden, false);
    assert.equal(document.activeElement, add());

    add().dispatchEvent(new window.KeyboardEvent("keydown", {key: "ArrowRight", bubbles: true}));
    assert.equal(document.activeElement, groupItem(nested.id));
    groupItem(nested.id).click();
    assert.deepEqual(store.bookmarkGroup(nested.id).docs, ["p"]);
    assert.equal(submenu.hidden, true);
    assert.equal(menu.hidden, true);
    assert.equal(dialog.hidden, true);
});

test("bookmark submenus align with their trigger beside either edge of a narrow dock", async t => {
    const entry = doc("p", "/p.sy", "文档");
    const group = {id: "group", name: "资料", parentId: null, docs: []};
    const {store, root, view} = mount(t, {"/": [entry]}, "dock", {bookmarkGroups: [group]});
    await store.start();
    view.updateLayout(240);
    root.getBoundingClientRect = () => ({left: 0, right: 240, top: 0, bottom: 600, width: 240, height: 600});
    root.querySelector(".ct-card-menu").click();
    const menu = view.contextMenu;
    const sub = view.bookmarkSubmenu;
    const trigger = menu.querySelector('[data-menu-action="bookmark-add"]');
    trigger.getBoundingClientRect = () => ({top: 125});
    Object.defineProperties(sub, {offsetWidth: {value: 180}, offsetHeight: {value: 42}});
    menu.getBoundingClientRect = () => ({left: 40, right: 236});
    trigger.click();
    assert.equal(sub.style.left, "240px");
    assert.equal(sub.style.top, "120px");
    view.hideBookmarkSubmenu();
    menu.getBoundingClientRect = () => ({left: window.innerWidth - 205, right: window.innerWidth - 9});
    trigger.click();
    assert.equal(sub.style.left, (window.innerWidth - 389) + "px");
    assert.equal(sub.style.top, "120px");
    root.dispatchEvent(new window.MouseEvent("click", {bubbles: true}));
    assert.equal(sub.hidden, true);
});

test("empty card space shows the current notebook, child document or bookmark group actions", async t => {
    const parent = doc("p", "/p.sy", "父文档", 1);
    const group = {id: "group", name: "资料", parentId: null, docs: []};
    const notices = [];
    let current;
    const {store, root, view} = mount(t, {"/": [parent]}, "tab", {bookmarkGroups: [group]}, {
        currentDocumentId: () => current, notice: message => notices.push(message), delete() {},
    });
    await store.start();
    const context = target => target.dispatchEvent(new window.MouseEvent("contextmenu", {bubbles: true, cancelable: true, clientX: 25, clientY: 50}));
    const menu = root.querySelector(".ct-context-menu");
    const actions = () => [...menu.querySelectorAll("[data-menu-action]")].map(item => item.dataset.menuAction);
    const empty = root.querySelector(".ct-card-scroll");
    context(empty);
    assert.deepEqual(actions(), ["create-child"]);
    context(root.querySelector(".ct-card"));
    assert.ok(actions().includes("delete"));
    await store.select(store.documentSelection(parent));
    context(empty);
    assert.deepEqual(actions(), ["create-child"]);
    assert.equal(menu.textContent, "新建子文档");
    await view.selectBookmarkGroup(group.id);
    context(empty);
    const currentAction = () => menu.querySelector('[data-menu-action="bookmark-add-current"]');
    assert.equal(currentAction().textContent, "添加当前文档块");
    assert.equal(menu.querySelector('[data-menu-action="bookmark-add-clipboard"]').textContent, "从剪贴板中插入块");
    currentAction().click();
    assert.deepEqual(notices, ["当前没有打开的文档"]);
    current = "p";
    context(empty);
    currentAction().click();
    assert.deepEqual(store.bookmarkGroup(group.id).docs, ["p"]);
});

test("narrow dock opens ordinary cards in the editor and keeps child browsing in the dock", async t => {
    const parent = doc("p", "/p.sy", "父文档", 1);
    const child = doc("c", "/p/c.sy", "子文档");
    const opened = [];
    const {store, view, root} = mount(t, {"/": [parent], [parent.path]: [child]}, "dock", {}, {open: (...args) => opened.push(args)});
    await store.start();
    view.updateLayout(310);
    root.querySelector(".ct-card-main").click();
    assert.deepEqual(opened, [["p", true]]);
    root.querySelector(".ct-card-children").click();
    await new Promise(setImmediate);
    assert.equal(root.querySelector(".ct-mobile-parent").textContent, "知识库");
    assert.equal(root.querySelector(".ct-mobile-title").textContent, parent.title);
    root.querySelector(".ct-card-main").click();
    assert.deepEqual(opened, [["p", true], ["c", true]]);
});

test("bookmark folders reuse card navigation and resolve moved documents by ID", async t => {
    let original = doc("original", "/original.sy", "原名");
    let confirmation;
    const deleted = [];
    const {root, store, view} = mount(t, {"/": [original]}, "dock", {narrowCardLayout: "timeline", minCardEntryDepth: 3}, {
        open() {}, currentDocumentId: () => original.id,
        confirmBookmarkGroupRemoval: remove => { confirmation = remove; },
    });
    store.api.blockInfo = async id => id === original.id
        ? {rootID: id, rootTitle: original.title, box: original.notebookId, path: original.path}
        : null;
    store.api.removeDoc = async (...args) => deleted.push(args);
    await store.start();
    view.updateLayout(310);
    const submit = async title => {
        root.querySelector(".ct-create-dialog-input").value = title;
        root.querySelector(".ct-create-confirm").click();
        await new Promise(setImmediate);
    };
    const menu = action => root.querySelector(`[data-menu-action="${action}"]`).click();
    root.querySelector(".ct-tree-toggle").click();
    root.querySelector(".ct-bookmark-add").click();
    await submit("索引");
    const top = store.bookmarkGroups[0];
    assert.equal(root.dataset.layout, "list");
    assert.equal(root.dataset.grouping, "day");
    assert.equal(root.querySelector(".ct-create-folder"), null);
    root.querySelector(".ct-up").click();
    assert.equal(root.dataset.layout, "list");
    assert.equal(root.dataset.grouping, "day");
    const treeMenu = id => root.querySelector(`[data-bookmark-group="${id}"]`).nextElementSibling.click();
    treeMenu(top.id);
    menu("bookmark-create");
    await submit("资料");
    const nested = store.bookmarkGroups[1];
    assert.equal(nested.parentId, top.id);
    root.querySelector(".ct-up").click();
    await new Promise(setImmediate);
    root.querySelector(`[data-doc-id="${nested.id}"] .ct-card-menu`).click();
    menu("bookmark-add-current");
    root.querySelector(`[data-doc-id="${nested.id}"] .ct-card-main`).click();
    await new Promise(setImmediate);
    const bookmarkCard = () => root.querySelector(`[data-doc-id="${original.id}"]`);
    assert.equal(bookmarkCard().querySelector(".ct-card-title").textContent, "原名");
    assert.equal(bookmarkCard().querySelector(".ct-card-excerpt").textContent, "摘要");

    original = doc(original.id, "/new/original.sy", "移动后改名");
    await store.refresh();
    await new Promise(setImmediate);
    assert.equal(bookmarkCard().querySelector(".ct-card-title").textContent, original.title);
    bookmarkCard().querySelector(".ct-card-menu").click();
    assert.equal(view.contextMenuDoc.path, original.path);
    menu("bookmark-remove");
    await new Promise(setImmediate);
    assert.equal(bookmarkCard(), null);
    root.querySelector(".ct-up").click();
    await new Promise(setImmediate);
    root.querySelector(`[data-doc-id="${nested.id}"] .ct-card-menu`).click();
    menu("bookmark-rename");
    await submit("资料索引");
    assert.equal(store.bookmarkGroup(nested.id).name, "资料索引");
    root.querySelector(`[data-doc-id="${nested.id}"] .ct-card-menu`).click();
    menu("bookmark-move");
    root.querySelector(".ct-create-dialog-choice").value = "";
    root.querySelector(".ct-create-confirm").click();
    await new Promise(setImmediate);
    assert.equal(store.bookmarkGroup(nested.id).parentId, null);
    root.querySelector(".ct-up").click();
    treeMenu(nested.id);
    menu("bookmark-delete");
    assert.ok(store.bookmarkGroup(nested.id));
    confirmation();
    assert.equal(store.bookmarkGroup(nested.id), undefined);
    assert.deepEqual(deleted, []);
});

test("a saved group mixes document and block cards without giving blocks document actions", async t => {
    const paths = {document: "/note.sy", block: "/other.sy"};
    const opened = [];
    const previews = [];
    const {root, store, view} = mount(t, {}, "dock", {
        bookmarkGroups: [{id: "mixed", name: "混合收藏", docs: ["document", "block", "missing"]}],
    }, {
        open: (...args) => opened.push(["document", ...args]),
        openBlock: (...args) => opened.push(["block", ...args]),
        delete: () => assert.fail("a block bookmark must not delete a document"),
        rename() {}, pin() {}, nativeMenu() {},
    });
    store.api.blockInfo = async id => id === "missing" ? null : {
        rootID: id === "block" ? "other" : id,
        rootTitle: id === "block" ? "所属文档" : "完整文档",
        box: "box", path: paths[id],
    };
    store.api.preview = async doc => {
        previews.push(doc.id);
        return {content: doc.bookmarkBlock ? "收藏的段落" : "正文摘要"};
    };
    await store.start();
    view.updateLayout(310);
    await view.selectBookmarkGroup("mixed");
    await new Promise(setImmediate);
    const card = id => root.querySelector(`[data-doc-id="${id}"]`);
    assert.deepEqual(previews, ["document", "block"]);
    assert.equal(card("block").querySelector("h3").textContent, "所属文档");
    assert.equal(card("block").querySelector("p").textContent, "收藏的段落");
    assert.equal(card("block").querySelector(".ct-card-date").textContent, "块书签");
    assert.equal(card("block").querySelector(".ct-card-children"), null);
    assert.equal(card("missing").querySelector(".ct-card-main").disabled, true);
    card("document").querySelector(".ct-card-main").click();
    card("block").querySelector(".ct-card-main").click();
    assert.deepEqual(opened, [["document", "document", true], ["block", "block", true]]);

    card("block").querySelector(".ct-card-menu").click();
    const menu = root.querySelector(".ct-context-menu");
    const dialog = root.querySelector(".ct-create-dialog");
    const color = key => menu.querySelector(`[data-color="${key}"]`);
    assert.equal(color("").getAttribute("aria-checked"), "true");
    color("blue").click();
    assert.equal(dialog.hidden, true);
    assert.equal(store.bookmarkColor("mixed", "block"), "blue");
    await new Promise(setImmediate);
    assert.equal(card("block").dataset.cardColor, "blue");
    card("block").querySelector(".ct-card-menu").click();
    assert.equal(color("blue").getAttribute("aria-checked"), "true");
    color("").click();
    assert.equal(store.bookmarkColor("mixed", "block"), "");
    await new Promise(setImmediate);
    card("block").querySelector(".ct-card-menu").click();
    const move = menu.querySelector('[data-menu-action="bookmark-move-item"]');
    assert.equal(menu.firstElementChild, move.previousElementSibling);
    assert.equal(menu.firstElementChild.getAttribute("aria-label"), "设置卡片颜色");
    assert.equal(move.getAttribute("aria-disabled"), "true");
    menu.querySelector('[data-menu-action="bookmark-remove"]').click();
    await new Promise(setImmediate);
    assert.equal(card("block"), null);
    assert.ok(card("document"));
    assert.deepEqual(store.bookmarkGroup("mixed").docs, ["document", "missing"]);
});


test("group menus search documents and insert a block directly from the clipboard", async t => {
    const a = "20260101000000-abcdefg";
    const b = "20260101000001-abcdefg";
    const group = {id: "group", name: "资料", parentId: null, docs: []};
    const errors = [];
    const {store, root} = mount(t, {"/": []}, "dock", {bookmarkGroups: [group]}, {error: error => errors.push(error.message)});
    store.api.searchDocuments = async query => {
        assert.equal(query, "同名");
        return [{id: a, title: "同名", path: "知识库 / 同名"}, {id: b, title: "同名", path: "知识库 / 子目录 / 同名"}];
    };
    store.api.blockInfo = async id => ({rootID: id});
    await store.start();
    const action = name => {
        root.querySelector(".ct-bookmark-tree .ct-tree-menu").click();
        root.querySelector('[data-menu-action="' + name + '"]').click();
    };
    action("bookmark-add-document");
    const input = root.querySelector(".ct-create-dialog-input");
    input.value = "同名";
    input.dispatchEvent(new window.Event("input", {bubbles: true}));
    const list = root.querySelector(".ct-bookmark-search-results");
    await new Promise(resolve => {
        const observer = new window.MutationObserver(() => {
            if (!list.querySelector("button")) return;
            observer.disconnect();
            resolve();
        });
        t.after(() => observer.disconnect());
        observer.observe(list, {childList: true});
    });
    assert.equal(list.querySelectorAll("small")[1].textContent, "知识库 / 子目录 / 同名");
    list.querySelectorAll("button")[1].click();
    await new Promise(setImmediate);
    assert.deepEqual(store.bookmarkGroup(group.id).docs, [b]);

    const dialog = root.querySelector(".ct-create-dialog");
    let readText = async () => "普通文本";
    Object.defineProperty(window.navigator, "clipboard", {value: {readText: () => readText()}});
    action("bookmark-add-clipboard");
    await new Promise(setImmediate);
    assert.equal(errors.at(-1), "请先复制思源的块 ID、块引用或块链接");
    assert.equal(dialog.hidden, true);
    readText = async () => { throw new Error("Not allowed"); };
    action("bookmark-add-clipboard");
    await new Promise(setImmediate);
    assert.match(errors.at(-1), /无法读取剪贴板/);
    assert.equal(dialog.hidden, true);
    readText = async () => "[收藏](siyuan://blocks/" + a + ")";
    action("bookmark-add-clipboard");
    await new Promise(setImmediate);
    assert.equal(dialog.hidden, true);
    assert.deepEqual(store.bookmarkGroup(group.id).docs, [b, a]);
});

test("desktop drops add bookmarks to the intended group and update the count next to its name", async t => {
    const a = "20260101000000-abcdefg";
    const b = "20260101000001-abcdefg";
    const rootDoc = doc(a, "/" + a + ".sy", "来源文档");
    const groups = [
        {id: "target", name: "收藏", parentId: null, docs: []},
        {id: "nested", name: "子组", parentId: "target", docs: []},
        {id: "other", name: "其他", parentId: null, docs: []},
    ];
    const {store, root, view} = mount(t, {"/": [rootDoc]}, "dock", {bookmarkGroups: groups, expandedBookmarkGroups: ["target"]});
    store.api.blockInfo = async () => ({box: "box", rootID: a, path: rootDoc.path, rootTitle: rootDoc.title});
    await store.start();
    const count = id => root.querySelector('[data-bookmark-group="' + id + '"] .ct-tree-count')?.textContent;
    const row = () => root.querySelector('.ct-tree-row[data-bookmark-drop-group="target"]');
    const card = id => root.querySelector('[data-doc-id="' + id + '"]');
    const send = (target, type, dataTransfer) => {
        const event = new window.Event(type, {bubbles: true, cancelable: true});
        Object.defineProperty(event, "dataTransfer", {value: dataTransfer});
        target.dispatchEvent(event);
        return event.defaultPrevented;
    };
    const docs = {types: ["application/siyuan-documents"], getData: () => JSON.stringify({ids: [a, a]})};
    const blocks = {types: [["application/siyuan-gutternodeparagraph", "", b, "workspace"].join("\u200b")]};
    assert.equal(count("target"), "1");
    assert.equal(count("nested"), undefined);
    assert.equal(send(card(a), "drop", blocks), false);

    assert.equal(send(row().firstElementChild, "dragover", docs), true);
    assert.equal(docs.dropEffect, "copy");
    assert.equal(row().hasAttribute("data-bookmark-drop"), true);
    assert.equal(send(row().firstElementChild, "drop", docs), true);
    assert.equal(row().hasAttribute("data-bookmark-drop"), false);
    assert.equal(count("target"), "2");

    await view.selectBookmarkGroup("target");
    assert.equal(send(card("nested").querySelector(".ct-card-title"), "dragover", blocks), true);
    assert.equal(blocks.dropEffect, "copy");
    assert.equal(card("nested").hasAttribute("data-bookmark-drop"), true);
    assert.equal(send(card("nested"), "drop", blocks), true);
    assert.equal(card("nested").hasAttribute("data-bookmark-drop"), false);
    assert.equal(count("nested"), "1");
    assert.deepEqual(store.bookmarkGroup("nested").docs, [b]);
    assert.deepEqual(store.bookmarkGroup("target").docs, [a]);

    await new Promise(setImmediate);
    assert.equal(send(card(a), "drop", blocks), true);
    assert.equal(count("target"), "3");
    assert.deepEqual(store.bookmarkGroup("target").docs, [a, b]);
    assert.deepEqual(store.bookmarkGroup("other").docs, []);
    await new Promise(setImmediate);
    assert.equal(card(b).querySelector(".ct-card-date").textContent, "块书签");

    await view.selectBookmarkGroup("other");
    const empty = root.querySelector(".ct-card-scroll");
    assert.equal(send(empty, "drop", {types: ["text/plain"]}), false);
    assert.equal(send(empty, "drop", blocks), true);
    assert.equal(count("other"), "1");
    store.setBookmark("other", b, false);
    assert.equal(count("other"), undefined);
});


test("weekly grouping crosses a year boundary and monthly grouping keeps each update date", async t => {
    const dated = (id, date) => ({...doc(id, `/${id}.sy`, id), mtime: date / 1000});
    const entries = [
        dated("sunday", new Date(2027, 0, 3, 9)),
        dated("monday", new Date(2027, 0, 4, 9)),
        dated("december", new Date(2026, 11, 31, 9)),
    ];
    const {store, root} = mount(t, {"/": entries}, "tab", {wideCardGrouping: "week"});
    const sections = () => [...root.querySelectorAll(".ct-card-group")];
    const cardsByGroup = () => sections().map(section => [...section.querySelectorAll(".ct-card")].map(card => card.dataset.docId));
    await store.start();
    assert.deepEqual(cardsByGroup(), [["monday"], ["sunday", "december"]]);
    assert.equal(sections()[1].querySelector(".ct-card-group-label").textContent, "2026年12月28日 – 2027年1月3日");
    const toggle = sections()[0].querySelector(".ct-card-group-toggle");
    toggle.click();
    const reopened = new CardTreeStore(store.api, store.settings());
    assert.equal(reopened.collapsedCardGroups.size, 1);
    chooseGrouping(root, "month");
    assert.deepEqual(cardsByGroup(), [["monday", "sunday"], ["december"]]);
    assert.equal(root.querySelector('[data-doc-id="sunday"] time').dateTime, new Date(2027, 0, 3, 9).toISOString());
    chooseGrouping(root, "week");
    assert.equal(sections()[0].querySelector("button").getAttribute("aria-expanded"), "false");
});

test("collapsed card groups free their page slots and navigation restores a targeted group", async t => {
    const entries = Array.from({length: 50}, (_, i) => doc(`note-${i}`, `/note-${i}.sy`, `笔记 ${i}`));
    const {store, root, view} = mount(t, {"/": entries}, "tab", {wideCardGrouping: "pinned"});
    let pins = entries.slice(0, 45);
    store.api.pinnedDocs = async () => pins;
    await store.start();
    const groups = () => [...root.querySelectorAll(".ct-card-group")];
    const counts = () => groups().map(group => group.querySelectorAll(".ct-card").length);
    assert.deepEqual(counts(), [40, 0]);
    groups()[0].querySelector(".ct-card-group-toggle").click();
    assert.deepEqual(counts(), [0, 5]);
    assert.equal(view.moreCards.hidden, true);
    assert.deepEqual(groups().map(group => group.querySelector(".ct-card-group-count").textContent), ["45", "5"]);
    view.focusCard(entries[43]);
    assert.equal(root.querySelector(".ct-card--target").dataset.docId, entries[43].id);
    assert.deepEqual(counts(), [45, 5]);
    pins = [entries.at(-1)];
    await store.loadPinnedDocs();
    assert.equal(groups()[0].querySelector(".ct-card").dataset.docId, entries.at(-1).id);
    assert.deepEqual(counts(), [1, 49]);
});

test("narrow date grouping can switch between single cards and masonry", async t => {
    const entries = [doc("first", "/first.sy", "第一篇"), doc("second", "/second.sy", "第二篇")];
    const {store, root} = mount(t, {"/": entries}, "mobile", {narrowCardGrouping: "month"});
    await store.start();
    const group = root.querySelector(".ct-card-group");
    const toggle = group.querySelector(".ct-card-group-toggle");
    assert.equal(root.dataset.layout, "list");
    toggle.click();
    root.querySelector(".ct-more-toggle").click();
    const masonry = root.querySelector('.ct-layout-select option[value="masonry"]');
    assert.equal(masonry.closest(".ct-card-options").hidden, false);
    if (root.querySelector(".ct-mobile-options-panel").hidden) root.querySelector(".ct-more-toggle").click();
    choose(root, "layout", "masonry");
    assert.equal(root.dataset.layout, "masonry");
    assert.equal(root.dataset.grouping, "month");
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    toggle.click();
    assert.equal(group.querySelectorAll(".ct-card").length, 2);
    assert.ok([...group.querySelectorAll(".ct-card")].every(card => card.style.getPropertyValue("--ct-card-span")));
});

test("color grouping keeps layout and sort, and reacts to document and bookmark color changes", async t => {
    const entries = [doc("a", "/a.sy", "B"), doc("b", "/b.sy", "A"), doc("c", "/c.sy", "C")];
    const {store, root, view} = mount(t, {"/": entries}, "mobile", {
        sort: "title", narrowCardLayout: "masonry", narrowCardGrouping: "color",
        documentColors: {a: "red", b: "red"}, bookmarkGroups: [{id: "group", name: "书签", docs: ["a", "b"]}],
    });
    store.api.blockInfo = async id => ({box: "box", rootID: id, path: `/${id}.sy`, rootTitle: entries.find(doc => doc.id === id).title});
    const groups = () => [...root.querySelectorAll(".ct-card-group")].map(group => [group.querySelector(".ct-card-group-label").textContent,
        [...group.querySelectorAll(".ct-card")].map(card => card.dataset.docId)]);
    await store.start();
    assert.equal(root.dataset.layout, "masonry");
    assert.deepEqual(groups(), [["红色", ["b", "a"]], ["未着色", ["c"]]]);
    store.setDocumentColor("b", "blue");
    assert.deepEqual(groups(), [["红色", ["a"]], ["蓝色", ["b"]], ["未着色", ["c"]]]);
    await view.selectBookmarkGroup("group");
    assert.deepEqual(groups(), [["未着色", ["b", "a"]]]);
    store.setBookmarkColor("group", "a", "green");
    assert.deepEqual(groups(), [["绿色", ["a"]], ["未着色", ["b"]]]);
});

test("document bookmarks reuse the child count button with cached and batched metadata", async t => {
    const cached = doc("cached", "/cached.sy", "缓存文档", 2);
    const child = doc("child", "/folder/note/child.sy", "子文档");
    const uncachedPath = "/folder/note.sy";
    const requests = [];
    const opened = [];
    const {store, root, view} = mount(t, {"/": [cached], [uncachedPath]: [child]}, "tab", {
        bookmarkGroups: [{id: "group", name: "书签", docs: ["cached", "note", "block"]}],
    }, {open: id => opened.push(id), openBlock: id => opened.push(id)});
    store.api.blockInfo = async id => id === cached.id ? {box: "box", rootID: id, path: cached.path, rootTitle: cached.title}
        : {box: "box", rootID: "note", path: uncachedPath, rootTitle: "嵌套文档"};
    store.api.docsInfo = async ids => {
        requests.push(ids);
        return new Map([["note", {subFileCount: 1, mtime: 2}]]);
    };
    await store.start();
    await view.selectBookmarkGroup("group");
    const card = id => root.querySelector(`[data-doc-id="${id}"]`);
    assert.deepEqual(requests, [["note"]]);
    assert.equal(card("cached").querySelector(".ct-card-children").getAttribute("aria-label"), "2 篇子笔记");
    assert.equal(card("block").querySelector(".ct-card-children"), null);
    card("block").querySelector(".ct-card-main").click();
    card("note").querySelector(".ct-card-main").click();
    assert.deepEqual(opened, ["block", "note"]);
    card("note").querySelector(".ct-card-children").click();
    await new Promise(setImmediate);
    assert.equal(view.bookmarkGroupId, null);
    assert.equal(store.selection.path, uncachedPath);
    assert.ok(card("child"));
});

test("return restores a paginated filter and keyboard focus only in the initiating view", async t => {
    const docs = Array.from({length: 45}, (_, i) => doc(`d${i}`, `/d${i}.sy`, `Project ${i}`, 1));
    const {view, root, store} = mount(t, {"/": docs, "/d42.sy": [doc("child", "/d42/child.sy", "Child")]}, "dock");
    view.updateLayout(420);
    const otherRoot = document.body.appendChild(document.createElement("div"));
    const other = new CardTreeView(otherRoot, store, {open() {}});
    try {
        await store.start();
        view.showSearch(true);
        view.search.value = "Project";
        view.updateFilter();
        view.loadMoreCards();
        view.scroller.scrollTop = 760;
        other.showSearch(true);
        other.search.value = "Project 4";
        other.updateFilter();
        other.scroller.scrollTop = 125;
        const child = () => root.querySelector('[data-doc-id="d42"] .ct-card-children');
        child().focus();
        child().click();
        await new Promise(setImmediate);
        assert.equal(store.selection.id, "d42");
        assert.equal(view.search.value, "");
        assert.equal(other.search.value, "");
        view.up.focus();
        view.up.click();
        await new Promise(setImmediate);
        assert.equal(view.search.value, "Project");
        assert.equal(view.search.parentElement.hidden, false);
        assert.equal(view.cardNodes.size, 45);
        assert.equal(view.scroller.scrollTop, 760);
        assert.equal(document.activeElement, child());
        assert.equal(other.search.value, "Project 4");
        assert.equal(other.scroller.scrollTop, 125);
        assert.equal(view.returnPositions.size, 0);
    } finally {
        other.destroy();
    }
});

test("the Dock tree folds auxiliary sections, respects the recent document count and switches menus", async t => {
    const parent = doc("p", "/p.sy", "Parent", 1);
    const {root, view, store} = mount(t, {"/": [parent]}, "dock");
    store.api.recentDocs = async () => Array.from({length: 8}, (_, i) => ({rootID: `d${i}`, title: `Note ${i}`}));
    store.api.pinnedDocs = async () => [parent];
    view.updateLayout(420);
    await store.start();
    assert.equal(view.up.hidden, true);
    assert.equal(store.treeSections.bookmarks, false);
    assert.equal(store.treeSections.pinned, false);
    root.querySelector(".ct-tree-toggle").click();
    view.moreToggle.click();
    assert.equal(root.querySelector(".ct-tree-options").hidden, false);
    assert.equal(root.querySelector(".ct-card-options").hidden, true);
    assert.equal(view.createDocument.hidden, true);
    root.querySelector(".ct-expand-sections").click();
    assert.ok(Object.values(store.treeSections).every(Boolean));
    const count = () => root.querySelectorAll(".ct-recent-row").length;
    assert.equal(count(), 8);
    assert.equal(view.recentList.children.length, 8);
    store.setRecentDocCount(5);
    await store.setRecentSort("updated");
    assert.equal(count(), 5);
    assert.equal(view.recentList.children.length, 5);
    assert.ok([...view.recentList.children].every(item => !item.hidden));
    store.setRecentDocCount(2);
    assert.equal(count(), 2);
    store.setRecentDocCount(7);
    assert.equal(count(), 7);
    const toggle = root.querySelector(".ct-recent .ct-tree-section-toggle");
    toggle.click();
    assert.equal(view.recentList.hidden, true);
    toggle.click();
    assert.equal(view.recentList.hidden, false);
    assert.equal(count(), 7);
    root.querySelector(".ct-tree-toggle").click();
    view.moreToggle.click();
    assert.equal(root.querySelector(".ct-tree-options").hidden, true);
    assert.equal(root.querySelector(".ct-card-options").hidden, false);
    assert.equal(view.createDocument.hidden, false);
});

test("card navigation preserves collapsed branches and sidebar scroll by default", async t => {
    const parent = doc("p", "/p.sy", "Parent", 1);
    const child = doc("c", "/p/c.sy", "Child", 1);
    const {store, view, root} = mount(t, {"/": [parent], [parent.path]: [child]});
    await store.start();
    const sidebar = root.querySelector(".ct-sidebar-scroll");
    sidebar.scrollTop = 80;
    await view.selectDoc(parent);
    assert.ok(view.tree.querySelector('[aria-selected="true"][data-tree-key="box:/p.sy"]'));
    await view.selectDoc(child);
    assert.equal(store.expanded.has("box:/p.sy"), false);
    assert.equal(view.tree.querySelector('[data-tree-key="box:/p/c.sy"]'), null);
    await store.toggle("box", "/");
    await store.up();
    assert.equal(store.expanded.size, 0);
    assert.equal(sidebar.scrollTop, 80);
});

test("tab and Dock document trees can focus a subtree and return to the original tree", async t => {
    for (const host of ["tab", "dock"]) {
        await t.test(host, async t => {
            const parent = doc("p", "/p.sy", "Parent", 1);
            const child = doc("c", "/p/c.sy", "Child", 1);
            const grandchild = doc("g", "/p/c/g.sy", "Grandchild");
            const sibling = doc("s", "/s.sy", "Sibling");
            const {store, view, root} = mount(t, {
                "/": [parent, sibling], [parent.path]: [child], [child.path]: [grandchild],
            }, host, {expanded: ["box:/"]});
            await store.start();

            if (host === "dock") {
                view.layoutObserver.callback([{contentRect: {width: 500}}]);
                view.setTreeVisible(true);
            }

            const sidebar = root.querySelector(".ct-sidebar-scroll");
            sidebar.scrollTop = 42;
            root.querySelector('[data-tree-key="box:/p.sy"]').dispatchEvent(
                new window.MouseEvent("contextmenu", {bubbles: true, cancelable: true}),
            );
            const focusAction = root.querySelector('[data-menu-action="focus-tree"]');
            assert.ok(focusAction, "document tree menu should expose focus");
            const menuOrder = [...root.querySelectorAll(".ct-context-menu [data-menu-action]")].map(item => item.dataset.menuAction);
            assert.ok(menuOrder.indexOf("focus-tree") > menuOrder.indexOf("create-child"));
            assert.equal(menuOrder.indexOf("focus-tree"), menuOrder.indexOf("create-child") + 1);
            const originalSelection = store.selection;
            const originalCardIds = store.cards.map(item => item.id);
            const originalCard = view.grid.querySelector(".ct-card");
            const animations = [];
            view.animateNavigation = pane => animations.push(pane);
            focusAction.click();
            await new Promise(setImmediate);

            assert.equal(animations.length, 0, "focus should not play the page transition");
            assert.equal(store.treeFocusRoot.id, "p");
            assert.equal(root.querySelector(".ct-tree-focus-bar").hidden, false);
            assert.equal(root.querySelector(".ct-tree-focus-label").textContent, "聚焦：Parent");
            assert.ok(root.querySelector('[data-tree-key="box:/p.sy"]'));
            assert.equal(root.querySelector('[data-tree-key="box:/s.sy"]'), null);
            if (host === "dock") {
                assert.strictEqual(store.selection, originalSelection);
                assert.deepEqual(store.cards.map(item => item.id), originalCardIds);
                assert.strictEqual(view.grid.querySelector(".ct-card"), originalCard);
                assert.equal(view.treeVisible, true, "Dock focus should leave the tree page open");
            } else {
                assert.equal(store.selection.id, "p");
                assert.deepEqual([...root.querySelectorAll(".ct-card")].map(card => card.dataset.docId), ["c"]);
            }
            assert.equal(sidebar.scrollTop, 0);

            await view.selectDoc(child);
            assert.equal(animations.length, 1, "ordinary navigation should still animate");
            sidebar.scrollTop = 19;
            assert.equal(store.treeFocusRoot.id, "p");
            assert.equal(sidebar.scrollTop, 19, "descendant navigation should keep the focused tree scroll");

            await view.selectDoc(sibling);
            assert.equal(store.treeFocusRoot, null);
            assert.equal(root.querySelector(".ct-tree-focus-bar").hidden, true);
            assert.ok(root.querySelector('[data-tree-key="box:/s.sy"]'));
            assert.equal(sidebar.scrollTop, 42);

            await store.focusDocumentTree(parent);
            root.querySelector(".ct-tree-focus-exit").click();
            assert.equal(store.treeFocusRoot, null);
            assert.equal(root.querySelector(".ct-tree-focus-bar").hidden, true);
            assert.equal(sidebar.scrollTop, 42);
        });
    }
});

test("nested focus replaces the notebook list once per action and leaves other sections mounted", async t => {
    const parent = doc("p", "/p.sy", "Parent", 1);
    const child = doc("c", "/p/c.sy", "Child", 1);
    const leaf = doc("l", "/p/c/l.sy", "Leaf");
    const {view, root, store} = mount(t, {"/": [parent], [parent.path]: [child], [child.path]: [leaf]}, "tab", {
        bookmarkGroups: [{id: "g", name: "Group", docs: []}],
        treeSections: {bookmarks: true, pinned: true}, pinnedLayout: "tree",
    });
    store.api.pinnedDocs = async () => [parent];
    await store.start();
    view.updateLayout(480);
    view.setTreeVisible(true);
    const sidebar = root.querySelector(".ct-sidebar-scroll");
    const pin = view.pinnedTree.querySelector("[data-branch-key]");
    const bookmark = view.bookmarkTree.firstElementChild;
    Object.defineProperty(sidebar, "clientHeight", {value: 300});
    Object.defineProperty(view.treeFocusBar, "offsetTop", {value: 100});
    Object.defineProperty(view.tree, "offsetTop", {value: 140});
    sidebar.scrollTop = 42;
    const mutations = [];
    const observer = new window.MutationObserver(records => mutations.push(...records));
    observer.observe(sidebar, {childList: true});
    observer.observe(view.tree, {childList: true});

    await store.focusDocumentTree(parent);
    assert.equal(view.treeVisible, true, "a narrow tab should stay on the tree");
    assert.equal(sidebar.scrollTop, 42, "keep the scroll position when the focused branch fits");
    assert.equal(pin.getAttribute("aria-expanded"), "true");
    assert.equal(pin.getAttribute("aria-selected"), "true");
    sidebar.scrollTop = 180;
    await store.focusDocumentTree(child);
    assert.equal(sidebar.scrollTop, 100, "bring an offscreen focus bar back into view");
    assert.equal(pin.getAttribute("aria-selected"), "false");
    assert.equal(view.pinnedTree.querySelector('[aria-selected="true"]').dataset.branchKey, "box:/p/c.sy");
    const card = view.grid.querySelector(".ct-card");
    assert.equal(card.dataset.docId, "l");
    store.exitTreeFocus();
    mutations.push(...observer.takeRecords());
    observer.disconnect();

    assert.equal(sidebar.scrollTop, 42);
    assert.equal(pin.getAttribute("aria-expanded"), "false");
    assert.equal(pin.nextElementSibling, null);
    assert.strictEqual(view.pinnedTree.querySelector("[data-branch-key]"), pin);
    assert.strictEqual(view.bookmarkTree.firstElementChild, bookmark);
    assert.strictEqual(view.grid.querySelector(".ct-card"), card);
    assert.equal(mutations.length, 3);
    for (const mutation of mutations) {
        assert.strictEqual(mutation.target, view.tree);
        assert.equal(mutation.addedNodes.length, 1);
        assert.equal(mutation.removedNodes.length, 1);
    }
});

test("focusing the current card path preserves its filter and cards", async t => {
    const parent = doc("p", "/p.sy", "Parent", 1);
    const child = doc("c", "/p/c.sy", "Child");
    const {view, store} = mount(t, {"/": [parent], [parent.path]: [child]});
    await store.start();
    await view.selectDoc(parent);
    view.search.value = "Child";
    view.updateFilter();
    const card = view.grid.querySelector(".ct-card");
    await store.focusDocumentTree(parent);
    assert.equal(view.query, "Child");
    assert.strictEqual(view.grid.querySelector(".ct-card"), card);
});

test("opt-in deep navigation reveals the selected ancestor chain and breadcrumbs restore the parent filter", async t => {
    const first = doc("p", "/p.sy", "Parent", 1);
    const second = doc("c", "/p/c.sy", "Child", 1);
    const target = doc("g", "/p/c/g.sy", "Grandchild", 1);
    const {view, store, root} = mount(t, {"/": [first], [first.path]: [second], [second.path]: [target]},
        "tab", {autoExpandTree: true});
    await store.start();
    view.showSearch(true);
    view.search.value = "Parent";
    view.updateFilter();
    await view.selectDoc(target);
    await new Promise(setImmediate);
    assert.equal(root.querySelector('.ct-notebook-tree [aria-selected="true"]').dataset.treeKey, "box:/p/c/g.sy");
    assert.equal(store.expanded.has("box:/p/c/g.sy"), false);
    root.querySelector(".ct-notebook-crumb").click();
    await new Promise(setImmediate);
    assert.equal(view.search.value, "Parent");
    assert.equal(view.search.parentElement.hidden, false);
    await view.selectDoc(first);
    await store.select(store.notebookSelection(store.notebooks[0]));
    assert.equal(view.search.value, "");
});

test("empty-state actions clear a filter and respect read-only notebooks", async t => {
    const {store, view, root} = mount(t, {"/": []});
    await store.start();
    view.showSearch(true);
    view.search.value = "none";
    view.updateFilter();
    root.querySelector(".ct-empty-action").click();
    assert.equal(view.query, "");
    assert.equal(document.activeElement, view.search);
    assert.equal(root.querySelector(".ct-empty-action").textContent, "新建文档");
    window.siyuan = {config: {readonly: true}};
    view.render();
    assert.equal(root.querySelector(".ct-empty-action"), null);
    assert.equal(view.createDocument.hidden, true);
});

test("bookmark pages keep their own toolbar preferences and restore documents on exit", async t => {
    const entries = [doc("a", "/a.sy", "Zulu"), {...doc("b", "/b.sy", "Alpha"), mtime: 2}];
    const {store, view, root} = mount(t, {"/": entries}, "tab", {
        bookmarkGroups: [{id: "g", name: "Reading", docs: ["a", "b"]}, {id: "other", name: "Other", docs: []}],
    });
    store.loadBookmarkItems = async group => group.docs.map(id => ({...entries.find(item => item.id === id), bookmarkReference: group.id}));
    store.preparePreviews = async () => {};
    const ids = () => [...root.querySelectorAll(".ct-card")].map(node => node.dataset.docId);
    await store.start();
    store.setSort("updated");
    await view.selectBookmarkGroup("g");
    assert.equal(view.sortSelect.value, "tree");
    assert.equal(view.sortSelect.querySelector('[value="tree"]').textContent, "自定义顺序");
    assert.deepEqual(ids(), ["a", "b"]);
    assert.equal(root.querySelector(".ct-card").draggable, true);

    view.moreToggle.click();
    choose(root, "sort", "title");
    assert.deepEqual(ids(), ["b", "a"]);
    assert.equal(root.querySelector(".ct-card").draggable, false);
    choose(root, "layout", "list");
    choose(root, "density", "compact");
    choose(root, "grouping", "month");
    assert.equal(root.dataset.layout, "list");
    assert.equal(root.dataset.cardDensity, "compact");
    assert.equal(root.dataset.grouping, "month");
    assert.equal(root.style.getPropertyValue("--ct-card-height"), "180px");
    assert.equal(root.querySelector(".ct-card").draggable, true);
    assert.equal(view.sortSelect.parentElement.hidden, true);
    choose(root, "grouping", "none");
    assert.equal(view.sortSelect.parentElement.hidden, false);
    assert.equal(view.sortSelect.value, "title");
    assert.deepEqual(ids(), ["b", "a"]);
    assert.equal(root.querySelector(".ct-card").draggable, false);
    choose(root, "grouping", "month");
    view.moreToggle.click();
    view.densityToggle.click();
    assert.equal(root.dataset.cardDensity, "standard");
    view.densityToggle.click();
    assert.equal(root.dataset.cardDensity, "compact");
    assert.equal(store.sort, "updated");
    assert.equal(store.cardDensity, "standard");
    assert.equal(store.wideCardLayout, "grid");
    assert.equal(store.wideCardGrouping, "none");

    await view.selectBookmarkGroup("other");
    assert.equal(root.dataset.layout, "list");
    assert.equal(root.dataset.cardDensity, "compact");
    assert.equal(root.dataset.grouping, "month");
    assert.equal(view.sortSelect.value, "title");
    view.leaveBookmarkGroup();
    assert.equal(root.dataset.layout, undefined);
    assert.equal(root.dataset.cardDensity, "standard");
    assert.equal(root.dataset.grouping, "none");
    assert.equal(root.style.getPropertyValue("--ct-card-height"), "300px");
    assert.equal(view.densitySelect.value, "standard");
    assert.equal(view.densityToggle.getAttribute("aria-pressed"), "false");
    assert.equal(view.sortSelect.value, "updated");
    assert.equal(view.sortSelect.querySelector('[value="tree"]').textContent, "文档树顺序");
    assert.deepEqual(ids(), ["b", "a"]);
    await view.selectBookmarkGroup("g");
    assert.equal(root.dataset.layout, "list");
    assert.equal(root.dataset.cardDensity, "compact");
    assert.equal(root.dataset.grouping, "month");
    assert.equal(view.sortSelect.value, "title");
    assert.equal(view.densitySelect.value, "compact");
    assert.equal(view.densityToggle.getAttribute("aria-pressed"), "true");
});

test("bookmark group cards are visually distinct from saved bookmark cards", async t => {
    const entry = doc("note", "/note.sy", "Saved note");
    const {store, view, root} = mount(t, {"/": [entry]}, "mobile", {
        bookmarkGroups: [
            {id: "parent", name: "阅读", parentId: null, docs: [entry.id]},
            {id: "child", name: "待读", parentId: "parent", docs: []},
            {id: "note-group", name: "资料", parentId: "parent", docs: [entry.id]},
        ],
    });
    store.loadBookmarkItems = async group => group.docs.map(id => ({
        ...entry, id, bookmarkReference: group.id,
    }));
    store.preparePreviews = async () => {};
    await store.start();
    await view.selectBookmarkGroup("parent");

    const groupCard = root.querySelector('[data-doc-id="child"]');
    const noteCard = root.querySelector('[data-doc-id="note"]');
    assert.ok(groupCard.classList.contains("ct-card--bookmark-group"));
    assert.ok(noteCard.classList.contains("ct-card"));
    assert.equal(noteCard.classList.contains("ct-card--bookmark-group"), false);
    assert.equal(groupCard.querySelector(".ct-card-bookmark-group-kind")?.textContent, "书签组");
    assert.equal(noteCard.querySelector(".ct-card-bookmark-group-kind"), null);
});

test("clicking a card footer opens the card while footer controls keep their own actions", async t => {
    const first = doc("a", "/a.sy", "First");
    const second = doc("b", "/b.sy", "Second");
    const opened = [];
    const {store, view, root} = mount(t, {}, "tab", {
        bookmarkCardPreferences: {sort: "tree"},
        bookmarkGroups: [{id: "g", name: "Favorites", docs: [first.id, second.id]}],
    }, {open: id => opened.push(id)});
    store.loadBookmarkItems = async group => group.docs.map(id => ({...([first, second].find(item => item.id === id)), bookmarkReference: group.id}));
    store.preparePreviews = async () => {};
    await view.selectBookmarkGroup("g");
    const card = root.querySelector('[data-doc-id="a"]');
    const footer = card.querySelector(".ct-card-footer");
    const menu = card.querySelector(".ct-card-menu");
    footer.querySelector(".ct-card-date").click();
    assert.deepEqual(opened, ["a"]);

    const transfer = {effectAllowed: "", setData() {}};
    const event = new window.Event("dragstart", {bubbles: true, cancelable: true});
    Object.defineProperty(event, "dataTransfer", {value: transfer});
    menu.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
    assert.equal(view.reorderDrag || null, null);
});

test("bookmark layouts and grouping remember each width while density and sorting remain shared within bookmarks", async t => {
    const entries = [doc("a", "/a.sy", "Alpha"), doc("b", "/b.sy", "Beta")];
    const {store, view, root} = mount(t, {"/": entries}, "dock", {
        bookmarkGroups: [{id: "g", name: "Reading", docs: ["a", "b"]}],
    });
    store.loadBookmarkItems = async () => entries;
    store.preparePreviews = async () => {};
    await store.start();
    await view.selectBookmarkGroup("g");
    view.updateLayout(310);
    view.setMoreOpen(true);
    choose(root, "layout", "masonry");
    choose(root, "density", "compact");
    choose(root, "sort", "updated");
    choose(root, "grouping", "month");
    assert.equal(root.dataset.layout, "masonry");
    assert.equal(root.dataset.grouping, "month");
    assert.equal(store.narrowCardLayout, "list");
    assert.equal(store.narrowCardGrouping, "none");
    assert.equal(store.cardDensity, "standard");
    assert.equal(store.sort, "tree");

    view.updateLayout(600);
    assert.equal(root.dataset.layout, undefined);
    assert.equal(root.dataset.grouping, "none");
    assert.equal(root.dataset.cardDensity, "compact");
    assert.equal(view.sortSelect.value, "updated");
    view.setMoreOpen(true);
    choose(root, "layout", "list");
    choose(root, "grouping", "color");
    view.updateLayout(310);
    assert.equal(root.dataset.layout, "masonry");
    assert.equal(root.dataset.grouping, "month");
    assert.equal(root.dataset.cardDensity, "compact");
    assert.equal(view.sortSelect.value, "updated");
    view.leaveBookmarkGroup();
    assert.equal(root.dataset.layout, "list");
    assert.equal(root.dataset.grouping, "none");
    assert.equal(root.dataset.cardDensity, "standard");
    assert.equal(view.sortSelect.value, "tree");
    await view.selectBookmarkGroup("g");
    assert.equal(root.dataset.layout, "masonry");
    assert.equal(root.dataset.grouping, "month");
    view.updateLayout(600);
    assert.equal(root.dataset.layout, "list");
    assert.equal(root.dataset.grouping, "color");
    assert.equal(view.sortSelect.value, "updated");
});

test("bookmark preference changes synchronize bookmark views and leave document views untouched", async t => {
    const entries = [doc("a", "/a.sy", "Alpha"), doc("b", "/b.sy", "Beta")];
    const {store, view, root} = mount(t, {"/": entries}, "tab", {
        bookmarkGroups: [{id: "g", name: "Reading", docs: ["a", "b"]}, {id: "other", name: "Other", docs: ["b", "a"]}],
    });
    store.loadBookmarkItems = async group => group.docs.map(id => entries.find(item => item.id === id));
    store.preparePreviews = async () => {};
    const dockRoot = document.body.appendChild(document.createElement("div"));
    const dock = new CardTreeView(dockRoot, store, {open() {}}, "dock");
    const otherRoot = document.body.appendChild(document.createElement("div"));
    const other = new CardTreeView(otherRoot, store, {open() {}});
    try {
        await store.start();
        await dock.selectBookmarkGroup("g");
        await other.selectBookmarkGroup("other");
        view.showSearch(true);
        view.search.value = "Alpha";
        view.updateFilter();
        view.scroller.scrollTop = 120;
        const documentCard = root.querySelector(".ct-card");
        documentCard.querySelector(".ct-card-main").focus();
        dock.setMoreOpen(true);
        choose(dockRoot, "sort", "title");
        choose(dockRoot, "density", "compact");
        choose(dockRoot, "layout", "list");
        choose(dockRoot, "grouping", "month");
        assert.equal(root.querySelector(".ct-card"), documentCard);
        assert.equal(document.activeElement, documentCard.querySelector(".ct-card-main"));
        assert.equal(view.scroller.scrollTop, 120);
        assert.equal(view.search.value, "Alpha");
        assert.equal(root.dataset.layout, undefined);
        assert.equal(root.dataset.grouping, "none");
        assert.equal(root.dataset.cardDensity, "standard");
        assert.equal(view.sortSelect.value, "tree");
        for (const bookmarkRoot of [dockRoot, otherRoot]) {
            assert.equal(bookmarkRoot.dataset.layout, "list");
            assert.equal(bookmarkRoot.dataset.grouping, "month");
            assert.equal(bookmarkRoot.dataset.cardDensity, "compact");
            assert.equal(bookmarkRoot.querySelector(".ct-sort-select").value, "title");
        }

        const bookmarkCards = [dockRoot.querySelector(".ct-card"), otherRoot.querySelector(".ct-card")];
        dock.scroller.scrollTop = 75;
        other.scroller.scrollTop = 85;
        view.setMoreOpen(true);
        choose(root, "sort", "updated");
        choose(root, "density", "compact");
        choose(root, "layout", "list");
        choose(root, "grouping", "color");
        assert.equal(dockRoot.querySelector(".ct-card"), bookmarkCards[0]);
        assert.equal(otherRoot.querySelector(".ct-card"), bookmarkCards[1]);
        assert.equal(dock.scroller.scrollTop, 75);
        assert.equal(other.scroller.scrollTop, 85);
        assert.equal(dockRoot.dataset.grouping, "month");
        assert.equal(dock.sortSelect.value, "title");
        assert.equal(other.sortSelect.value, "title");
    } finally {
        dock.destroy();
        other.destroy();
    }
});

test("cards collect across sort modes, with one icon before the calendar and no shelf embedded in the tree", async t => {
    const entries = [doc("a", "/a.sy", "Alpha"), doc("b", "/b.sy", "Beta")];
    const added = [], opened = [];
    const {store, root, view} = mount(t, {"/": entries}, "tab", {
        sort: "title", bookmarkGroups: [{id: "g", name: "Group", parentId: null, docs: []}], treeSections: {bookmarks: true},
    }, {open: id => opened.push(id), addShelfItems: items => added.push(items)});
    await store.start();
    const tray = root.querySelector(".ct-shelf-toggle");
    assert.equal(root.querySelector(".ct-shelf"), null);
    for (const width of [1200, 360, 1200]) {
        view.updateLayout(width);
        assert.equal(root.querySelectorAll(".ct-shelf-toggle").length, 1);
        assert.equal(tray.nextElementSibling, view.calendarToggle);
        assert.equal(tray.textContent, "");
    }
    const [first, second] = root.querySelectorAll(".ct-card-main");
    assert.ok(first.draggable);
    for (const card of [first, second]) card.dispatchEvent(new window.MouseEvent("click", {ctrlKey: true, bubbles: true}));
    assert.equal(root.querySelectorAll("[data-collect-selected]").length, 2);
    const values = new Map();
    const transfer = {get types() { return [...values.keys()]; }, setData(k, v) { values.set(k, v); }, getData(k) { return values.get(k); }};
    const send = (node, type) => {
        const event = new window.Event(type, {bubbles: true, cancelable: true});
        Object.defineProperty(event, "dataTransfer", {value: transfer});
        node.dispatchEvent(event);
    };
    send(first, "dragstart");
    send(tray, "drop");
    assert.deepEqual(added, [[{id: "a", kind: "doc"}, {id: "b", kind: "doc"}]]);
    send(root.querySelector("[data-bookmark-drop-group]"), "drop");
    assert.deepEqual(store.bookmarkGroup("g").docs, ["a", "b"]);
    assert.deepEqual(opened, []);
    document.dispatchEvent(new window.KeyboardEvent("keydown", {key: "Escape"}));
    assert.equal(root.querySelectorAll("[data-collect-selected]").length, 0);
    store.addShelfItems(added[0]);
    assert.equal(tray.textContent, "2");
    store.removeShelfItems(["a", "b"]);
    assert.equal(tray.querySelector(".ct-shelf-badge").hidden, true);
});

test("cancelling a long press clears the temporary targets and never adds a card", async t => {
    const added = [];
    const {store, view, root} = mount(t, {"/": [doc("a", "/a.sy", "Alpha")]}, "mobile", {sort: "title"},
        {open() {}, addShelfItems: items => added.push(items)});
    await store.start();
    view.updateLayout(380);
    const source = root.querySelector(".ct-card-main");
    document.elementFromPoint = () => document.querySelector(".ct-shelf-targets [data-shelf-dropzone]");
    touchPointer(source, "pointerdown", 40, 70, 7);
    view.activateTouchReorder(view.touchReorder);
    assert.ok(document.querySelector(".ct-shelf-targets [data-shelf-drop]"));
    touchPointer(window, "pointercancel", 80, 30, 7);
    assert.equal(document.querySelector(".ct-shelf-drag-ghost, .ct-shelf-targets, [data-shelf-drop]"), null);
    assert.ok(source.draggable);
    assert.equal(view.touchReorder, null);
    assert.deepEqual(added, []);
});

test("touch dragging waits for a long press and leaves swipes to scrolling", async t => {
    const first = doc("a", "/a.sy", "First");
    const second = doc("b", "/b.sy", "Second");
    const {store, view, root} = mount(t, {"/": [first, second]}, "tab", {
        treeSections: {pinned: true},
        pinnedLayout: "tiles",
    });
    const pinnedDocs = [first, second];
    const calls = [];
    store.api.pinnedDocs = async () => pinnedDocs;
    store.api.updatePinnedDoc = async (...args) => { calls.push(args); };
    await store.start();
    const source = root.querySelector('[data-pinned-root="a"]');
    const target = root.querySelector('[data-pinned-root="b"]');
    assert.ok(source && target);
    target.getBoundingClientRect = () => ({left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100});
    document.elementFromPoint = () => target;

    touchPointer(source, "pointerdown", 10, 10, 7);
    const swipeMove = new window.Event("pointermove", {bubbles: true, cancelable: true});
    Object.defineProperties(swipeMove, {pointerId: {value: 7}, clientX: {value: 10}, clientY: {value: 30}});
    window.dispatchEvent(swipeMove);
    assert.equal(swipeMove.defaultPrevented, false);
    const nativeDrag = new window.Event("dragstart", {bubbles: true, cancelable: true});
    source.dispatchEvent(nativeDrag);
    assert.equal(nativeDrag.defaultPrevented, true);
    await new Promise(resolve => setTimeout(resolve, 480));
    assert.equal(view.reorderDrag || null, null);
    assert.equal(source.hasAttribute("data-reorder-dragging"), false);
    touchPointer(window, "pointerup", 10, 30, 7);
    await new Promise(setImmediate);
    assert.equal(calls.length, 0);

    touchPointer(source, "pointerdown", 10, 10, 8);
    await new Promise(resolve => setTimeout(resolve, 480));
    assert.equal(view.touchReorder?.active, true);
    assert.equal(source.hasAttribute("data-reorder-dragging"), true);
    const dragMove = new window.Event("pointermove", {bubbles: true, cancelable: true});
    Object.defineProperties(dragMove, {pointerId: {value: 8}, clientX: {value: 80}, clientY: {value: 80}});
    window.dispatchEvent(dragMove);
    assert.equal(dragMove.defaultPrevented, true);
    assert.equal(target.dataset.reorderPosition, "after");
    touchPointer(window, "pointerup", 80, 80, 8);
    await new Promise(setImmediate);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], "a");
    assert.equal(calls[0][1], true);
    assert.deepEqual(calls[0][3], {targetID: "b", after: true});
    assert.equal(view.touchReorder, null);
    const suppressedClick = new window.MouseEvent("click", {bubbles: true, cancelable: true});
    root.querySelector('[data-pinned-root="a"]').dispatchEvent(suppressedClick);
    assert.equal(suppressedClick.defaultPrevented, true);
});

test("touch long press reorders bookmark groups, tree rows and both card kinds", async t => {
    const first = doc("a", "/a.sy", "First");
    const second = doc("b", "/b.sy", "Second");
    const {store, view, root} = mount(t, {"/": [first, second]}, "tab", {
        sort: "tree",
        wideCardGrouping: "none",
        bookmarkGroups: [
            {id: "g1", parentId: null, name: "Group 1", docs: ["a", "b"]},
            {id: "g2", parentId: null, name: "Group 2", docs: []},
        ],
        bookmarkCardPreferences: {sort: "tree", wideCardGrouping: "none", wideCardLayout: "grid"},
        treeSections: {pinned: true, bookmarks: true, notebooks: true},
    });
    const moves = [];
    store.api.childrenWithMetadata = async (notebook, path) => ({
        docs: path === "/" ? [first, second] : [],
        effectiveSortMode: path === "/" ? 6 : 0,
    });
    store.api.reorderDocuments = async (...args) => { moves.push(args.slice(0, 3)); return {changed: true}; };
    store.loadBookmarkItems = async group => group.docs.map(id => [first, second].find(item => item.id === id));
    store.preparePreviews = async () => {};
    const touchReorder = async (source, target, pointerId) => {
        target.getBoundingClientRect = () => ({left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100});
        document.elementFromPoint = () => target;
        touchPointer(source, "pointerdown", 10, 10, pointerId);
        view.activateTouchReorder(view.touchReorder);
        const move = touchPointer(window, "pointermove", 80, 80, pointerId);
        assert.equal(move.defaultPrevented, true);
        touchPointer(window, "pointerup", 80, 80, pointerId);
        await new Promise(setImmediate);
    };

    await store.start();

    await touchReorder(
        root.querySelector('[data-bookmark-group-row="g1"]'),
        root.querySelector('[data-bookmark-group-row="g2"]'),
        11,
    );
    assert.deepEqual(store.bookmarkGroups.map(group => group.id), ["g2", "g1"]);

    await touchReorder(
        root.querySelector('[data-tree-key="box:/a.sy"]'),
        root.querySelector('[data-tree-key="box:/b.sy"]'),
        12,
    );
    assert.deepEqual(moves[0], ["a", "b", true]);

    await touchReorder(
        root.querySelector('.ct-card[data-document-reorder-id="a"]'),
        root.querySelector('.ct-card[data-document-reorder-id="b"]'),
        13,
    );
    assert.deepEqual(moves[1], ["a", "b", true]);

    await view.selectBookmarkGroup("g1");
    await touchReorder(
        root.querySelector('.ct-card[data-bookmark-reorder-id="a"]'),
        root.querySelector('.ct-card[data-bookmark-reorder-id="b"]'),
        14,
    );
    assert.deepEqual(store.bookmarkGroup("g1").docs, ["b", "a"]);
});

test("bookmark cards reorder within their group in grid and list layouts", async t => {
    const first = doc("a", "/a.sy", "First");
    const second = doc("b", "/b.sy", "Second");
    const {store, view, root} = mount(t, {}, "tab", {
        sort: "title", bookmarkCardPreferences: {sort: "tree"},
        bookmarkGroups: [{id: "g", name: "Favorites", docs: [first.id, second.id]}],
    });
    store.loadBookmarkItems = async group => group.docs.map(id => [first, second].find(item => item.id === id));
    store.preparePreviews = async () => {};
    await view.selectBookmarkGroup("g");
    const transfer = {effectAllowed: "", setData() {}};
    const dispatch = (node, type, x, y) => {
        const event = new window.Event(type, {bubbles: true, cancelable: true});
        Object.defineProperties(event, {
            dataTransfer: {value: transfer}, clientX: {value: x}, clientY: {value: y},
        });
        node.dispatchEvent(event);
        return event;
    };
    const firstCard = () => root.querySelector('[data-bookmark-reorder-id="a"]');
    const secondCard = () => root.querySelector('[data-bookmark-reorder-id="b"]');
    assert.equal(firstCard().draggable, true);
    secondCard().getBoundingClientRect = () => ({left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100});

    dispatch(firstCard(), "dragstart", 0, 0);
    assert.equal(dispatch(secondCard(), "dragover", 80, 10).defaultPrevented, true);
    dispatch(secondCard(), "drop", 80, 10);
    await new Promise(setImmediate);
    assert.deepEqual(store.bookmarkGroup("g").docs, ["b", "a"]);

    store.setCardLayout("list", false, true);
    assert.equal(root.dataset.layout, "list");
    assert.equal(store.wideCardLayout, "grid");
    const source = firstCard();
    const target = secondCard();
    assert.equal(source.draggable, true);
    target.getBoundingClientRect = () => ({left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100});
    dispatch(source, "dragstart", 0, 0);
    assert.equal(dispatch(target, "dragover", 80, 10).defaultPrevented, true);
    dispatch(target, "drop", 80, 10);
    await new Promise(setImmediate);
    assert.deepEqual(store.bookmarkGroup("g").docs, ["a", "b"]);

});

test("bookmark cards reorder within one month in two-column masonry", async t => {
    const first = {...doc("a", "/a.sy", "First"), mtime: new Date(2026, 10, 15).getTime() / 1000};
    const second = {...doc("b", "/b.sy", "Second"), mtime: new Date(2026, 10, 20).getTime() / 1000};
    const third = {...doc("c", "/c.sy", "Third"), mtime: new Date(2026, 9, 20).getTime() / 1000};
    const {store, view, root} = mount(t, {}, "mobile", {
        sort: "updated", narrowCardLayout: "masonry", narrowCardGrouping: "month",
        bookmarkGroups: [{id: "g", name: "Favorites", docs: [first.id, second.id, third.id]}],
    });
    store.loadBookmarkItems = async group => group.docs.map(id => [first, second, third].find(item => item.id === id));
    store.preparePreviews = async () => {};
    await view.selectBookmarkGroup("g");
    assert.equal(root.dataset.layout, "masonry");
    const card = id => root.querySelector(`[data-bookmark-reorder-id="${id}"]`);
    const [firstCard, secondCard, thirdCard] = [card("a"), card("b"), card("c")];
    assert.ok(firstCard && secondCard && thirdCard);
    assert.equal(firstCard.dataset.bookmarkReorderScope, secondCard.dataset.bookmarkReorderScope);
    assert.notEqual(firstCard.dataset.bookmarkReorderScope, thirdCard.dataset.bookmarkReorderScope);
    const transfer = {effectAllowed: "", dropEffect: "", setData() {}};
    const dispatch = (node, type, x) => {
        const event = new window.Event(type, {bubbles: true, cancelable: true});
        Object.defineProperties(event, {dataTransfer: {value: transfer}, clientX: {value: x}, clientY: {value: 10}});
        node.dispatchEvent(event);
        return event;
    };
    secondCard.getBoundingClientRect = () => ({left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100});
    dispatch(firstCard, "dragstart", 0);
    assert.equal(dispatch(secondCard, "dragover", 80).defaultPrevented, true);
    dispatch(secondCard, "drop", 80);
    await new Promise(setImmediate);
    assert.deepEqual(store.bookmarkGroup("g").docs, ["b", "a", "c"]);

    dispatch(secondCard, "dragstart", 0);
    assert.equal(dispatch(thirdCard, "dragover", 80).defaultPrevented, false);
    assert.equal(dispatch(thirdCard, "drop", 80).defaultPrevented, false);
    view.clearReorderDrag();
});

test("custom-sorted document tree rows reorder only among siblings", async t => {
    const first = doc("a", "/a.sy", "First");
    const second = doc("b", "/b.sy", "Second");
    const {store, view, root} = mount(t, {});
    window.siyuan = {config: {}};
    store.notebooks = [{id: "box", name: "Notebook"}];
    store.api.childrenWithMetadata = async (notebook, path) => ({
        docs: path === "/" ? [first, second] : [], effectiveSortMode: path === "/" ? 6 : 0,
    });
    const moves = [];
    store.api.reorderDocuments = async (...args) => { moves.push(args.slice(0, 3)); return {changed: true}; };
    await store.select(store.notebookSelection(store.notebooks[0]));
    await store.toggle("box", "/");
    const row = id => root.querySelector(`[data-tree-key="box:/${id}.sy"]`);
    const source = row("a");
    const target = row("b");
    assert.equal(source.dataset.documentReorderId, "a");
    assert.equal(target.dataset.documentReorderId, "b");
    const transfer = {effectAllowed: "", setData() {}};
    const dispatch = (node, type, y) => {
        const event = new window.Event(type, {bubbles: true, cancelable: true});
        Object.defineProperties(event, {dataTransfer: {value: transfer}, clientX: {value: 0}, clientY: {value: y}});
        node.dispatchEvent(event);
        return event;
    };
    target.getBoundingClientRect = () => ({top: 0, bottom: 100, height: 100});
    dispatch(source, "dragstart", 0);
    assert.equal(dispatch(target, "dragover", 80).defaultPrevented, true);
    dispatch(target, "drop", 80);
    await new Promise(setImmediate);
    assert.deepEqual(moves, [["a", "b", true]]);
    assert.equal(source.hasAttribute("data-reorder-dragging"), false);
    assert.equal(view.reorderDrag, null);
});

test("ungrouped cards reorder with native custom tree sorting and show an insertion position", async t => {
    const first = doc("a", "/a.sy", "First");
    const second = doc("b", "/b.sy", "Second");
    const {store, root} = mount(t, {});
    window.siyuan = {config: {}};
    store.notebooks = [{id: "box", name: "Notebook"}];
    store.api.childrenWithMetadata = async (notebook, path) => ({
        docs: path === "/" ? [first, second] : [], effectiveSortMode: path === "/" ? 6 : 0,
    });
    const moves = [];
    store.api.reorderDocuments = async (...args) => { moves.push(args.slice(0, 3)); return {changed: true}; };
    await store.select(store.notebookSelection(store.notebooks[0]));
    const card = id => root.querySelector(`[data-document-reorder-id="${id}"]`);
    const source = card("a");
    const target = card("b");
    assert.ok(source && target);
    assert.equal(source.draggable, true);
    target.getBoundingClientRect = () => ({left: 0, right: 100, top: 0, bottom: 100, width: 100, height: 100});
    const transfer = {effectAllowed: "", dropEffect: "", setData() {}};
    const dispatch = (node, type, x) => {
        const event = new window.Event(type, {bubbles: true, cancelable: true});
        Object.defineProperties(event, {dataTransfer: {value: transfer}, clientX: {value: x}, clientY: {value: 10}});
        node.dispatchEvent(event);
        return event;
    };
    dispatch(source, "dragstart", 0);
    assert.equal(dispatch(target, "dragover", 80).defaultPrevented, true);
    assert.equal(target.dataset.reorderPosition, "after");
    dispatch(target, "drop", 80);
    await new Promise(setImmediate);
    assert.deepEqual(moves, [["a", "b", true]]);
});
