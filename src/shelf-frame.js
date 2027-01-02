import {menuIcon} from "./menu-icons.js";

const positionKey = "siyuan-plugin-card-tree.shelf-position";
const ballKey = positionKey + ".ball";
const stateKey = "siyuan-plugin-card-tree.shelf-state";

export function loadShelfState() {
    try {
        const state = JSON.parse(window.localStorage.getItem(stateKey));
        if (state && typeof state.visible === "boolean") {
            return {visible: state.visible, minimized: state.minimized === true};
        }
    } catch { /* Local preferences are optional. */ }
    return null;
}

function saveShelfState(visible, minimized) {
    try { window.localStorage.setItem(stateKey, JSON.stringify({visible, minimized})); }
    catch { /* Private browsing can disable storage. */ }
}

function loadPosition(key) {
    try {
        const rect = JSON.parse(window.localStorage.getItem(key));
        if (rect && Number.isFinite(rect.left) && Number.isFinite(rect.top)) return rect;
    } catch { /* Local preferences are optional. */ }
}

function place(element, left, top) {
    const minTop = document.getElementById("toolbar")?.clientHeight || 0;
    element.style.left = Math.max(0, Math.min(left, window.innerWidth - element.offsetWidth)) + "px";
    element.style.top = Math.max(minTop, Math.min(top, window.innerHeight - element.offsetHeight)) + "px";
}

function fit(element) {
    const {left, top} = element.getBoundingClientRect();
    place(element, left, top);
}

function remember(element, key) {
    if (element.hidden) return;
    fit(element);
    const {left, top, width, height} = element.getBoundingClientRect();
    try { window.localStorage.setItem(key, JSON.stringify({left, top, width, height})); }
    catch { /* Private browsing can disable storage. */ }
}

