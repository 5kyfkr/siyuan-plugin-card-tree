import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import vm from "node:vm";
import {JSDOM} from "jsdom";
import {PLUGIN_ICON} from "../src/plugin-icon.js";

const bundle = await build({entryPoints: ["src/index.js"], bundle: true, write: false, format: "cjs", external: ["siyuan"]});

async function pluginFor(frontend, settings = {}, dom = new JSDOM("<!doctype html><body></body>"), supportsNativeMenu = true) {
    const calls = {icons: [], docks: [], tabs: [], topBars: [], documents: [], dialogs: [], inputDialogs: [], confirmations: [], messages: [], emojiPickers: [], nativeMenus: [], menus: [], commands: [], workspaces: [], mounts: [], unmounts: [], saved: [], settingsOpened: 0};
    let activeEditor = null;
    let activeTab = null;
    let allEditors = [];
    let allTabs = [];
    let storedSettings = settings;
    class EventBus {
        listeners = new Map();
        on(type, callback) {
            if (!this.listeners.has(type)) this.listeners.set(type, new Set());
            this.listeners.get(type).add(callback);
        }
        off(type, callback) { this.listeners.get(type)?.delete(callback); }
        emit(type, detail) { this.listeners.get(type)?.forEach(callback => callback({detail})); }
    }
    class Plugin {
        async loadData() { return storedSettings; }
        async saveData(name, data) { storedSettings = data; calls.saved.push({name, data}); }
        addIcons(icons) { calls.icons.push(icons); }
        addTab(options) { calls.tabs.push(options); }
        addDock(options) { calls.docks.push(options); }
        addTopBar(options) { calls.topBars.push(options); }
        addCommand(options) { calls.commands.push(options); }
        openSetting() { calls.settingsOpened++; }
        eventBus = new EventBus();
    }
    class Dialog {
        constructor(options) {
            this.options = options;
            this.root = dom.window.document.createElement("div");
            this.root.innerHTML = options.content || "";
            this.element = dom.window.document.createElement("div");
            this.element.innerHTML = '<div class="b3-dialog"><div class="b3-dialog__container"><header class="b3-dialog__header"></header></div></div>';
            this.element.querySelector(".b3-dialog__container").append(this.root);
            this.root = this.element.querySelector(".ct-dialog-root") || this.root;
            calls.dialogs.push(this);
        }
        destroy() { this.options.destroyCallback?.(); }
    }
    class Menu {
        constructor(id, closeCallback, independent) {
            this.id = id;
            this.closeCallback = closeCallback;
            this.independent = independent;
            this.items = [];
            calls.menus.push(this);
        }
        addItem(item) { this.items.push(item); return item; }
        open(position) { this.position = position; }
        close() { this.closed = true; this.closeCallback?.(); }
    }
    const siyuan = {
        Plugin, Dialog, Menu,
        Setting: class {
            items = [];
            constructor(options) { this.options = options; }
            addItem(item) { this.items.push(item); }
        },
        getFrontend: () => frontend,
        getActiveEditor: () => activeEditor,
        getActiveTab: () => activeTab,
        getAllEditor: () => allEditors,
        getAllTabs: () => allTabs,
        openInputDialog: options => calls.inputDialogs.push(options),
        openEmoji: options => calls.emojiPickers.push(options),
        confirm: (...args) => {
            calls.confirmations.push(args);
            return {destroy() { args.closed = true; args[3]?.(); }};
        },
        openDocTreeMenu: supportsNativeMenu ? async options => {
            calls.nativeMenus.push(options);
            return true;
        } : undefined,
        openTab: options => {
            if (options.custom) calls.workspaces.push(options);
            else calls.documents.push({host: "desktop", id: options.doc?.id, position: options.position,
                ...(options.doc?.action && {action: options.doc.action, zoomIn: options.doc.zoomIn})});
        },
        openMobileFileById: (app, id, action, scrollPosition) => calls.documents.push({host: "mobile", id,
            ...(action && {action, scrollPosition})}),
        showMessage(message, duration, type) { calls.messages.push({message, type}); },
    };
    const context = vm.createContext({
        module: {exports: {}}, require: () => siyuan,
        document: dom.window.document, window: dom.window, fetch() {}, console, AbortController: dom.window.AbortController,
        ResizeObserver: class { observe() {} disconnect() {} },
        requestAnimationFrame: () => 1, cancelAnimationFrame() {},
        setTimeout, clearTimeout, queueMicrotask,
    });
    vm.runInContext(bundle.outputFiles[0].text, context);
    const plugin = new context.module.exports.default();
    const mount = plugin.mount.bind(plugin);
    const unmount = plugin.unmount.bind(plugin);
    plugin.mount = (root, host) => {
        calls.mounts.push(host);
        mount(root, host);
    };
    plugin.unmount = root => {
        calls.unmounts.push(root);
        unmount(root);
    };
    await plugin.onload();
    plugin.store.start = () => {};
    return {plugin, calls, dom, setFetch: fetch => { context.fetch = fetch; }, setActiveEditor: value => { activeEditor = value; },
        setActiveTab: value => { activeTab = value; }, setAllEditors: value => { allEditors = value; }, setAllTabs: value => { allTabs = value; },
        setStoredSettings: value => { storedSettings = value; }};
}

test("native tab menu can shelve the right-clicked document before the first view opens", async t => {
    const {plugin, dom, calls, setActiveEditor, setAllTabs} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    let currentMenu;
    let popupItems = [];
    const makeMenu = () => {
        const element = dom.window.document.createElement("div");
        element.id = "commonMenu";
        element.dataset.name = "tab";
        element.classList.add("fn__none");
        const menu = {
            element,
            items: [],
            addItem(item) {
                this.items.push(item);
                const node = dom.window.document.createElement("div");
                node.dataset.id = item.id;
                this.element.append(node);
            },
            popup() {
                // SiYuan emits this before measuring and revealing the menu.
                plugin.eventBus.emit("common-menu-open", {menu: element, name: "tab", from: null, mode: "popup"});
                popupItems = this.items.map(item => item.id);
                this.element.classList.remove("fn__none");
            },
        };
        dom.window.siyuan = {menus: {menu}};
        return menu;
    };
    // The real app registers this native listener separately from the plugin.
    dom.window.document.addEventListener("contextmenu", event => {
        const header = event.target?.closest?.('[data-type="tab-header"]');
        if (header) {
            currentMenu = makeMenu();
            currentMenu.popup();
            event.stopPropagation();
        }
    });
    const editorTab = {
        id: "editor-tab", title: "文档页签",
        headElement: {dataset: {initdata: JSON.stringify({instance: "Editor", rootId: "doc-a", notebookId: "book-a"})}},
    };
    const active = {editor: {protyle: {block: {rootID: "doc-b"}, notebookId: "book-a"}}};
    setActiveEditor(active.editor);
    setAllTabs([{id: "active", model: active}, editorTab]);
    plugin.store.api.notebooks = async () => [{id: "book-a"}];
    plugin.store.api.blockInfo = async id => ({
        rootID: id === "focused-block" ? "doc-a" : id, box: "book-a", path: "/doc-a.sy",
    });
    const editorHeader = dom.window.document.createElement("li");
    editorHeader.dataset.type = "tab-header";
    editorHeader.dataset.id = editorTab.id;
    dom.window.document.body.append(editorHeader);
    editorHeader.dispatchEvent(new dom.window.MouseEvent("contextmenu", {bubbles: true, cancelable: true}));
    assert.deepEqual(popupItems, ["card-tree-tab-bookmark-divider", "card-tree-tab-bookmark-current",
        "card-tree-tab-bookmark-all", "card-tree-tab-shelf"]);
    assert.ok(currentMenu.items.some(item => item.id === "card-tree-tab-bookmark-current"));
    assert.ok(currentMenu.items.some(item => item.id === "card-tree-tab-bookmark-all"));
    assert.equal(currentMenu.element.classList.contains("fn__none"), false);
    const shelfAction = () => currentMenu.items.find(item => item.id === "card-tree-tab-shelf");
    assert.equal(shelfAction().label, "添加到暂存架");
    currentMenu.popup();
    assert.equal(currentMenu.items.filter(item => item.id === "card-tree-tab-shelf").length, 1);
    await shelfAction().click();
    assert.equal(plugin.views.size, 0);
    assert.equal(plugin.shelfDialog, null);
    assert.deepEqual(Array.from(plugin.store.shelfItems, item => [item.id, item.kind]), [["doc-a", "doc"]]);
    editorTab.headElement.dataset.initdata = JSON.stringify({instance: "Editor", blockId: "focused-block", notebookId: "book-a"});
    editorHeader.dispatchEvent(new dom.window.MouseEvent("contextmenu", {bubbles: true}));
    await shelfAction().click();
    assert.match(calls.messages.at(-1).message, /已在暂存架/);
    assert.equal(plugin.store.shelfItems.length, 1);
    editorHeader.dataset.id = "active";
    editorHeader.dispatchEvent(new dom.window.MouseEvent("contextmenu", {bubbles: true}));
    plugin.store.api.notebooks = async () => [];
    await shelfAction().click();
    assert.equal(calls.messages.at(-1).type, "error");
    assert.equal(plugin.store.shelfItems.length, 1);
    plugin.store.api.notebooks = async () => [{id: "book-a"}];
    await shelfAction().click();
    await plugin.flushSettings();
    assert.deepEqual(Array.from(calls.saved.at(-1).data.shelfItems, item => item.id), ["doc-a", "doc-b"]);

    const pluginHeader = dom.window.document.createElement("li");
    pluginHeader.dataset.type = "tab-header";
    pluginHeader.dataset.id = "plugin-tab";
    dom.window.document.body.append(pluginHeader);
    pluginHeader.dispatchEvent(new dom.window.MouseEvent("contextmenu", {bubbles: true, cancelable: true}));
    assert.deepEqual(popupItems, ["card-tree-tab-bookmark-divider", "card-tree-tab-bookmark-all"]);
    assert.equal(currentMenu.items.some(item => item.id === "card-tree-tab-bookmark-current"), false);
    assert.equal(shelfAction(), undefined);
    assert.ok(currentMenu.items.some(item => item.id === "card-tree-tab-bookmark-all"));
});

test("mobile clients open a workspace and documents without calling the desktop tab API", async t => {
    for (const frontend of ["mobile", "browser-mobile"]) {
        const {plugin, calls, dom} = await pluginFor(frontend);
        t.after(async () => { await plugin.onunload(); dom.window.close(); });
        assert.equal(calls.tabs.length, 0);
        assert.equal(calls.commands.find(command => command.langKey === "openCardTree").langText, "打开卡片文档树页签");
        plugin.openWorkspace();
        plugin.openWorkspace();
        assert.equal(calls.dialogs.length, 1);
        assert.deepEqual(calls.mounts, ["mobile"]);
        assert.equal(calls.dialogs[0].root.hasAttribute("data-compact-layout"), true);
        plugin.openDocument("note");
        assert.deepEqual(calls.documents, [{host: "mobile", id: "note"}]);
        assert.equal(calls.unmounts.length, 1);
        assert.equal(plugin.workspaceDialog, null);
    }
});

test("the dock, toolbar and workspace share a theme-aware card bloom without replacing the native tree icon", async t => {
    for (const frontend of ["desktop", "browser-desktop", "desktop-window", "mobile", "browser-mobile"]) {
        const {plugin, calls, dom} = await pluginFor(frontend);
        t.after(async () => { await plugin.onunload(); dom.window.close(); });
        assert.equal(calls.docks[0].config.icon, PLUGIN_ICON);
        assert.equal(calls.topBars[0].icon, PLUGIN_ICON);
        assert.equal(calls.icons.length, 1);
        const sprite = dom.window.document.createElementNS("http://www.w3.org/2000/svg", "svg");
        sprite.innerHTML = calls.icons[0];
        assert.equal(sprite.querySelector("#iconFiles"), null);
        const symbol = sprite.querySelector("symbol#" + PLUGIN_ICON);
        assert.equal(symbol.getAttribute("fill"), "none");
        assert.equal(symbol.getAttribute("stroke"), "currentColor");
        assert.equal(symbol.querySelectorAll("path").length, 3);
        if (frontend === "desktop" || frontend === "browser-desktop") {
            plugin.openWorkspace();
            assert.equal(calls.workspaces[0].custom.icon, PLUGIN_ICON);
        }
    }
});

test("docks use the frontend layout and update their own font size immediately", async t => {
    for (const frontend of ["desktop", "mobile", "browser-mobile"]) {
        const {plugin, calls, dom} = await pluginFor(frontend);
        t.after(async () => { await plugin.onunload(); dom.window.close(); });
        assert.equal(calls.docks[0].config.title, "卡片文档树");
        assert.equal(calls.docks[0].config.hotkey, "");
        const element = dom.window.document.createElement("div");
        const mobile = frontend !== "desktop";
        calls.docks[0].init.call({element});
        assert.equal(element.dataset.host, "dock");
        assert.equal(element.hasAttribute("data-compact-layout"), mobile);
        const menu = element.querySelector(".ct-mobile-options");
        assert.equal(menu.hidden, false);
        assert.equal(menu.querySelector('.ct-grouping-select').value, "none");
        assert.equal(menu.querySelector('.ct-layout-select option[value="grid"]').hidden, mobile);
        assert.equal(menu.querySelector('.ct-layout-select option[value="list"]').hidden, false);
        if (mobile) {
            menu.querySelector(".ct-more-toggle").click();
            const settings = [...menu.querySelectorAll("button")].find(button => button.textContent === "插件设置");
            settings.click();
            assert.equal(menu.querySelector(".ct-mobile-options-panel").hidden, true);
            assert.equal(calls.settingsOpened, 1);
        }
        assert.equal(element.style.getPropertyValue("--ct-font-size"), mobile ? "12px" : "13px");
        for (const [title, size] of [["桌面端字号", "16"], ["移动端字号", "11"]]) {
            const select = plugin.setting.items.find(item => item.title === title).createActionElement();
            select.value = size;
            select.dispatchEvent(new dom.window.Event("change"));
        }
        assert.equal(element.style.getPropertyValue("--ct-font-size"), mobile ? "11px" : "16px");
        await plugin.flushSettings();
        const saved = calls.saved.at(-1).data;
        assert.equal(saved.desktopFontSize, 16);
        assert.equal(saved.mobileFontSize, 11);
        const restored = await pluginFor(frontend, saved);
        t.after(async () => { await restored.plugin.onunload(); restored.dom.window.close(); });
        for (const [title, size] of [["桌面端字号", "16"], ["移动端字号", "11"]]) {
            assert.equal(restored.plugin.setting.items.find(item => item.title === title).createActionElement().value, size);
        }
        calls.docks[0].destroy.call({element});
        assert.equal(element.hasAttribute("data-compact-layout"), false);
    }
});

