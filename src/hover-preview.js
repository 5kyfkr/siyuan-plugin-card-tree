import {extractPreview} from "./content.js";
import {nativeTreeDocument} from "./native-tree.js";

const HOVER_DELAY = 250;
const CACHE_LIMIT = 100;
const CACHE_TTL = 60000;

function hoverDate(value) {
    if (value == null || value === "") return "";
    const timestamp = Number(value);
    if (Number.isFinite(timestamp) && timestamp > 0) {
        const date = new Date(timestamp * 1000);
        if (Number.isFinite(date.getTime())) {
            return `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}`;
        }
    }
    const date = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(String(value).trim());
    return date ? `${date[1]}/${date[2].padStart(2, "0")}/${date[3].padStart(2, "0")}` : "";
}

export class NativeTreeHoverPreview {
    constructor(api, eventBus, doc = globalThis.document) {
        this.api = api;
        this.eventBus = eventBus;
        this.document = doc;
        this.cache = new Map();
        this.enabled = false;
        this.sequence = 0;
        this.active = null;
        this.onShow = event => this.show(event.detail);
        this.onHide = () => this.reset();
        this.onLock = () => this.invalidate();
        this.onScroll = event => {
            if (event.target?.closest?.(".sy__file")) this.reset(true);
        };
    }

    setEnabled(enabled) {
        if (this.enabled === enabled) return;
        this.enabled = enabled;
        if (enabled) {
            this.eventBus.on("before-show-tooltip", this.onShow);
            this.eventBus.on("before-hide-tooltip", this.onHide);
            this.eventBus.on("lock-screen", this.onLock);
            this.document.addEventListener("scroll", this.onScroll, true);
        } else {
            this.eventBus.off("before-show-tooltip", this.onShow);
            this.eventBus.off("before-hide-tooltip", this.onHide);
            this.eventBus.off("lock-screen", this.onLock);
            this.document.removeEventListener("scroll", this.onScroll, true);
            this.invalidate();
        }
    }

    show(detail) {
        this.reset();
        const doc = nativeTreeDocument(detail.target);
        if (!this.enabled || !doc || !detail.message || !detail.tooltipElement) return;
        const state = {
            doc, target: detail.target, tooltip: detail.tooltipElement,
            key: `${doc.notebookId}:${doc.id}`,
            token: String(++this.sequence), controller: new AbortController(),
        };
        this.active = state;
        const cached = this.cache.get(state.key);
        const preview = cached && Date.now() - cached.time < CACHE_TTL ? cached.preview : null;
        const container = this.document.createElement("div");
        container.className = "ct-hover-preview";
        container.dataset.ctHoverToken = state.token;
        this.render(container, preview);
        detail.message += container.outerHTML;
        // 宿主在同步事件返回后填充并定位提示框。
        queueMicrotask(() => {
            if (!this.isCurrent(state)) return;
            state.maxHeight = state.tooltip.style.maxHeight;
            this.bindImage(state);
            this.position(state);
        });
        if (preview) {
            this.cache.delete(state.key);
            this.cache.set(state.key, cached);
        } else {
            this.timer = setTimeout(() => {
                this.timer = null;
                void this.load(state);
            }, HOVER_DELAY);
        }
    }

    container(state) {
        return state.tooltip.querySelector(`.ct-hover-preview[data-ct-hover-token="${state.token}"]`);
    }

    isCurrent(state) {
        const doc = nativeTreeDocument(state.target);
        return this.enabled && this.active === state && state.target.isConnected &&
            !state.tooltip.classList.contains("fn__none") &&
            doc?.id === state.doc.id && doc.notebookId === state.doc.notebookId && Boolean(this.container(state));
    }

    async load(state) {
        if (!this.isCurrent(state)) return;
        let preview;
        try {
            const data = await this.api.preview(state.doc, state.controller.signal);
            if (!this.isCurrent(state)) return;
            preview = extractPreview(data.content, this.document.defaultView.DOMParser);
            this.cache.delete(state.key);
            this.cache.set(state.key, {preview, time: Date.now()});
            if (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value);
        } catch {
            if (!this.isCurrent(state) || state.controller.signal.aborted) return;
            preview = {error: true};
        }
        this.render(this.container(state), preview);
        this.bindImage(state);
        this.position(state);
    }

    render(container, preview) {
        container.replaceChildren();
        if (preview?.image) {
            const image = this.document.createElement("img");
            image.className = "ct-hover-preview-image";
            image.alt = "";
            image.src = preview.image;
            container.append(image);
        }
        const excerpt = this.document.createElement("p");
        excerpt.className = "ct-hover-preview-excerpt";
        excerpt.textContent = !preview ? "正在读取正文摘要…" : preview.error ? "摘要暂时不可读取" :
            preview.excerpt || "这篇笔记还没有正文";
        container.append(excerpt);
    }

    bindImage(state) {
        const image = this.container(state)?.querySelector("img");
        image?.addEventListener("error", () => {
            if (!this.isCurrent(state)) return;
            image.remove();
            this.position(state);
        }, {once: true});
    }

