import test from "node:test";
import assert from "node:assert/strict";
import {CardTreeStore} from "../src/store.js";
import {parentPath} from "../src/content.js";

function fakeAPI() {
    const calls = [];
    const api = {
        calls,
        async notebooks() { calls.push(["notebooks"]); return [{id: "box", name: "知识库", subFileCount: 2}]; },
        async children(notebook, path) {
            calls.push(["children", notebook, path]);
            if (path === "/") return [
                {id: "a", notebookId: notebook, path: "/a.sy", title: "项目", name: "项目", mtime: 2, subFileCount: 1},
                {id: "b", notebookId: notebook, path: "/b.sy", title: "读书", name: "读书", mtime: 1, subFileCount: 0},
            ];
            return [{id: "a1", notebookId: notebook, path: "/a/a1.sy", title: "计划", name: "计划", mtime: 3, subFileCount: 0}];
        },
        async preview(doc) { calls.push(["preview", doc.id]); return {content: `<p>${doc.title} 摘要</p>`}; },
    };
    return api;
}

function tabFollowAPI() {
    const documents = [
        ["box", "a", "/a.sy"],
        ["box", "a1", "/a/a1.sy"],
        ["box", "leaf", "/a/a1/leaf.sy"],
        ["box", "a2", "/a/a2.sy"],
        ["box", "second", "/a/a2/second.sy"],
        ["box", "b", "/b.sy"],
        ["box", "b1", "/b/b1.sy"],
        ["other", "c", "/c.sy"],
        ["other", "c1", "/c/c1.sy"],
    ].map(([notebookId, id, path]) => ({notebookId, id, path, title: id}));
    return {
        async notebooks() { return [{id: "box", name: "Notebook"}, {id: "other", name: "Other"}]; },
        async children(notebookId, path) {
            return documents.filter(doc => doc.notebookId === notebookId && parentPath(doc.path) === path);
        },
        async blockInfo(id) {
            const doc = documents.find(doc => doc.id === id);
            return doc ? {box: doc.notebookId, path: doc.path} : null;
        },
        async preview() { return {content: ""}; },
    };
}

test("document icon overrides stay in memory and reset with a full refresh or disposal", async () => {
    const store = new CardTreeStore(fakeAPI());
    await store.start();
    const changes = [];
    store.subscribe(change => changes.push(change));
    const previews = store.previews;
    const branch = store.branches.get("box:/");
    const icons = new Map([["a", "1f34e"]]);
    store.updateDocumentIcons(icons);
    assert.equal(store.documentIcons.get("a"), "1f34e");
    assert.deepEqual(changes, [{documentIcons: icons}]);
    assert.equal(store.previews, previews);
    assert.equal(store.branches.get("box:/"), branch);
    assert.equal(store.settings().documentIcons, undefined);
    store.updateDocumentIcons(new Map([["a", ""]]));
    assert.equal(store.documentIcons.get("a"), "");
    await store.refresh();
    assert.equal(store.documentIcons.size, 0);
    store.updateDocumentIcons(icons);
    store.dispose();
    assert.equal(store.documentIcons.size, 0);
});

test("a refresh replaces a pending notebook list without letting the old response update the tree", async () => {
    const api = fakeAPI();
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    const requests = [first, second];
    api.notebooks = () => requests.shift().promise;
    const store = new CardTreeStore(api);
    const start = store.start();
    const refresh = store.refresh();
    first.resolve([{id: "old", name: "旧笔记本"}]);
    await start;
    assert.equal(store.notebooks.length, 0);
    const settings = store.loadReadableNotebooks();
    second.resolve([{id: "box", name: "知识库"}]);
    await refresh;
    assert.deepEqual((await settings).map(item => item.id), ["box"]);
    assert.equal(store.selection.notebookId, "box");
});

test("restoring an expanded locked notebook skips its documents and selects the first readable root", async () => {
    const api = fakeAPI();
    api.notebooks = async () => [
        {id: "locked", name: "加密", encrypted: true, closed: true, unlocked: false},
        {id: "closed", name: "关闭", closed: true},
        {id: "locking", name: "锁定中", encrypted: true, unlocked: true, state: "Locking"},
        {id: "box", name: "可读", encrypted: true, unlocked: true, state: "Unlocked"},
    ];
    const selection = {notebookId: "locked", path: "/a.sy", id: "a", title: "项目"};
    const store = new CardTreeStore(api, {selection, expanded: ["locked:/", "locked:/a.sy", "locking:/"]});
    await store.start();
    assert.deepEqual(store.notebooks.map(item => item.id), ["box"]);
    assert.equal(store.selection.notebookId, "box");
    assert.equal(await store.select(selection), false);
    assert.deepEqual(api.calls, [["children", "box", "/"]]);
});

test("locking the current notebook clears its cards before document resolution and permits later unlock", async () => {
    const api = fakeAPI();
    let locked = false;
    api.notebooks = async () => [{id: "box", name: "私人", encrypted: true, closed: locked, unlocked: !locked}];
    api.blockInfo = async id => { api.calls.push(["blockInfo", id]); };
    const store = new CardTreeStore(api, {}, () => {}, content => ({excerpt: content}));
    await store.start();
    await store.select(store.documentSelection(store.cards[0]));
    assert.ok(store.previews.size);
    api.calls.length = 0;
    locked = true;
    await store.refresh();
    assert.deepEqual(api.calls, []);
    assert.equal(store.selection, null);
    assert.deepEqual(store.cards, []);
    assert.equal(store.previews.size, 0);
    assert.equal(store.documents.size, 0);
    assert.equal(store.error, "");
    locked = false;
    await store.refresh();
    assert.equal(store.selection.notebookId, "box");
    assert.deepEqual(store.cards.map(item => item.id), ["a", "b"]);
});