test("restored workspace tabs update to the shared plugin icon", async t => {
    const {plugin, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const headElement = dom.window.document.createElement("div");
    headElement.innerHTML = `<svg class="item__graphic"><use xlink:href="#iconFiles"></use></svg>
        <span class="item__close"><svg><use href="#iconClose"></use></svg></span>`;
    const customTab = {tab: {headElement, icon: "iconFiles"}, element: dom.window.document.createElement("div")};
    plugin.getOpenedTab = () => ({"card-workspace": [customTab]});

    plugin.onLayoutReady();

    const use = headElement.querySelector("use");
    assert.equal(customTab.tab.icon, PLUGIN_ICON);
    assert.equal(use.getAttribute("href"), "#" + PLUGIN_ICON);
    assert.equal(use.getAttributeNS("http://www.w3.org/1999/xlink", "href"), "#" + PLUGIN_ICON);
    assert.equal(headElement.querySelector(".item__close use").getAttribute("href"), "#iconClose");
});

test("the More menu creates an encrypted notebook without persisting its password", async t => {
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    plugin.store.api.encryptedNotebookStatus = async () => ({enabled: true, state: "Enabled"});
    let created;
    let selected;
    plugin.store.api.createEncryptedNotebook = async (...args) => {
        created = args;
        return {notebook: {id: "encrypted", name: "私人"}};
    };
    plugin.store.refresh = async selection => { selected = selection; };
    const root = dom.window.document.createElement("div");
    plugin.mount(root, "dock");
    const view = plugin.views.get(root);
    view.setMoreOpen(true);
    const action = root.querySelector(".ct-create-encrypted-notebook");
    assert.equal(action.hidden, false);
    action.click();
    await new Promise(setImmediate);

    const dialog = calls.dialogs.at(-1);
    const form = dialog.root.querySelector(".ct-encrypted-notebook-dialog");
    form.querySelector(".ct-encrypted-notebook-name").value = " 私人 ";
    form.querySelector(".ct-encrypted-notebook-password").value = "secret";
    form.querySelector(".ct-encrypted-notebook-confirm").value = "secret";
    form.querySelector(".ct-encrypted-notebook-submit").click();
    await new Promise(setImmediate);
    await new Promise(setImmediate);

    assert.deepEqual(created.slice(0, 2), ["私人", "secret"]);
    assert.equal(selected.notebookId, "encrypted");
    assert.equal(selected.path, "/");
    assert.equal(selected.title, "私人");
    assert.equal(selected.id, "");
    assert.equal(form.querySelector(".ct-encrypted-notebook-password").value, "");
    assert.equal(form.querySelector(".ct-encrypted-notebook-confirm").value, "");
    assert.equal(calls.messages.at(-1).message, "加密笔记本已创建");
});

test("the encrypted notebook action explains when encryption is disabled", async t => {
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    plugin.store.api.encryptedNotebookStatus = async () => ({enabled: false, state: "Disabled"});
    const root = dom.window.document.createElement("div");
    plugin.mount(root, "dock");
    root.querySelector(".ct-create-encrypted-notebook").click();
    await new Promise(setImmediate);
    assert.equal(calls.dialogs.length, 0);
    assert.equal(calls.messages.at(-1).message, "请先在思源设置中启用加密笔记本");
});

test("tree sorting opens SiYuan's native menu and applies the selected sort mode", async t => {
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    dom.window.siyuan = {languages: {fileNameASC: "原生文件名升序"}, config: {fileTree: {sort: 6}}};
    const root = dom.window.document.createElement("div");
    plugin.mount(root, "dock");
    const view = plugin.views.get(root);
    const doc = {id: "doc", notebookId: "box", path: "/doc.sy", title: "文档", childrenSortMode: 6};
    plugin.store.notebooks = [{id: "box", name: "知识库"}];
    plugin.store.documents.set("box:/doc.sy", doc);
    plugin.store.selection = plugin.store.documentSelection(doc);
    view.renderContext();
    const trigger = root.querySelector(".ct-tree-sort-open");
    assert.equal(trigger.hidden, false);
    trigger.getBoundingClientRect = () => ({left: 12, bottom: 34, width: 20, height: 22});
    const selected = [];
    plugin.store.setGlobalTreeSortMode = async mode => selected.push(mode);

    trigger.click();
    const menu = calls.menus.at(-1);
    assert.equal(menu.id, "card-tree-sort");
    assert.equal(menu.independent, true);
    assert.deepEqual([menu.position.x, menu.position.y, menu.position.w, menu.position.h], [12, 34, 20, 22]);
    assert.equal(menu.position.target, trigger);
    const natural = menu.items.find(item => item.id === "fileNameASC");
    const custom = menu.items.find(item => item.id === "customSort");
    const inherit = menu.items.find(item => item.id === "sortByParent");
    assert.equal(natural.label, "原生文件名升序");
    assert.equal(custom.checked, true);
    assert.equal(Object.hasOwn(custom, "current"), false);
    assert.equal(inherit, undefined);
    assert.equal(menu.items.some(item => item.id === "sortByFiletree" || item.id === "sortByParent"), false);
    await custom.click();
    await new Promise(setImmediate);
    assert.deepEqual(selected, [6]);
    await plugin.onunload();
});

test("tree row spacing updates both views, validates input and survives a reload", async t => {
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const field = host => host.setting.items.find(item => item.title === "文档树行间距").createActionElement();
    const input = field(plugin);
    assert.equal(input.value, "0");
    assert.deepEqual([input.min, input.max, input.step], ["-8", "16", "1"]);
    const roots = ["tab", "dock"].map(host => {
        const root = dom.window.document.createElement("div");
        plugin.mount(root, host);
        return root;
    });
    const change = value => {
        input.value = value;
        input.dispatchEvent(new dom.window.Event("change"));
    };
    const spacing = root => root.style.getPropertyValue("--ct-tree-row-spacing");
    assert.deepEqual(roots.map(spacing), ["0px", "0px"]);
    for (const value of ["16", "0", "-8", "-4"]) {
        change(value);
        assert.deepEqual(roots.map(spacing), [value + "px", value + "px"]);
    }
    for (const invalid of ["", "-9", "17", "1.5"]) {
        change(invalid);
        assert.equal(input.value, "-4");
    }
    await plugin.flushSettings();
    const settings = calls.saved.at(-1).data;
    assert.equal(settings.treeRowSpacing, -4);
    const restored = await pluginFor("mobile", settings);
    t.after(async () => { await restored.plugin.onunload(); restored.dom.window.close(); });
    assert.equal(field(restored.plugin).value, "-4");
    restored.plugin.openWorkspace();
    assert.equal(spacing(restored.calls.dialogs[0].root), "-4px");
});

test("recent document settings control the sidebar sort, title and displayed count", async t => {
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    plugin.store.api.post = async (endpoint, {sortBy}) => {
        assert.equal(endpoint, "/api/storage/getRecentDocs");
        return [null, ...Array.from({length: 30}, (_, index) => ({
            rootID: sortBy + "-" + index, title: "文档 " + index,
        }))];
    };
    const root = dom.window.document.createElement("div");
    plugin.mount(root, "tab");
    await plugin.store.loadRecentDocs();

    const sidebar = root.querySelector(".ct-recent");
    const toggle = sidebar.querySelector(".ct-tree-section-toggle");
    const select = plugin.setting.items.find(item => item.title === "最近文档").createActionElement();
    const count = plugin.setting.items.find(item => item.title === "最近文档数量").createActionElement();
    const rowIds = () => [...sidebar.querySelectorAll(".ct-recent-open")].map(row => row.dataset.recentId);
    assert.equal(count.value, "10");
    assert.deepEqual(rowIds(), Array.from({length: 10}, (_, index) => "viewedAt-" + index));
    assert.equal(sidebar.querySelector("select"), null);
    assert.deepEqual([...select.options].map(option => option.textContent), ["最近浏览", "最近修改"]);
    assert.equal(select.value, "viewedAt");
    assert.equal(toggle.textContent, "最近浏览");

    toggle.click();
    select.value = "updated";
    select.dispatchEvent(new dom.window.Event("change"));
    await new Promise(setImmediate);
    assert.equal(toggle.textContent, "最近修改");
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.deepEqual(rowIds(), Array.from({length: 10}, (_, index) => "updated-" + index));

    count.value = "25";
    count.dispatchEvent(new dom.window.Event("change"));
    assert.deepEqual(rowIds(), Array.from({length: 25}, (_, index) => "updated-" + index));
    count.value = "";
    count.dispatchEvent(new dom.window.Event("change"));
    assert.equal(count.value, "25");
    assert.equal(rowIds().length, 25);
    await plugin.flushSettings();
    const settings = calls.saved.at(-1).data;
    assert.equal(settings.recentSort, "updated");
    assert.equal(settings.recentDocCount, 25);

    const restored = await pluginFor("desktop", settings);
    t.after(async () => { await restored.plugin.onunload(); restored.dom.window.close(); });
    assert.equal(restored.plugin.setting.items.find(item => item.title === "最近文档数量").createActionElement().value, "25");
});

test("automatic tree expansion is opt-in and persists across desktop and mobile", async t => {
    const getToggle = plugin => plugin.setting.items.find(item => item.title === "文档树自动跟随展开").createActionElement();
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const toggle = dom.window.document.body.appendChild(getToggle(plugin));
    assert.equal(toggle.checked, false);
    toggle.click();
    assert.equal(plugin.store.autoExpandTree, true);
    await plugin.flushSettings();
    const mobile = await pluginFor("mobile", calls.saved.at(-1).data);
    t.after(async () => { await mobile.plugin.onunload(); mobile.dom.window.close(); });
    const restored = mobile.dom.window.document.body.appendChild(getToggle(mobile.plugin));
    assert.equal(restored.checked, true);
    restored.click();
    assert.equal(mobile.plugin.store.autoExpandTree, false);
});

test("following the active document tab is opt-in and persists across reloads", async t => {
    const getToggle = plugin => plugin.setting.items.find(item => item.title === "跟随当前页签展开文档树").createActionElement();
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const toggle = dom.window.document.body.appendChild(getToggle(plugin));
    assert.equal(toggle.checked, false);
    toggle.click();
    assert.equal(plugin.store.followActiveTab, true);
    await plugin.flushSettings();
    const mobile = await pluginFor("mobile", calls.saved.at(-1).data);
    t.after(async () => { await mobile.plugin.onunload(); mobile.dom.window.close(); });
    const restored = dom.window.document.body.appendChild(getToggle(mobile.plugin));
    assert.equal(restored.checked, true);
    restored.click();
    assert.equal(mobile.plugin.store.followActiveTab, false);
});

test("restoring the tree on tab switches defaults on and persists independently of tab following", async t => {
    const getToggle = plugin => plugin.setting.items.find(item => item.title === "切换页签时恢复展开状态").createActionElement();
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    assert.equal(plugin.store.followActiveTab, false);
    const toggle = dom.window.document.body.appendChild(getToggle(plugin));
    assert.equal(toggle.checked, true);
    toggle.click();
    assert.equal(plugin.store.restoreTreeAfterTabSwitch, false);
    plugin.store.setFollowActiveTab(true);
    await plugin.flushSettings();
    const mobile = await pluginFor("mobile", calls.saved.at(-1).data);
    t.after(async () => { await mobile.plugin.onunload(); mobile.dom.window.close(); });
    assert.equal(mobile.plugin.store.followActiveTab, true);
    const restored = mobile.dom.window.document.body.appendChild(getToggle(mobile.plugin));
    assert.equal(restored.checked, false);
    restored.click();
    assert.equal(mobile.plugin.store.restoreTreeAfterTabSwitch, true);
    await mobile.plugin.flushSettings();
    assert.equal(mobile.calls.saved.at(-1).data.restoreTreeAfterTabSwitch, true);
});

test("the tree restoration setting hides its whole row until tab following is enabled", async t => {
    for (const frontend of ["desktop", "mobile"]) {
        const {plugin, calls, dom} = await pluginFor(frontend);
        t.after(async () => { await plugin.onunload(); dom.window.close(); });
        const renderSettings = async () => {
            const content = dom.window.document.createElement("div");
            for (const title of ["跟随当前页签展开文档树", "切换页签时恢复展开状态"]) {
                const item = plugin.setting.items.find(item => item.title === title);
                const input = item.createActionElement();
                const row = dom.window.document.createElement("label");
                row.className = "fn__flex b3-label";
                const text = dom.window.document.createElement("div");
                text.textContent = item.title + item.description;
                row.append(text, input);
                content.append(row);
            }
            dom.window.document.body.append(content);
            await Promise.resolve();
            const [follow, restore] = content.querySelectorAll("input");
            return {content, follow, restore, row: restore.closest(".b3-label")};
        };
        const first = await renderSettings();
        assert.equal(first.row.classList.contains("fn__none"), true);
        assert.equal(first.restore.checked, true);

        first.follow.click();
        assert.equal(first.row.classList.contains("fn__none"), false);
        first.restore.click();
        assert.equal(plugin.store.restoreTreeAfterTabSwitch, false);
        first.follow.click();
        assert.equal(first.row.classList.contains("fn__none"), true);
        assert.equal(plugin.store.restoreTreeAfterTabSwitch, false);
        await plugin.flushSettings();
        assert.equal(calls.saved.at(-1).data.followActiveTab, false);
        assert.equal(calls.saved.at(-1).data.restoreTreeAfterTabSwitch, false);

        first.content.remove();
        const reopened = await renderSettings();
        assert.equal(reopened.row.classList.contains("fn__none"), true);
        assert.equal(reopened.restore.checked, false);
        reopened.follow.click();
        assert.equal(reopened.row.classList.contains("fn__none"), false);
        assert.equal(reopened.restore.checked, false);

        reopened.content.remove();
        const enabled = await renderSettings();
        assert.equal(enabled.row.classList.contains("fn__none"), false);
        enabled.follow.click();
        assert.equal(enabled.row.classList.contains("fn__none"), true);
    }
});

test("minimum card entry depth is configurable and persists across reloads", async t => {
    const getSelect = plugin => plugin.setting.items.find(item => item.title === "卡片页进入层级").createActionElement();
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const select = dom.window.document.body.appendChild(getSelect(plugin));
    assert.equal(select.value, "1");
    assert.equal(select.options.length, 10);
    select.value = "3";
    select.dispatchEvent(new dom.window.Event("change"));
    assert.equal(plugin.store.minCardEntryDepth, 3);
    await plugin.flushSettings();
    assert.equal(calls.saved.at(-1).data.minCardEntryDepth, 3);

    const restored = await pluginFor("mobile", calls.saved.at(-1).data);
    t.after(async () => { await restored.plugin.onunload(); restored.dom.window.close(); });
    assert.equal(getSelect(restored.plugin).value, "3");
});

test("current document location defaults to the card entry depth and remembers both fixed modes", async t => {
    const getSelect = plugin => plugin.setting.items.find(item => item.title === "当前文档定位方式").createActionElement();
    const {plugin, calls, dom} = await pluginFor("desktop", {minCardEntryDepth: 4});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const select = getSelect(plugin);
    assert.equal(select.value, "depth");
    assert.deepEqual(Array.from(select.options, option => option.textContent),
        ["按卡片页进入层级定位", "始终定位到文档树", "始终定位到卡片"]);
    for (const mode of ["tree", "card", "depth"]) {
        select.value = mode;
        select.dispatchEvent(new dom.window.Event("change"));
        await plugin.flushSettings();
        assert.equal(calls.saved.at(-1).data.locateMode, mode);
        assert.equal(calls.saved.at(-1).data.minCardEntryDepth, 4);
    }
    const restored = await pluginFor("mobile", calls.saved[0].data);
    t.after(async () => { await restored.plugin.onunload(); restored.dom.window.close(); });
    assert.equal(getSelect(restored.plugin).value, "tree");
});

test("switching SiYuan document tabs follows the tree without changing card selection or editor focus", async t => {
    const {plugin, dom} = await pluginFor("desktop", {followActiveTab: true});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const root = dom.window.document.createElement("div");
    plugin.mount(root, "tab");
    const view = plugin.views.get(root);
    const selection = {id: "old", notebookId: "box", path: "/old.sy", title: "Old"};
    plugin.store.selection = selection;
    const target = {id: "current", notebookId: "box", path: "/parent/current.sy", title: "Current"};
    const located = [];
    const revealed = [];
    plugin.store.locateDocument = async (...args) => {
        located.push(args);
        return target;
    };
    view.focusTreeDocument = (...args) => revealed.push(args);

    plugin.eventBus.emit("switch-protyle", {protyle: {block: {rootID: "current"}, notebookId: "box"}});
    await new Promise(resolve => setTimeout(resolve, 160));

    assert.equal(located.length, 1);
    assert.deepEqual(located[0].slice(0, 2), ["current", "box"]);
    assert.equal(located[0][2].treeOnly, true);
    assert.equal(located[0][2].followTab, true);
    assert.equal(typeof located[0][2].isCurrent, "function");
    assert.equal(located[0][2].isCurrent(), true);
    assert.equal(revealed.length, 1);
    assert.equal(revealed[0][0], target);
    assert.deepEqual({...revealed[0][1]}, {focus: false});
    assert.equal(plugin.store.selection, selection);
});

test("opening a newly created document follows the tree only when tab following is enabled", async t => {
    const {plugin, dom} = await pluginFor("desktop", {followActiveTab: true});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const root = dom.window.document.createElement("div");
    plugin.mount(root, "tab");
    const view = plugin.views.get(root);
    const opened = [];
    const located = [];
    const revealed = [];
    plugin.store.createChild = async () => ({id: "created"});
    plugin.store.locateDocument = async (...args) => {
        located.push(args);
        return {id: "created", notebookId: "box", path: "/parent/created.sy", title: "未命名文档"};
    };
    view.focusTreeDocument = (...args) => revealed.push(args);
    view.actions.open = id => {
        opened.push(id);
        plugin.eventBus.emit("switch-protyle", {protyle: {block: {rootID: id}, notebookId: "box"}});
    };

    await view.createChild({id: "parent", notebookId: "box", path: "/parent.sy", title: "父文档"});
    await new Promise(resolve => setTimeout(resolve, 160));

    assert.deepEqual(opened, ["created"]);
    assert.equal(located.length, 1);
    assert.deepEqual(located[0].slice(0, 2), ["created", "box"]);
    assert.equal(located[0][2].followTab, true);
    assert.equal(revealed.length, 1);
    assert.equal(revealed[0][0].id, "created");
    assert.equal(revealed[0][1].focus, false);

    plugin.store.setFollowActiveTab(false);
    located.length = 0;
    plugin.eventBus.emit("switch-protyle", {protyle: {block: {rootID: "another"}, notebookId: "box"}});
    await new Promise(resolve => setTimeout(resolve, 160));
    assert.equal(located.length, 0);
});

test("tree mode reveals the editor document in the narrow tree without navigating the cards", async t => {
    const {plugin, calls, dom, setActiveEditor} = await pluginFor("desktop", {locateMode: "tree", treeSections: {notebooks: false}});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const {store} = plugin;
    const parent = {id: "a", title: "Parent", notebookId: "box", path: "/a.sy", subFileCount: 1};
    const leaf = {id: "b", title: "Leaf", notebookId: "box", path: "/a/b.sy"};
    store.setNotebooks([{id: "box", name: "Notebook"}]);
    store.api.children = async (_, path) => path === "/" ? [parent] : [leaf];
    store.api.childrenWithMetadata = async (notebook, path, signal, reuse) => ({
        docs: await store.api.children(notebook, path, signal, reuse), effectiveSortMode: null,
    });
    store.api.blockInfo = async () => ({box: "box", path: leaf.path});
    store.api.recentDocs = async () => [];
    store.api.preview = async () => ({content: ""});
    await store.select(store.notebookSelection(store.notebooks[0]));
    const selection = store.selection;
    const root = dom.window.document.body.appendChild(dom.window.document.createElement("div"));
    calls.docks[0].init.call({element: root});
    const view = plugin.views.get(root);
    view.updateLayout(390);
    view.search.value = "Parent";
    view.updateFilter();
    const locate = root.querySelector(".ct-locate-current");
    assert.equal(locate.hidden, true);
    view.setTreeVisible(true);
    assert.equal(locate.hidden, false);
    assert.equal(locate.nextElementSibling, view.mobileOptions);
    assert.equal(view.locateMobile.hidden, true);
    setActiveEditor({protyle: {block: {rootID: leaf.id}, notebookId: "box"}});
    locate.click();
    await new Promise(setImmediate);
    assert.equal(view.treeVisible, true);
    assert.equal(view.tree.hidden, false);
    assert.equal(view.tree.querySelector(".ct-tree-row--target").dataset.treeKey, "box:/a/b.sy");
    assert.equal(store.selection, selection);
    assert.equal(view.search.value, "Parent");
    view.setTreeVisible(false);
    assert.equal(locate.hidden, true);
    assert.equal(view.locateMobile.hidden, false);
    view.updateLayout(960);
    assert.equal(locate.nextElementSibling, view.densityToggle);
    assert.equal(locate.hidden, false);
});

async function focusFixture(t, settings = {}) {
    const host = await pluginFor("desktop", {expanded: ["box:/"], calendar: {enabled: false}, ...settings});
    const {plugin, calls, dom, setActiveEditor} = host;
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const {store} = plugin;
    const {document} = dom.window;
    const docs = ["menu", "cards", "editor"].map(id => ({
        id, notebookId: "box", path: "/" + id + ".sy", title: id, subFileCount: 1,
    }));
    store.setNotebooks([{id: "box", name: "Notebook"}]);
    store.api.childrenWithMetadata = async (notebookId, path) => path === "/" ? docs : [
        {id: "child", notebookId, path: path.slice(0, -3) + "/child.sy", title: "Child"},
    ];
    store.api.blockInfo = async id => ({box: "box", path: "/" + id + ".sy", rootID: id, rootTitle: id});
    store.api.preview = async () => ({content: ""});
    await store.loadBranch("box", "/");
    await store.select(store.documentSelection(docs[1]));
    setActiveEditor({protyle: {block: {rootID: "editor"}, notebookId: "box"}});
    const mount = type => {
        const root = document.body.appendChild(document.createElement("div"));
        plugin.mount(root, type);
        return plugin.views.get(root);
    };
    const command = calls.commands.find(item => item.langKey === "focusDocumentTree");
    assert.equal(command.hotkey, "⌥⌘J");
    return {...host, store, document, mount, focus: command.callback};
}

test("the narrow dock locate button and command use the document's own depth to switch between tree and cards", async t => {
    const {store, mount, calls, setActiveEditor} = await focusFixture(t, {minCardEntryDepth: 4});
    const docs = [];
    for (let depth = 1; depth <= 6; depth++) {
        const id = "d" + depth;
        const path = "/" + [...docs.map(doc => doc.id), id].join("/") + ".sy";
        docs.push({id, notebookId: "box", path, title: id, subFileCount: depth < 6 ? 1 : 0});
    }
    let lookups = 0;
    store.api.blockInfo = async id => {
        lookups++;
        return {box: "box", path: docs.find(doc => doc.id === id).path};
    };
    store.api.childrenWithMetadata = async (_, path) => [docs[docs.findIndex(doc => doc.path === path) + 1]];
    const view = mount("dock");
    view.updateLayout(390);
    view.search.value = "Child";
    view.updateFilter();
    const selection = store.selection;
    const locate = calls.commands.find(item => item.langKey === "locateCurrentDocument").callback;
    const activate = id => setActiveEditor({protyle: {block: {rootID: id}, notebookId: "box"}});
    activate("d2");
    await locate();
    assert.equal(view.treeVisible, true);
    assert.equal(view.tree.querySelector(".ct-tree-row--target")?.dataset.treeKey, "box:/d1/d2.sy");
    assert.equal(store.selection, selection);
    assert.equal(view.search.value, "Child");
    for (const depth of [4, 6]) {
        activate("d" + depth);
        await locate();
        assert.equal(view.treeVisible, false);
        assert.equal(store.selection.id, "d" + (depth - 1));
        assert.equal(view.grid.querySelector(".ct-card--target")?.dataset.docId, "d" + depth);
    }
    for (const depth of [2, 4, 6]) {
        activate("d" + depth);
        view.setTreeVisible(true);
        assert.equal(view.locateCurrent.hidden, false);
        view.locateCurrent.click();
        await new Promise(setImmediate);
        if (depth === 2) {
            assert.equal(view.treeVisible, true);
            assert.equal(view.tree.querySelector(".ct-tree-row--target")?.dataset.treeKey, "box:/d1/d2.sy");
            assert.equal(store.selection.id, "d5");
        } else {
            assert.equal(view.root.dataset.treeVisible, "false");
            assert.equal(view.treePane.hidden, true);
            assert.equal(store.selection.id, "d" + (depth - 1));
            assert.equal(view.grid.querySelector(".ct-card--target")?.dataset.docId, "d" + depth);
        }
    }
    assert.equal(lookups, 6);
    assert.deepEqual(calls.documents, []);
    assert.deepEqual(calls.messages, []);
});

test("fixed location modes apply to both toolbar buttons and the narrow card menu", async t => {
    const {store, mount, calls, setActiveEditor, setAllEditors} = await focusFixture(t, {locateMode: "tree", minCardEntryDepth: 1});
    const view = mount("dock");
    view.updateLayout(960);
    const selection = store.selection;
    await store.focusDocumentTree(selection, {selectDocument: false});
    view.locateCurrent.click();
    await new Promise(setImmediate);
    assert.equal(store.treeFocusRoot, null);
    assert.equal(store.selection, selection);
    assert.equal(view.treeVisible, true);
    assert.equal(view.tree.querySelector(".ct-tree-row--target")?.dataset.treeKey, "box:/editor.sy");

    store.setMinCardEntryDepth(4);
    store.setLocateMode("card");
    view.updateLayout(390);
    view.setTreeVisible(true);
    view.locateCurrent.click();
    await new Promise(setImmediate);
    assert.equal(view.treeVisible, false);
    assert.equal(view.treePane.hidden, true);
    assert.equal(store.selection.path, "/");
    assert.equal(view.grid.querySelector(".ct-card--target")?.dataset.docId, "editor");

    store.setLocateMode("tree");
    setActiveEditor(null);
    setAllEditors([{protyle: {block: {rootID: "menu"}, model: {parent: {headElement: {dataset: {activetime: "1"}}}}}}]);
    view.locateMobile.click();
    await new Promise(setImmediate);
    assert.equal(view.treeVisible, true);
    assert.equal(view.tree.querySelector(".ct-tree-row--target")?.dataset.treeKey, "box:/menu.sy");
    assert.deepEqual(calls.messages, []);
});

test("manual locate reveals a hidden notebook section in the visible panel without changing its preference", async t => {
    const {store, mount, calls, setActiveEditor} = await focusFixture(t, {
        treeSectionVisibility: {notebooks: false}, minCardEntryDepth: 2,
    });
    const tab = mount("tab");
    tab.root.hidden = true;
    const dock = mount("dock");
    dock.updateLayout(390);
    const locate = calls.commands.find(item => item.langKey === "locateCurrentDocument").callback;
    await locate();
    assert.equal(dock.treeSections.notebooks.hidden, false);
    assert.equal(dock.tree.querySelector(".ct-tree-row--target")?.dataset.treeKey, "box:/editor.sy");
    assert.equal(store.settings().treeSectionVisibility.notebooks, false);
    assert.equal(tab.treeSections.notebooks.hidden, true);
    assert.equal(calls.workspaces.length, 0);
    dock.setTreeVisible(false);
    assert.equal(dock.treeSections.notebooks.hidden, true);

    dock.root.hidden = true;
    await locate();
    assert.equal(calls.workspaces.length, 1);
    setActiveEditor(null);
    tab.root.hidden = false;
    calls.workspaces[0].afterOpen({element: tab.root});
    await new Promise(setImmediate);
    assert.equal(tab.tree.querySelector(".ct-tree-row--target")?.dataset.treeKey, "box:/editor.sy");
    assert.deepEqual(calls.messages, []);
});

test("the focus shortcut uses the open tree row menu before the card path or editor", async t => {
    const {store, mount, focus, calls} = await focusFixture(t);
    const view = mount("dock");
    view.setTreeVisible(true);
    const trigger = view.tree.querySelector('[data-tree-key="box:/menu.sy"] .ct-tree-menu');
    trigger.click();
    assert.equal(view.contextMenu.hidden, false);
    await focus();
    assert.equal(store.treeFocusRoot.id, "menu");
    assert.equal(view.contextMenu.hidden, true);
    assert.equal(view.treeMenuDoc, null);
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(store.selection.id, "cards");
    assert.equal(calls.workspaces.length, 0);
    view.tree.querySelector('[data-tree-key="box:/menu/child.sy"] .ct-tree-menu').click();
    await focus();
    assert.equal(store.treeFocusRoot.id, "child", "an open row menu overrides the visible focus");
    await focus();
    assert.equal(store.treeFocusRoot, null);
    view.tree.querySelector('[data-tree-key="box:/menu.sy"] .ct-tree-menu').click();
    view.hideContextMenu();
    view.scroller.focus();
    await focus();
    assert.equal(store.treeFocusRoot.id, "cards");
});

test("an active card tab focuses its parent and keeps filters, scroll and cards intact", async t => {
    const {store, mount, focus, setActiveTab} = await focusFixture(t);
    const view = mount("tab");
    setActiveTab({model: {element: view.root}});
    view.setTreeVisible(false);
    view.search.value = "Child";
    view.updateFilter();
    view.scroller.scrollTop = 67;
    const card = view.grid.querySelector(".ct-card");
    assert.ok(card);
    await focus({focus: "global"});
    assert.equal(store.treeFocusRoot.id, "cards");
    assert.equal(view.treeVisible, true);
    assert.equal(view.query, "Child");
    assert.equal(view.scroller.scrollTop, 67);
    assert.equal(view.grid.querySelector(".ct-card"), card);
    await focus({focus: "global"});
    assert.equal(store.treeFocusRoot, null);
    assert.equal(view.treeVisible, true);
    assert.equal(view.scroller.scrollTop, 67);
    assert.equal(view.grid.querySelector(".ct-card"), card);
});

test("a visible focused dock exits from the editor and restores the tree without stealing focus", async t => {
    const {store, mount, focus, document, calls} = await focusFixture(t);
    const dock = mount("dock");
    dock.setTreeVisible(true);
    const sidebar = dock.treePane.querySelector(".ct-sidebar-scroll");
    sidebar.scrollTop = 81;
    const expanded = [...store.expanded];
    const editor = document.body.appendChild(document.createElement("textarea"));
    editor.className = "protyle";
    editor.focus();
    await focus({focus: "editor"});
    assert.equal(store.treeFocusRoot.id, "editor");
    sidebar.scrollTop = 11;
    await focus({focus: "editor", protyle: {block: {rootID: "other"}, notebookId: "box"}});
    assert.equal(store.treeFocusRoot, null);
    assert.deepEqual([...store.expanded], expanded);
    assert.equal(sidebar.scrollTop, 81);
    assert.equal(dock.treeVisible, true);
    assert.equal(store.selection.id, "cards");
    assert.equal(document.activeElement, editor);
    assert.equal(calls.workspaces.length, 0);
    assert.deepEqual(calls.messages, []);
});

test("only a revealed floating dock can exit focus, even with no active editor", async t => {
    const {store, mount, focus, document, calls, setActiveEditor} = await focusFixture(t);
    const dock = mount("dock");
    dock.setTreeVisible(true);
    const panel = document.body.appendChild(document.createElement("div"));
    panel.className = "layout--float";
    panel.append(dock.root);
    const tab = mount("tab");
    tab.setTreeVisible(true);
    tab.root.classList.add("fn__none");
    await store.focusDocumentTree(store.selection);
    // During the closing transition the panel is still painted, but SiYuan has requested opacity 0.
    dock.root.checkVisibility = () => true;
    panel.style.opacity = "0";
    await focus({focus: "editor"});
    assert.equal(store.treeFocusRoot.id, "editor");
    await focus({focus: "editor", protyle: {block: {rootID: "other"}, notebookId: "box"}});
    assert.equal(store.treeFocusRoot.id, "other");
    assert.equal(store.selection.id, "cards");
    assert.equal(calls.workspaces.length, 0);
    assert.equal(panel.style.opacity, "0");
    panel.style.opacity = "1";
    setActiveEditor(null);
    await focus();
    assert.equal(store.treeFocusRoot, null);
    assert.equal(panel.style.opacity, "1");
    assert.equal(dock.treeVisible, true);
    assert.equal(calls.workspaces.length, 0);
    assert.deepEqual(calls.messages, []);
});

test("holding a remapped focus shortcut toggles only once per press", async t => {
    const {store, mount, focus, dom, document} = await focusFixture(t);
    mount("dock").setTreeVisible(true);
    let result;
    dom.window.addEventListener("keydown", () => { result = focus({source: "shortcut", focus: "editor"}); });
    const press = repeat => {
        document.body.dispatchEvent(new dom.window.KeyboardEvent("keydown", {key: "k", repeat, bubbles: true}));
        return result;
    };
    await press(false);
    assert.equal(store.treeFocusRoot.id, "editor");
    await press(true);
    assert.equal(store.treeFocusRoot.id, "editor");
    await press(false);
    assert.equal(store.treeFocusRoot, null);
    await press(true);
    assert.equal(store.treeFocusRoot, null);
    await focus({source: "commandPanel"});
    assert.equal(store.treeFocusRoot.id, "editor");
});

test("the focused pane distinguishes a compact card dock from the active document tab", async t => {
    const {store, mount, focus, document, setActiveTab, calls} = await focusFixture(t);
    const dock = mount("dock");
    dock.updateLayout(380);
    const hidden = mount("tab");
    hidden.root.classList.add("fn__none");
    const editor = document.body.appendChild(document.createElement("div"));
    editor.className = "protyle";
    editor.tabIndex = 0;
    setActiveTab({model: {editor: {protyle: {block: {rootID: "split"}, notebookId: "box"}}}});
    dock.scroller.focus();
    await focus({focus: "dock", dock: dock.root});
    assert.equal(store.treeFocusRoot.id, "cards");
    assert.equal(dock.treeVisible, true);
    dock.setTreeVisible(false);
    editor.focus();
    await focus();
    assert.equal(store.treeFocusRoot.id, "split");
    assert.equal(store.selection.id, "cards");
    assert.equal(document.activeElement, editor);
    assert.equal(dock.treeVisible, true);
    assert.equal(calls.workspaces.length, 0);
});

test("a native tree More menu targets its own row and cannot mask the editor once closed", async t => {
    const {store, mount, focus, document, dom} = await focusFixture(t);
    const view = mount("tab");
    const tree = document.body.appendChild(document.createElement("div"));
    tree.className = "sy__file";
    tree.innerHTML = '<ul data-url="box"><li data-type="navigation-file" data-node-id="menu">' +
        '<span class="b3-list-item__text">menu</span><button data-type="more-file"></button></li></ul>';
    const menu = {
        data: tree.querySelector("button"), element: document.createElement("div"),
        remove() { this.element.classList.add("fn__none"); },
    };
    menu.element.dataset.from = "tree-doc";
    dom.window.siyuan = {menus: {menu}};
    await store.focusDocumentTree(store.selection);
    await focus();
    assert.equal(store.treeFocusRoot.id, "menu");
    assert.equal(store.selection.id, "menu");
    assert.ok(menu.element.classList.contains("fn__none"));
    await focus();
    assert.equal(store.treeFocusRoot, null);
    await focus();
    assert.equal(store.treeFocusRoot.id, "editor");
    assert.equal(view.treeVisible, true);
});

test("editor focus stays in the background when every card view is hidden", async t => {
    const {store, mount, focus, calls} = await focusFixture(t, {treeVisibility: {"tab-wide": false}});
    const dock = mount("dock");
    dock.root.hidden = true;
    const tab = mount("tab");
    tab.root.classList.add("fn__none");
    const expanded = [...store.expanded];
    await focus({focus: "editor", protyle: {block: {rootID: "root", id: "block"}, notebookId: "box"}});
    assert.equal(calls.workspaces.length, 0);
    assert.equal(store.treeFocusRoot.id, "root");
    assert.equal(store.selection.id, "cards");
    assert.equal(dock.root.hidden, true);
    assert.equal(tab.root.classList.contains("fn__none"), true);
    assert.equal(tab.treeVisible, false);
    assert.deepEqual(calls.documents, []);
    assert.deepEqual(calls.messages, []);
    store.exitTreeFocus();
    assert.deepEqual([...store.expanded], expanded);
});

test("the focus shortcut never opens a workspace when no card view has been mounted", async t => {
    const {store, focus, calls, plugin} = await focusFixture(t);
    await focus({focus: "editor"});
    assert.equal(store.treeFocusRoot.id, "editor");
    assert.equal(store.selection.id, "cards");
    assert.equal(plugin.views.size, 0);
    assert.equal(calls.workspaces.length, 0);
    assert.deepEqual(calls.dialogs, []);
    assert.deepEqual(calls.documents, []);
    assert.deepEqual(calls.messages, []);
});

test("invalid focus targets leave the current focus alone and never open the workspace", async t => {
    const {store, focus, setActiveEditor, calls} = await focusFixture(t);
    await store.focusDocumentTree(store.selection);
    setActiveEditor(null);
    await focus();
    assert.match(calls.messages.at(-1).message, /没有可聚焦/);
    setActiveEditor({protyle: {block: {rootID: "locked"}, notebookId: "closed"}});
    store.api.blockInfo = async () => ({box: "closed", path: "/locked.sy", rootID: "locked"});
    await focus();
    assert.match(calls.messages.at(-1).message, /已解锁/);
    assert.equal(store.treeFocusRoot.id, "cards");
    assert.equal(calls.workspaces.length, 0);
});

test("current-document locate, rename, delete confirmation and native-menu actions use SiYuan APIs", async t => {
    const {plugin, calls, dom, setActiveEditor} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });

    assert.ok(calls.commands.some(command => command.langKey === "locateCurrentDocument"));
    setActiveEditor({protyle: {block: {rootID: "doc-id"}, notebookId: "box"}});
    const located = [];
    const target = {id: "doc-id", notebookId: "box", path: "/doc.sy", title: "文档"};
    plugin.store.locateDocument = async (id, notebookId) => {
        assert.equal(id, "doc-id");
        assert.equal(notebookId, "box");
        return target;
    };
    await plugin.locateCurrentDocument({focusCard: doc => located.push(doc)});
    assert.deepEqual(located, [target]);

    const renamed = [];
    plugin.store.renameDocument = async (doc, title) => renamed.push([doc.id, title]);
    plugin.renameDocument(target);
    const input = calls.inputDialogs.at(-1);
    assert.equal(input.value, "文档");
    let dialogDestroyed = false;
    await input.onConfirm(" 新标题 ", {destroy() { dialogDestroyed = true; }});
    assert.deepEqual(renamed, [["doc-id", "新标题"]]);
    assert.equal(dialogDestroyed, true);

    const deleted = [];
    plugin.store.deleteDocument = async doc => deleted.push(doc.id);
    plugin.confirmDeleteDocument(target);
    const confirmation = calls.confirmations.at(-1);
    assert.match(confirmation[1], /「文档」及其所有子文档/);
    assert.deepEqual(deleted, []);
    assert.equal(confirmation[4], true);
    await confirmation[2]();
    assert.deepEqual(deleted, ["doc-id"]);

    const root = dom.window.document.createElement("div");
    plugin.mount(root, "dock");
    await plugin.views.get(root).actions.nativeMenu(target, {x: 24, y: 48});
    const nativeMenu = calls.nativeMenus.at(-1);
    assert.deepEqual([nativeMenu.position.x, nativeMenu.position.y], [24, 48]);
    assert.deepEqual(Array.from(nativeMenu.items, item => `${item.notebookId}:${item.id}`), ["box:doc-id"]);

    dom.window.siyuan = {config: {fileTree: {boxDocEnabled: true}}};
    plugin.store.notebooks = [{id: "box", name: "笔记本"}];
    plugin.store.emit({tree: true});
    const view = plugin.views.get(root);
    const rootItems = view.contextItems({id: "", notebookId: "box", path: "/", title: "笔记本"}, false, false);
    assert.equal(rootItems.some(item => item.action === "notebook-document-menu"), false);
    await view.actions.nativeMenu({id: "", notebookId: "box"}, {x: 30, y: 45});
    const [item] = calls.nativeMenus.at(-1).items;
    assert.equal(item.notebookId, "box");
    assert.equal(item.id, undefined);
});