    position(state) {
        const {tooltip, target} = state;
        const win = this.document.defaultView;
        const rect = target.parentElement.getBoundingClientRect();
        const overlay = win.navigator.windowControlsOverlay;
        const minTop = overlay?.visible && this.document.documentElement.classList.contains("window-controls-overlay") &&
            !this.document.body.classList.contains("body--fullscreen") ? Math.max(8, overlay.getTitlebarAreaRect().bottom + 4) : 8;
        tooltip.style.maxHeight = Math.max(0, win.innerHeight - minTop - 8) + "px";
        const width = tooltip.offsetWidth;
        const height = tooltip.offsetHeight;
        const left = rect.right + 8 + width <= win.innerWidth - 8 ? rect.right + 8 : rect.left - width - 8;
        tooltip.style.left = Math.max(8, Math.min(left, win.innerWidth - width - 8)) + "px";
        tooltip.style.top = Math.max(minTop, Math.min(rect.top + (rect.height - height) / 2, win.innerHeight - height - 8)) + "px";
    }

    reset(restore = false) {
        clearTimeout(this.timer);
        this.timer = null;
        const state = this.active;
        this.active = null;
        if (!state) return;
        state.controller.abort();
        const container = this.container(state);
        if (!container) return;
        container.remove();
        if (restore && state.target.isConnected && !state.tooltip.classList.contains("fn__none")) {
            this.position(state);
            state.tooltip.style.maxHeight = state.maxHeight || "";
        }
    }

    invalidate() {
        this.cache.clear();
        this.reset(true);
    }

    destroy() {
        this.setEnabled(false);
    }
}

export class CardTreeRowHoverPreview {
    constructor(store, doc = globalThis.document) {
        this.store = store;
        this.document = doc;
        this.active = null;
        this.sequence = 0;
        this.onScroll = event => {
            if (event.target?.closest?.(".ct-tree-hover-card")) return;
            this.reset();
        };
        this.onPointerDown = () => this.reset();
        this.unsubscribe = store.subscribe(change => {
            if (change.cards || change.tree || change.treeBranch || change.treeOrder || change.bookmarks || change.recent) this.reset();
        });
        doc.addEventListener("scroll", this.onScroll, true);
        doc.addEventListener("pointerdown", this.onPointerDown, true);
    }

    bind(row, doc) {
        if (!doc?.id || doc.locked || doc.unavailable) return;
        row.addEventListener("pointerenter", event => {
            if (event.pointerType && event.pointerType !== "mouse") return;
            this.open(row, doc);
        });
        row.addEventListener("pointerleave", event => {
            if (this.active?.row !== row || this.active.card?.contains(event.relatedTarget)) return;
            this.deferClose(this.active);
        });
        row.addEventListener("click", () => {
            if (this.active?.row === row) this.reset();
        });
    }

    open(row, doc) {
        this.reset();
        const state = {
            row, doc,
            mode: row.closest?.(".ct-card") ? "card" : "tree",
            metadata: null,
            key: this.store.previewKey(doc),
            controller: new AbortController(),
            token: ++this.sequence,
        };
        this.active = state;
        state.timer = setTimeout(() => {
            state.timer = null;
            if (!this.isCurrent(state)) return;
            state.card = this.document.createElement("aside");
            state.card.className = "ct-tree-hover-card";
            state.card.setAttribute("role", "tooltip");
            state.card.dataset.previewToken = String(state.token);
            state.card.addEventListener("pointerenter", () => clearTimeout(state.hideTimer));
            state.card.addEventListener("pointerleave", event => {
                if (state.row.contains(event.relatedTarget)) return;
                this.deferClose(state);
            });
            this.render(state, this.store.previews.get(state.key));
            this.document.body.append(state.card);
            this.position(state);
            const cached = this.store.previews.get(state.key);
            if (!cached || cached.error) void this.load(state);
            if (state.doc.notebookDocument) void this.loadMetadata(state);
        }, 250);
    }

    isCurrent(state) {
        return this.active === state && state.row.isConnected && !state.controller.signal.aborted;
    }

    render(state, preview) {
        const card = state.card;
        if (!card) return;
        card.replaceChildren();
        const title = this.document.createElement("strong");
        title.className = "ct-tree-hover-title";
        title.textContent = state.doc.title || "未命名文档";
        card.append(title);
        const metadata = [];
        const subFileCount = state.metadata?.subFileCount ?? state.doc.subFileCount;
        if (Number(subFileCount) > 0) metadata.push(`${Number(subFileCount)} 篇子文档`);
        const updated = hoverDate(state.metadata?.mtime) || hoverDate(state.doc.mtime) || hoverDate(state.doc.hMtime);
        const created = hoverDate(state.metadata?.ctime) || hoverDate(state.doc.ctime) || hoverDate(state.doc.hCtime);
        if (updated) metadata.push(`更新于 ${updated}`);
        if (created) metadata.push(`创建于 ${created}`);
        if (metadata.length) {
            const line = this.document.createElement("div");
            line.className = "ct-tree-hover-meta";
            line.textContent = metadata.join(" · ");
            card.append(line);
        }

        if (preview?.image) {
            const image = this.document.createElement("img");
            image.className = "ct-tree-hover-image";
            image.alt = "";
            image.src = preview.image;
            image.addEventListener("error", () => {
                if (!this.isCurrent(state)) return;
                image.remove();
                this.position(state);
            }, {once: true});
            card.append(image);
        }
        const excerpt = this.document.createElement("p");
        excerpt.className = "ct-tree-hover-excerpt";
        excerpt.textContent = !preview ? "正在读取正文摘要…" : preview.error ? "摘要暂时不可读取" :
            preview.excerpt || "这篇笔记还没有正文";
        card.append(excerpt);
    }

