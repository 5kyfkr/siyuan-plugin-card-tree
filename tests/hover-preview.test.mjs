import test from "node:test";
import assert from "node:assert/strict";
import {JSDOM} from "jsdom";
import {CardTreeRowHoverPreview, NativeTreeHoverPreview} from "../src/hover-preview.js";
import {nativeTreeDocument} from "../src/native-tree.js";

function harness(t) {
    t.mock.timers.enable({apis: ["setTimeout"]});
    const dom = new JSDOM(`<!doctype html><body>
        <div class="sy__file"><ul data-url="notebook">
            <li data-type="navigation-root"><span class="b3-list-item__text">笔记本</span></li>
            <li data-type="navigation-file" data-node-id="doc-a" data-path="/doc-a.sy">
                <span class="b3-list-item__icon">图标</span><span class="b3-list-item__text">文档 A</span>
                <span class="b3-list-item__action">菜单</span>
            </li>
        </ul><li data-type="navigation-file" data-node-id="doc-b" data-tree-key="notebook:notebook/doc-b">
            <span class="b3-list-item__text">文档 B</span>
        </li></div>
        <div class="sy__bookmark"><li data-type="navigation-file" data-node-id="bookmark"><span class="b3-list-item__text">书签</span></li></div>
        <div id="tooltip" class="tooltip fn__none"></div>
    </body>`);
    const {document} = dom.window;
    const listeners = new Map();
    const bus = {
        on(type, callback) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(callback);
        },
        off(type, callback) { listeners.get(type)?.delete(callback); },
        emit(type, detail) { listeners.get(type)?.forEach(callback => callback({detail})); },
    };
    const requests = [];
    const api = {preview(doc, signal) {
        return new Promise((resolve, reject) => requests.push({doc, signal, resolve, reject}));
    }};
    const preview = new NativeTreeHoverPreview(api, bus, document);
    const tooltip = document.getElementById("tooltip");
    const a = document.querySelector('[data-node-id="doc-a"] .b3-list-item__text');
    const b = document.querySelector('[data-node-id="doc-b"] .b3-list-item__text');
    const show = (target = a, message = "<strong>文档信息</strong><br>更新于昨天") => {
        const detail = {target, message, tooltipElement: tooltip};
        bus.emit("before-show-tooltip", detail);
        tooltip.className = "tooltip";
        tooltip.innerHTML = detail.message;
        return detail;
    };
    const flush = () => new Promise(resolve => setImmediate(resolve));
    const start = async (target = a) => {
        show(target);
        await flush();
        t.mock.timers.tick(250);
        await flush();
        return requests.at(-1);
    };
    t.after(() => { preview.destroy(); dom.window.close(); });
    return {preview, bus, listeners, requests, tooltip, document, a, b, show, start, flush};
}

test("native hover targets support legacy and virtual rows and exclude other controls", t => {
    const h = harness(t);
    assert.deepEqual(nativeTreeDocument(h.a), {id: "doc-a", notebookId: "notebook"});
    assert.deepEqual(nativeTreeDocument(h.b), {id: "doc-b", notebookId: "notebook"});
    for (const selector of [".b3-list-item__icon", ".b3-list-item__action", "[data-type='navigation-root'] span", ".sy__bookmark span"]) {
        assert.equal(nativeTreeDocument(h.document.querySelector(selector)), null);
    }
    h.b.parentElement.setAttribute("aria-disabled", "true");
    assert.equal(nativeTreeDocument(h.b), null);
});

test("disabled preview does no work and enabled previews debounce and cache independently of the card view", async t => {
    const h = harness(t);
    h.show();
    t.mock.timers.tick(1000);
    assert.equal(h.requests.length, 0);
    assert.equal(h.tooltip.querySelector(".ct-hover-preview"), null);
    h.preview.setEnabled(true);
    h.show();
    await h.flush();
    assert.match(h.tooltip.textContent, /正在读取/);
    t.mock.timers.tick(249);
    assert.equal(h.requests.length, 0);
    t.mock.timers.tick(1);
    assert.equal(h.requests.length, 1);
    h.requests[0].resolve({content: '<p>正文 &lt;img onerror=alert(1)&gt;</p><script>alert(1)</script><img src="assets/cover.png">'});
    await h.flush();
    assert.match(h.tooltip.textContent, /文档信息.*更新于昨天/s);
    assert.match(h.tooltip.textContent, /正文 <img onerror=alert\(1\)>/);
    assert.equal(h.tooltip.querySelector("script, [onerror]"), null);
    assert.equal(h.tooltip.querySelector("img").getAttribute("src"), "/assets/cover.png");
    h.show();
    assert.match(h.tooltip.textContent, /正文/);
    await h.flush();
    t.mock.timers.tick(1000);
    assert.equal(h.requests.length, 1);
});

