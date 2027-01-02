import {menuIcon} from "./menu-icons.js";
import {extractPreview} from "./content.js";
import {canDropOnShelf, longPress, ShelfDnd} from "./shelf-dnd.js";
import {createShelfFrame} from "./shelf-frame.js";
import {resolveShelfItems} from "./shelf-ops.js";

const content = `
<section class="ct-shelf">
    <div class="ct-shelf-tools">
        <button type="button" class="ct-button ct-shelf-select">全选</button>
        <span class="ct-shelf-count" role="status"></span>
        <button type="button" class="ct-button ct-shelf-clear" title="仅清空暂存记录">清空</button>
    </div>
    <ul class="ct-shelf-list" aria-label="暂存内容"></ul>
    <div class="ct-shelf-footer">
        <div class="ct-shelf-destination">
            <label>放到<input type="search" placeholder="搜索目标文档" aria-label="搜索目标文档"></label>
            <button type="button" class="ct-button ct-shelf-current" title="选择当前文档">当前文档</button>
        </div>
        <div class="ct-shelf-results" hidden></div>
        <div class="ct-shelf-actions">
            <button type="button" data-operation="copy" title="复制块或创建子文档。目标正文有光标时，在光标处插入块或副本引用">复制</button>
            <button type="button" data-operation="move" title="移动块或文档及其下级文档。目标正文有光标时，在光标处插入块或文档引用">移动</button>
            <button type="button" data-operation="ref" title="在光标处或目标文末插入原文档或原块的引用">插入块引用</button>
        </div>
    </div>
</section>`;

export class ShelfDialog {
    constructor(Dialog, store, actions) {
        this.store = store;
        this.actions = actions;
        this.selected = new Set();
        this.lifecycle = new AbortController();
        this.dialog = new Dialog({
            title: "暂存架", content, transparent: true, hideCloseIcon: true, resizeCallback: () => this.floating?.remember(),
            disableAnimation: true, disableClose: true, width: "340px", height: "356px",
            destroyCallback: () => {
                this.dispose();
                actions.closed();
            },
        });
        this.floating = createShelfFrame(this.dialog, this.lifecycle.signal, {
            mobile: actions.mobile, minimized: actions.minimized,
            onClose: () => this.destroy(), onVisibilityChange: actions.onVisibilityChange,
            onStateChange: actions.onStateChange,
        });
        const {frame, overlay} = this.floating;
        const root = this.root = frame.querySelector(".ct-shelf");
        this.list = root.querySelector(".ct-shelf-list");
        this.input = root.querySelector("input");
        this.results = root.querySelector(".ct-shelf-results");
        this.select = root.querySelector(".ct-shelf-select");
        this.clear = root.querySelector(".ct-shelf-clear");
        this.clear.onclick = () => store.removeShelfItems(store.shelfItems.map(item => item.id));
        this.select.onclick = () => {
            this.selected = new Set(this.selected.size ? [] : store.shelfItems.map(item => item.id));
            this.sync();
        };
        this.input.oninput = () => this.search();
        this.input.onfocus = () => this.input.select();
        root.querySelector(".ct-shelf-current").onclick = () => this.current();
        for (const button of root.querySelectorAll("[data-operation]")) {
            // Keep the editor selection available until the click captures its position.
            button.onmousedown = event => { if (event.button === 0) event.preventDefault(); };
            button.onclick = () => actions.place(this.items(), this.targetId, button.dataset.operation);
        }
        this.dnd = new ShelfDnd(overlay, {
            fromShelf: true, onAdd: actions.add, onPlace: actions.menu, onBookmark: actions.bookmark, editorId: actions.editorId,
            itemsFor: row => actions.busy?.() ? [] : this.items(row.dataset.shelfId),
        });
        // A newly revealed floating dock can cover the drop target for the entire drag.
        if (!actions.mobile) document.addEventListener("dragenter", event => {
            const dock = event.target.closest?.(".layout--float");
            if (this.visible && dock && Number(dock.style.zIndex) > Number(overlay.style.zIndex) &&
                !window.siyuan?.dialogs?.length && canDropOnShelf(event.dataTransfer)) this.raise();
        }, {capture: true, signal: this.lifecycle.signal});
        this.list.addEventListener("pointerdown", event => {
            const row = event.target.closest("[data-shelf-id]");
            if (!row || event.pointerType !== "touch" || event.isPrimary === false ||
                event.target.closest(".ct-shelf-item-open, .ct-shelf-item-remove") || !row.draggable) return;
            this.touch?.finish(true);
            const move = (x, y) => this.dnd.moveTouch(document.elementFromPoint(x, y), x, y);
            this.touch = longPress(event, row, {
                start: () => this.dnd.startTouch(row), move,
                end: (gesture, cancelled, x, y) => {
                    this.touch = null;
                    if (gesture.active && !cancelled) {
                        move(x, y);
                        this.ignoreClick = Date.now() + 450;
                    }
                    this.dnd.endTouch(cancelled, x, y);
                },
            });
        });
        this.list.oncontextmenu = event => { if (this.touch) event.preventDefault(); };
        this.unsubscribe = store.subscribe(change => {
            if (change.shelf || change.readable) this.render(Boolean(change.shelf && !change.readable));
            if (change.readable) this.choose(null);
        });
        Promise.resolve(actions.ready).then(() => {
            if (this.lifecycle.signal.aborted) return;
            this.render();
            if (!this.input.value) this.current();
        });
    }