test("the mobile delete menu honors a later fetch guard and closes quietly on cancellation", async t => {
    const {plugin, calls, dom, setFetch} = await pluginFor("mobile");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    plugin.openWorkspace();
    const root = calls.dialogs[0].root;
    const view = plugin.views.get(root);
    const doc = {id: "note", notebookId: "box", path: "/note.sy", title: "文档"};
    const confirmDeletion = () => {
        view.showContextMenu(doc, new dom.window.MouseEvent("contextmenu"));
        root.querySelector('[data-menu-action="delete"]').click();
        return calls.confirmations.at(-1)[2]();
    };
    const requests = [];
    let refreshes = 0;
    plugin.store.refresh = async () => { refreshes++; };
    setFetch(async (url, options) => {
        requests.push([url, JSON.parse(options.body)]);
        throw new dom.window.DOMException("Canceled", "AbortError");
    });
    assert.equal(await confirmDeletion(), undefined);
    assert.deepEqual(requests, [["/api/filetree/removeDoc", {notebook: "box", path: "/note.sy"}]]);
    assert.equal(refreshes, 0);
    assert.deepEqual(calls.messages, []);

    setFetch(async () => { throw new Error("Offline"); });
    assert.equal(await confirmDeletion(), false);
    assert.deepEqual(calls.messages, [{message: "删除失败：Offline", type: "error"}]);
    assert.equal(refreshes, 0);

    setFetch(async () => ({ok: true, json: async () => ({code: 0, data: null})}));
    await confirmDeletion();
    assert.equal(refreshes, 1);
    assert.deepEqual(calls.messages.at(-1), {message: "文档已删除", type: "info"});
});