test("switching targets aborts requests and late responses cannot replace another tooltip", async t => {
    const h = harness(t);
    h.preview.setEnabled(true);
    const first = await h.start();
    const second = await h.start(h.b);
    assert.equal(first.signal.aborted, true);
    first.resolve({content: "<p>旧正文</p>"});
    second.resolve({content: "<p>新正文</p>"});
    await h.flush();
    assert.match(h.tooltip.textContent, /新正文/);
    assert.doesNotMatch(h.tooltip.textContent, /旧正文/);
    h.show(h.document.querySelector(".b3-list-item__action"), "菜单提示");
    assert.equal(h.tooltip.textContent, "菜单提示");
    assert.equal(h.tooltip.querySelector(".ct-hover-preview"), null);
});

test("hide and disable cancel pending work and disabling restores the native message", async t => {
    const h = harness(t);
    h.preview.setEnabled(true);
    h.show();
    h.bus.emit("before-hide-tooltip", {tooltipElement: h.tooltip});
    h.tooltip.classList.add("fn__none");
    t.mock.timers.tick(1000);
    assert.equal(h.requests.length, 0);
    const request = await h.start();
    h.preview.setEnabled(false);
    assert.equal(request.signal.aborted, true);
    assert.equal(h.tooltip.querySelector(".ct-hover-preview"), null);
    assert.equal(h.tooltip.textContent, "文档信息更新于昨天");
    assert.equal(h.listeners.get("before-show-tooltip").size, 0);
    request.resolve({content: "<p>关闭后的正文</p>"});
    await h.flush();
    assert.doesNotMatch(h.tooltip.textContent, /关闭后的正文/);
});

test("recycled or detached rows cannot receive a pending response", async t => {
    const h = harness(t);
    h.preview.setEnabled(true);
    const request = await h.start(h.b);
    h.b.parentElement.setAttribute("data-node-id", "doc-c");
    request.resolve({content: "<p>已回收行的正文</p>"});
    await h.flush();
    assert.doesNotMatch(h.tooltip.textContent, /已回收行的正文/);
    const detached = await h.start();
    h.a.parentElement.remove();
    detached.resolve({content: "<p>已移除行的正文</p>"});
    await h.flush();
    assert.doesNotMatch(h.tooltip.textContent, /已移除行的正文/);
});

test("empty documents, errors and broken images retain native document information", async t => {
    const h = harness(t);
    h.preview.setEnabled(true);
    (await h.start()).resolve({content: ""});
    await h.flush();
    assert.match(h.tooltip.textContent, /这篇笔记还没有正文/);
    h.preview.invalidate();
    (await h.start()).reject(new Error("offline"));
    await h.flush();
    assert.match(h.tooltip.textContent, /摘要暂时不可读取/);
    (await h.start()).resolve({content: '<p>正文</p><img src="assets/missing.png">'});
    await h.flush();
    h.tooltip.querySelector("img").dispatchEvent(new h.document.defaultView.Event("error"));
    assert.equal(h.tooltip.querySelector("img"), null);
    assert.match(h.tooltip.textContent, /文档信息.*正文/s);
});

test("lock, invalidation and destroy clear cached content and active requests", async t => {
    const h = harness(t);
    h.preview.setEnabled(true);
    (await h.start()).resolve({content: "<p>原正文</p>"});
    await h.flush();
    assert.equal(h.preview.cache.size, 1);
    h.bus.emit("lock-screen");
    assert.equal(h.preview.cache.size, 0);
    assert.equal(h.tooltip.querySelector(".ct-hover-preview"), null);
    const request = await h.start();
    h.preview.destroy();
    assert.equal(request.signal.aborted, true);
    assert.equal([...h.listeners.values()].every(listeners => !listeners.size), true);
});