    get expanded() {
        return !this.floating.frame.hidden;
    }

    get visible() {
        return !this.lifecycle.signal.aborted && !this.floating.overlay.hidden;
    }

    setVisible(visible) {
        if (this.lifecycle.signal.aborted || this.visible === visible) return;
        if (!visible) {
            this.touch?.finish(true);
            this.dnd.endTouch(true);
        }
        this.floating.setVisible(visible);
        if (visible) this.raise();
    }

    expand() {
        if (this.lifecycle.signal.aborted || this.visible && this.expanded) return;
        this.floating.expand();
        this.raise();
    }

    minimize() {
        if (!this.visible || !this.expanded) return;
        this.floating.minimize();
    }

    raise() {
        if (!this.visible) return;
        const {overlay} = this.floating;
        if (Number.isFinite(window.siyuan?.zIndex)) overlay.style.zIndex = ++window.siyuan.zIndex;
    }

    items(dragged) {
        if (dragged && !this.selected.has(dragged)) return this.store.shelfItems.filter(item => item.id === dragged);
        return this.store.shelfItems.filter(item => !this.selected.size || this.selected.has(item.id));
    }

    sync() {
        const count = this.store.shelfItems.length;
        this.floating.setCount(count);
        const busy = Boolean(this.actions.busy?.());
        this.root.querySelector(".ct-shelf-count").textContent = this.selected.size
            ? "已选 " + this.selected.size + " / " + count : count ? "将处理全部 " + count + " 项" : "共 0 项";
        this.select.textContent = this.selected.size ? "取消选择" : "全选";
        this.select.disabled = this.clear.disabled = !count || busy;
        for (const row of this.list.querySelectorAll("[data-shelf-id]")) {
            row.querySelector(".ct-shelf-label").setAttribute("aria-pressed", String(this.selected.has(row.dataset.shelfId)));
            row.querySelector(".ct-shelf-item-open").disabled = busy || !row.draggable;
            row.querySelector(".ct-shelf-item-remove").disabled = busy;
        }
        for (const action of this.root.querySelectorAll("[data-operation]")) {
            action.disabled = busy || !count || !this.targetId || Boolean(window.siyuan?.config?.readonly);
        }
    }

    choose(doc) {
        this.lookup?.abort();
        clearTimeout(this.timer);
        this.targetId = doc?.id;
        const title = doc?.title || "";
        if (this.input.value !== title) this.input.value = title;
        this.input.title = doc?.path || title;
        this.results.hidden = true;
        this.results.replaceChildren();
        this.sync();
    }

    async current() {
        this.choose(null);
        const id = this.actions.current() || this.store.selection?.id;
        if (!id) return;
        const {signal} = this.lookup = new AbortController();
        const info = await this.store.api.blockInfo(id, signal).catch(() => null);
        if (!signal.aborted && info?.rootID === id && this.store.notebooks.some(book => book.id === info.box)) {
            this.choose({id, title: info.rootTitle || "未命名文档"});
        }
    }

    search() {
        const query = this.input.value;
        // Keep the input and its selection intact during IME composition and mid-string edits.
        this.choose({title: query});
        if (!query.trim()) return;
        const {signal} = this.lookup = new AbortController();
        this.results.hidden = false;
        this.results.textContent = "正在搜索…";
        this.timer = setTimeout(async () => {
            try {
                const docs = await this.store.api.searchDocuments(query.trim(), signal);
                if (signal.aborted) return;
                this.results.textContent = docs.length ? "" : "未找到文档";
                for (const doc of docs.slice(0, 20)) {
                    const choice = document.createElement("button");
                    choice.type = "button";
                    choice.textContent = doc.path || doc.title;
                    choice.title = choice.textContent;
                    choice.onclick = () => this.choose(doc);
                    this.results.append(choice);
                }
            } catch { if (!signal.aborted) this.results.textContent = "搜索失败，请重试"; }
        }, 180);
    }