test("selecting a document replaces the card list with direct children", async () => {
    const api = fakeAPI();
    const store = new CardTreeStore(api, {}, () => {}, content => ({excerpt: content}));
    await store.start();
    assert.equal(store.selection.title, "知识库");
    assert.deepEqual(store.cards.map(doc => doc.id), ["a", "b"]);
    await store.select(store.documentSelection(store.cards[0]));
    assert.equal(store.selection.title, "项目");
    assert.deepEqual(store.cards.map(doc => doc.id), ["a1"]);
    assert.equal(api.calls.filter(call => call[0] === "children").length, 2);
    assert.equal(store.expanded.has("box:/a.sy"), false);
    store.expanded.clear();
    await store.select(store.notebookSelection(store.notebooks[0]));
    assert.equal(store.expanded.size, 0);
});

test("select prepares first-screen previews before revealing a branch", async () => {
    const api = fakeAPI();
    const preview = Promise.withResolvers();
    api.preview = doc => doc.id === "a1" ? preview.promise : Promise.resolve({content: `<p>${doc.title} 摘要</p>`});
    const store = new CardTreeStore(api, {}, () => {}, content => ({excerpt: content}));
    await store.start();
    const notebook = store.selection;

    const selecting = store.select(store.documentSelection(store.cards[0]));
    await new Promise(setImmediate);
    assert.equal(store.selection, notebook);
    assert.equal(store.pendingSelection.id, "a");

    preview.resolve({content: "<p>计划摘要</p>"});
    assert.equal(await selecting, true);
    assert.equal(store.selection.id, "a");
    assert.match(store.previews.get(store.previewKey(store.cards[0])).excerpt, /计划摘要/);
});

test("sort changes keep unrelated caches and defer a closed branch until its next expansion", async () => {
    const api = fakeAPI();
    const store = new CardTreeStore(api);
    await store.start();
    const root = store.branches.get("box:/");
    store.branches.set("box:/a.sy", root);
    store.branches.set("box:/ab.sy", root);
    store.branches.set("other:/a.sy", root);
    api.calls.length = 0;
    await store.refreshTreeOrder("box", "/a.sy");
    assert.equal(store.branches.has("box:/a.sy"), false);
    assert.equal(store.branches.get("box:/ab.sy"), root);
    assert.equal(store.branches.get("other:/a.sy"), root);
    assert.equal(store.branches.get("box:/"), root);
    assert.deepEqual(api.calls, []);
    await store.toggle("box", "/a.sy");
    assert.deepEqual(api.calls, [["children", "box", "/a.sy"]]);
    store.dispose();
});

test("a second sort waits for the first response and leaves the latest kernel order in the cards", async () => {
    const api = fakeAPI();
    const store = new CardTreeStore(api);
    await store.start();
    const docs = store.cards;
    const first = Promise.withResolvers();
    let reads = 0;
    api.children = async () => ++reads === 1 ? first.promise : docs;
    const older = store.refreshTreeOrder("box", "/");
    const latest = store.refreshTreeOrder("box", "/");
    first.resolve([...docs].reverse());
    await Promise.all([older, latest]);
    assert.equal(reads, 2);
    assert.equal(store.cards, docs);
    assert.equal(store.branches.get("box:/"), docs);
    store.dispose();
});

test("bookmark documents reorder inside their saved group order", () => {
    const saved = [];
    const store = new CardTreeStore(fakeAPI(), {bookmarkGroups: [
        {id: "group", name: "收藏", docs: ["a", "missing", "b"]},
    ]}, (settings, bookmarksChanged) => saved.push({settings, bookmarksChanged}));
    assert.equal(store.reorderBookmarkDocument("group", "a", "b", true), true);
    assert.deepEqual(store.bookmarkGroup("group").docs, ["missing", "b", "a"]);
    assert.equal(saved.at(-1).bookmarksChanged, true);
    assert.equal(store.reorderBookmarkDocument("group", "a", "a", false), false);
    store.dispose();
});

test("tree sort configuration applies to the selected notebook or document branch", async () => {
    const api = fakeAPI();
    const modes = new Map([["/", 0], ["/a.sy", 1]]);
    const calls = [];
    api.childrenWithMetadata = async (notebook, path, signal, reuse) => ({
        docs: await api.children(notebook, path, signal, reuse),
        effectiveSortMode: modes.get(path) ?? 0,
    });
    api.setNotebookSortMode = async (notebook, mode) => {
        calls.push(["notebook", notebook, mode]);
        modes.set("/", mode === 15 ? 0 : mode);
    };
    api.setDocumentSortMode = async (id, mode) => {
        calls.push(["document", id, mode]);
        modes.set("/a.sy", mode === null ? 0 : mode);
        return {effectiveSortMode: modes.get("/a.sy")};
    };
    const store = new CardTreeStore(api);
    await store.start();
    assert.deepEqual(store.treeSortConfiguration(), {kind: "notebook", id: "box", mode: undefined});
    await store.setTreeSortMode(6);
    assert.deepEqual(calls, [["notebook", "box", 6]]);
    assert.equal(store.branchSortModes.get("box:/"), 6);

    await store.select(store.documentSelection(store.cards[0]));
    assert.deepEqual(store.treeSortConfiguration(), {kind: "document", id: "a", mode: null});
    await store.setTreeSortMode(6);
    assert.deepEqual(calls.at(-1), ["document", "a", 6]);
    assert.equal(store.branchSortModes.get("box:/a.sy"), 6);
    assert.equal(store.documents.get("box:/a.sy").childrenSortMode, 6);
    store.dispose();
});

