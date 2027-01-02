import {canDropBookmark, draggedBookmarks} from "./bookmark-input.js";
import {nativeTreeDocument} from "./native-tree.js";
import {normalizeShelfItems} from "./store.js";

export const SHELF_MIME = "application/x-card-tree-shelf";
export const CARD_MIME = "application/x-card-tree-card";
const has = (transfer, type) => Array.from(transfer?.types || []).includes(type);
export const canDropOnShelf = transfer => has(transfer, CARD_MIME) || canDropBookmark(transfer);
export const canCollect = transfer => has(transfer, SHELF_MIME) || canDropOnShelf(transfer);

const NATIVE_EDITOR_DROP_CLASSES = ["dragover__top", "dragover__bottom"];

export function shelfTransferItems(transfer) {
    const workspace = globalThis.window?.siyuan?.config?.system?.workspaceDir;
    const format = [SHELF_MIME, CARD_MIME].find(type => has(transfer, type));
    if (!format) return canDropBookmark(transfer) ? draggedBookmarks(transfer, workspace).map(id => ({id})) : [];
    try {
        const data = JSON.parse(transfer.getData(format));
        if (workspace && data.workspace && workspace !== data.workspace) return [];
        return normalizeShelfItems(data.items);
    } catch { return []; }
}

export function writeDrag(transfer, items, fromShelf = false) {
    if (!transfer || !items.length) return;
    const workspace = globalThis.window?.siyuan?.config?.system?.workspaceDir;
    try {
        transfer.setData(fromShelf ? SHELF_MIME : CARD_MIME, JSON.stringify({items, workspace}));
        transfer.effectAllowed = "copyMove";
    } catch { /* Some WebViews only support native formats. */ }
}

function destination(node, fromShelf, editorId, x, y) {
    if (!node?.closest || node.closest("[hidden], [inert]")) return null;
    const group = node.closest("[data-bookmark-drop-group]");
    if (group) return {node: group, groupId: group.dataset.bookmarkDropGroup};
    if (!fromShelf) {
        const zone = node.closest("[data-shelf-dropzone]");
        return zone && {node: zone};
    }
    const doc = node.closest("[data-shelf-target-id]");
    if (doc) return {node: doc, targetId: doc.dataset.shelfTargetId};
    const file = node.closest(".sy__file li[data-type='navigation-file']");
    if (file) {
        const targetId = nativeTreeDocument(file.querySelector(".b3-list-item__text"))?.id;
        return targetId ? {node: file, targetId} : null;
    }
    const editor = node.closest(".protyle-wysiwyg");
    const targetId = editor && editorId?.(editor);
    const location = editor && shelfEditorPlacement(editor, node, y, editorId);
    return targetId ? {node: editor, targetId, location, editor} : null;
}

function editorBlock(editor, id) {
    if (!editor || !id) return null;
    return [...editor.querySelectorAll("[data-node-id]")].find(node => node.dataset.nodeId === id) || null;
}

function blockPlacement(editor, block, before, editorId) {
    if (!editor || !block || !editor.contains(block)) return null;
    const parent = block.parentElement?.closest("[data-node-id]");
    const siblings = [...(block.parentElement?.children || [])].filter(child => child.hasAttribute("data-node-id"));
    const index = siblings.indexOf(block);
    if (index < 0) return null;
    return {
        editorId: editorId?.(editor),
        parentID: parent?.dataset.nodeId || editorId?.(editor),
        previousID: before ? siblings[index - 1]?.dataset.nodeId : block.dataset.nodeId,
        nextID: before ? block.dataset.nodeId : undefined,
        anchorID: block.dataset.nodeId,
        before,
        empty: !block.querySelector('[contenteditable="true"]') ||
            !block.querySelector('[contenteditable="true"]').textContent.replace(/[\u200B\uFEFF]/g, "").trim() &&
            !block.querySelector("img,video,audio,iframe,svg,canvas,[data-type='NodeAttributeView'],.render-node"),
    };
}

export function shelfEditorPlacement(editor, target, y, editorId) {
    if (!editor || !target || !editor.contains(target)) return null;
    let block = target.closest?.("[data-node-id]");
    if (!block) {
        const blocks = [...editor.children].filter(child => child.hasAttribute?.("data-node-id"));
        if (!blocks.length) return null;
        block = blocks.find(child => {
            const bounds = child.getBoundingClientRect();
            return y >= bounds.top && y <= bounds.bottom;
        });
        if (!block) {
            const first = blocks[0].getBoundingClientRect();
            block = y < first.top ? blocks[0] : blocks.at(-1);
        }
    }
    if (!block) return null;
    const bounds = block.getBoundingClientRect();
    return blockPlacement(editor, block, y < bounds.top + bounds.height / 2, editorId);
}