test("cache entries expire and notebook identity prevents reusing another notebook's content", async t => {
    const h = harness(t);
    let now = 100000;
    t.mock.method(Date, "now", () => now);
    h.preview.setEnabled(true);
    (await h.start(h.b)).resolve({content: "<p>原笔记本正文</p>"});
    await h.flush();
    now += 60001;
    h.show(h.b);
    assert.match(h.tooltip.textContent, /正在读取/);
    await h.flush();
    t.mock.timers.tick(250);
    h.requests.at(-1).resolve({content: "<p>更新的正文</p>"});
    await h.flush();
    h.b.parentElement.setAttribute("data-tree-key", "notebook:other/doc-b");
    const request = await h.start(h.b);
    assert.equal(request.doc.notebookId, "other");
    assert.doesNotMatch(h.tooltip.textContent, /更新的正文/);
    h.b.parentElement.setAttribute("data-tree-key", "notebook:third/doc-b");
    request.resolve({content: "<p>其他笔记本正文</p>"});
    await h.flush();
    assert.doesNotMatch(h.tooltip.textContent, /其他笔记本正文/);
});

test("tree scrolling cancels pending content and positioning respects native window controls", async t => {
    const h = harness(t);
    h.document.documentElement.classList.add("window-controls-overlay");
    h.document.defaultView.navigator.windowControlsOverlay = {visible: true, getTitlebarAreaRect: () => ({bottom: 40})};
    h.preview.setEnabled(true);
    const request = await h.start();
    assert.equal(h.tooltip.style.top, "44px");
    h.document.querySelector(".sy__file").dispatchEvent(new h.document.defaultView.Event("scroll"));
    assert.equal(request.signal.aborted, true);
    assert.equal(h.tooltip.querySelector(".ct-hover-preview"), null);
});

test("card tree hover shows safe document details and cancels when leaving the tree", async t => {
    t.mock.timers.enable({apis: ["setTimeout"]});
    const dom = new JSDOM("<!doctype html><body><div class='ct-tree-pane'><ul class='ct-pinned-tiles'><li><div class='ct-tree-row'></div></li><li><div class='ct-tree-row'></div></li></ul></div></body>");
    const {document} = dom.window;
    const requests = [];
    const listeners = new Set();
    const store = {
        previews: new Map(),
        previewKey: doc => `${doc.notebookId}:${doc.id}:${doc.mtime}`,
        api: {preview(doc, signal) {
            return new Promise((resolve, reject) => requests.push({doc, signal, resolve, reject}));
        }},
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    };
    const row = document.querySelectorAll(".ct-tree-row")[1];
    const pane = document.querySelector(".ct-tree-pane");
    pane.getBoundingClientRect = () => ({left: 12, right: 240, top: 0, bottom: 640, width: 228, height: 640});
    row.getBoundingClientRect = () => ({left: 128, right: 232, top: 40, bottom: 74, width: 104, height: 34});
    const doc = {id: "doc-a", notebookId: "book-a", title: "标题 A", mtime: "1798400000", ctime: "1795800000", subFileCount: 3};
    const preview = new CardTreeRowHoverPreview(store, document);
    preview.bind(row, doc);
    row.dispatchEvent(new dom.window.Event("pointerenter"));
    t.mock.timers.tick(250);
    assert.equal(document.querySelectorAll(".ct-tree-hover-card").length, 1);
    const request = requests[0];
    request.resolve({content: '<p>正文摘要</p><script>window.compromised = true</script><img src="https://example.com/x.png"><img src="assets/cover.png">'});
    await new Promise(resolve => setImmediate(resolve));
    const card = document.querySelector(".ct-tree-hover-card");
    assert.equal(card.style.left, "248px", "the preview sits beyond the sidebar edge, outside both tile columns");
    assert.match(card.textContent, /标题 A.*正文摘要/s);
    assert.doesNotMatch(card.textContent, /笔记本 A|父级/);
    const date = value => {
        const day = new Date(Number(value) * 1000);
        return `${day.getFullYear()}/${String(day.getMonth() + 1).padStart(2, "0")}/${String(day.getDate()).padStart(2, "0")}`;
    };
    assert.equal(card.querySelector(".ct-tree-hover-meta").textContent,
        `3 篇子文档 · 更新于 ${date(doc.mtime)} · 创建于 ${date(doc.ctime)}`);
    assert.doesNotMatch(card.querySelector(".ct-tree-hover-meta").textContent, /\d{1,2}:\d{2}/);
    assert.equal(card.querySelector("script"), null);
    assert.equal(card.querySelectorAll("img").length, 1);
    assert.equal(card.querySelector("img").getAttribute("src"), "/assets/cover.png");
    document.dispatchEvent(new dom.window.Event("scroll", {bubbles: true}));
    assert.equal(document.querySelector(".ct-tree-hover-card"), null);
    preview.destroy();
    dom.window.close();
});