test("global tree sorting updates SiYuan's file-tree setting from every selection depth", async () => {
    const api = fakeAPI();
    const calls = [];
    api.setGlobalTreeSortMode = async mode => calls.push(mode);
    const store = new CardTreeStore(api);
    await store.start();
    await store.select(store.documentSelection(store.cards[0]));
    assert.equal(await store.setGlobalTreeSortMode(4), true);
    assert.deepEqual(calls, [4]);
    assert.equal(store.branchSortModes.has("box:/"), false);
    assert.equal(store.documents.get("box:/a.sy").childrenSortMode, undefined);
    assert.equal(await store.setGlobalTreeSortMode(15), false);
    assert.deepEqual(calls, [4]);
    store.dispose();
});

test("document tree reorder requires custom sort and refreshes the same sibling branch", async () => {
    const api = fakeAPI();
    const order = [
        {id: "a", notebookId: "box", path: "/a.sy", title: "项目", subFileCount: 0},
        {id: "b", notebookId: "box", path: "/b.sy", title: "读书", subFileCount: 0},
    ];
    const calls = [];
    api.children = async (notebook, path) => path === "/" ? [...order] : [];
    api.childrenWithMetadata = async (notebook, path) => ({docs: await api.children(notebook, path), effectiveSortMode: 6});
    api.reorderDocuments = async (source, target, after) => {
        calls.push([source, target, after]);
        const [moved] = order.splice(order.findIndex(doc => doc.id === source), 1);
        let insert = order.findIndex(doc => doc.id === target) + Number(after);
        order.splice(insert, 0, moved);
        return {changed: true};
    };
    const store = new CardTreeStore(api);
    await store.start();
    assert.equal(await store.reorderTreeDocument("a", "b", true, "box:/"), true);
    assert.deepEqual(calls, [["a", "b", true]]);
    assert.deepEqual(store.cards.map(doc => doc.id), ["b", "a"]);
    store.branchSortModes.set("box:/", 0);
    assert.equal(await store.reorderTreeDocument("b", "a", false, "box:/"), false);
    assert.equal(calls.length, 1);
    store.dispose();
});

test("visible card sorting and title filtering are local to the selected branch", async () => {
    const store = new CardTreeStore(fakeAPI(), {}, () => {});
    await store.start();
    store.setSort("updated");
    assert.deepEqual(store.visibleCards().map(doc => doc.id), ["a", "b"]);
    assert.deepEqual(store.visibleCards("读书").map(doc => doc.id), ["b"]);
});

test("recent document sort persists and reloads the kernel list", async () => {
    const api = fakeAPI();
    const sorts = [];
    api.recentDocs = async (signal, sort) => { sorts.push(sort); return []; };
    const saved = [];
    const store = new CardTreeStore(api, {}, data => saved.push(data));
    await store.start();
    assert.deepEqual(sorts, ["viewedAt"]);
    await store.setRecentSort("updated");
    assert.deepEqual(sorts, ["viewedAt", "updated"]);
    assert.equal(saved.at(-1).recentSort, "updated");
    assert.equal(new CardTreeStore(api, saved.at(-1)).recentSort, "updated");
    await store.setRecentSort("unsupported");
    assert.equal(sorts.length, 2);
    store.dispose();
});

test("card height is persisted and clamped to the supported range", () => {
    const saved = [];
    const store = new CardTreeStore(fakeAPI(), {cardHeight: 999}, data => saved.push(data));
    assert.equal(store.cardHeight, 640);
    store.setCardHeight(275);
    assert.equal(store.cardHeight, 280);
    assert.equal(saved.at(-1).cardHeight, 280);
    store.setCardHeight(1);
    assert.equal(store.cardHeight, 100);
    assert.equal(saved.at(-1).cardHeight, 100);
    assert.equal(new CardTreeStore(fakeAPI(), saved.at(-1)).cardHeight, 100);
});

test("card density persists and rejects unknown modes", () => {
    const saved = [];
    const store = new CardTreeStore(fakeAPI(), {}, data => saved.push(data));
    store.setCardDensity("compact");
    assert.equal(store.cardDensity, "compact");
    assert.equal(saved.at(-1).cardDensity, "compact");
    assert.equal(new CardTreeStore(fakeAPI(), saved.at(-1)).cardDensity, "compact");
    store.setCardDensity("dense");
    assert.equal(store.cardDensity, "compact");
});

test("grouping migrates the old timeline and preserves the regular view for each width", () => {
    const api = fakeAPI();
    const saved = [];
    const store = new CardTreeStore(api, {timeline: true, mobileLayout: "masonry"}, data => saved.push(data));
    assert.equal(store.wideCardGrouping, "day");
    assert.equal(store.narrowCardGrouping, "day");
    assert.equal(store.wideCardLayout, "list");
    assert.equal(store.narrowCardLayout, "masonry");

    store.setCardGrouping("none");
    store.setCardGrouping("week", true);
    store.setCardGrouping("invalid", true);
    store.setCardLayout("list", true);
    const restored = new CardTreeStore(api, saved.at(-1));
    assert.equal(restored.wideCardGrouping, "none");
    assert.equal(restored.narrowCardGrouping, "week");
    assert.equal(restored.narrowCardLayout, "list");
    const independent = new CardTreeStore(api, {wideCardLayout: "timeline", narrowCardLayout: "masonry"});
    assert.equal(independent.wideCardGrouping, "day");
    assert.equal(independent.wideCardLayout, "list");
    assert.equal(independent.narrowCardGrouping, "none");
});

test("bookmark card preferences inherit normalized legacy values once and remain independent", () => {
    const saved = [];
    const store = new CardTreeStore({}, {sort: "title", cardDensity: "compact", timeline: true, mobileLayout: "masonry"},
        settings => saved.push(settings));
    const inherited = {
        sort: "title", cardDensity: "compact", wideCardLayout: "list", narrowCardLayout: "masonry",
        wideCardGrouping: "day", narrowCardGrouping: "day",
    };
    assert.deepEqual(store.bookmarkCardPreferences, inherited);
    store.setSort("updated");
    store.setCardDensity("standard");
    store.setCardLayout("grid");
    store.setCardLayout("list", true);
    store.setCardGrouping("none");
    store.setCardGrouping("month", true);
    assert.deepEqual(store.bookmarkCardPreferences, inherited);
    const restored = new CardTreeStore({}, saved.at(-1));
    assert.deepEqual(restored.bookmarkCardPreferences, inherited);
    assert.equal(restored.sort, "updated");
    assert.equal(restored.cardDensity, "standard");
    assert.equal(restored.wideCardLayout, "grid");
    assert.equal(restored.narrowCardLayout, "list");
    assert.equal(restored.wideCardGrouping, "none");
    assert.equal(restored.narrowCardGrouping, "month");
});