test("document operations remain available on hosts without the native menu API", async t => {
    const {plugin, dom} = await pluginFor("desktop", {}, undefined, false);
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const root = dom.window.document.createElement("div");
    plugin.mount(root, "dock");
    const {actions} = plugin.views.get(root);
    assert.equal(actions.nativeMenu, undefined);
    assert.equal(typeof actions.rename, "function");
    assert.equal(typeof actions.delete, "function");
});

test("desktop and compact card heights save independently from settings", async t => {
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const element = dom.window.document.createElement("div");
    calls.docks[0].init.call({element});
    const input = plugin.setting.items.find(item => item.title === "卡片高度上限").createActionElement();
    assert.equal(input.min, "100");
    assert.equal(input.value, "300");
    input.value = "100";
    assert.equal(input.checkValidity(), true);
    input.dispatchEvent(new dom.window.Event("input"));
    plugin.setting.options.confirmCallback();
    assert.equal(element.style.getPropertyValue("--ct-card-height"), "100px");
    const compactInput = plugin.setting.items.find(item => item.title === "窄屏卡片高度上限").createActionElement();
    assert.equal(compactInput.min, "100");
    assert.equal(compactInput.value, "180");
    compactInput.value = "140";
    compactInput.dispatchEvent(new dom.window.Event("input"));
    plugin.setting.options.confirmCallback();
    assert.equal(element.style.getPropertyValue("--ct-card-height"), "100px");
    await plugin.flushSettings();
    const saved = calls.saved.at(-1).data;
    assert.equal(saved.cardHeight, 100);
    assert.equal(saved.compactCardHeight, 140);

    const restored = await pluginFor("mobile", saved);
    t.after(async () => { await restored.plugin.onunload(); restored.dom.window.close(); });
    const mobileElement = restored.dom.window.document.createElement("div");
    restored.calls.docks[0].init.call({element: mobileElement});
    assert.equal(mobileElement.style.getPropertyValue("--ct-card-height"), "140px");
});

test("card title line limits apply immediately and persist through settings", async t => {
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const element = dom.window.document.createElement("div");
    plugin.mount(element, "dock");
    const setting = plugin.setting.items.find(item => item.title === "卡片标题行数");
    const select = setting.createActionElement();
    assert.equal(select.value, "auto");
    assert.deepEqual(Array.from(select.options, option => option.value), ["auto", "1", "2", "3"]);
    select.value = "3";
    select.dispatchEvent(new dom.window.Event("change"));
    assert.equal(element.style.getPropertyValue("--ct-title-lines-setting"), "3");
    await plugin.flushSettings();
    assert.equal(calls.saved.at(-1).data.cardTitleLines, "3");
    select.value = "auto";
    select.dispatchEvent(new dom.window.Event("change"));
    assert.equal(element.style.getPropertyValue("--ct-title-lines-setting"), "");
});

test("a reloaded plugin remounts retained workspace tabs after its dock is already open", async t => {
    const initial = await pluginFor("desktop", {desktopFontSize: 12});
    const {dom} = initial;
    const root = () => dom.window.document.body.appendChild(dom.window.document.createElement("div"));
    const tabs = [{element: root()}, {element: root()}];
    for (const tab of tabs) initial.calls.tabs[0].init.call(tab);
    await initial.plugin.onunload();
    for (const tab of tabs) assert.equal(tab.element.childElementCount, 0);

    const {plugin, calls} = await pluginFor("desktop", {desktopFontSize: 15}, dom);
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const dock = root();
    calls.docks[0].init.call({element: dock});
    plugin.getOpenedTab = () => ({"card-workspace": tabs});
    plugin.onLayoutReady();
    plugin.onLayoutReady();
    assert.deepEqual(calls.mounts, ["dock", "tab", "tab"]);
    for (const tab of tabs) {
        assert.ok(tab.element.querySelector(".ct-toolbar"));
        assert.equal(tab.element.style.getPropertyValue("--ct-font-size"), "15px");
    }
    tabs[0].destroy();
    assert.equal(plugin.views.has(tabs[0].element), false);
    assert.equal(tabs[0].element.childElementCount, 0);
    assert.deepEqual(calls.unmounts, [tabs[0].element]);
    assert.ok(tabs[1].element.querySelector(".ct-toolbar"));
    assert.ok(dock.querySelector(".ct-toolbar"));
});

test("workspace tree or card view survives plugin reload independently by width", async t => {
    const initial = await pluginFor("desktop");
    t.after(async () => { await initial.plugin.onunload(); initial.dom.window.close(); });
    const element = initial.dom.window.document.body.appendChild(initial.dom.window.document.createElement("div"));
    initial.calls.tabs[0].init.call({element});
    const firstView = initial.plugin.views.get(element);
    assert.equal(element.dataset.treeVisible, "true");
    element.querySelector(".ct-tree-toggle").click();
    assert.equal(element.dataset.treeVisible, "false");

    firstView.updateLayout(560);
    assert.equal(element.dataset.treeVisible, "false");
    element.querySelector(".ct-tree-toggle").click();
    assert.equal(element.dataset.treeVisible, "true");
    assert.deepEqual({...initial.plugin.store.settings().treeVisibility}, {"tab-wide": false, "tab-narrow": true});

    await initial.plugin.onunload();
    const restored = await pluginFor("desktop", initial.calls.saved.at(-1).data);
    t.after(async () => { await restored.plugin.onunload(); restored.dom.window.close(); });
    const restoredElement = restored.dom.window.document.body.appendChild(restored.dom.window.document.createElement("div"));
    restored.calls.tabs[0].init.call({element: restoredElement});
    assert.equal(restoredElement.dataset.treeVisible, "false");
    restored.plugin.views.get(restoredElement).updateLayout(560);
    assert.equal(restoredElement.dataset.treeVisible, "true");
});