    async render(reuseRows = false) {
        this.read?.abort();
        const {signal} = this.read = new AbortController();
        const items = this.store.shelfItems;
        this.selected = new Set(items.filter(item => this.selected.has(item.id)).map(item => item.id));
        // Keep existing labels on local adds/removals. Refresh and access changes invalidate them.
        const cached = new Map();
        if (reuseRows) {
            for (const row of this.list.querySelectorAll("[data-shelf-id]")) cached.set(row.dataset.shelfId, row);
        }
        const missing = items.filter(item => !cached.has(item.id));
        const ordered = () => items.map(item => cached.get(item.id)).filter(Boolean);
        this.list.replaceChildren(...ordered());
        this.sync();
        if (items.length && !missing.length) return;
        const status = document.createElement("li");
        status.className = "ct-shelf-empty";
        status.innerHTML = menuIcon("tray") + "<span>" + (items.length ? "正在读取…" : "拖入卡片、文档树节点或正文块") + "</span>";
        this.list.append(status);
        if (!items.length) return;
        try {
            const rows = await resolveShelfItems(this.store.api, missing, signal, this.store.notebooks);
            const ids = rows.filter(row => row.kind === "block" && !row.unavailable).map(row => row.id);
            const doms = ids.length ? await this.store.api.blockDOMs(ids, signal).catch(() => ({})) : {};
            if (signal.aborted) return;
            for (const item of rows) cached.set(item.id, this.row(item, doms?.[item.id]));
            this.list.replaceChildren(...ordered());
            this.sync();
        } catch { if (!signal.aborted) status.textContent = "读取失败，请重新打开暂存架"; }
    }

    row(item, markup) {
        const row = document.createElement("li");
        row.className = "ct-shelf-item";
        row.dataset.shelfId = item.id;
        row.dataset.shelfKind = item.kind;
        row.draggable = !item.unavailable;
        row.innerHTML = '<button type="button" class="ct-shelf-label"><span class="ct-shelf-kind"></span><span class="ct-shelf-item-label"></span></button>' +
            '<button type="button" class="ct-button ct-shelf-item-open" title="' + (item.kind === "block" ? "定位块" : "打开笔记") + '" aria-label="' + (item.kind === "block" ? "定位块" : "打开笔记") + '">' +
            menuIcon("arrow-square-out") + '</button>' +
            '<button type="button" class="ct-button ct-shelf-item-remove" title="移出暂存架" aria-label="移出暂存架">×</button>';
        const label = row.querySelector(".ct-shelf-label");
        const excerpt = markup && extractPreview(markup, window.DOMParser).excerpt;
        label.title = item.unavailable ? item.id : [item.title, excerpt].filter(Boolean).join("\n");
        label.querySelector(".ct-shelf-kind").textContent = item.kind === "doc" ? "文档" : "块";
        label.querySelector(".ct-shelf-item-label").textContent = item.unavailable ? "内容暂不可用" :
            excerpt || (item.kind === "block" ? item.title + " · " + item.id.slice(-7) : item.title);
        const open = row.querySelector(".ct-shelf-item-open");
        open.disabled = Boolean(item.unavailable);
        open.onclick = () => {
            if (open.disabled || this.actions.busy?.()) return;
            if (item.kind === "block") this.actions.openBlock?.(item.id);
            else if (item.kind === "doc") this.actions.open?.(item.id);
        };
        label.onclick = event => {
            if (this.ignoreClick > Date.now() || this.actions.busy?.()) return;
            const ids = this.store.shelfItems.map(entry => entry.id);
            const start = ids.indexOf(this.anchor);
            const end = ids.indexOf(item.id);
            if (event.shiftKey && start >= 0) {
                for (const id of ids.slice(Math.min(start, end), Math.max(start, end) + 1)) this.selected.add(id);
            } else {
                if (this.selected.has(item.id)) this.selected.delete(item.id);
                else this.selected.add(item.id);
                this.anchor = item.id;
            }
            this.sync();
        };
        row.querySelector(".ct-shelf-item-remove").onclick = () => this.store.removeShelfItems(item.id);
        return row;
    }

    dispose() {
        if (this.lifecycle.signal.aborted) return;
        this.unsubscribe?.();
        this.read?.abort();
        this.lookup?.abort();
        clearTimeout(this.timer);
        this.lifecycle.abort();
        this.touch?.finish(true);
        this.dnd?.dispose();
    }

    destroy() {
        if (this.lifecycle.signal.aborted) return;
        this.dispose();
        this.floating.destroy();
    }
}