test("bookmark preference setters persist validated values without changing documents or bookmark data", () => {
    const saved = [];
    const changes = [];
    const groups = [{id: "g", name: "Bookmarks", docs: ["a"]}];
    const store = new CardTreeStore({}, {bookmarkGroups: groups}, (settings, bookmarksChanged) => saved.push({settings, bookmarksChanged}));
    store.subscribe(change => changes.push(change));
    const snapshot = store.settings();
    store.setSort("title", true);
    store.setCardDensity("compact", true);
    store.setCardLayout("list", false, true);
    store.setCardLayout("masonry", true, true);
    store.setCardGrouping("month", false, true);
    store.setCardGrouping("color", true, true);
    const preferences = {
        sort: "title", cardDensity: "compact", wideCardLayout: "list", narrowCardLayout: "masonry",
        wideCardGrouping: "month", narrowCardGrouping: "color",
    };
    assert.deepEqual(store.cardPreferences(true), preferences);
    for (const [key, value] of Object.entries(snapshot.bookmarkCardPreferences)) {
        assert.equal(store.cardPreferences()[key], value);
    }
    assert.equal(store.bookmarkGroups[0], groups[0]);
    assert.equal(saved.length, 6);
    assert.ok(saved.every(item => item.bookmarksChanged === false));
    assert.ok(changes.every(change => change.cardScope === "bookmarks"));
    assert.equal(changes[0].cards, true);
    assert.equal(changes[1].settings, true);
    assert.ok(changes.slice(2).every(change => change.cardLayout));
    assert.equal(snapshot.bookmarkCardPreferences.sort, "tree");
    assert.equal(saved[0].settings.bookmarkCardPreferences.cardDensity, "standard");
    const restored = new CardTreeStore({}, saved.at(-1).settings);
    assert.deepEqual(restored.bookmarkCardPreferences, preferences);

    store.setSort("unknown", true);
    store.setCardDensity("dense", true);
    store.setCardLayout("masonry", false, true);
    store.setCardLayout("grid", true, true);
    store.setCardGrouping("unknown", false, true);
    store.setCardPreference("constructor", "bad", true);
    store.setSort("title", true);
    assert.equal(saved.length, 6);
    assert.deepEqual(store.bookmarkCardPreferences, preferences);
});

test("saved bookmark preferences normalize each invalid field independently", () => {
    const store = new CardTreeStore({}, {
        sort: "updated", cardDensity: "compact", wideCardLayout: "list", narrowCardLayout: "masonry",
        wideCardGrouping: "week", narrowCardGrouping: "month",
        bookmarkCardPreferences: {
            sort: "tree", cardDensity: "dense", wideCardLayout: "masonry", narrowCardLayout: "grid",
            wideCardGrouping: "color", narrowCardGrouping: "unknown", extra: true,
        },
    });
    assert.deepEqual(store.bookmarkCardPreferences, {
        sort: "tree", cardDensity: "compact", wideCardLayout: "list", narrowCardLayout: "masonry",
        wideCardGrouping: "color", narrowCardGrouping: "month",
    });
    const settings = store.settings();
    settings.bookmarkCardPreferences.sort = "title";
    assert.equal(store.bookmarkCardPreferences.sort, "tree");
    for (const invalid of [null, false, [], "invalid"]) {
        const restored = new CardTreeStore({}, {bookmarkCardPreferences: invalid});
        assert.equal(restored.bookmarkCardPreferences.sort, "tree");
        assert.equal(restored.bookmarkCardPreferences.wideCardLayout, "grid");
    }
});

test("creating a child document refreshes its parent branch", async () => {
    const api = fakeAPI();
    api.created = [];
    api.createDoc = async (notebook, parentPath, title) => {
        api.created.push({notebook, parentPath, title});
        return "new-child";
    };
    const store = new CardTreeStore(api);
    await store.start();
    const parent = store.cards[0];
    api.children = async (notebook, path) => {
        if (path === "/") return [parent, {id: "b", notebookId: notebook, path: "/b.sy", title: "读书", name: "读书", mtime: 1, subFileCount: 0}];
        if (path === "/a.sy") return [{id: "new-child", notebookId: notebook, path: "/a/new-child.sy", title: "新文档", mtime: 3, subFileCount: 0}];
        return [];
    };
    const created = await store.createChild(parent);
    assert.equal(api.created[0].parentPath, "/a.sy");
    assert.equal(api.created[0].title, "");
    assert.equal(created.id, "new-child");
    assert.equal(store.branches.get("box:/a.sy").length, 1);
});

test("locating a document loads and expands only its ancestor branches", async () => {
    const api = fakeAPI();
    api.blockInfo = async id => id === "a1" ? {box: "box", path: "/a/a1.sy"} : null;
    const store = new CardTreeStore(api);
    await store.start();

    const target = await store.locateDocument("a1", "box");

    assert.equal(target.id, "a1");
    assert.equal(store.selection.id, "a");
    assert.deepEqual(store.cards.map(doc => doc.id), ["a1"]);
    assert.equal(store.expanded.has("box:/"), true);
    assert.equal(store.expanded.has("box:/a.sy"), true);
});