// The native header already supports mouse movement. The ball uses pointer events for all inputs.
function enableMove(handle, element, key, onClick) {
    let drag;
    let moved = false;
    handle.addEventListener("pointerdown", event => {
        if (event.button !== 0 || !event.isPrimary) return;
        if (handle !== element && (event.pointerType !== "touch" || event.target.closest("button"))) return;
        event.preventDefault();
        moved = false;
        const {left, top} = element.getBoundingClientRect();
        drag = {id: event.pointerId, x: event.clientX, y: event.clientY, left, top};
        handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener("pointermove", event => {
        if (drag?.id !== event.pointerId) return;
        const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
        if (!moved && Math.hypot(dx, dy) < 5) return;
        moved = true;
        place(element, drag.left + dx, drag.top + dy);
    });
    handle.addEventListener("lostpointercapture", () => {
        if (drag && moved) remember(element, key);
        drag = null;
    });
    if (onClick) handle.onclick = event => {
        if (!moved || event.detail === 0) onClick();
    };
}

function headerButton(header, name, title, path, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ct-button " + name;
    button.title = title;
    button.setAttribute("aria-label", title);
    button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="' + path +
        '" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    button.onmousedown = event => event.stopPropagation();
    button.onclick = onClick;
    header.append(button);
    return button;
}

export function createShelfFrame(dialog, signal, {mobile, onClose, onVisibilityChange, onStateChange, minimized = false}) {
    const wrapper = dialog.element;
    const frame = wrapper.querySelector(".b3-dialog__container");
    const header = frame.querySelector(".b3-dialog__header");
    const overlay = frame.parentElement;
    // SiYuan checks the stack for focus trapping and the DOM for floating dock hover and click.
    const stack = window.siyuan?.dialogs;
    const index = Array.isArray(stack) ? stack.indexOf(dialog) : -1;
    if (index >= 0) stack.splice(index, 1);
    if (!mobile) {
        overlay.classList.remove("b3-dialog");
        wrapper.classList.remove("b3-dialog--open");
    }
    overlay.classList.add("ct-shelf-overlay");
    overlay.style.display = "block";
    frame.classList.add("ct-shelf-dialog");
    frame.setAttribute("aria-modal", "false");
    frame.dataset.shelfDropzone = "";
    const publishState = (visible, isMinimized) => {
        saveShelfState(visible, isMinimized);
        onStateChange?.({visible, minimized: isMinimized});
    };
    publishState(true, minimized);

    // Keep the panel mounted so selection, scroll and the destination survive minimization.
    const ball = document.createElement("button");
    ball.type = "button";
    ball.className = "ct-shelf-ball";
    ball.hidden = !minimized;
    frame.hidden = minimized;
    ball.dataset.shelfDropzone = "";
    ball.innerHTML = menuIcon("tray") + '<span class="ct-shelf-badge" aria-hidden="true"></span>';
    const badge = ball.lastElementChild;
    overlay.append(ball);
    const setCount = count => {
        badge.hidden = !count;
        badge.textContent = count > 99 ? "99+" : String(count);
        ball.title = "展开暂存架（" + count + " 项）";
        ball.setAttribute("aria-label", ball.title);
    };
    setCount(0);

    const minimizeShelf = () => {
        if (frame.hidden) return;
        const rect = frame.getBoundingClientRect();
        const saved = loadPosition(ballKey);
        frame.hidden = true;
        ball.hidden = false;
        place(ball, saved?.left ?? rect.right - ball.offsetWidth, saved?.top ?? rect.top);
        publishState(true, true);
        ball.focus({preventScroll: true});
    };
    const minimize = headerButton(header, "ct-shelf-minimize", "缩小为悬浮球", "M3 8h10", minimizeShelf);
    const closeShelf = () => {
        publishState(false, frame.hidden);
        onClose();
    };
    headerButton(header, "ct-shelf-close", "关闭暂存架", "m3 3 10 10M13 3 3 13", closeShelf);
    const setVisible = visible => {
        if (visible === !overlay.hidden) return;
        if (!visible && overlay.contains(document.activeElement)) document.activeElement.blur();
        overlay.hidden = !visible;
        if (visible) {
            fit(frame.hidden ? ball : frame);
            (frame.hidden ? ball : minimize).focus({preventScroll: true});
        }
        publishState(visible, frame.hidden);
        onVisibilityChange?.();
    };
    const expand = () => {
        ball.hidden = true;
        frame.hidden = false;
        if (overlay.hidden) setVisible(true);
        else {
            fit(frame);
            minimize.focus({preventScroll: true});
            publishState(true, false);
        }
    };
    enableMove(ball, ball, ballKey, expand);
    // Avoid SiYuan synthesizing a second mouse drag for a touch on .resize__move.
    header.addEventListener("touchstart", event => event.stopPropagation(), {passive: true});
    enableMove(header, frame, positionKey);
    overlay.addEventListener("keydown", event => {
        if (event.key !== "Escape" || event.isComposing) return;
        event.stopPropagation();
        if (event.target.matches("input") && event.target.value) return;
        closeShelf();
    }, {signal});

    const saved = loadPosition(positionKey);
    if (saved && Number.isFinite(saved.width) && Number.isFinite(saved.height)) {
        frame.style.width = saved.width + "px";
        frame.style.height = saved.height + "px";
        place(frame, saved.left, saved.top);
    } else place(frame, window.innerWidth - frame.offsetWidth - 24, 72);
    window.addEventListener("resize", () => {
        if (!overlay.hidden) fit(frame.hidden ? ball : frame);
    }, {signal});

    return {
        frame, overlay, setCount, setVisible, expand, minimize: minimizeShelf,
        remember: () => { if (!overlay.hidden) remember(frame, positionKey); },
        destroy() {
            ball.hidden = true;
            // Dialog.destroy reads the native overlay's z-index synchronously before delayed cleanup.
            overlay.classList.add("b3-dialog");
            dialog.destroy();
            // A dock's hover timer can fire before the native close animation finishes.
            if (!mobile) wrapper.remove();
        },
    };
}