test("bookmark navigation and collapsed groups survive plugin reload", async t => {
    const bookmarkGroups = [
        {id: "root", parentId: null, name: "收藏", docs: []},
        {id: "nested", parentId: "root", name: "资料", docs: ["note"]},
    ];
    const mountTab = async ({plugin, calls, dom}) => {
        const {store} = plugin;
        store.start = Object.getPrototypeOf(store).start.bind(store);
        store.api.notebooks = async () => [{id: "box", name: "知识库"}];
        store.api.children = async () => [];
        store.api.pinnedDocs = store.api.recentDocs = async () => [];
        store.api.blockInfo = async id => ({rootID: id, rootTitle: "收藏文档", box: "box", path: "/note.sy"});
        store.api.preview = async () => ({content: "<p>摘要</p>"});
        const element = dom.window.document.body.appendChild(dom.window.document.createElement("div"));
        calls.tabs[0].init.call({element});
        await plugin.storeStartPromise;
        await new Promise(setImmediate);
        return element;
    };
    const arrow = root => root.querySelector('[data-bookmark-group="root"]').previousElementSibling;
    const initial = await pluginFor("desktop", {bookmarkGroups});
    const root = await mountTab(initial);
    arrow(root).click();
    const groupLabel = root.querySelector('[data-bookmark-group="nested"]');
    groupLabel.nextElementSibling.click();
    const iconAction = root.querySelector('[data-menu-action="bookmark-icon"]');
    iconAction.click();
    const picker = initial.calls.emojiPickers.at(-1);
    assert.equal(picker.position.target, groupLabel.nextElementSibling);
    picker.selectedCB("1f4da");
    assert.equal(root.querySelector('[data-bookmark-group="nested"] .ct-tree-icon').textContent, "📚");
    root.querySelector('[data-bookmark-group="nested"]').click();
    arrow(root).click();
    await initial.plugin.onunload();
    initial.dom.window.close();
    const saved = initial.calls.saved.at(-1).data;
    assert.equal(saved.activeBookmarkGroupId, "nested");
    assert.equal(saved.bookmarkGroups[1].icon, "1f4da");
    assert.deepEqual(Array.from(saved.expandedBookmarkGroups), []);

    const restored = await pluginFor("desktop", saved);
    t.after(async () => { await restored.plugin.onunload(); restored.dom.window.close(); });
    const remounted = await mountTab(restored);
    assert.equal(remounted.querySelector(".ct-crumb-current .ct-context-text").textContent, "资料");
    assert.equal(remounted.querySelector(".ct-crumb-current .ct-tree-icon").textContent, "📚");
    assert.equal(remounted.querySelector('[data-doc-id="note"] .ct-card-title').textContent, "收藏文档");
    assert.equal(arrow(remounted).getAttribute("aria-expanded"), "false");

    arrow(remounted).click();
    remounted.querySelector('[data-bookmark-group="nested"]').nextElementSibling.click();
    remounted.querySelector('[data-menu-action="bookmark-icon"]').click();
    restored.calls.emojiPickers.at(-1).selectedCB("");
    assert.ok(remounted.querySelector('[data-bookmark-group="nested"] use[href="#iconFolder"]'));
    await restored.plugin.store.select(restored.plugin.store.notebookSelection(restored.plugin.store.notebooks[0]));
    const settings = restored.plugin.store.settings();
    assert.equal(settings.activeBookmarkGroupId, null);
    assert.deepEqual(Array.from(settings.expandedBookmarkGroups), ["root"]);
    remounted.querySelector(".ct-collapse").click();
    assert.deepEqual(Array.from(restored.plugin.store.settings().expandedBookmarkGroups), ["root"]);
    remounted.querySelector(".ct-collapse-tree").click();
    assert.deepEqual(Array.from(restored.plugin.store.settings().expandedBookmarkGroups), []);
});

test("layout readiness retries only the active saved workspace tab before its model exists", async t => {
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    plugin.name = "siyuan-plugin-card-tree";
    plugin.getOpenedTab = () => ({});
    const {document} = dom.window;
    document.body.innerHTML = `
        <section class="layout__wnd--active"><ul class="layout-tab-bar">
            <li class="item--focus" data-type="tab-header" data-id="active"></li>
        </ul></section>
        <section><ul class="layout-tab-bar">
            <li class="item--focus" data-type="tab-header" data-id="background"></li>
        </ul></section>`;
    const [active, background] = document.querySelectorAll("li");
    active.innerHTML = background.innerHTML = '<svg class="item__graphic"><use href="#iconFiles"></use></svg>';
    const savedTab = {instance: "Custom", customModelType: plugin.name + "card-workspace"};
    background.dataset.initdata = JSON.stringify(savedTab);
    let backgroundClicks = 0;
    background.addEventListener("click", () => backgroundClicks++);
    let activeClicks = 0;
    const opened = {element: document.body.appendChild(document.createElement("div"))};
    active.addEventListener("click", () => {
        activeClicks++;
        calls.tabs[0].init.call(opened);
        active.removeAttribute("data-initdata");
    });
    active.dataset.initdata = JSON.stringify({...savedTab, customModelType: "another-plugin"});
    plugin.onLayoutReady();
    assert.equal(activeClicks, 0);
    assert.equal(active.querySelector("use").getAttribute("href"), "#iconFiles");
    assert.equal(background.querySelector("use").getAttribute("href"), "#" + PLUGIN_ICON);
    active.dataset.initdata = JSON.stringify(savedTab);
    plugin.onLayoutReady();
    assert.equal(activeClicks, 1);
    assert.equal(active.querySelector("use").getAttribute("href"), "#" + PLUGIN_ICON);
    assert.equal(backgroundClicks, 0);
    assert.ok(opened.element.querySelector(".ct-toolbar"));
});

test("opening an existing workspace from the dock repairs a missing view", async t => {
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const tab = {element: dom.window.document.createElement("div")};
    plugin.openWorkspace();
    calls.workspaces[0].afterOpen();
    calls.workspaces[0].afterOpen(tab);
    assert.ok(tab.element.querySelector(".ct-toolbar"));
    calls.tabs[0].init.call(tab);
    assert.deepEqual(calls.mounts, ["tab"]);
    tab.destroy();
    assert.equal(plugin.views.has(tab.element), false);
});

test("desktop workspaces keep opening notes in the right pane", async () => {
    const {plugin, calls} = await pluginFor("desktop");
    assert.equal(calls.tabs.length, 1);
    plugin.views.set({}, {root: {dataset: {host: "tab"}}});
    plugin.openDocument("note");
    plugin.openDocument("dock-note", true);
    assert.deepEqual(calls.documents, [
        {host: "desktop", id: "note", position: "right"},
        {host: "desktop", id: "dock-note", position: undefined},
    ]);
});

test("adding the current document from the workspace falls back to the last active open editor", async t => {
    const {plugin, dom, setActiveEditor, setAllEditors} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const editor = (rootID, time) => ({protyle: {block: {rootID}, model: {parent: {headElement: {dataset: {activetime: time}}}}}});
    const newest = editor("recent-document", "300");
    const oldest = editor("older-document", "100");
    setAllEditors([newest, oldest, {protyle: {block: {rootID: "preview"}}}]);
    assert.equal(plugin.currentBookmarkDocumentId(), "recent-document");
    setActiveEditor(oldest);
    assert.equal(plugin.currentBookmarkDocumentId(), "older-document");
    setActiveEditor(null);
    setAllEditors([oldest]);
    assert.equal(plugin.currentBookmarkDocumentId(), "older-document");
    setAllEditors([]);
    assert.equal(plugin.currentBookmarkDocumentId(), undefined);
});

test("the editor block menu saves block IDs to the same bookmark groups as documents", async t => {
    const {plugin, calls, dom} = await pluginFor("desktop", {treeSections: {bookmarks: false}});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const block = dom.window.document.createElement("div");
    block.dataset.nodeId = "selected-block";
    const entries = (blockElements = [block]) => {
        const items = [];
        plugin.eventBus.emit("click-blockicon", {blockElements, menu: {addItem: item => items.push(item)}});
        return items;
    };
    assert.deepEqual(entries([block, block]), []);
    assert.deepEqual(entries([dom.window.document.createElement("div")]), []);
    entries()[0].click();
    assert.equal(calls.inputDialogs.at(-1).title, "新建书签组并添加块");
    let closed = false;
    calls.inputDialogs.at(-1).onConfirm("索引", {destroy: () => { closed = true; }});
    assert.equal(closed, true);
    assert.equal(plugin.store.treeSections.bookmarks, true);
    const group = plugin.store.bookmarkGroups[0];
    const child = plugin.store.createBookmarkGroup("<资料>", group.id);
    plugin.store.setBookmark(child.id, "whole-doc", true);

    const [existing, nested] = entries()[0].submenu;
    assert.equal(existing.disabled, true);
    assert.equal(nested.label, "索引 / &lt;资料&gt;");
    nested.click();
    assert.equal(entries()[0].submenu[1].disabled, true);
    assert.equal(calls.inputDialogs.length, 1);
    const titleEntries = () => {
        const items = [];
        plugin.eventBus.emit("click-editortitleicon", {data: {id: "focused-block", rootID: "root-document"},
            menu: {addItem: item => items.push(item)}});
        return items;
    };
    titleEntries()[0].submenu[1].click();
    await plugin.flushSettings();
    const saved = calls.saved.at(-1);
    assert.equal(saved.name, "settings.json");
    assert.deepEqual(Array.from(saved.data.bookmarkGroups[1].docs), ["whole-doc", "selected-block", "root-document"]);

    await plugin.onunload();
    assert.deepEqual(entries(), []);
    assert.deepEqual(titleEntries(), []);
});

test("block bookmarks open the target with context or focus mode on desktop and mobile", async t => {
    for (const frontend of ["desktop", "mobile"]) {
        const {plugin, calls, dom} = await pluginFor(frontend);
        t.after(async () => { await plugin.onunload(); dom.window.close(); });
        plugin.store.api.blockFold = async id => ({isFolded: id === "hidden-block"});
        await plugin.openBookmarkBlock("visible-block", true);
        await plugin.openBookmarkBlock("hidden-block", true);
        const mobile = frontend === "mobile";
        assert.deepEqual(calls.documents.map(doc => ({...doc, action: Array.from(doc.action)})), [
            {host: frontend, id: "visible-block", action: ["cb-get-hl", "cb-get-context", "cb-get-rootscroll"],
                ...(mobile ? {scrollPosition: "start"} : {position: undefined, zoomIn: false})},
            {host: frontend, id: "hidden-block", action: mobile ? ["cb-get-hl", "cb-get-all"] : ["cb-get-hl"],
                ...(mobile ? {scrollPosition: "start"} : {position: undefined, zoomIn: true})},
        ]);
    }
});

test("the separate hover switch is on by default, applies immediately and survives other setting saves", async t => {
    const selection = {notebookId: "box", path: "/saved.sy", id: "saved", title: "已保存的选择"};
    const {plugin, calls, dom} = await pluginFor("desktop", {selection});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const toggle = plugin.setting.items.find(item => item.title === "文档树悬停内容预览").createActionElement();
    assert.equal(toggle.checked, true);
    assert.equal(plugin.hoverPreview.enabled, true);
    toggle.checked = true;
    toggle.dispatchEvent(new dom.window.Event("change"));
    assert.equal(plugin.hoverPreview.enabled, true);
    plugin.store.setCardHeight(400);
    await plugin.flushSettings();
    assert.equal(calls.saved.at(-1).data.hoverPreviewEnabled, true);
    assert.equal(calls.saved.at(-1).data.selection, selection);
    toggle.checked = false;
    toggle.dispatchEvent(new dom.window.Event("change"));
    assert.equal(plugin.hoverPreview.enabled, false);
    await plugin.flushSettings();
    assert.equal(calls.saved.at(-1).data.hoverPreviewEnabled, false);
});

test("the new child button switch is enabled by default and persists", async t => {
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const toggle = plugin.setting.items.find(item => item.title === "显示新建子文档按钮").createActionElement();
    assert.equal(toggle.checked, true);
    toggle.checked = false;
    toggle.dispatchEvent(new dom.window.Event("change"));
    assert.equal(plugin.store.showCreateChildButton, false);
    await plugin.flushSettings();
    assert.equal(calls.saved.at(-1).data.showCreateChildButton, false);
});

test("an explicitly disabled hover preference is preserved on reload", async t => {
    const {plugin, dom} = await pluginFor("desktop", {hoverPreviewEnabled: false});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    assert.equal(plugin.hoverPreview.enabled, false);
    const toggle = plugin.setting.items.find(item => item.title === "文档树悬停内容预览").createActionElement();
    assert.equal(toggle.checked, false);
});

test("saved hover preference works without card views and content events invalidate it", async t => {
    const {plugin, dom} = await pluginFor("browser-desktop", {hoverPreviewEnabled: true});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    assert.equal(plugin.views.size, 0);
    assert.equal(plugin.hoverPreview.enabled, true);
    const document = dom.window.document;
    document.body.innerHTML = '<div class="sy__file"><li data-type="navigation-file" data-node-id="doc"><span class="b3-list-item__text">文档</span></li></div><div id="tooltip"></div>';
    const target = document.querySelector("span");
    const tooltipElement = document.getElementById("tooltip");
    for (const [type, detail] of [["ws-main", {cmd: "transactions"}], ["ws-main", {cmd: "lockNotebook"}], ["sync-end"], ["closed-notebook"]]) {
        plugin.hoverPreview.cache.set(":doc", {time: Date.now(), preview: {excerpt: "正文摘要"}});
        const show = {target, tooltipElement, message: "文档信息"};
        plugin.eventBus.emit("before-show-tooltip", show);
        tooltipElement.innerHTML = show.message;
        await new Promise(resolve => setImmediate(resolve));
        assert.match(tooltipElement.textContent, /正文摘要/);
        plugin.eventBus.emit(type, detail);
        assert.equal(plugin.hoverPreview.cache.size, 0);
        assert.equal(tooltipElement.textContent, "文档信息");
    }
});

test("mobile preserves the preference but disables the mouse hover feature", async t => {
    const {plugin, dom} = await pluginFor("mobile", {hoverPreviewEnabled: true});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const toggle = plugin.setting.items.find(item => item.title === "文档树悬停内容预览").createActionElement();
    assert.equal(toggle.checked, true);
    assert.equal(toggle.disabled, true);
    assert.equal(plugin.hoverPreview.enabled, false);
    assert.equal(plugin.store.settings().hoverPreviewEnabled, true);
});


test("card outlines are opt-in and the chosen color survives reload", async t => {
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const action = plugin.setting.items.find(item => item.title === "卡片边线").createActionElement();
    dom.window.document.body.append(action);
    const [toggle, color] = action.querySelectorAll("input");
    assert.equal(toggle.checked, false);
    assert.equal(color.disabled, true);
    toggle.click();
    assert.equal(color.disabled, false);
    color.value = "#357683";
    color.dispatchEvent(new dom.window.Event("change"));
    await plugin.flushSettings();
    const restored = await pluginFor("mobile", calls.saved.at(-1).data);
    t.after(async () => { await restored.plugin.onunload(); restored.dom.window.close(); });
    const restoredAction = restored.plugin.setting.items.find(item => item.title === "卡片边线").createActionElement();
    restored.dom.window.document.body.append(restoredAction);
    const [restoredToggle, restoredColor] = restoredAction.querySelectorAll("input");
    assert.equal(restoredToggle.checked, true);
    assert.equal(restoredColor.value, "#357683");
    restoredToggle.click();
    assert.equal(restoredColor.disabled, true);
    assert.equal(restored.plugin.store.settings().cardBorderEnabled, false);
    assert.equal(restored.plugin.store.settings().cardBorderColor, "#357683");
});