test("depth-based locate respects tree focus, and only successful manual jumps outside it exit focus", async () => {
    const store = new CardTreeStore(tabFollowAPI(), {minCardEntryDepth: 4, locateMode: "invalid"});
    await store.start();
    assert.equal(store.locateMode, "depth");
    await store.focusDocumentTree(store.cards[0]);
    const selection = store.selection;
    assert.equal((await store.locateDocument("leaf", "box")).treeOnly, true);
    assert.equal(store.treeFocusRoot.id, "a");
    assert.equal(await store.locateDocument("missing", "box"), null);
    assert.equal(store.treeFocusRoot.id, "a");
    await store.locateDocument("c1", "other", {treeOnly: true, followTab: true});
    assert.equal(store.treeFocusRoot.id, "a");
    await store.locateDocument("b1", "box");
    assert.equal(store.treeFocusRoot, null);
    assert.equal(store.expanded.has("box:/b.sy"), true);
    assert.equal(store.selection, selection);
    store.dispose();
});

test("a stale current-tab locate stops before expanding an outdated path", async () => {
    const api = fakeAPI();
    let resolveInfo;
    let current = true;
    api.blockInfo = () => new Promise(resolve => { resolveInfo = resolve; });
    const store = new CardTreeStore(api);
    store.notebooks = [{id: "box", name: "Knowledge"}];
    store.treeSections.notebooks = false;

    const pending = store.locateDocument("a1", "box", {treeOnly: true, isCurrent: () => current});
    await new Promise(setImmediate);
    current = false;
    resolveInfo({box: "box", path: "/a/a1.sy"});

    assert.equal(await pending, null);
    assert.equal(store.expanded.size, 0);
    assert.equal(store.treeSections.notebooks, false);
});

test("tab following restores automatic paths while preserving the original tree across shared parents and notebooks", async () => {
    const store = new CardTreeStore(tabFollowAPI(), {expanded: ["box:/", "box:/b.sy"]});
    await store.start();
    const selection = store.selection;
    const cards = store.cards;
    const options = {treeOnly: true, followTab: true};
    store.treeSections.notebooks = false;

    assert.equal((await store.locateDocument("leaf", "box", options)).id, "leaf");
    assert.deepEqual([...store.expanded].sort(), ["box:/", "box:/a.sy", "box:/a/a1.sy", "box:/b.sy"]);
    assert.deepEqual(store.settings().expanded, ["box:/", "box:/b.sy"]);
    assert.equal(store.treeSections.notebooks, true);
    const restored = new CardTreeStore(tabFollowAPI(), store.settings());
    assert.deepEqual([...restored.expanded], ["box:/", "box:/b.sy"]);

    await store.locateDocument("second", "box", options);
    assert.deepEqual([...store.expanded].sort(), ["box:/", "box:/a.sy", "box:/a/a2.sy", "box:/b.sy"]);
    await store.locateDocument("c1", "other", options);
    assert.deepEqual([...store.expanded].sort(), ["box:/", "box:/b.sy", "other:/", "other:/c.sy"]);
    await store.locateDocument("a", "box", options);
    assert.deepEqual([...store.expanded], ["box:/", "box:/b.sy"]);
    assert.equal(store.selection, selection);
    assert.equal(store.cards, cards);
    store.dispose();
    restored.dispose();
});

test("manual expansion and manual collapse followed by reopening retain their ancestor paths", async () => {
    for (const initiallyFollowed of ["a1", "leaf"]) {
        const store = new CardTreeStore(tabFollowAPI());
        await store.start();
        const options = {treeOnly: true, followTab: true};
        await store.locateDocument(initiallyFollowed, "box", options);
        if (initiallyFollowed === "leaf") await store.toggle("box", "/a/a1.sy");
        await store.toggle("box", "/a/a1.sy");
        await store.locateDocument("c1", "other", options);
        assert.deepEqual([...store.expanded].sort(), ["box:/", "box:/a.sy", "box:/a/a1.sy", "other:/", "other:/c.sy"]);
        assert.deepEqual(store.settings().expanded, ["box:/", "box:/a.sy", "box:/a/a1.sy"]);
        store.dispose();
    }
});

test("explicit document location and card navigation can retain a path opened by tab following", async () => {
    for (const action of ["locate", "cards"]) {
        const store = new CardTreeStore(tabFollowAPI());
        await store.start();
        const options = {treeOnly: true, followTab: true};
        await store.locateDocument("leaf", "box", options);
        if (action === "locate") await store.locateDocument("leaf", "box", {treeOnly: true});
        else {
            store.setAutoExpandTree(true);
            const doc = store.documents.get("box:/a/a1/leaf.sy");
            await store.select(store.documentSelection(doc));
        }
        await store.locateDocument("c1", "other", options);
        assert.equal(store.expanded.has("box:/a.sy"), true);
        assert.equal(store.expanded.has("box:/a/a1.sy"), true);
        assert.deepEqual(store.settings().expanded, ["box:/", "box:/a.sy", "box:/a/a1.sy"]);
        store.dispose();
    }
});

test("disabling restoration keeps accumulated paths and disabling either switch preserves the visible tree", async () => {
    const options = {treeOnly: true, followTab: true};
    const store = new CardTreeStore(tabFollowAPI(), {restoreTreeAfterTabSwitch: false});
    await store.start();
    await store.locateDocument("leaf", "box", options);
    await store.locateDocument("c1", "other", options);
    assert.deepEqual([...store.expanded].sort(), ["box:/", "box:/a.sy", "box:/a/a1.sy", "other:/", "other:/c.sy"]);
    assert.deepEqual(store.settings().expanded, [...store.expanded]);
    assert.equal(store.settings().restoreTreeAfterTabSwitch, false);
    store.dispose();

    for (const setter of ["setRestoreTreeAfterTabSwitch", "setFollowActiveTab"]) {
        const store = new CardTreeStore(tabFollowAPI(), {followActiveTab: true});
        await store.start();
        await store.locateDocument("leaf", "box", options);
        const expanded = [...store.expanded];
        store[setter](false);
        assert.deepEqual([...store.expanded], expanded);
        assert.deepEqual(store.settings().expanded, expanded);
        store[setter](true);
        await store.locateDocument("c1", "other", options);
        assert.equal(store.expanded.has("box:/a/a1.sy"), true);
        store.dispose();
    }
});