test("card tree hover aborts an in-flight preview when navigation changes", t => {
    t.mock.timers.enable({apis: ["setTimeout"]});
    const dom = new JSDOM("<!doctype html><body><div class='ct-tree-row'></div></body>");
    const {document} = dom.window;
    const requests = [];
    const store = {
        previews: new Map(),
        previewKey: doc => `${doc.notebookId}:${doc.id}:${doc.mtime}`,
        api: {preview(doc, signal) {
            return new Promise((resolve, reject) => requests.push({doc, signal, resolve, reject}));
        }},
        subscribe() { return () => {}; },
    };
    const row = document.querySelector(".ct-tree-row");
    const preview = new CardTreeRowHoverPreview(store, document);
    preview.bind(row, {id: "doc-a", notebookId: "book-a", title: "标题 A"});
    row.dispatchEvent(new dom.window.Event("pointerenter"));
    t.mock.timers.tick(250);
    assert.equal(requests.length, 1);
    preview.reset();
    assert.equal(requests[0].signal.aborted, true);
    assert.equal(document.querySelector(".ct-tree-hover-card"), null);
    preview.destroy();
    dom.window.close();
});

test("card tree hover keeps the whole preview outside a right-side sidebar", t => {
    t.mock.timers.enable({apis: ["setTimeout"]});
    const dom = new JSDOM("<!doctype html><body><div class='ct-tree-pane'><div class='ct-tree-row'></div></div></body>");
    const {document} = dom.window;
    Object.defineProperty(dom.window, "innerWidth", {value: 640, configurable: true});
    const row = document.querySelector(".ct-tree-row");
    const pane = document.querySelector(".ct-tree-pane");
    pane.getBoundingClientRect = () => ({left: 310, right: 620, top: 0, bottom: 640, width: 310, height: 640});
    row.getBoundingClientRect = () => ({left: 320, right: 600, top: 40, bottom: 74, width: 280, height: 34});
    const store = {
        previews: new Map(),
        previewKey: doc => `${doc.notebookId}:${doc.id}:${doc.mtime}`,
        api: {preview: () => new Promise(() => {})},
        subscribe() { return () => {}; },
    };
    const preview = new CardTreeRowHoverPreview(store, document);
    preview.bind(row, {id: "doc-a", notebookId: "book-a", title: "标题 A"});
    row.dispatchEvent(new dom.window.Event("pointerenter"));
    t.mock.timers.tick(250);
    const card = document.querySelector(".ct-tree-hover-card");
    assert.equal(card.style.left, "8px");
    assert.equal(card.style.width, "294px");
    assert.ok(Number.parseFloat(card.style.left) + Number.parseFloat(card.style.width) <= 302);
    preview.destroy();
    dom.window.close();
});

test("card grid hover previews open beside the card and flip near the viewport edge", async t => {
    t.mock.timers.enable({apis: ["setTimeout"]});
    const dom = new JSDOM("<!doctype html><body><main class='ct-main'><article class='ct-card'></article></main></body>");
    const {document} = dom.window;
    Object.defineProperty(dom.window, "innerWidth", {value: 1000, configurable: true});
    Object.defineProperty(dom.window, "innerHeight", {value: 700, configurable: true});
    const requests = [];
    const store = {
        previews: new Map(),
        previewKey: doc => `${doc.notebookId}:${doc.id}:${doc.mtime}`,
        api: {preview(doc, signal) {
            return new Promise((resolve, reject) => requests.push({doc, signal, resolve, reject}));
        }},
        subscribe() { return () => {}; },
    };
    const element = document.querySelector(".ct-card");
    const preview = new CardTreeRowHoverPreview(store, document);
    const target = {id: "doc-a", notebookId: "book-a", title: "卡片标题", mtime: "1798400000"};
    preview.bind(element, target);
    element.getBoundingClientRect = () => ({left: 300, right: 540, top: 100, bottom: 380, width: 240, height: 280});
    element.dispatchEvent(new dom.window.Event("pointerenter"));
    t.mock.timers.tick(250);
    let hover = document.querySelector(".ct-tree-hover-card");
    assert.equal(hover.style.width, "340px");
    assert.equal(hover.style.left, "548px");
    requests.at(-1).resolve({content: "<p>卡片正文摘要</p>"});
    await new Promise(setImmediate);
    assert.match(hover.textContent, /卡片标题.*卡片正文摘要/s);

    preview.reset();
    element.getBoundingClientRect = () => ({left: 700, right: 940, top: 100, bottom: 380, width: 240, height: 280});
    element.dispatchEvent(new dom.window.Event("pointerenter"));
    t.mock.timers.tick(250);
    hover = document.querySelector(".ct-tree-hover-card");
    assert.equal(hover.style.left, "352px");
    assert.ok(Number.parseFloat(hover.style.left) + Number.parseFloat(hover.style.width) <= 700);

    element.dispatchEvent(new dom.window.Event("click"));
    assert.equal(document.querySelector(".ct-tree-hover-card"), null);
    preview.destroy();
    dom.window.close();
});