export function shelfCursorPlacement(editorId) {
    const selection = document.getSelection?.();
    if (!selection?.rangeCount || !selection.anchorNode) return null;
    const node = selection.anchorNode.nodeType === 1 ? selection.anchorNode : selection.anchorNode.parentElement;
    const editor = node?.closest?.(".protyle-wysiwyg");
    if (!editor || !editorId?.(editor)) return null;
    const block = node.closest("[data-node-id]");
    if (!block) return null;
    const editable = block.querySelector('[contenteditable="true"]');
    const empty = !editable || !editable.textContent.replace(/[\u200B\uFEFF]/g, "").trim() &&
        !editable.querySelector("img,video,audio,iframe,svg,canvas,[data-type='NodeAttributeView'],.render-node");
    return blockPlacement(editor, block, empty, editorId);
}

// The floating shelf owns the listeners outside the plugin's workspaces.
export class ShelfDnd {
    constructor(root, {fromShelf = false, onAdd, onPlace, onBookmark, itemsFor, editorId, onHover, groups} = {}) {
        this.root = root;
        this.fromShelf = fromShelf;
        this.actions = {onAdd, onPlace, onBookmark, itemsFor, editorId, onHover, groups};
        this.nativeIndicator = null;
        this.nativeIndicatorClass = "";
        const doc = root.ownerDocument;
        this.lifecycle = new doc.defaultView.AbortController();
        const listen = (node, type, callback, capture = false) =>
            node.addEventListener(type, callback, {capture, signal: this.lifecycle.signal});
        listen(root, "dragstart", event => {
            const source = event.target.closest("[data-shelf-id]");
            if (source && !event.defaultPrevented) writeDrag(event.dataTransfer, itemsFor(source), fromShelf);
        }, true);
        const handle = (event, underMask) => {
            const transfer = event.dataTransfer;
            // The data store is protected until drop. Use only MIME types during dragover.
            const outgoing = has(transfer, SHELF_MIME);
            if (!outgoing && !canDropOnShelf(transfer)) return;
            const dest = destination(underMask || event.target, outgoing, editorId, event.clientX, event.clientY);
            // Normal bookmark drops bubble to the view, preserving existing sort rules.
            if (!dest || (dest.groupId && !underMask)) {
                if (outgoing) {
                    this.clearNativeIndicator();
                    this.highlight(null);
                }
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            if (event.type === "dragover") {
                transfer.dropEffect = transfer.effectAllowed === "move" ? "move" : "copy";
                this.setNativeIndicator(dest);
                this.highlight(dest.node);
            } else {
                this.clearNativeIndicator();
                this.highlight(null);
                this.commit(dest, shelfTransferItems(transfer), event.clientX, event.clientY);
            }
        };
        // SiYuan's split-pane preview covers the workspace when a host tab is dragged.
        // Intercept only a document tab directly over one of our collection targets.
        const tab = root.dataset.host === "tab";
        for (const type of ["dragover", "drop"]) {
            listen(root, type, handle, true);
            if (tab) listen(doc, type, event => {
                const mask = event.target;
                if (!mask.matches?.(".layout-tab-container__drag") || !has(event.dataTransfer, "application/siyuan-document-tab") ||
                    !mask.parentElement?.contains(root)) return;
                const hit = doc.elementsFromPoint(event.clientX, event.clientY).find(node => root.contains(node));
                if (!hit?.closest("[data-shelf-dropzone], [data-bookmark-drop-group]")) {
                    this.highlight(null);
                    return;
                }
                handle(event, hit);
                if (type === "drop") {
                    mask.classList.add("fn__none");
                    mask.removeAttribute("style");
                }
            }, true);
            if (fromShelf) listen(doc, type, event => {
                if (has(event.dataTransfer, SHELF_MIME) &&
                    event.target.closest?.(".protyle-wysiwyg, .sy__file li[data-type='navigation-file']")) handle(event);
            }, true);
        }
        listen(fromShelf || tab ? doc : root, "dragleave", event => {
            if (this.target && !this.target.contains(event.relatedTarget)) this.highlight(null);
        });
        listen(doc, "dragend", () => this.highlight(null), true);
        listen(doc.defaultView, "blur", () => this.highlight(null));
    }

    highlight(node) {
        if (!node) this.clearNativeIndicator();
        if (node === this.target) return;
        clearTimeout(this.hoverTimer);
        this.target?.removeAttribute("data-shelf-drop");
        this.target = node;
        node?.setAttribute("data-shelf-drop", "");
        if (node?.matches(".ct-shelf-toggle") && this.actions.onHover && !this.ghost) {
            this.hoverTimer = setTimeout(() => this.actions.onHover(), 500);
        }
    }

    setNativeIndicator(dest) {
        const location = dest?.editor && dest.location;
        const block = location && editorBlock(dest.editor, location.anchorID);
        const className = block ? (location.before ? "dragover__top" : "dragover__bottom") : "";
        if (block === this.nativeIndicator && className === this.nativeIndicatorClass) return;
        this.clearNativeIndicator();
        if (!block || !className) return;
        block.classList.add(className);
        this.nativeIndicator = block;
        this.nativeIndicatorClass = className;
    }

    clearNativeIndicator() {
        if (!this.nativeIndicator) return;
        for (const className of NATIVE_EDITOR_DROP_CLASSES) this.nativeIndicator.classList.remove(className);
        this.nativeIndicator = null;
        this.nativeIndicatorClass = "";
    }

    commit(dest, items, x, y) {
        if (!items.length || !dest) return;
        if (dest.groupId) this.actions.onBookmark?.(dest.groupId, items.map(item => item.id));
        else if (dest.targetId) this.actions.onPlace?.(items, dest.targetId, {x, y, target: dest.node, location: dest.location});
        else this.actions.onAdd?.(items);
    }

    startTouch(source, showTargets) {
        this.items = this.actions.itemsFor(source);
        if (!this.items.length) return;
        const doc = this.root.ownerDocument;
        this.ghost = doc.createElement("div");
        this.ghost.className = "ct-shelf-drag-ghost";
        this.ghost.textContent = this.items.length > 1 ? this.items.length + " 项" :
            source.querySelector(".ct-card-title, .ct-tree-text, .ct-shelf-item-label")?.textContent || "1 项";
        doc.body.append(this.ghost);
        if (!showTargets) return;
        this.strip = doc.createElement("div");
        this.strip.className = "ct-shelf-targets";
        const targets = [{name: "暂存"}, ...this.actions.groups()];
        for (const {id, name} of targets) {
            const item = doc.createElement("span");
            item.textContent = name;
            if (id) item.dataset.bookmarkDropGroup = id;
            else item.dataset.shelfDropzone = "";
            this.strip.append(item);
        }
        doc.body.append(this.strip);
    }

    moveTouch(node, x, y) {
        if (!this.ghost) return false;
        this.ghost.style.transform = "translate(" + Math.max(0, Math.min(x + 8, window.innerWidth - this.ghost.offsetWidth)) + "px," +
            Math.max(0, y - 48) + "px)";
        this.dest = destination(node, this.fromShelf, this.actions.editorId, x, y);
        this.setNativeIndicator(this.dest);
        this.highlight(this.dest?.node);
        return Boolean(this.dest);
    }

    endTouch(cancelled, x, y) {
        const {dest, items} = this;
        this.clearNativeIndicator();
        this.highlight(null);
        this.ghost?.remove();
        this.strip?.remove();
        this.ghost = this.strip = this.dest = this.items = null;
        if (!cancelled && dest) this.commit(dest, items, x, y);
    }

    dispose() {
        this.lifecycle.abort();
        this.clearNativeIndicator();
        this.endTouch(true);
    }
}

// One recognizer per gesture, shared by reorder, collection and floating rows.
export function longPress(event, source, {start, move, end}) {
    const win = source.ownerDocument.defaultView;
    const controller = new win.AbortController();
    const {signal} = controller;
    const gesture = {source, pointerId: event.pointerId, active: false, x: event.clientX, y: event.clientY};
    const draggable = source.draggable;
    source.draggable = false;
    gesture.finish = (cancelled, e) => {
        if (signal.aborted || e && e.pointerId !== gesture.pointerId) return;
        controller.abort();
        win.clearTimeout(gesture.timer);
        source.draggable = draggable;
        if (source.hasPointerCapture?.(gesture.pointerId)) source.releasePointerCapture(gesture.pointerId);
        end(gesture, cancelled, e?.clientX ?? gesture.x, e?.clientY ?? gesture.y);
    };
    gesture.activate = () => {
        if (signal.aborted || gesture.active || gesture.scrolling) return;
        if (!source.isConnected) return gesture.finish(true);
        gesture.active = true;
        try { source.setPointerCapture?.(gesture.pointerId); } catch { /* Optional. */ }
        win.getSelection()?.removeAllRanges();
        start(gesture);
        move(gesture.x, gesture.y);
    };
    gesture.timer = win.setTimeout(gesture.activate, 450);
    win.addEventListener("pointermove", e => {
        if (e.pointerId !== gesture.pointerId) return;
        gesture.x = e.clientX;
        gesture.y = e.clientY;
        if (!gesture.active) {
            if (Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) > 8) {
                gesture.scrolling = true;
                win.clearTimeout(gesture.timer);
            }
            return;
        }
        if (e.cancelable) e.preventDefault();
        move(e.clientX, e.clientY);
    }, {passive: false, signal});
    source.addEventListener("touchmove", e => {
        if (gesture.active && e.cancelable) e.preventDefault();
    }, {passive: false, signal});
    source.addEventListener("lostpointercapture", () => gesture.finish(true), {signal});
    win.addEventListener("pointerup", e => gesture.finish(false, e), {signal});
    win.addEventListener("pointercancel", e => gesture.finish(true, e), {signal});
    win.addEventListener("keydown", e => { if (e.key === "Escape") gesture.finish(true); }, {signal});
    win.addEventListener("blur", () => gesture.finish(true), {signal});
    return gesture;
}