test("missing, unreadable and failed tab targets leave the previous automatic path intact", async () => {
    const api = tabFollowAPI();
    const store = new CardTreeStore(api);
    await store.start();
    const options = {treeOnly: true, followTab: true};
    await store.locateDocument("leaf", "box", options);
    const expanded = [...store.expanded];
    const cases = [
        null,
        {box: "other", path: "/c/missing.sy"},
        {box: "other", path: "/missing/child.sy"},
        {box: "closed", path: "/a.sy"},
    ];
    for (const info of cases) {
        api.blockInfo = async () => info;
        assert.equal(await store.locateDocument("missing", "other", options), null);
        assert.deepEqual([...store.expanded], expanded);
    }
    api.blockInfo = async () => ({box: "other", path: "/c/c1.sy"});
    api.children = async () => { throw new Error("Load failed"); };
    await assert.rejects(store.locateDocument("c1", "other", options), /Load failed/);
    assert.deepEqual([...store.expanded], expanded);
    store.dispose();
});

test("locating the notebook document resolves to the notebook root card branch", async () => {
    const api = tabFollowAPI();
    api.blockInfo = async id => id === "box" ? {box: "box"} : null;
    const store = new CardTreeStore(api);
    await store.start();

    const target = await store.locateDocument("box", "box", {treeOnly: true, followTab: true});

    assert.equal(target.id, "box");
    assert.equal(target.path, "/");
    assert.equal(store.expanded.has("box:/"), true);
    assert.deepEqual(store.branches.get("box:/").map(doc => doc.id), ["a", "b"]);
    await store.select(store.documentSelection(store.cards[0]));
    assert.equal((await store.locateDocument("box", "box")).treeOnly, true);
    assert.equal(store.selection.id, "a");
    store.setLocateMode("card");
    assert.equal((await store.locateDocument("box", "box")).treeOnly, false);
    assert.equal(store.selection.path, "/");
    store.dispose();
});

test("a slower tab request cannot restore over the latest completed tab path", async () => {
    const api = tabFollowAPI();
    const store = new CardTreeStore(api);
    await store.start();
    const options = {treeOnly: true, followTab: true};
    await store.locateDocument("leaf", "box", options);
    const expanded = [...store.expanded];
    const children = api.children;
    const pendingBranch = Promise.withResolvers();
    api.children = (notebookId, path) => notebookId === "other" && path === "/c.sy"
        ? pendingBranch.promise : children(notebookId, path);
    let current = true;
    const stale = store.locateDocument("c1", "other", {...options, isCurrent: () => current});
    await new Promise(setImmediate);
    assert.deepEqual([...store.expanded], expanded);
    current = false;
    await store.locateDocument("second", "box", options);
    pendingBranch.resolve(await children("other", "/c.sy"));
    assert.equal(await stale, null);
    assert.deepEqual([...store.expanded].sort(), ["box:/", "box:/a.sy", "box:/a/a2.sy"]);
    assert.deepEqual(store.settings().expanded, ["box:/"]);
    store.dispose();
});

test("collapsing the tree and clearing a subtree discard their automatic expansion records", async () => {
    const store = new CardTreeStore(tabFollowAPI());
    await store.start();
    const options = {treeOnly: true, followTab: true};
    await store.locateDocument("leaf", "box", options);
    store.clearExpandedSubtree("box", "/a.sy");
    assert.equal(store.followTabExpanded.size, 0);
    await store.toggle("box", "/a.sy");
    await store.locateDocument("second", "box", options);
    assert.equal(store.expanded.has("box:/a.sy"), true);
    store.collapseTree();
    assert.equal(store.followTabExpanded.size, 0);
    assert.deepEqual(store.settings().expanded, []);
    await store.locateDocument("c1", "other", options);
    assert.deepEqual([...store.expanded].sort(), ["other:/", "other:/c.sy"]);
    store.dispose();
});

test("refresh keeps the selected document by ID after it is renamed", async () => {
    const api = fakeAPI();
    const originalChildren = api.children.bind(api);
    let renamed = false;
    api.children = async (notebook, path, signal) => {
        if (!renamed) return originalChildren(notebook, path, signal);
        if (path === "/") return [
            {id: "a", notebookId: notebook, path: "/renamed.sy", title: "新项目", subFileCount: 1},
            {id: "b", notebookId: notebook, path: "/b.sy", title: "读书", subFileCount: 0},
        ];
        if (path === "/renamed.sy") return [
            {id: "a1", notebookId: notebook, path: "/renamed/a1.sy", title: "计划", subFileCount: 0},
        ];
        return [];
    };
    api.blockInfo = async id => id === "a" ? {box: "box", path: renamed ? "/renamed.sy" : "/a.sy"} : null;
    api.renameDoc = async () => { renamed = true; };
    const store = new CardTreeStore(api);
    await store.start();
    await store.select(store.documentSelection(store.cards[0]));

    await store.renameDocument(store.documents.get("box:/a.sy"), "新项目");
    await new Promise(setImmediate);

    assert.equal(store.selection.id, "a");
    assert.equal(store.selection.path, "/renamed.sy");
    assert.equal(store.selection.title, "新项目");
    assert.deepEqual(store.cards.map(doc => doc.id), ["a1"]);
});

