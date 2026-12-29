import {menuIcon} from "./menu-icons.js";

function menuPosition(event, trigger) {
    if (trigger && (event.type === "click" || (!event.clientX && !event.clientY))) {
        const {left: x, bottom: y, width: w, height: h} = trigger.getBoundingClientRect();
        return {x, y, w, h};
    }
    return {x: event.clientX, y: event.clientY};
}

function populate(menu, list, items, view, doc, trigger, position, close) {
    const top = [];
    const native = id => list.querySelector(`:scope > [data-id="${id}"]`);
    const command = run => () => {
        // Close first: a command can open another menu on the same SiYuan singleton.
        if (close()) run();
        return true;
    };
    for (const {action, label, icon, danger, submenu, disabled} of items) {
        if (action === "native-menu" || action === "rename" || action === "delete") continue;
        if (action === "card-color") {
            const palette = view.cardColorPicker(doc);
            palette.classList.add("ct-native-colors", "b3-menu__item--readonly");
            palette.addEventListener("click", event => {
                const swatch = event.target.closest("[data-color]");
                if (!swatch) return;
                event.stopPropagation();
                if (close()) view.executeMenuAction(action, doc, trigger, position, swatch.dataset.color);
            });
            top.push(palette);
            continue;
        }
        // Reuse the native pin state and handler without touching plugin submenus.
        let node;
        if (action === "pin" || action === "unpin") node = native("pinDoc") || native("unpinDoc");
        if (!node) {
            if (action === "open-folder-doc") native("openDocument")?.remove();
            node = menu.addItem({
                id: "card-tree-" + action, label, iconHTML: menuIcon(icon, "b3-menu__icon"), warning: danger, disabled,
                click: submenu || disabled ? undefined : command(() => view.executeMenuAction(action, doc, trigger, position)),
                submenu: submenu ? view.bookmarkMenuTargets(doc).map(group => ({
                    icon: "iconFolder", disabled: group.added && !doc.bookmarkReference,
                    bind(item) {
                        // SiYuan parses label as HTML, but bookmark names are plain text.
                        item.querySelector(".b3-menu__label").textContent = group.title;
                        if (group.icon) {
                            group.icon.classList.add("b3-menu__icon");
                            item.firstElementChild.replaceWith(group.icon);
                        }
                    },
                    click: command(() => view.chooseBookmarkTarget(doc, group.id)),
                })) : undefined,
            });
        }
        node.classList.add("ct-native-command");
        top.push(node);
    }
    if (!top.length) return;
    list.prepend(...top, menu.addItem({type: "separator"}));
    for (const divider of list.querySelectorAll(":scope > .b3-menu__separator")) {
        if (!divider.nextElementSibling || divider.nextElementSibling.classList.contains("b3-menu__separator")) divider.remove();
    }
    menu.resetPosition();
}

// openDocTreeMenu builds asynchronously and shares a single popup with other plugins.
// Work only on our successful invocation, never on a later global menu event.
export function showCombinedMenu(view, doc, items, event, trigger) {
    const menu = window.siyuan?.menus?.menu;
    const list = menu?.element?.querySelector(":scope > .b3-menu__items");
    if (!list || typeof menu.addItem !== "function" || typeof menu.remove !== "function" ||
        typeof menu.resetPosition !== "function") return false;
    const position = menuPosition(event, trigger);
    view.run(async () => {
        const waiting = new AbortController();
        const idle = () => !menu.data && !menu.removeCB && !list.childElementCount;
        const current = () => window.siyuan?.menus?.menu === menu && menu.removeCB === onRemove && menu.data === document.body;
        const release = () => {
            waiting.abort();
            if (view.closeNativeMenu !== close) return;
            trigger?.setAttribute("aria-expanded", "false");
            view.contextMenuTrigger = null;
            view.treeMenuDoc = null;
            view.closeNativeMenu = null;
        };
        const close = () => {
            const owned = current();
            release();
            if (owned) menu.remove();
            return owned;
        };
        const onRemove = () => {
            // SiYuan clears the pending menu on lookup failure as well as on replacement.
            // A replacement sets its own target in the same turn.
            if (waiting.signal.aborted) release();
            else queueMicrotask(() => { if (!idle()) release(); });
        };
        view.closeNativeMenu = close;
        view.contextMenuTrigger = trigger;
        trigger?.setAttribute("aria-expanded", "true");
        // Until the popup becomes visible SiYuan does not handle Escape itself.
        const options = {capture: true, signal: waiting.signal};
        window.addEventListener("pointerdown", close, options);
        window.addEventListener("keydown", e => { if (e.key === "Escape") close(); }, options);
        try {
            const opening = view.actions.nativeMenu(doc, position);
            // openDocTreeMenu claims its target synchronously, before the first lookup.
            if (menu.data === document.body && !menu.removeCB && !list.childElementCount) menu.removeCB = onRemove;
            const opened = await opening;
            if (view.closeNativeMenu !== close) return;
            if (opened && current() && list.parentElement === menu.element &&
                menu.element.dataset.from === (doc.id ? "tree-doc" : "tree-notebook")) {
                populate(menu, list, items, view, doc, trigger, position, close);
                if (items.some(item => item.action === "focus-tree")) view.treeMenuDoc = doc;
                return;
            }
            if (opened && !current()) return release();
        } catch (error) {
            if (view.closeNativeMenu !== close) return;
            console.warn("[card-tree] Native menu unavailable", error);
        } finally {
            waiting.abort();
        }
        close();
        if (window.siyuan?.menus?.menu === menu && idle()) view.showLocalMenu(doc, items, event, trigger);
    });
    return true;
}
