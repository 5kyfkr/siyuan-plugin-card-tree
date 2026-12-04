import test from "node:test";
import assert from "node:assert/strict";
import {JSDOM} from "jsdom";
import {CardTreeStore} from "../src/store.js";
import {CardTreeView} from "../src/view.js";

function mount(t, branches, host = "tab", settings = {}, actions = {open() {}}) {
    const dom = new JSDOM("<!doctype html><div id='app'></div>", {pretendToBeVisual: true});
    const globals = {
        window: dom.window, document: dom.window.document, AbortController: dom.window.AbortController,
        requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
        cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
        ResizeObserver: class {
            constructor(callback) { this.callback = callback; }
            observe() {}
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
    assert.equal(treeIcon("emoji").getAttribute("aria-hidden"), "true");
    assert.equal(treeIcon("custom").getAttribute("src"), "/emojis/%E7%9B%AE%E5%BD%95/%E6%96%87%E6%A1%A3%20%E5%9B%BE%E6%A0%87.svg");
    assert.equal(treeIcon("dynamic").getAttribute("src"), "/api/icon/getDynamicIcon?type=1&color=blue");
    assert.equal(treeIcon("network").getAttribute("src"), icons.network);

    treeIcon("network").dispatchEvent(new window.Event("error"));
    for (const id of ["network", "invalid", "missing"]) {
        assert.ok(treeRow(`/${id}.sy`).querySelector('svg > use[href="#iconFile"]'));
    }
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

test("card modification dates show padded local hours and minutes", async t => {
    const year = new Date().getFullYear();
    const sameYear = new Date(year, 10, 21, 0, 5, 48);
    const previousYear = new Date(year - 1, 10, 21, 17, 9, 12);
    const entries = [
        {...doc("current", "/current.sy", "Current"), mtime: sameYear.getTime() / 1000},
        {...doc("old", "/old.sy", "Old"), mtime: previousYear.getTime() / 1000},
        {...doc("missing", "/missing.sy", "Missing"), mtime: 0},
    ];
    const {store, root} = mount(t, {"/": entries});
    await store.start();

    const date = id => root.querySelector(`.ct-card[data-doc-id="${id}"] time`);
    assert.equal(date("current").textContent, sameYear.toLocaleDateString("zh-CN", {month: "short", day: "numeric"}) + " 00:05");
    assert.equal(date("old").textContent, `${year - 1}/11/21 17:09`);
    assert.equal(date("old").dateTime, previousYear.toISOString());
    assert.equal(date("missing").textContent, "");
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
    const sort = root.querySelector(".ct-sort");
    const sortTrigger = sort.querySelector(".ct-sort-trigger");
    const sortMenu = sort.querySelector("[role=listbox]");
    const updated = sort.querySelector('[data-sort="updated"]');
    moreToggle.click();
    sortTrigger.click();
    assert.equal(sortMenu.hidden, false);
    assert.equal(document.activeElement.dataset.sort, "tree");
    document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", {key: "ArrowDown", bubbles: true}));
    assert.equal(document.activeElement, updated);
    updated.click();
    assert.equal(store.settings().sort, "updated");
    assert.equal(updated.getAttribute("aria-selected"), "true");
    assert.equal(sortTrigger.textContent.trim(), "最近更新");
    assert.equal(sortMenu.hidden, true);
    assert.equal(document.activeElement, sortTrigger);
    assert.equal(moreToggle.getAttribute("aria-expanded"), "true");
    sortTrigger.click();
    updated.dispatchEvent(new window.KeyboardEvent("keydown", {key: "Escape", bubbles: true}));
    assert.equal(sortMenu.hidden, true);
    assert.equal(document.activeElement, sortTrigger);
    assert.equal(moreToggle.getAttribute("aria-expanded"), "true");
    const card = root.querySelector(".ct-card");
    const choice = root.querySelector('[data-layout="masonry"]');
    root.querySelector(".ct-tree-toggle").click();
    assert.equal(root.dataset.treeVisible, "true");
    assert.equal(root.querySelector(".ct-breadcrumb").hidden, true);
    assert.equal(root.querySelector(".ct-tree-pane .ct-breadcrumb"), null);
    assert.equal(root.querySelector(".ct-mobile-options").hidden, false);
    moreToggle.click();
    assert.equal(moreToggle.getAttribute("aria-expanded"), "true");
    choice.click();
    assert.equal(root.dataset.treeVisible, "false");
    assert.equal(root.querySelector(".ct-breadcrumb").hidden, true);
    assert.equal(root.querySelector(".ct-mobile-title").textContent, "父文档");
    assert.equal(choice.getAttribute("aria-pressed"), "true");
    assert.equal(moreToggle.getAttribute("aria-expanded"), "false");
    assert.equal(root.querySelector(".ct-mobile-options-panel").hidden, true);
    assert.equal(card.querySelector(".ct-card-title").textContent, "星图");
    assert.equal(card.querySelector(".ct-card-main").textContent.includes("打开"), false);
    assert.equal(root.dataset.layout, "masonry");
    assert.equal(store.settings().mobileLayout, "masonry");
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
    assert.equal(root.querySelector(".ct-up").hidden, true);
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
    const sort = menu.querySelector(".ct-mobile-options-panel").firstElementChild;
    assert.ok(sort.matches(".ct-sort"));
    assert.equal(sort.querySelector('[aria-selected="true"]').dataset.sort, "tree");
    assert.equal(root.querySelector(".ct-breadcrumb").hidden, true);
    assert.equal(menu.hidden, false);
    assert.equal(root.dataset.layout, "list");
    assert.equal(input.parentElement.hidden, false);
    assert.equal(root.style.getPropertyValue("--ct-font-size"), "15px");
    const masonry = menu.querySelector('[data-layout="masonry"]');
    menu.querySelector(".ct-more-toggle").click();
    masonry.click();
    assert.equal(root.dataset.layout, "masonry");
    assert.equal(root.querySelector(".ct-expand-workspace").closest(".ct-mobile-options"), menu);
    size(0);
    assert.equal(menu.hidden, false);

    size(561);
    assert.equal(root.style.getPropertyValue("--ct-card-height"), "290px");
    assert.equal(menu.hidden, false);
    assert.equal(menu.querySelector(".ct-layout-options").hidden, true);
    assert.equal(root.hasAttribute("data-compact-layout"), false);
    assert.equal(root.dataset.layout, undefined);
    assert.equal(root.querySelector(".ct-sort").closest(".ct-mobile-options"), menu);
    assert.equal(root.querySelector(".ct-expand-workspace").closest(".ct-mobile-options"), menu);
    assert.equal(root.querySelector(".ct-breadcrumb").closest(".ct-toolbar"), root.firstElementChild);
    assert.equal(root.querySelector(".ct-breadcrumb").hidden, false);
    assert.equal(input.value, "星图");
    assert.equal(root.querySelector(".ct-card"), card);
    assert.equal(store.selection.id, "parent");

    size(320);
    assert.equal(root.dataset.layout, "masonry");
    assert.equal(masonry.getAttribute("aria-pressed"), "true");
    assert.equal(root.querySelector(".ct-card"), card);
});