test("SiYuan storage and sync notifications update the sidebar without resaving bookmarks", async t => {
    const initial = {id: "reading", name: "旧分组", parentId: null, docs: ["old"]};
    const {plugin, calls, dom, setStoredSettings} = await pluginFor("desktop", {
        bookmarkGroups: [initial], expandedBookmarkGroups: [initial.id], activeBookmarkGroupId: initial.id,
    });
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const element = dom.window.document.createElement("div");
    calls.docks[0].init.call({element});
    clearTimeout(plugin.saveTimer);
    await plugin.flushSettings();
    const saves = calls.saved.length;
    const updated = {...initial, name: "同步后的分组", docs: ["new", "another"], colors: {new: "blue"}};
    setStoredSettings({bookmarkGroups: [updated]});
    plugin.eventBus.emit("sync-end");
    await plugin.writeQueue;
    const groupLabel = element.querySelector("[data-bookmark-group]");
    assert.equal(groupLabel.querySelector(".ct-tree-text").textContent, "同步后的分组");
    assert.equal(groupLabel.querySelector(".ct-tree-count").textContent, "2");
    assert.deepEqual(Array.from(plugin.store.bookmarkGroup(initial.id).docs), ["new", "another"]);
    assert.equal(plugin.store.bookmarkColor(initial.id, "new"), "blue");
    assert.equal(plugin.store.activeBookmarkGroupId, initial.id);
    assert.equal(calls.saved.length, saves);

    setStoredSettings("");
    await plugin.onDataChanged();
    assert.ok(plugin.store.bookmarkGroup(initial.id));
    setStoredSettings({bookmarkGroups: []});
    await plugin.onDataChanged("overwrite");
    assert.equal(plugin.store.activeBookmarkGroupId, null);
    assert.equal(plugin.store.expandedBookmarkGroups.size, 0);
    assert.equal(element.querySelector("[data-bookmark-group]"), null);
    assert.equal(calls.saved.length, saves);
});

test("saving view preferences does not replace newer bookmarks already on disk", async t => {
    const initial = {id: "group", name: "阅读", docs: ["old"]};
    const {plugin, calls, dom, setStoredSettings} = await pluginFor("desktop", {bookmarkGroups: [initial]});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    plugin.store.setCardDensity("compact");
    setStoredSettings({bookmarkGroups: [{...initial, docs: ["remote"]}]});
    await plugin.flushSettings();
    const {data} = calls.saved.at(-1);
    assert.equal(data.cardDensity, "compact");
    assert.deepEqual(Array.from(data.bookmarkGroups[0].docs), ["remote"]);
    assert.deepEqual(Array.from(plugin.store.bookmarkGroup(initial.id).docs), ["remote"]);
});

test("calendar and diary state syncs as one shared configuration across devices", async t => {
    const {plugin, calls, dom, setStoredSettings} = await pluginFor("desktop", {
        calendar: {enabled: true, visible: false, lastMode: "diary", week: true},
        diary: {notebookId: "old"},
    });
    t.after(async () => { await plugin.onunload(); dom.window.close(); });

    setStoredSettings({
        calendar: {enabled: true, visible: true, lastMode: "activity", week: false},
        diary: {notebookId: "remote-one"},
    });
    await plugin.onDataChanged();
    assert.deepEqual({...plugin.store.calendar}, {enabled: true, visible: true, lastMode: "activity", week: false});
    assert.equal(plugin.store.diary.notebookId, "remote-one");
    assert.equal(calls.saved.length, 0);

    plugin.store.setCalendarMode("diary");
    setStoredSettings({
        calendar: {enabled: true, visible: false, lastMode: "activity", week: true},
        diary: {notebookId: "remote-two"},
    });
    await plugin.onDataChanged();
    assert.equal(plugin.store.calendar.visible, false);
    assert.equal(plugin.store.calendar.lastMode, "diary");
    assert.equal(plugin.store.calendar.week, true);
    assert.equal(plugin.store.diary.notebookId, "remote-two");

    await plugin.flushSettings();
    const saved = calls.saved.at(-1).data;
    assert.deepEqual({...saved.calendar}, {enabled: true, visible: false, lastMode: "diary", week: true});
    assert.equal(saved.diary.notebookId, "remote-two");
});