test("deleting the selected document returns to the nearest surviving parent", async () => {
    const api = fakeAPI();
    const originalChildren = api.children.bind(api);
    let deleted = false;
    api.children = async (notebook, path, signal) => {
        const docs = await originalChildren(notebook, path, signal);
        return deleted && path === "/" ? docs.filter(doc => doc.id !== "a") : docs;
    };
    api.blockInfo = async id => {
        if (deleted && id === "a") throw new Error("文档不存在");
        return id === "a" ? {box: "box", path: "/a.sy"} : null;
    };
    api.removeDoc = async () => { deleted = true; };
    const store = new CardTreeStore(api);
    await store.start();
    await store.select(store.documentSelection(store.cards[0]));

    await store.deleteDocument(store.documents.get("box:/a.sy"));

    assert.equal(store.selection.path, "/");
    assert.equal(store.selection.id, "");
    assert.deepEqual(store.cards.map(doc => doc.id), ["b"]);
});


test("moving a bookmark persists both memberships and preserves card colors", () => {
    const groups = [
        {id: "from", name: "Source", docs: ["a", "b"]},
        {id: "to", name: "Target", docs: ["b"], colors: {b: "green"}},
    ];
    const saved = [];
    const store = new CardTreeStore({}, {bookmarkGroups: groups}, settings => saved.push(settings));
    store.setBookmarkColor("from", "a", "blue");
    store.setBookmarkColor("from", "b", "red");
    store.moveBookmark("from", "to", "a");
    assert.equal(saved.length, 3);
    assert.deepEqual(saved[2].bookmarkGroups.map(group => group.docs), [["b"], ["b", "a"]]);
    assert.equal(store.bookmarkColor("to", "a"), "blue");
    store.moveBookmark("from", "to", "b");
    assert.equal(saved.length, 4);
    assert.deepEqual(saved[3].bookmarkGroups.map(group => group.docs), [[], ["b", "a"]]);
    assert.equal(store.bookmarkColor("to", "b"), "green");
    assert.equal(store.bookmarkColor("from", "b"), "");
    store.setBookmarkColor("to", "a", "");
    assert.equal(store.bookmarkColor("to", "a"), "");
});

test("minimum card entry depth defaults to one, validates persisted values and saves changes", () => {
    const saved = [];
    const store = new CardTreeStore({}, {}, settings => saved.push(settings));
    assert.equal(store.minCardEntryDepth, 1);
    store.setMinCardEntryDepth("3");
    assert.equal(store.minCardEntryDepth, 3);
    assert.equal(saved.at(-1).minCardEntryDepth, 3);
    for (const invalid of ["", " ", null, undefined, true, {}, [], "0", "11", "2.5", "invalid"]) {
        store.setMinCardEntryDepth(invalid);
        assert.equal(store.minCardEntryDepth, 3);
        assert.equal(new CardTreeStore({}, {minCardEntryDepth: invalid}).minCardEntryDepth, 1);
    }
    assert.equal(store.minCardEntryDepth, 3);
    assert.equal(saved.length, 1);
    assert.equal(new CardTreeStore({}, {minCardEntryDepth: 10}).minCardEntryDepth, 10);
    assert.equal(new CardTreeStore({}, store.settings()).minCardEntryDepth, 3);
    store.setMinCardEntryDepth(3);
    assert.equal(saved.length, 1);
    for (const depth of [1, 10]) {
        store.setMinCardEntryDepth(String(depth));
        assert.equal(store.minCardEntryDepth, depth);
        assert.equal(saved.at(-1).minCardEntryDepth, depth);
    }
});

test("focused document trees retain descendant navigation and restore the original expansion state", async () => {
    const store = new CardTreeStore(tabFollowAPI(), {expanded: ["box:/", "box:/b.sy"]});
    await store.start();
    const originalExpanded = store.settings().expanded;
    const parent = store.documents.get("box:/a.sy");
    const child = store.documents.get("box:/a/a1.sy") || (await store.loadBranch("box", parent.path))[0];

    assert.equal(await store.focusDocumentTree(parent), true);
    assert.equal(store.treeFocusRoot.id, "a");
    assert.equal(store.selection.id, "a");
    assert.deepEqual(store.cards.map(doc => doc.id), ["a1", "a2"]);
    assert.ok(store.expanded.has("box:/a.sy"));
    assert.deepEqual(store.settings().expanded, originalExpanded);

    await store.select(store.documentSelection(child));
    assert.equal(store.treeFocusRoot.id, "a");
    assert.equal(store.selection.id, "a1");
    assert.deepEqual(store.cards.map(doc => doc.id), ["leaf"]);

    assert.equal(store.exitTreeFocus(), true);
    assert.equal(store.treeFocusRoot, null);
    assert.deepEqual([...store.expanded], originalExpanded);
    assert.equal(store.exitTreeFocus(), false);
    store.dispose();
});

test("a late editor lookup cannot replace a newer tree focus or expand its ancestors", async () => {
    const api = tabFollowAPI();
    const store = new CardTreeStore(api, {expanded: ["box:/"]});
    await store.start();
    const lookup = Promise.withResolvers();
    api.blockInfo = () => lookup.promise;
    const pending = store.focusDocumentTree({id: "leaf", notebookId: "box"});
    await store.focusDocumentTree(store.documents.get("box:/b.sy"));
    lookup.resolve({rootID: "leaf", box: "box", path: "/a/a1/leaf.sy"});
    assert.equal(await pending, false);
    assert.equal(store.treeFocusRoot.id, "b");
    assert.equal(store.selection.id, "b");
    assert.equal(store.branches.has("box:/a/a1/leaf.sy"), false);
    store.exitTreeFocus();
    assert.deepEqual([...store.expanded], ["box:/"]);
    store.dispose();
});