    async load(state) {
        if (!this.isCurrent(state) || !state.card) return;
        try {
            const data = await this.store.api.preview(state.doc, state.controller.signal);
            if (!this.isCurrent(state)) return;
            const preview = extractPreview(data.content, this.document.defaultView.DOMParser);
            this.store.previews.set(state.key, preview);
            this.render(state, preview);
        } catch (error) {
            if (!this.isCurrent(state) || state.controller.signal.aborted) return;
            const preview = {error: error.message || true};
            this.store.previews.set(state.key, preview);
            this.render(state, preview);
        }
        this.position(state);
    }

    async loadMetadata(state) {
        if (!this.isCurrent(state) || typeof this.store.api.docInfo !== "function") return;
        try {
            const metadata = await this.store.api.docInfo(state.doc.id, state.doc.notebookId, state.controller.signal);
            if (!this.isCurrent(state) || !metadata) return;
            state.metadata = metadata;
            this.render(state, this.store.previews.get(state.key));
            this.position(state);
        } catch {
            // Metadata is optional; the notebook preview remains usable without it.
        }
    }

    position(state) {
        if (!state.card?.isConnected) return;
        const row = state.row.getBoundingClientRect();
        const card = state.card;
        const win = this.document.defaultView;
        const maxWidth = Math.max(0, Math.min(340, win.innerWidth - 16));
        const gap = 8;
        const margin = 8;
        const placeOutside = edge => {
            const spaceRight = Math.max(0, win.innerWidth - edge.right - gap - margin);
            const spaceLeft = Math.max(0, edge.left - gap - margin);
            const placeRight = spaceRight >= maxWidth || (spaceLeft < maxWidth && spaceRight > spaceLeft);
            const available = placeRight ? spaceRight : spaceLeft;
            const width = Math.min(maxWidth, available);
            card.style.width = `${width}px`;
            const height = card.offsetHeight;
            const left = placeRight ? edge.right + gap : edge.left - gap - width;
            card.style.left = `${left}px`;
            card.style.top = `${Math.max(margin, Math.min(row.top + (row.height - height) / 2, win.innerHeight - height - margin))}px`;
        };
        const workspace = state.row.closest?.(".ct-workspace");
        if (workspace?.dataset?.host === "dock") {
            placeOutside(workspace.getBoundingClientRect());
            return;
        }
        if (state.mode === "card") {
            const spaceRight = Math.max(0, win.innerWidth - row.right - gap - margin);
            const spaceLeft = Math.max(0, row.left - gap - margin);
            card.style.width = `${maxWidth}px`;
            if (spaceRight >= maxWidth || spaceLeft >= maxWidth) {
                const placeRight = spaceRight >= maxWidth || (spaceLeft < maxWidth && spaceRight > spaceLeft);
                const height = card.offsetHeight;
                card.style.left = `${placeRight ? row.right + gap : row.left - gap - maxWidth}px`;
                card.style.top = `${Math.max(margin, Math.min(row.top + (row.height - height) / 2, win.innerHeight - height - margin))}px`;
                return;
            }
            const height = card.offsetHeight;
            const left = Math.max(margin, Math.min(row.left + (row.width - maxWidth) / 2, win.innerWidth - maxWidth - margin));
            const spaceBelow = Math.max(0, win.innerHeight - row.bottom - gap - margin);
            const spaceAbove = Math.max(0, row.top - gap - margin);
            const placeBelow = spaceBelow >= height || spaceBelow >= spaceAbove;
            const top = placeBelow ? row.bottom + gap : row.top - gap - height;
            card.style.left = `${left}px`;
            card.style.top = `${Math.max(margin, Math.min(top, win.innerHeight - height - margin))}px`;
            return;
        }
        // Anchor tree previews to the sidebar edge so two-column pinned tiles
        // never place the preview in the gutter between columns.
        const pane = state.row.closest(".ct-tree-pane");
        const edge = pane?.getBoundingClientRect() || row;
        placeOutside(edge);
    }

    deferClose(state) {
        clearTimeout(state.hideTimer);
        state.hideTimer = setTimeout(() => {
            if (this.active === state) this.reset();
        }, 180);
    }

    reset() {
        const state = this.active;
        if (!state) return;
        this.active = null;
        clearTimeout(state.timer);
        clearTimeout(state.hideTimer);
        state.controller.abort();
        state.card?.remove();
    }

    destroy() {
        this.reset();
        this.unsubscribe?.();
        this.document.removeEventListener("scroll", this.onScroll, true);
        this.document.removeEventListener("pointerdown", this.onPointerDown, true);
    }
}