test("diary notebook settings load notebooks before any card view is mounted", async t => {
    const {plugin, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    dom.window.siyuan = {storage: {"local-dailynoteid": "daily"}};
    let requests = 0;
    plugin.store.api.notebooks = async () => {
        requests++;
        return [
            {id: "other", name: "工作"}, {id: "daily", name: "日记", encrypted: true, unlocked: true},
            {id: "locked", name: "加密", encrypted: true, unlocked: false},
            {id: "closing", name: "锁定中", encrypted: true, unlocked: true, state: "Locking"},
            {id: "closed", name: "关闭", closed: true},
        ];
    };

    const item = plugin.setting.items.find(entry => entry.title === "日记笔记本");
    const action = item.createActionElement();
    dom.window.document.body.append(action);
    const select = action.querySelector("select");
    assert.equal(select.disabled, true);
    assert.match(select.textContent, /正在读取/);
    await new Promise(setImmediate);

    assert.equal(requests, 1);
    assert.equal(plugin.store.started, false);
    assert.equal(plugin.store.diary.notebookId, "");
    assert.deepEqual([...select.options].map(option => option.textContent), ["工作", "日记"]);
    assert.equal(select.value, "daily");
});

test("the diary picker retries a failed request without overwriting the live tree", async t => {
    const {plugin, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const {store} = plugin;
    store.setNotebooks([{id: "old", name: "原有笔记本"}]);
    store.api.notebooks = async () => { throw new Error("请求超时"); };
    const action = plugin.setting.items.find(item => item.title === "日记笔记本").createActionElement();
    const select = action.querySelector("select");
    await new Promise(setImmediate);
    assert.match(select.textContent, /读取笔记本失败/);
    assert.equal(select.disabled, true);
    store.api.notebooks = async () => [{id: "private", name: "私人", encrypted: true, unlocked: false}];
    action.querySelector("button").click();
    await new Promise(setImmediate);
    assert.equal(select.disabled, true);
    assert.match(select.textContent, /打开或解锁/);
    assert.equal(select.title, "");
    assert.equal(action.querySelector("button").classList.contains("fn__none"), false);
    store.api.notebooks = async () => [{id: "a", name: "记录"}, {id: "b", name: "工作"}];
    action.querySelector("button").click();
    await new Promise(setImmediate);
    assert.equal(select.disabled, false);
    assert.equal(select.value, "");
    assert.match(select.selectedOptions[0].textContent, /请选择/);
    assert.equal(store.notebooks[0].id, "old");
    select.value = "b";
    select.dispatchEvent(new dom.window.Event("change"));
    assert.equal(store.diary.notebookId, "b");
});

test("an early calendar click shares notebook loading with settings and tree startup", async t => {
    const {plugin, calls, dom} = await pluginFor("desktop", {calendar: {visible: true}});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const {store} = plugin;
    delete store.start;
    const list = Promise.withResolvers();
    let reads = 0;
    const created = [];
    store.api.notebooks = () => { reads++; return list.promise; };
    store.api.post = async () => [];
    store.api.dailyNoteInfo = async () => ({existed: false});
    store.api.createDailyNote = async (id, key) => { created.push([id, key]); return "new"; };
    const root = dom.window.document.body.appendChild(dom.window.document.createElement("div"));
    plugin.mount(root, "dock");
    const action = plugin.setting.items.find(item => item.title === "日记笔记本").createActionElement();
    const day = root.querySelector(".ct-calendar-day");
    day.click();
    await new Promise(setImmediate);
    assert.equal(reads, 1);
    assert.deepEqual(created, []);
    assert.deepEqual(calls.messages, []);
    list.resolve([{id: "daily", name: "日记"}]);
    await plugin.storeStartPromise;
    await new Promise(setImmediate);
    assert.equal(action.querySelector("select").value, "daily");
    assert.deepEqual(created, [["daily", day.dataset.date]]);
    assert.deepEqual(calls.documents.map(item => item.id), ["new"]);
    assert.deepEqual(calls.messages, []);
});

test("an unavailable saved diary notebook stays unselected", async t => {
    const {plugin, dom} = await pluginFor("desktop", {diary: {notebookId: "missing"}});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    plugin.store.api.notebooks = async () => [{id: "available", name: "工作"}];

    const item = plugin.setting.items.find(entry => entry.title === "日记笔记本");
    const action = item.createActionElement();
    dom.window.document.body.append(action);
    await new Promise(setImmediate);

    const select = action.querySelector("select");
    assert.equal(select.value, "");
    assert.equal(select.options[0].textContent, "当前笔记本不可用，请重新选择");
    assert.equal(plugin.store.diary.notebookId, "missing");
});

test("a hidden calendar does not call native diary APIs during initialization", async t => {
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    delete plugin.store.start;
    let requests = 0;
    plugin.store.api.notebooks = async () => [{id: "daily", name: "日记"}];
    plugin.store.api.post = async () => [];
    plugin.store.api.dailyNoteInfo = async () => { requests++; throw new Error("日记接口不可用"); };
    const root = dom.window.document.body.appendChild(dom.window.document.createElement("div"));
    plugin.mount(root, "dock");
    await plugin.storeStartPromise;
    plugin.refreshDiaryViews({force: true});
    await new Promise(setImmediate);
    assert.equal(requests, 0);
    assert.equal(calls.messages.length, 0);
});

test("switching to diary mode restores daily note marks in both open views", async t => {
    const {plugin, dom} = await pluginFor("desktop", {calendar: {visible: true, lastMode: "activity"}});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const {document} = dom.window;
    plugin.store.api.notebooks = async () => [{id: "daily", name: "日记"}];
    plugin.store.api.sqlQuery = async () => [];
    plugin.store.api.dailyNoteInfo = async () => ({existed: true, id: "existing"});
    const dock = document.body.appendChild(document.createElement("div"));
    const tab = document.body.appendChild(document.createElement("div"));
    plugin.mount(dock, "dock");
    plugin.mount(tab, "tab");
    await new Promise(setImmediate);
    tab.querySelector(".ct-calendar-mode-toggle").click();
    await new Promise(setImmediate);
    assert.ok(tab.querySelector(".ct-calendar-day--existing"));
    assert.ok(dock.querySelector(".ct-calendar-day--existing"));
});

test("a missing native diary lookup never triggers a date-unsafe creation", async t => {
    const {plugin, calls, dom, setFetch} = await pluginFor("desktop", {calendar: {visible: true}});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const endpoints = new Set();
    plugin.store.api.notebooks = async () => [{id: "daily", name: "日记"}];
    setFetch(async endpoint => { endpoints.add(endpoint); return {ok: false, status: 404}; });
    const root = dom.window.document.body.appendChild(dom.window.document.createElement("div"));
    plugin.mount(root, "dock");
    await new Promise(setImmediate);
    assert.equal(calls.messages.length, 1);
    assert.match(calls.messages[0].message, /3\.8\.7/);
    root.querySelector(".ct-calendar-day").click();
    await new Promise(setImmediate);
    assert.deepEqual([...endpoints], ["/api/filetree/getDailyNoteInfo"]);
    assert.equal(calls.documents.length, 0);
});

test("bookmark card preferences survive a desktop-to-mobile reload and preserve newer bookmark data", async t => {
    const initial = {id: "reading", name: "Reading", docs: []};
    const {plugin, calls, dom, setStoredSettings} = await pluginFor("desktop", {bookmarkGroups: [initial]});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const root = dom.window.document.body.appendChild(dom.window.document.createElement("div"));
    plugin.mount(root, "tab");
    await plugin.views.get(root).selectBookmarkGroup(initial.id);
    const change = (name, value) => {
        const select = root.querySelector(`.ct-${name}-select`);
        select.value = value;
        select.dispatchEvent(new dom.window.Event("change"));
    };
    change("layout", "list");
    change("density", "compact");
    change("sort", "title");
    change("grouping", "month");
    plugin.store.setCardLayout("masonry", true, true);
    plugin.store.setCardGrouping("week", true, true);
    setStoredSettings({bookmarkGroups: [{...initial, name: "Remote name"}]});
    await plugin.flushSettings();
    const settings = calls.saved.at(-1).data;
    assert.equal(settings.cardDensity, "standard");
    assert.equal(settings.sort, "tree");
    assert.equal(settings.wideCardLayout, "grid");
    assert.equal(settings.wideCardGrouping, "none");
    assert.equal(settings.bookmarkGroups[0].name, "Remote name");
    assert.deepEqual({...settings.bookmarkCardPreferences}, {
        sort: "title", cardDensity: "compact", wideCardLayout: "list", narrowCardLayout: "masonry",
        wideCardGrouping: "month", narrowCardGrouping: "week",
    });

    const restored = await pluginFor("mobile", settings);
    t.after(async () => { await restored.plugin.onunload(); restored.dom.window.close(); });
    const mobileRoot = restored.dom.window.document.body.appendChild(restored.dom.window.document.createElement("div"));
    restored.plugin.mount(mobileRoot, "mobile");
    await new Promise(setImmediate);
    const view = restored.plugin.views.get(mobileRoot);
    assert.equal(view.bookmarkGroupId, initial.id);
    assert.equal(mobileRoot.dataset.layout, "masonry");
    assert.equal(mobileRoot.dataset.cardDensity, "compact");
    assert.equal(mobileRoot.dataset.grouping, "week");
    assert.equal(view.sortSelect.value, "title");
    assert.equal(view.densitySelect.value, "compact");
    view.leaveBookmarkGroup();
    assert.equal(mobileRoot.dataset.layout, "list");
    assert.equal(mobileRoot.dataset.cardDensity, "standard");
    assert.equal(mobileRoot.dataset.grouping, "none");
    assert.equal(view.sortSelect.value, "tree");
});

test("shelf edits merge into newer settings and ordinary preference saves preserve remote changes", async t => {
    const {plugin, calls, dom, setStoredSettings} = await pluginFor("desktop", {shelfItems: ["old", "shared"]});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const ids = () => Array.from(plugin.store.shelfItems, item => item.id);
    plugin.store.addShelfItems([{id: "local", kind: "block"}]);
    plugin.store.removeShelfItems("old");
    setStoredSettings({shelfItems: ["old", "shared", "remote"]});
    await plugin.onDataChanged();
    assert.deepEqual(ids(), ["shared", "local"]);
    await plugin.flushSettings();
    assert.deepEqual(ids(), ["shared", "remote", "local"]);
    assert.deepEqual(Array.from(calls.saved.at(-1).data.shelfItems, item => item.id), ids());
    plugin.store.setCardDensity("compact");
    setStoredSettings({shelfItems: ["remote"]});
    await plugin.flushSettings();
    assert.deepEqual(ids(), ["remote"]);
    setStoredSettings("");
    await plugin.onDataChanged();
    assert.deepEqual(ids(), ["remote"]);
    setStoredSettings({shelfItems: []});
    await plugin.onDataChanged();
    assert.deepEqual(ids(), []);
});

test("edits made during a shelf save survive the earlier response", async t => {
    const {plugin, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const pending = Promise.withResolvers();
    const save = plugin.saveData.bind(plugin);
    plugin.saveData = async (...args) => { await pending.promise; await save(...args); };
    plugin.store.addShelfItems(["a"]);
    const first = plugin.flushSettings();
    await new Promise(setImmediate);
    plugin.store.removeShelfItems("a");
    plugin.store.addShelfItems(["b"]);
    pending.resolve();
    await first;
    await plugin.flushSettings();
    assert.deepEqual(Array.from((await plugin.loadData()).shelfItems, item => item.id), ["b"]);
    assert.equal(plugin.shelfEdits.size, 0);
});

test("the tab and dock share a single shelf, moves require confirmation and keep failed entries", async t => {
    const {plugin, dom, calls} = await pluginFor("desktop", {shelfItems: ["first", "second", "third"]});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const {document} = dom.window;
    const writes = [];
    plugin.store.setNotebooks([{id: "box"}]);
    Object.assign(plugin.store.api, {
        async notebooks() { return [{id: "box"}]; },
        async blockInfo(id) { return {rootID: id, rootTitle: "<b>目标</b>", path: "/" + id + ".sy", box: "box"}; },
        async docsInfo(ids) { return new Map(ids.map(id => [id, {subFileCount: 2}])); },
        async duplicateDoc(id, deep) { writes.push([id, deep]); return {id: id + "-copy"}; },
        async moveDocs(paths, notebook, path) {
            const source = paths[0].replace(/^\//, "").replace(/\.sy$/, "");
            const target = path.replace(/^\//, "").replace(/\.sy$/, "");
            writes.push([source, target]);
            if (source === "second") throw Error("failed");
        },
        async moveDocsByID(id, target) {
            writes.push([id, target]);
            if (id === "second") throw Error("failed");
        },
    });
    const tab = document.body.appendChild(document.createElement("div"));
    const dock = document.body.appendChild(document.createElement("div"));
    plugin.mount(tab, "tab");
    plugin.mount(dock, "dock");
    tab.querySelector(".ct-shelf-toggle").click();
    plugin.toggleShelf(true);
    await new Promise(setImmediate);
    assert.equal(calls.dialogs.length, 1);
    assert.equal(document.querySelectorAll('.ct-shelf-toggle[aria-expanded="true"]').length, 2);
    assert.equal(document.querySelector(".ct-workspace .ct-shelf"), null);
    calls.dialogs[0].element.querySelector(".ct-shelf-minimize").click();
    assert.equal(document.querySelectorAll('.ct-shelf-toggle[aria-expanded="true"]').length, 2);
    const shelf = plugin.shelfDialog;
    dock.querySelector(".ct-shelf-toggle").click();
    assert.equal(shelf.visible, false);
    assert.equal(shelf.expanded, false);
    assert.equal(document.querySelectorAll('.ct-shelf-toggle[aria-expanded="false"]').length, 2);
    tab.querySelector(".ct-shelf-toggle").click();
    assert.equal(shelf.visible, true);
    assert.equal(shelf.expanded, false);
    assert.equal(plugin.shelfDialog, shelf);
    assert.equal(document.querySelectorAll('.ct-shelf-toggle[aria-expanded="true"]').length, 2);
    plugin.toggleShelf(true);
    assert.equal(document.querySelectorAll('.ct-shelf-toggle[aria-expanded="true"]').length, 2);
    assert.equal(calls.dialogs.length, 1);
    plugin.unmount(tab);
    assert.ok(plugin.shelfDialog);
    shelf.choose({id: "target", title: "目标"});
    await plugin.requestShelfPlacement(plugin.store.shelfItems, "target", "move");
    const [title, text, accept] = calls.confirmations[0];
    assert.equal(title, "确认移动");
    assert.match(text, /&lt;b&gt;目标/);
    assert.equal(writes.length, 0);
    await Promise.all([accept(), accept()]);
    assert.deepEqual(writes, [["first", "target"], ["second", "target"]]);
    assert.deepEqual(Array.from(plugin.store.shelfItems, item => item.id), ["second", "third"]);
    assert.match(calls.messages.at(-1).message, /已完成 1 项/);
    await plugin.requestShelfPlacement([plugin.store.shelfItems[0]], "target", "copy");
    await calls.confirmations[1][5].callback();
    assert.deepEqual(writes.slice(2), [["second", true], ["second-copy", "target"]]);
    assert.equal(plugin.store.shelfItems.length, 2);
    const ask = () => plugin.requestShelfPlacement(plugin.store.shelfItems, "target", "move");
    await ask();
    await ask();
    assert.equal(calls.confirmations.length, 3);
    calls.confirmations[2][3]();
    await ask();
    assert.equal(calls.confirmations.length, 4);
    dock.querySelector(".ct-shelf-toggle").click();
    assert.equal(calls.confirmations[3].closed, true);
    await calls.confirmations[3][2]();
    assert.equal(writes.length, 4);
    assert.ok(plugin.shelfDialog);
    assert.equal(plugin.shelfDialog.visible, false);
    assert.equal(plugin.shelfDialog.expanded, true);
    assert.equal(calls.dialogs[0].element.querySelector(".ct-shelf-ball").hidden, true);
    assert.equal(dock.querySelector(".ct-shelf-toggle").getAttribute("aria-expanded"), "false");
    dock.querySelector(".ct-shelf-toggle").click();
    assert.equal(plugin.shelfDialog, shelf);
    assert.equal(shelf.visible, true);
    assert.equal(shelf.expanded, true);
    assert.equal(shelf.root.querySelector("[data-operation]").disabled, false);
    plugin.toggleShelf(false);
    assert.equal(plugin.shelfDialog, shelf);
    assert.equal(shelf.visible, false);
    plugin.toggleShelf(true);
    calls.dialogs[0].element.querySelector(".ct-shelf-close").click();
    assert.equal(plugin.shelfDialog, null);
});

test("shelf document buttons capture the cursor before confirmation and drops use their own indicator", async t => {
    const {plugin, calls, dom, setAllEditors} = await pluginFor("desktop", {shelfItems: [{id: "source", kind: "doc"}]});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const {document} = dom.window;
    const editor = document.body.appendChild(document.createElement("div"));
    editor.className = "protyle-wysiwyg";
    editor.innerHTML = '<div data-node-id="drop"><div contenteditable="true">落点</div></div>' +
        '<div data-node-id="cursor"><div contenteditable="true">有内容</div></div>';
    editor.firstElementChild.getBoundingClientRect = () => ({top: 10, height: 20});
    setAllEditors([{protyle: {wysiwyg: {element: editor}, block: {rootID: "target"}}}]);
    const writes = [];
    plugin.store.setNotebooks([{id: "box"}]);
    Object.assign(plugin.store.api, {
        async notebooks() { return [{id: "box"}]; },
        async blockInfo(id) { return {rootID: id, rootTitle: id, box: "box", path: "/" + id + ".sy"}; },
        async docsInfo() { return new Map([["source", {subFileCount: 1}]]); },
        async duplicateDoc() { return {id: "copy", path: "/copy.sy"}; },
        async moveDocs(paths) { writes.push(paths[0]); },
        async refText(id) { return id === "copy" ? "副本" : "原文"; },
        async insertBlock(data, point) {
            writes.push([data, point.previousID, point.nextID]);
            if (point.nextID === "drop") throw Error("插入位置失效");
        },
    });
    plugin.toggleShelf(true);
    await new Promise(setImmediate);
    const shelf = plugin.shelfDialog;
    shelf.choose({id: "target", title: "目标"});
    const selection = document.getSelection();
    selection.collapse(editor.lastElementChild.firstElementChild.firstChild, 1);
    shelf.root.querySelector('[data-operation="copy"]').click();
    await new Promise(setImmediate);
    assert.match(calls.confirmations[0][1], /插入子文档引用/);
    selection.removeAllRanges();
    await calls.confirmations[0][2]();
    assert.deepEqual(writes, ["/copy.sy", ["((copy '副本'))", "cursor", undefined]]);
    assert.equal(plugin.store.shelfItems.length, 1);

    plugin.store.setShelfDropOperation("move");
    selection.collapse(editor.lastElementChild.firstElementChild.firstChild, 1);
    const transfer = new Map();
    const dataTransfer = {get types() { return [...transfer.keys()]; },
        setData: (key, value) => transfer.set(key, value), getData: key => transfer.get(key)};
    const drag = (node, type) => {
        const event = new dom.window.MouseEvent(type, {bubbles: true, cancelable: true, clientY: 12});
        Object.defineProperty(event, "dataTransfer", {value: dataTransfer});
        node.dispatchEvent(event);
    };
    drag(shelf.list.firstElementChild, "dragstart");
    drag(editor.firstElementChild, "dragover");
    assert.ok(editor.firstElementChild.classList.contains("dragover__top"));
    drag(editor.firstElementChild, "drop");
    assert.ok(!editor.firstElementChild.classList.contains("dragover__top"));
    await new Promise(setImmediate);
    assert.match(calls.confirmations[1][1], /插入子文档引用/);
    await calls.confirmations[1][2]();
    assert.deepEqual(writes.slice(2), ["/source.sy", ["((source '原文'))", undefined, "drop"]]);
    assert.match(calls.messages.at(-1).message, /子文档已移动.*插入引用失败/);
    assert.equal(plugin.store.shelfItems.length, 0);
});

test("the shelf restores its visible minimized form after plugin reload and its drag operation setting is exposed", async t => {
    const dom = new JSDOM("<!doctype html><body></body>", {url: "http://localhost/"});
    const first = await pluginFor("desktop", {}, dom);
    first.plugin.toggleShelf(true);
    assert.deepEqual(JSON.parse(dom.window.localStorage.getItem("siyuan-plugin-card-tree.shelf-state")), {visible: true, minimized: false});
    await first.plugin.onunload();
    const expandedSettings = first.calls.saved.at(-1).data;
    assert.deepEqual({...expandedSettings.shelfState}, {visible: true, minimized: false});

    const second = await pluginFor("desktop", expandedSettings, new JSDOM("<!doctype html><body></body>", {url: "http://localhost/"}));
    assert.ok(second.plugin.shelfDialog?.visible);
    assert.equal(second.plugin.shelfDialog.expanded, true);
    second.plugin.shelfDialog.minimize();
    assert.deepEqual(JSON.parse(second.dom.window.localStorage.getItem("siyuan-plugin-card-tree.shelf-state")), {visible: true, minimized: true});
    await second.plugin.onunload();
    const minimizedSettings = second.calls.saved.at(-1).data;
    assert.deepEqual({...minimizedSettings.shelfState}, {visible: true, minimized: true});

    const third = await pluginFor("desktop", minimizedSettings, new JSDOM("<!doctype html><body></body>", {url: "http://localhost/"}));
    t.after(async () => { await third.plugin.onunload(); dom.window.close(); });
    const shelf = third.plugin.shelfDialog;
    assert.ok(shelf?.visible);
    assert.equal(shelf.expanded, false);
    assert.equal(shelf.root.closest(".ct-shelf-dialog").hidden, true);
    assert.equal(shelf.root.closest(".ct-shelf-overlay").querySelector(".ct-shelf-ball").hidden, false);
    const setting = third.plugin.setting.items.find(item => item.title === "暂存架拖入正文时");
    const select = setting.createActionElement();
    assert.deepEqual([...select.options].map(option => [option.value, option.textContent]), [
        ["copy", "复制块"], ["move", "移动块"], ["ref", "插入块引用"],
    ]);
    select.value = "ref";
    select.dispatchEvent(new third.dom.window.Event("change"));
    assert.equal(third.plugin.store.shelfDropOperation, "ref");
    shelf.root.closest(".ct-shelf-overlay").querySelector(".ct-shelf-close").click();
    assert.deepEqual(JSON.parse(third.dom.window.localStorage.getItem("siyuan-plugin-card-tree.shelf-state")), {visible: false, minimized: true});
    await third.plugin.flushSettings();
    assert.deepEqual({...third.calls.saved.at(-1).data.shelfState}, {visible: false, minimized: true});
    third.dom.window.close();
});

test("a late sync read cannot replace a newer local bookmark edit", async t => {
    const initial = {id: "group", name: "阅读", docs: ["old"]};
    const {plugin, calls, dom} = await pluginFor("desktop", {bookmarkGroups: [initial]});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    let finishRead;
    plugin.loadData = () => new Promise(resolve => { finishRead = resolve; });
    const sync = plugin.onDataChanged("sync");
    await new Promise(setImmediate);
    plugin.store.setBookmark(initial.id, "local", true);
    const remote = {bookmarkGroups: [{...initial, docs: ["remote"]}]};
    finishRead(remote);
    await sync;
    plugin.loadData = async () => remote;
    await plugin.flushSettings();
    assert.deepEqual(Array.from(plugin.store.bookmarkGroup(initial.id).docs), ["old", "local"]);
    assert.deepEqual(Array.from(calls.saved.at(-1).data.bookmarkGroups[0].docs), ["old", "local"]);
});

function iconChange(id, previous, icon) {
    const attrs = value => value ? {id, title: id, icon: value} : {id, title: id};
    return {action: "updateAttrs", id, rootID: id, data: {old: attrs(previous), new: attrs(icon)}};
}

test("document icons update in place across the tree, pins, recent documents, cards and bookmarks", async t => {
    const {plugin, store, mount, document} = await focusFixture(t, {
        bookmarkGroups: [{id: "group", parentId: null, name: "Group", docs: ["cards", "block"]}],
    });
    await store.select(store.notebookSelection(store.notebooks[0]));
    const doc = store.documents.get("box:/cards.sy");
    store.pinnedDocs = [{...doc}];
    store.recentDocs = [{rootID: doc.id, title: doc.title}];
    store.api.pinnedDocs = async () => [{...doc, icon: "custom/apple.svg", hMtime: "changed"}];
    store.api.blockInfo = async () => ({box: "box", rootID: doc.id, rootTitle: doc.title, path: doc.path});
    const tab = mount("tab");
    const dock = mount("dock");
    await dock.selectBookmarkGroup("group");
    const row = tab.tree.querySelector('[data-tree-key="box:/cards.sy"]');
    const titles = [row, tab.pinnedTree.querySelector(".ct-tree-row"), tab.recentList.querySelector(".ct-recent-open"),
        ...[tab, dock].map(view => view.grid.querySelector('[data-doc-id="cards"] .ct-card-title'))];
    const block = dock.grid.querySelector('[data-doc-id="block"] .ct-card-title');
    const send = op => plugin.eventBus.emit("ws-main", {cmd: "transactions", data: [{doOperations: [op]}]});
    const expanded = [...store.expanded];
    row.focus();
    tab.scroller.scrollTop = 123;
    send(iconChange(doc.id, "", "1f34e"));
    for (const title of titles) assert.equal(title.querySelector(".ct-tree-icon")?.textContent, "🍎");
    send(iconChange(doc.id, "1f34e", "custom/apple.svg"));
    for (const title of titles) assert.equal(title.querySelector("img")?.getAttribute("src"), "/emojis/custom/apple.svg");
    for (const title of titles) title.querySelector("img").dispatchEvent(new document.defaultView.Event("error"));
    send(iconChange(doc.id, "custom/apple.svg", "api/icon/getDynamicIcon?type=1&amp;color=blue"));
    for (const title of titles) assert.equal(title.querySelector("img")?.getAttribute("src"), "/api/icon/getDynamicIcon?type=1&color=blue");
    await store.loadPinnedDocs();
    assert.equal(store.pinnedDocs[0].hMtime, "changed");
    assert.ok(block.querySelector('use[href="#iconQuote"]'));
    assert.equal(document.activeElement, row);
    assert.equal(tab.scroller.scrollTop, 123);
    assert.deepEqual([...store.expanded], expanded);
    assert.equal(plugin.refreshTimer, undefined);
    assert.equal(plugin.contentTimer, undefined);
    assert.equal(tab.recentList.querySelector(".ct-recent-open").firstChild.nodeType, 1);
    assert.ok(titles.every(node => node.isConnected));
    tab.render();
    dock.render();
    assert.ok(tab.tree.querySelector('[data-tree-key="box:/cards.sy"] img'));
    assert.ok(dock.grid.querySelector('[data-doc-id="cards"] .ct-card-title img'));
    send(iconChange(doc.id, "api/icon/getDynamicIcon?type=1&amp;color=blue", ""));
    assert.ok(tab.tree.querySelector('[data-tree-key="box:/cards.sy"] use[href="#iconFile"]'));
    for (const view of [tab, dock]) {
        assert.equal(view.grid.querySelector('[data-doc-id="cards"] .ct-card-title').childElementCount, 1);
    }
});

test("document icon transactions respect root IDs, mixed edits and the last change while views are closed", async t => {
    const {plugin, store, mount} = await focusFixture(t);
    const dock = mount("dock");
    dock.updateLayout(420);
    const send = (...ops) => plugin.eventBus.emit("ws-main", {cmd: "transactions", data: ops.map(op => ({doOperations: [op]}))});
    send(iconChange("cards", "", "1f34e"), iconChange("cards", "1f34e", "1f34a"), {action: "update", id: "text"});
    const crumb = dock.breadcrumb.querySelector(".ct-crumb-current");
    for (const node of [crumb, dock.mobileTitle]) assert.equal(node.querySelector(".ct-tree-icon")?.textContent, "🍊");
    assert.ok(plugin.contentTimer);
    send({...iconChange("cards", "1f34a", "1f34e"), rootID: "other"});
    assert.equal(crumb.querySelector(".ct-tree-icon").textContent, "🍊");
    const pending = plugin.contentTimer;
    send(iconChange("cards", "1f34a", ""));
    assert.equal(plugin.contentTimer, pending);
    assert.ok(crumb.querySelector('use[href="#iconFile"]'));
    assert.ok(dock.mobileTitle.querySelector('use[href="#iconFile"]'));
    plugin.unmount(dock.root);
    send(iconChange("cards", "", "1f34e"));
    assert.equal(mount("tab").breadcrumb.querySelector(".ct-crumb-current .ct-tree-icon")?.textContent, "🍎");
    assert.equal(store.selection.id, "cards");
});

test("icon updates survive delayed metadata and update calendar cards without rebuilding them", async t => {
    const {plugin, store, mount} = await focusFixture(t, {
        calendar: {enabled: true, visible: true, lastMode: "activity"},
    });
    plugin.diaryService.loadRange = async () => ({});
    const dock = mount("dock");
    dock.updateLayout(420);
    dock.setTreeVisible(true);
    const doc = {id: "late", notebookId: "box", path: "/late.sy", title: "Late"};
    let resolve;
    store.api.childrenWithMetadata = async () => new Promise(done => { resolve = done; });
    const loading = store.loadBranch("box", "/late.sy", "reload");
    const send = (previous, next) => plugin.eventBus.emit("ws-main",
        {cmd: "transactions", data: [{doOperations: [iconChange(doc.id, previous, next)]}]});
    send("", "1f34e");
    resolve([{...doc}]);
    await loading;
    store.setCalendarActivity([{...doc}], "2027-01-01");
    const card = dock.calendarResultsGrid.querySelector(".ct-card");
    assert.equal(card.querySelector(".ct-tree-icon")?.textContent, "🍎");
    send("1f34e", "1f34a");
    assert.equal(card.querySelector(".ct-tree-icon")?.textContent, "🍊");
    assert.equal(dock.calendarResultsGrid.querySelector(".ct-card"), card);
    dock.renderCalendarResults();
    assert.equal(dock.calendarResultsGrid.querySelector(".ct-tree-icon")?.textContent, "🍊");
    send("1f34a", "");
    assert.equal(dock.calendarResultsGrid.querySelector(".ct-card-title").childElementCount, 1);
});

test("icons cannot change block bookmarks or bookmark groups that share a document ID", async t => {
    const {plugin, store, mount} = await focusFixture(t, {
        bookmarkGroups: [{id: "cards", parentId: null, name: "Group", icon: "1f4da", docs: ["child"]}],
    });
    await store.select(store.notebookSelection(store.notebooks[0]));
    const tab = mount("tab");
    await tab.selectBookmarkGroup("cards");
    const label = tab.bookmarkTree.querySelector('[data-bookmark-group="cards"]');
    plugin.eventBus.emit("ws-main", {cmd: "transactions", data: [{doOperations: [iconChange("cards", "", "1f34e")]}]});
    assert.equal(label.querySelector(".ct-tree-icon").textContent, "📚");
    assert.equal(tab.breadcrumb.querySelector(".ct-tree-icon").textContent, "📚");
});

test("malformed icon events are ignored and other attribute edits retain the content refresh", async t => {
    const {plugin, store, mount} = await focusFixture(t);
    const tab = mount("tab");
    for (const data of [null, {}, [null], [{doOperations: {}}], [{doOperations: [
        null, {...iconChange("cards", "", "1f34e"), data: {old: {}, new: []}},
        {...iconChange("cards", "", "1f34e"), data: {old: {}, new: {icon: {src: "bad"}}}},
        {...iconChange("cards", "", "1f34e"), rootID: "another"},
    ]}]]) {
        assert.doesNotThrow(() => plugin.eventBus.emit("ws-main", {cmd: "transactions", data}));
    }
    assert.equal(store.documentIcons.size, 0);
    const op = iconChange("cards", "", "1f34e");
    op.data.new.memo = "changed";
    plugin.eventBus.emit("ws-main", {cmd: "transactions", data: [{doOperations: [op]}]});
    assert.equal(tab.breadcrumb.querySelector(".ct-tree-icon").textContent, "🍎");
    assert.ok(plugin.contentTimer);
});

test("mobile document titles receive icon changes without navigating or refreshing previews", async t => {
    const {plugin, dom} = await pluginFor("mobile", {calendar: {enabled: false}});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const {store} = plugin;
    const doc = {id: "note", notebookId: "box", path: "/note.sy", title: "Note"};
    store.setNotebooks([{id: "box", name: "Notebook"}]);
    store.documents.set("box:/note.sy", doc);
    store.branches.set("box:/note.sy", []);
    await store.select(store.documentSelection(doc));
    const root = dom.window.document.body.appendChild(dom.window.document.createElement("div"));
    plugin.mount(root, "mobile");
    const view = plugin.views.get(root);
    const title = view.mobileTitle;
    plugin.eventBus.emit("ws-main", {cmd: "transactions", data: [{doOperations: [iconChange("note", "", "1f34e")]}]});
    assert.equal(title.querySelector(".ct-tree-icon").textContent, "🍎");
    assert.equal(view.mobileTitle, title);
    assert.equal(store.selection.id, "note");
    assert.equal(plugin.contentTimer, undefined);
});

test("native sort notifications reorder notebook and pinned trees while preserving scroll and focus", async t => {
    const {plugin, dom} = await pluginFor("desktop", {pinnedLayout: "tree", treeSections: {pinned: true}, expanded: ["box:/", "box:/a.sy", "box:/a/x.sy"]});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const {document} = dom.window;
    const {store} = plugin;
    const doc = (id, path, subFileCount = 0) => ({id, title: id, notebookId: "box", path, subFileCount});
    const a = doc("a", "/a.sy", 2);
    const branches = {
        "/": [a, doc("b", "/b.sy")],
        "/a.sy": [doc("x", "/a/x.sy", 2), doc("y", "/a/y.sy")],
        "/a/x.sy": [doc("one", "/a/x/one.sy"), doc("two", "/a/x/two.sy")],
    };
    const reads = [];
    store.start = Object.getPrototypeOf(store).start.bind(store);
    store.api.notebooks = async () => [{id: "box", name: "Notebook"}];
    store.api.children = async (_, path) => { reads.push(path); return branches[path].slice(); };
    store.api.childrenWithMetadata = async (notebook, path, signal, reuse) => ({
        docs: await store.api.children(notebook, path, signal, reuse), effectiveSortMode: null,
    });
    store.api.preview = async () => ({content: "preview"});
    store.api.pinnedDocs = async () => [a];
    store.api.recentDocs = async () => [];
    const root = document.body.appendChild(document.createElement("div"));
    plugin.mount(root, "tab");
    await plugin.storeStartPromise;
    await store.select(store.documentSelection(a));
    const scroller = root.querySelector(".ct-sidebar-scroll");
    const tree = root.querySelector(".ct-notebook-tree");
    const other = tree.querySelector('[data-tree-key="box:/b.sy"]');
    const focused = tree.querySelector('[data-tree-key="box:/a/x/one.sy"]');
    const pin = root.querySelector('[data-tree-key="pin:a:box:/a.sy"]');
    const parent = tree.querySelector('[data-tree-key="box:/a.sy"]');
    const order = row => [...row.nextElementSibling.children].map(item => item.querySelector(".ct-tree-text").textContent);
    const cards = () => [...root.querySelectorAll(".ct-card")].map(item => item.dataset.docId);
    const expanded = [...store.expanded];
    focused.focus();
    scroller.scrollTop = 525;
    reads.length = 0;
    branches["/a.sy"].reverse();
    branches["/a/x.sy"].reverse();
    await plugin.onWS({detail: {cmd: "docSortModeChanged", data: {scope: "document", box: "box", path: a.path, sortMode: 1}}});
    assert.deepEqual(reads, ["/a.sy", "/a/x.sy"]);
    assert.deepEqual(order(parent), ["y", "x"]);
    assert.deepEqual(order(pin), ["y", "x"]);
    assert.deepEqual(order(root.querySelector('[data-tree-key="pin:a:box:/a/x.sy"]')), ["two", "one"]);
    assert.deepEqual(order(tree.querySelector('[data-tree-key="box:/a/x.sy"]')), ["two", "one"]);
    assert.deepEqual(cards(), ["y", "x"]);
    assert.ok(other.isConnected && parent.isConnected && pin.isConnected);
    assert.equal(document.activeElement, focused);
    assert.deepEqual([...store.expanded], expanded);
    assert.equal(scroller.scrollTop, 525);
    assert.equal(plugin.refreshTimer, undefined);

    reads.length = 0;
    branches["/a.sy"].reverse();
    await plugin.onWS({detail: {cmd: "filetreeSortChanged", data: {notebook: "box", parentPath: "/a"}}});
    assert.deepEqual(reads, ["/a.sy"]);
    assert.deepEqual(order(parent), ["x", "y"]);
    assert.deepEqual(cards(), ["x", "y"]);
    store.setSort("title");
    assert.ok(parent.isConnected && focused.isConnected);
    assert.equal(scroller.scrollTop, 525);
});

test("SiYuan's locked notebook switch updates mounted trees and only the native tree handles unlock", async t => {
    const {plugin, dom, calls} = await pluginFor("desktop", {expanded: ["secret:/"]});
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const {document} = dom.window;
    const {store} = plugin;
    const config = {fileTree: {}};
    dom.window.siyuan = {config};
    store.start = Object.getPrototypeOf(store).start.bind(store);
    const reads = [];
    store.api.post = async (endpoint, body) => {
        if (endpoint === "/api/notebook/lsNotebooks") return {notebooks: [
            {id: "a", name: "工作"},
            {id: "secret", name: "私人", encrypted: true, closed: true, unlocked: false, icon: "1f4da", subFileCount: 9},
            {id: "closed", name: "已关闭", closed: true},
            {id: "b", name: "资料", encrypted: true, unlocked: true},
        ]};
        if (endpoint === "/api/filetree/listDocsByPath") reads.push(body.notebook);
        return [];
    };
    const root = document.body.appendChild(document.createElement("div"));
    plugin.mount(root, "dock");
    await plugin.storeStartPromise;
    const labels = () => Array.from(root.querySelectorAll(".ct-notebook-tree .ct-tree-text"), node => node.textContent);
    const setVisibility = async showLockedNotebooks => {
        const update = Promise.withResolvers();
        const unsubscribe = store.subscribe(change => { if (change.tree) update.resolve(); });
        plugin.eventBus.emit("ws-main", {cmd: "settingChanged", data: {namespace: "fileTree"}});
        config.fileTree = {showLockedNotebooks};
        await update.promise;
        unsubscribe();
    };
    assert.deepEqual(labels(), ["工作", "资料", "已关闭笔记本", "已关闭"]);
    await setVisibility(true);
    assert.deepEqual(labels(), ["工作", "私人", "资料", "已关闭笔记本", "已关闭"]);
    const row = root.querySelector('[data-tree-key="secret:/"]');
    assert.ok(row.querySelector('use[href="#iconLock"]'));
    assert.equal(row.getAttribute("aria-expanded"), null);
    assert.equal(row.querySelector(".ct-tree-menu, .ct-tree-count"), null);
    assert.equal(row.parentElement.querySelector(".ct-tree-group"), null);
    document.body.insertAdjacentHTML("beforeend", '<ul class="file-tree__items"><li data-type="navigation-closed" data-tree-key="notebook:secret"></li></ul>');
    let unlocks = 0;
    document.querySelector(".file-tree__items li").addEventListener("click", () => unlocks++);
    row.click();
    row.dispatchEvent(new dom.window.KeyboardEvent("keydown", {key: "Enter"}));
    assert.equal(unlocks, 2);
    assert.equal(calls.inputDialogs.length, 0);
    assert.equal(store.selection.notebookId, "a");
    await setVisibility(false);
    assert.deepEqual(labels(), ["工作", "资料", "已关闭笔记本", "已关闭"]);
    assert.deepEqual(reads, ["a"]);
});

test("Dock entry points use the main editor without a separate lock control", async t => {
    const {plugin, calls, dom} = await pluginFor("desktop");
    t.after(async () => { await plugin.onunload(); dom.window.close(); });
    const {document} = dom.window;
    const root = document.body.appendChild(document.createElement("div"));
    const tab = document.body.appendChild(document.createElement("div"));
    const store = plugin.store;
    const doc = {id: "p", notebookId: "box", path: "/p.sy", title: "Parent", subFileCount: 1};
    store.notebooks = [{id: "box", name: "Notebook"}];
    store.branches.set("box:/", [doc]);
    store.branches.set("box:/p.sy", []);
    store.documents.set("box:/p.sy", doc);
    store.pinnedDocs = [doc];
    store.recentDocs = [{rootID: "p", title: "Parent"}];
    store.api.preview = async () => ({content: ""});
    await store.select(store.notebookSelection(store.notebooks[0]));
    plugin.mount(root, "dock");
    plugin.mount(tab, "tab");
    const view = plugin.views.get(root);
    view.updateLayout(420);
    document.body.insertAdjacentHTML("beforeend", '<div class="sy__file"><ul data-url="box"><li data-node-id="p" data-path="/p.sy" data-type="navigation-file"><span class="b3-list-item__text">Parent</span></li></ul></div>');
    const native = document.querySelector(".b3-list-item__text");
    root.querySelector(".ct-card-main").click();
    root.querySelector(".ct-pinned-tree .ct-tree-row").click();
    root.querySelector(".ct-recent-open").click();
    native.click();
    await new Promise(setImmediate);
    assert.equal(store.selection.path, "/p.sy");
    view.mobileTitle.dispatchEvent(new dom.window.KeyboardEvent("keydown", {key: "Enter", bubbles: true}));
    view.updateLayout(600);
    root.querySelector(".ct-crumb-current").click();
    tab.querySelector(".ct-crumb-current").click();
    assert.deepEqual(calls.documents.map(doc => [doc.id, doc.position]), [
        ["p", undefined], ["p", undefined], ["p", undefined], ["p", undefined], ["p", undefined], ["p", "right"],
    ]);
});