test("exiting focus while nested previews load prevents a late tree or card switch", async () => {
    const api = tabFollowAPI();
    const store = new CardTreeStore(api);
    await store.start();
    await store.focusDocumentTree(store.documents.get("box:/a.sy"));
    const selected = store.selection;
    const cards = store.cards;
    const preview = Promise.withResolvers();
    const started = Promise.withResolvers();
    api.preview = () => {
        started.resolve();
        return preview.promise;
    };
    const changes = [];
    store.subscribe(change => changes.push(change));
    const pending = store.focusDocumentTree(store.documents.get("box:/a/a1.sy"));
    await started.promise;
    assert.equal(store.settings().treeFocusRoot.id, "a");
    store.exitTreeFocus();
    preview.resolve({content: ""});
    assert.equal(await pending, false);
    assert.equal(store.settings().treeFocusRoot, null);
    assert.strictEqual(store.selection, selected);
    assert.strictEqual(store.cards, cards);
    assert.deepEqual(changes, [{treeFocus: true}]);
    store.dispose();
});

test("a pending refresh cannot restore focus after the user exits", async () => {
    const api = tabFollowAPI();
    const store = new CardTreeStore(api);
    await store.start();
    await store.focusDocumentTree(store.documents.get("box:/a.sy"), {selectDocument: false});
    const info = Promise.withResolvers();
    const started = Promise.withResolvers();
    api.blockInfo = () => {
        started.resolve();
        return info.promise;
    };
    const refreshing = store.refresh();
    await started.promise;
    store.exitTreeFocus();
    info.resolve({box: "box", path: "/a.sy"});
    await refreshing;
    assert.equal(store.treeFocusRoot, null);
    assert.equal(store.settings().treeFocusRoot, null);
    store.dispose();
});

test("focused tree roots persist in plugin settings and restore without changing Dock card context", async () => {
    const saved = [];
    const store = new CardTreeStore(tabFollowAPI(), {expanded: ["box:/"]}, settings => saved.push(settings));
    await store.start();
    const selection = store.selection;
    const parent = store.documents.get("box:/a.sy");

    assert.equal(await store.focusDocumentTree(parent, {selectDocument: false}), true);
    assert.deepEqual(saved.at(-1).treeFocusRoot, {id: "a", notebookId: "box", path: "/a.sy"});
    assert.strictEqual(store.selection, selection);
    await store.refresh();
    assert.equal(store.treeFocusRoot.id, "a", "a routine refresh should retain the focused root");
    assert.strictEqual(store.selection.id, "");

    const restored = new CardTreeStore(tabFollowAPI(), saved.at(-1));
    await restored.start();
    assert.equal(restored.treeFocusRoot.id, "a");
    assert.equal(restored.selection.path, "/");
    assert.deepEqual(restored.settings().expanded, ["box:/"]);
    restored.exitTreeFocus();
    assert.equal(restored.settings().treeFocusRoot, null);
    assert.deepEqual(restored.settings().expanded, ["box:/"]);
    store.dispose();
    restored.dispose();
});

test("navigating outside a focused document subtree exits focus and redraws the selection", async () => {
    const store = new CardTreeStore(tabFollowAPI(), {expanded: ["box:/"]});
    const changes = [];
    store.subscribe(change => changes.push(change));
    await store.start();
    await store.focusDocumentTree(store.documents.get("box:/a.sy"));
    const sibling = store.documents.get("box:/b.sy");

    await store.select(store.documentSelection(sibling));
    assert.equal(store.treeFocusRoot, null);
    assert.equal(store.selection.id, "b");
    assert.ok(changes.some(change => change.selection && change.treeFocus));
    assert.deepEqual(store.settings().expanded, ["box:/"]);
    store.dispose();
});

test("refreshing a removed focus root exits focus when selection falls back to its notebook", async () => {
    const api = tabFollowAPI();
    const children = api.children.bind(api);
    let removed = false;
    api.children = async (notebookId, path, ...rest) => {
        const docs = await children(notebookId, path, ...rest);
        return removed && path === "/" ? docs.filter(doc => doc.id !== "a") : docs;
    };
    api.blockInfo = async () => null;
    const store = new CardTreeStore(api, {expanded: ["box:/"]});
    const changes = [];
    store.subscribe(change => changes.push(change));
    await store.start();
    await store.focusDocumentTree(store.documents.get("box:/a.sy"));

    removed = true;
    await store.refresh();
    assert.equal(store.treeFocusRoot, null);
    assert.equal(store.selection.path, "/");
    assert.ok(changes.some(change => change.selection && change.treeFocus));
    store.dispose();
});

test("synced calendar and diary settings apply as one shared configuration", () => {
    const store = new CardTreeStore({}, {}, () => {}, content => ({excerpt: content}));
    const changes = [];
    store.subscribe(change => changes.push(change));

    assert.equal(store.applySyncedCalendarSettings({
        calendar: {enabled: true, visible: true, lastMode: "activity", week: false},
        diary: {notebookId: "daily"},
    }), true);
    assert.deepEqual(store.calendar, {enabled: true, visible: true, lastMode: "activity", week: false});
    assert.deepEqual(store.diary, {notebookId: "daily"});
    assert.deepEqual(changes.at(-1), {
        calendarSync: true,
        calendarVisibility: true,
        treeSections: true,
        calendarMode: true,
        calendarView: true,
        diarySettings: true,
    });
    assert.equal(store.applySyncedCalendarSettings({
        calendar: {enabled: true, visible: true, lastMode: "activity", week: false},
        diary: {notebookId: "daily"},
    }), false);
    store.dispose();
});

test("shelf drag operation defaults to copy, persists valid choices and rejects unknown values", () => {
    const writes = [];
    const store = new CardTreeStore({}, {}, data => writes.push(data.shelfDropOperation));
    assert.equal(store.shelfDropOperation, "copy");
    store.setShelfDropOperation("ref");
    assert.equal(store.settings().shelfDropOperation, "ref");
    assert.deepEqual(writes, ["ref"]);
    store.setShelfDropOperation("unknown");
    assert.equal(store.shelfDropOperation, "copy");
    assert.deepEqual(writes, ["ref", "copy"]);
    store.dispose();
});