test("dock hover previews stay outside the whole plugin sidebar for rows and cards", t => {
    t.mock.timers.enable({apis: ["setTimeout"]});
    const dom = new JSDOM("<!doctype html><body><div class='ct-workspace' data-host='dock'><nav class='ct-tree-pane'><div class='ct-tree-row'></div></nav><main class='ct-main'><article class='ct-card'></article></main></div></body>");
    const {document} = dom.window;
    Object.defineProperty(dom.window, "innerWidth", {value: 1000, configurable: true});
    Object.defineProperty(dom.window, "innerHeight", {value: 700, configurable: true});
    const store = {
        previews: new Map(),
        previewKey: doc => `${doc.notebookId}:${doc.id}:${doc.mtime}`,
        api: {preview: () => new Promise(() => {})},
        subscribe() { return () => {}; },
    };
    const workspace = document.querySelector(".ct-workspace");
    const treePane = document.querySelector(".ct-tree-pane");
    const row = document.querySelector(".ct-tree-row");
    const card = document.querySelector(".ct-card");
    workspace.getBoundingClientRect = () => ({left: 600, right: 980, top: 0, bottom: 700, width: 380, height: 700});
    treePane.getBoundingClientRect = () => ({left: 600, right: 980, top: 0, bottom: 700, width: 380, height: 700});
    row.getBoundingClientRect = () => ({left: 620, right: 720, top: 80, bottom: 114, width: 100, height: 34});
    card.getBoundingClientRect = () => ({left: 620, right: 920, top: 140, bottom: 440, width: 300, height: 300});
    const preview = new CardTreeRowHoverPreview(store, document);
    const target = {id: "doc-a", notebookId: "book-a", title: "标题 A", mtime: "1798400000"};
    preview.bind(row, target);
    preview.bind(card, target);

    row.dispatchEvent(new dom.window.Event("pointerenter"));
    t.mock.timers.tick(250);
    let hover = document.querySelector(".ct-tree-hover-card");
    assert.equal(hover.style.left, "252px");
    assert.ok(Number.parseFloat(hover.style.left) + Number.parseFloat(hover.style.width) <= 592);

    preview.reset();
    card.dispatchEvent(new dom.window.Event("pointerenter"));
    t.mock.timers.tick(250);
    hover = document.querySelector(".ct-tree-hover-card");
    assert.equal(hover.style.left, "252px");
    assert.ok(Number.parseFloat(hover.style.left) + Number.parseFloat(hover.style.width) <= 592);

    preview.reset();
    workspace.getBoundingClientRect = () => ({left: 20, right: 400, top: 0, bottom: 700, width: 380, height: 700});
    treePane.getBoundingClientRect = () => ({left: 20, right: 400, top: 0, bottom: 700, width: 380, height: 700});
    row.getBoundingClientRect = () => ({left: 40, right: 140, top: 80, bottom: 114, width: 100, height: 34});
    card.getBoundingClientRect = () => ({left: 40, right: 340, top: 140, bottom: 440, width: 300, height: 300});
    card.dispatchEvent(new dom.window.Event("pointerenter"));
    t.mock.timers.tick(250);
    hover = document.querySelector(".ct-tree-hover-card");
    assert.equal(hover.style.left, "408px");
    assert.equal(hover.style.width, "340px");
    assert.ok(Number.parseFloat(hover.style.left) >= 400);
    preview.destroy();
    dom.window.close();
});
