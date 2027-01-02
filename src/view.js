import {clipboardBookmarkId} from "./bookmark-input.js";
import {CARD_GROUP_LABELS, dateCardGroup, isDateGrouping} from "./card-grouping.js";
import {documentKey, documentUpdateTime, parentPath} from "./content.js";
import {menuIcon} from "./menu-icons.js";
import {PLUGIN_ICON} from "./plugin-icon.js";
import {CardTreeRowHoverPreview} from "./hover-preview.js";
import {showCombinedMenu} from "./native-menu.js";
import {overlayScrollbar} from "./scrollbar.js";
import {BOOKMARK_COLORS, CUSTOM_TREE_SORT_MODE, RECENT_DOC_LABELS} from "./store.js";
import {mountDailyCalendarPrototype} from "./calendar-prototype.js";
import {ShelfDnd, canCollect, longPress, shelfTransferItems} from "./shelf-dnd.js";

const COMPACT_WIDTH = 560; // Matches the narrow workspace container query.
const CARD_PAGE_SIZE = 40;
const contextIcons = {
    "create-child": "file-plus", "open-folder-doc": "file-text",
    "open-notebook-document": "file-text",
    "bookmark-open-all": "arrow-square-out",
    "bookmark-add": "bookmark-simple", "bookmark-remove": "folder-minus", "bookmark-create": "folder-plus",
    "bookmark-icon": "smiley", "bookmark-rename": "pencil-simple", "bookmark-move": "arrow-square-out", "bookmark-add-current": "bookmark-simple",
    "bookmark-add-document": "file-plus", "bookmark-add-clipboard": "clipboard",
    "bookmark-move-item": "arrow-square-out",
    "bookmark-delete": "trash", pin: "push-pin", unpin: "push-pin-slash", rename: "pencil-simple", delete: "trash",
    "create-notebook": "folder-plus", "focus-tree": "crosshair",
    "native-menu": "list-dashes",
};

function contextItem(action, label, iconName, className = "") {
    const item = element("button", `ct-context-menu-item ${className}`.trim());
    item.type = "button";
    item.dataset.menuAction = action;
    item.setAttribute("role", "menuitem");
    item.insertAdjacentHTML("afterbegin", menuIcon(iconName));
    item.append(element("span", "ct-context-menu-label", label));
    return item;
}

function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", "#" + name);
    svg.append(use);
    return svg;
}

function pinIndicator() {
    const node = element("span", "ct-pin-indicator");
    node.setAttribute("role", "img");
    node.setAttribute("aria-label", "已置顶");
    node.title = "已置顶";
    node.append(icon("iconPin"));
    return node;
}

function openIndicator() {
    const node = icon("iconOpen");
    node.classList.add("ct-tree-open-indicator");
    return node;
}

function documentIcon(doc, fallbackName = doc.path === "/" ? "iconFilesRoot" : "iconFile") {
    const fallback = () => fallbackName ? icon(fallbackName) : null;
    const value = typeof doc.icon === "string" ? doc.icon.trim().replaceAll("&amp;", "&") : "";
    if (!value || /[\\\u0000-\u001f\u007f]/.test(value)) return fallback();

    if (/^[\da-f]{1,6}(?:-[\da-f]{1,6})*$/i.test(value)) {
        const codePoints = value.split("-").map(part => Number.parseInt(part, 16));
        if (codePoints.some(point => point < 0x20 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff))) return fallback();
        const emoji = element("span", "ct-tree-icon", codePoints.map(point => String.fromCodePoint(point)).join(""));
        emoji.setAttribute("aria-hidden", "true");
        return emoji;
    }

    let src;
    if (/^\/?api\/icon\/getDynamicIcon(?:\?|$)/.test(value)) {
        src = "/" + value.replace(/^\//, "");
    } else if (/^https?:\/\//i.test(value)) {
        try {
            const url = new URL(value);
            if (url.username || url.password) return fallback();
            src = url.href;
        } catch {
            return fallback();
        }
    } else {
        const parts = value.replace(/^\/?emojis\//, "").split("/");
        if (!/\.(?:gif|jpe?g|png|svg|webp|avif|ico|bmp)$/i.test(parts.at(-1)) ||
            /^[a-z][\w+.-]*:/i.test(value) || parts.some(part => !part || part === "." || part === "..")) return fallback();
        src = "/emojis/" + parts.map(encodeURIComponent).join("/");
    }

    const image = element("img", "ct-tree-icon");
    image.alt = "";
    image.draggable = false;
    image.loading = "lazy";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("error", () => {
        const replacement = fallback();
        if (replacement) image.replaceWith(replacement);
        else image.remove();
    }, {once: true});
    image.src = src;
    return image;
}

function isNotebookDocument(doc) {
    return Boolean(doc?.notebookId && doc.id && doc.id === doc.notebookId);
}

function isNotebookRoot(doc) {
    return Boolean(doc?.notebookId && !doc.id && doc.path === "/");
}

function treeDocumentPath(doc) {
    return isNotebookDocument(doc) || isNotebookRoot(doc) ? "/" : (doc.path || `/${doc.id}.sy`);
}

function button(label, className = "ct-button", iconName) {
    const node = element("button", className);
    node.type = "button";
    node.title = label;
    node.setAttribute("aria-label", label);
    if (iconName) node.append(icon(iconName));
    else node.textContent = label;
    return node;
}

export class CardTreeView {
    constructor(root, store, actions, host = "tab", mobile = host === "mobile") {
        this.root = root;
        this.store = store;
        this.actions = actions;
        this.query = "";
        this.limit = CARD_PAGE_SIZE;
        this.mobile = mobile;
        this.treeHoverPreview = mobile ? null : new CardTreeRowHoverPreview(store);
        this.dock = host === "dock";
        this.compact = false;
        this.compactLayout = false;
        this.cardNodes = new Map();
        this.returnPositions = new Map();
        this.destroyed = false;
        this.touchReorder = null;
        this.activePointerType = "";
        this.suppressClickUntil = 0;
        this.root.classList.add("ct-workspace");
        this.root.classList.add("ct-arke");
        this.root.dataset.host = host;
        this.root.dataset.mobile = String(this.mobile);
        this.applyAppearance();
        this.root.innerHTML = `
            <div class="ct-toolbar">
                <button type="button" class="ct-button ct-tree-toggle" aria-label="切换文档树" title="切换文档树">${icon(PLUGIN_ICON).outerHTML}</button>
                <button type="button" class="ct-button ct-up" aria-label="返回上一级" title="返回上一级" hidden><svg aria-hidden="true"><use href="#iconLeft"></use></svg></button>
                <div class="ct-toolbar-title">
                    <nav class="ct-breadcrumb" aria-label="当前路径"></nav>
                    <nav class="ct-narrow-path" aria-label="当前路径" hidden>
                        <span class="ct-mobile-parent" hidden></span>
                        <h2 class="ct-mobile-title" tabindex="-1"></h2>
                    </nav>
                    <span class="ct-context-count" role="status" aria-live="polite"></span>
                </div>
                <button type="button" class="ct-button ct-locate-current" aria-label="定位当前文档" title="定位当前文档"><svg aria-hidden="true"><use href="#iconFocus"></use></svg></button>
                <button type="button" class="ct-button ct-shelf-toggle" data-shelf-dropzone aria-label="显示暂存架" title="显示暂存架" aria-expanded="false">${menuIcon("tray")}<span class="ct-shelf-badge" aria-live="polite"></span></button>
                <button type="button" class="ct-button ct-calendar-toggle" aria-label="打开日历" title="打开日历" aria-expanded="false">${menuIcon("calendar")}</button>
                <button type="button" class="ct-button ct-density-toggle" aria-label="切换卡片密度" title="切换卡片密度" aria-pressed="false">${menuIcon("sliders-horizontal-regular")}</button>
                <button type="button" class="ct-button ct-search-toggle" aria-label="筛选本层笔记" title="筛选本层笔记" aria-expanded="false"><svg aria-hidden="true"><use href="#iconSearch"></use></svg></button>
                <div class="ct-mobile-options">
                    <button type="button" class="ct-button ct-more-toggle" aria-label="更多" title="更多" aria-expanded="false">${menuIcon("dots-three-regular")}</button>
                    <div class="ct-mobile-options-panel" hidden>
                        <button type="button" class="ct-mobile-option ct-open-current" hidden>${menuIcon("book-open-text-regular")}打开当前笔记</button>
                        <button type="button" class="ct-mobile-option ct-tree-sort-open" hidden>${menuIcon("arrows-down-up")}文档树排序</button>
                        <button type="button" class="ct-mobile-option ct-create-document" hidden>${menuIcon("file-plus")}<span>新建文档</span><small></small></button>
                        <button type="button" class="ct-mobile-option ct-add-bookmark-document" hidden>${menuIcon("file-plus")}添加文档</button>
                        <button type="button" class="ct-mobile-option ct-open-bookmark-group" hidden>${menuIcon("arrow-square-out")}打开组内全部页面</button>
                        <button type="button" class="ct-mobile-option ct-locate-current-mobile">${menuIcon("crosshair")}定位当前文档</button>
                        <button type="button" class="ct-mobile-option ct-expand-workspace">${menuIcon("arrow-square-out")}在工作台打开</button>
                        <div class="ct-tree-options" hidden>
                            <button type="button" class="ct-mobile-option ct-collapse-tree">${menuIcon("arrows-in-simple-regular")}折叠全部</button>
                            <button type="button" class="ct-mobile-option ct-expand-sections">${menuIcon("arrows-out-simple-regular")}展开所有分区</button>
                            <label>最近文档<select aria-label="最近文档" class="ct-recent-sort">
                                ${Object.entries(RECENT_DOC_LABELS).map(([mode, label]) => `<option value="${mode}">${label}</option>`).join("")}
                            </select></label>
                        </div>
                        <div class="ct-card-options">
                            <label>视图<select aria-label="视图" class="ct-layout-select">
                                <option value="grid">卡片网格</option><option value="list">单列卡片</option><option value="masonry">双列瀑布</option>
                            </select></label>
                            <label>密度<select aria-label="密度" class="ct-density-select">
                                <option value="standard">标准</option><option value="compact">紧凑</option>
                            </select></label>
                            <label>排序<select aria-label="排序" class="ct-sort-select">
                                <option value="tree">文档树顺序</option><option value="title">标题排序</option><option value="updated">最近更新</option>
                            </select></label>
                            <label>分组<select class="ct-grouping-select" aria-label="分组">
                                ${Object.entries(CARD_GROUP_LABELS).map(([mode, label]) => `<option value="${mode}">${label}</option>`).join("")}
                            </select></label>
                        </div>
                        <button type="button" class="ct-mobile-option ct-create-notebook">${menuIcon("folder-plus")}新建笔记本</button>
                        <button type="button" class="ct-mobile-option ct-create-encrypted-notebook">${menuIcon("lock")}新建加密笔记本</button>
                        <button type="button" class="ct-mobile-option ct-rebuild-index">${menuIcon("arrows-clockwise")}重建索引</button>
                        <button type="button" class="ct-mobile-option ct-refresh">${menuIcon("arrows-clockwise")}刷新文档和摘要</button>
                    </div>
                </div>
            </div>
            <div class="ct-body">
                <nav class="ct-tree-pane" aria-label="笔记本和文档树">
                    <div class="ct-scroll-area">
                        <div class="ct-tree-scroll ct-sidebar-scroll" tabindex="0" role="region" aria-label="侧栏滚动区域">
                            <section class="ct-tree-section ct-calendar" hidden>
                                <div class="ct-tree-heading"></div>
                                <div class="ct-tree-section-content ct-calendar-content" role="region" aria-label="日历"></div>
                                <div class="ct-calendar-results" hidden>
                                    <div class="ct-calendar-results-heading">
                                        <span class="ct-calendar-results-title"></span>
                                        <span class="ct-calendar-results-count"></span>
                                    </div>
                                    <div class="ct-calendar-results-grid" role="list" aria-label="当天文档"></div>
                                </div>
                            </section>
                            <section class="ct-tree-section ct-pinned" hidden>
                                <div class="ct-tree-heading">
                                    <button type="button" class="ct-tree-section-toggle"><svg aria-hidden="true"><use href="#iconPin"></use></svg><span class="ct-tree-section-label">置顶文档</span></button>
                                    <button type="button" class="ct-button ct-pinned-layout"></button>
                                </div>
                                <ul class="ct-tree ct-tree-section-content ct-pinned-tree" role="tree" aria-label="置顶文档"></ul>
                            </section>
                            <section class="ct-tree-section ct-recent" hidden>
                                <div class="ct-tree-heading">
                                    <button type="button" class="ct-tree-section-toggle"><svg aria-hidden="true"><use href="#iconHistory"></use></svg><span class="ct-tree-section-label ct-recent-title"></span></button>
                                    <button type="button" class="ct-button ct-arke-recent-sort">${menuIcon("arrows-down-up")}</button>
                                </div>
                                <ul class="ct-tree ct-tree-section-content ct-recent-list"></ul>
                            </section>
                            <section class="ct-tree-section ct-bookmarks">
                                <div class="ct-tree-heading"><button type="button" class="ct-tree-section-toggle"><svg aria-hidden="true"><use href="#iconBookmark"></use></svg><span class="ct-tree-section-label">书签</span></button><button type="button" class="ct-button ct-bookmark-add" title="新建书签组" aria-label="新建书签组"><svg aria-hidden="true"><use href="#iconAdd"></use></svg></button></div>
                                <ul class="ct-tree ct-tree-section-content ct-bookmark-tree" aria-label="书签组"></ul>
                            </section>
                            <section class="ct-tree-section ct-notebooks">
                                <div class="ct-tree-heading">
                                    <button type="button" class="ct-tree-section-toggle"><svg aria-hidden="true"><use href="#iconFilesRoot"></use></svg><span class="ct-tree-section-label">笔记本</span></button>
                                    <button type="button" class="ct-button ct-collapse"></button>
                                </div>
                                <div class="ct-tree-focus-bar" hidden>
                                    <span class="ct-tree-focus-label"></span>
                                    <button type="button" class="ct-button ct-tree-focus-exit">退出聚焦</button>
                                </div>
                                <ul class="ct-tree ct-tree-section-content ct-notebook-tree" role="tree" aria-label="文档树"></ul>
                            </section>
                        </div>
                    </div>
                </nav>
                <main class="ct-main">
                    <label class="ct-search" hidden><svg aria-hidden="true"><use href="#iconSearch"></use></svg><input class="b3-text-field ct-search-input" type="search" placeholder="筛选本层笔记标题" aria-label="筛选本层笔记标题"></label>
                    <div class="ct-scroll-area"><div class="ct-card-scroll" tabindex="0" role="region" aria-label="子笔记卡片滚动区域"><div class="ct-grid" aria-label="子笔记卡片"></div><div class="ct-more"></div></div></div>
                </main>
            </div>
            <div class="ct-context-menu" role="menu" hidden></div>
            <div class="ct-context-menu ct-bookmark-submenu" role="menu" popover="manual" hidden></div>
            <div class="ct-create-dialog" role="dialog" aria-modal="true" aria-labelledby="ct-create-dialog-title" hidden>
                <div class="ct-create-dialog-card">
                    <h3 id="ct-create-dialog-title"></h3>
                    <select class="b3-select ct-create-dialog-choice" aria-label="目标书签组" hidden></select>
                    <input class="ct-create-dialog-input" type="text" maxlength="128" />
                    <div class="ct-bookmark-search-results" aria-label="匹配文档" hidden></div>
                    <div class="ct-create-dialog-actions"><button type="button" class="ct-button ct-create-cancel">取消</button><button type="button" class="ct-button ct-create-confirm">创建</button></div>
                </div>
            </div>`;
        this.treePane = root.querySelector(".ct-tree-pane");
        this.tree = root.querySelector(".ct-notebook-tree");
        this.notebookToggle = root.querySelector(".ct-collapse");
        this.treeFocusBar = root.querySelector(".ct-tree-focus-bar");
        this.treeFocusLabel = root.querySelector(".ct-tree-focus-label");
        this.treeFocusScrollTop = null;
        this.showLocatedNotebook = false;
        this.renderedTreeFocusKey = null;
        root.querySelector(".ct-tree-focus-exit").addEventListener("click", () => this.store.exitTreeFocus());
        this.pinned = root.querySelector(".ct-pinned");
        this.calendar = root.querySelector(".ct-calendar");
        if (!this.actions.calendarPrototype) this.calendar.remove();
        this.pinnedTree = root.querySelector(".ct-pinned-tree");
        this.recent = root.querySelector(".ct-recent");
        this.recentTitle = root.querySelector(".ct-recent-title");
        this.recentList = root.querySelector(".ct-recent-list");
        this.bookmarkTree = root.querySelector(".ct-bookmark-tree");
        this.calendarResults = root.querySelector(".ct-calendar-results");
        this.calendarResultsTitle = root.querySelector(".ct-calendar-results-title");
        this.calendarResultsCount = root.querySelector(".ct-calendar-results-count");
        this.calendarResultsGrid = root.querySelector(".ct-calendar-results-grid");
        this.calendarCardNodes = new Map();
        this.setupArkeSidebar();
        this.shelfDnd = new ShelfDnd(root, {
            itemsFor: source => this.dragItems(source),
            groups: () => this.store.bookmarkGroups,
            onHover: () => this.actions.toggleShelf?.(true),
            onAdd: items => this.actions.addShelfItems?.(items),
            onPlace: (...args) => this.actions.shelfMenu?.(...args),
            onBookmark: (id, ids) => this.addToBookmarkGroup(id, ids),
        });
        const resetDrop = () => {
            this.setBookmarkDropTarget(null);
            if (!this.touchReorder) this.clearReorderDrag();
        };
        const signal = this.shelfDnd.lifecycle.signal;
        document.addEventListener("dragend", resetDrop, {capture: true, signal});
        window.addEventListener("blur", resetDrop, {signal});
        root.addEventListener("pointerdown", event => {
            const row = event.target.closest("[data-shelf-id]");
            if (event.pointerType !== "touch" || !row || row.hasAttribute("data-reorder-parent") ||
                event.target.closest(".ct-card-footer, .ct-tree-arrow, .ct-tree-menu, .ct-tree-create-child, a, input, select, textarea")) return;
            this.beginTouchReorder(event, row.querySelector(".ct-card-main") || row, {});
        }, {signal});
        this.treePane.addEventListener("click", event => {
            if (event.detail > 0 && event.target.closest(".ct-tree-row")) {
                this.treePane.setAttribute("data-hover-paused", "");
            }
        }, true);
        const resumeHover = () => this.treePane.removeAttribute("data-hover-paused");
        this.treePane.addEventListener("pointermove", resumeHover);
        this.treePane.addEventListener("pointerleave", resumeHover);
        this.bookmarkDocs = [];
        this.bookmarkGroupId = null;
        this.sectionAnimations = new Map();
        this.branchAnimations = new Map();
        this.branchBuilders = new WeakMap();
        this.treeSections = {
            pinned: this.pinned, recent: this.recent,
            bookmarks: root.querySelector(".ct-bookmarks"), notebooks: root.querySelector(".ct-notebooks"),
        };
        const calendarPrototype = this.actions.calendarPrototype;
        if (calendarPrototype) {
            this.calendarPrototype = mountDailyCalendarPrototype(this.calendar, {
                notebook: calendarPrototype.notebook || "",
                mode: calendarPrototype.mode || "diary",
                week: calendarPrototype.week !== false,
                onLoad: (...args) => calendarPrototype.onLoad?.(...args),
                onOpen: (...args) => calendarPrototype.onOpen?.(...args),
                onCreate: (...args) => calendarPrototype.onCreate?.(...args),
                onActivitySelect: (...args) => this.run(() => calendarPrototype.onActivitySelect?.(...args)),
                onActivityClear: (...args) => calendarPrototype.onActivityClear?.(...args),
                onModeChange: (...args) => calendarPrototype.onModeChange?.(...args),
                onViewChange: (...args) => calendarPrototype.onViewChange?.(...args),
                onError: (...args) => calendarPrototype.onError?.(...args),
            });
            this.calendar.dataset.available = "true";
            this.calendarVisible = this.store.calendar.visible;
            this.treeSections = {calendar: this.calendar, ...this.treeSections};
        }
        root.querySelector(".ct-bookmark-add").addEventListener("click", () => this.run(() => this.createBookmarkGroup(null)));
        for (const [name, section] of Object.entries(this.treeSections)) {
            if (name === "calendar") continue;
            section.querySelector(".ct-tree-section-toggle").addEventListener("click", () => this.store.toggleTreeSection(name));
        }
        this.syncTreeSections();
        this.main = root.querySelector(".ct-main");
        this.grid = root.querySelector(".ct-grid");
        this.scroller = root.querySelector(".ct-card-scroll");
        this.moreCards = this.scroller.querySelector(".ct-more");
        for (const area of [this.bookmarkTree, this.scroller]) {
            area.addEventListener("dragover", event => this.handleBookmarkDrop(event));
            area.addEventListener("drop", event => this.handleBookmarkDrop(event));
            area.addEventListener("dragleave", event => {
                if (this.bookmarkDropTarget && area.contains(this.bookmarkDropTarget) &&
                    !this.bookmarkDropTarget.contains(event.relatedTarget)) this.setBookmarkDropTarget(null);
            });
        }
        if (typeof IntersectionObserver !== "undefined") {
            this.pageObserver = new IntersectionObserver(([entry]) => {
                if (entry.isIntersecting) this.loadMoreCards();
            }, {root: this.scroller});
        }
        this.scrollbarCleanups = [this.scroller, this.treePane.querySelector(".ct-sidebar-scroll")].map(overlayScrollbar);
        this.breadcrumb = root.querySelector(".ct-breadcrumb");
        this.search = root.querySelector(".ct-search-input");
        this.refresh = root.querySelector(".ct-refresh");
        this.expandWorkspace = root.querySelector(".ct-expand-workspace");
        this.setupToolbar();
        this.setupArkeToolbar();
        this.enableArkeResize();
        this.contextMenu = root.querySelector(".ct-context-menu");
        this.bookmarkSubmenu = root.querySelector(".ct-bookmark-submenu");
        this.scroller.addEventListener("scroll", () => this.hideContextMenu());
        this.main.addEventListener("contextmenu", event => {
            if (event.defaultPrevented || event.target.closest(".ct-card, button, a, input, select, textarea, .ct-scrollbar")) return;
            const group = this.store.bookmarkGroup(this.bookmarkGroupId);
            this.showContextMenu(group ? {id: group.id, bookmarkGroup: true} : this.store.selection, event, null, true);
        });
        this.createDialog = root.querySelector(".ct-create-dialog");
        this.bookmarkSearchResults = this.createDialog.querySelector(".ct-bookmark-search-results");
        this.createInput = root.querySelector(".ct-create-dialog-input");
        this.createChoice = root.querySelector(".ct-create-dialog-choice");
        this.createResolve = null;
        root.querySelector(".ct-create-cancel").addEventListener("click", () => this.closeCreateDialog(null));
        root.querySelector(".ct-create-confirm").addEventListener("click", () => this.closeCreateDialog(this.createInput.hidden ? this.createChoice.value : this.createInput.value));
        this.createDialog.addEventListener("click", event => {
            if (event.target === this.createDialog) this.closeCreateDialog(null);
        });
        this.contextMenu.addEventListener("click", event => {
            const item = event.target.closest("[data-menu-action]");
            const action = item?.dataset.menuAction;
            const doc = this.contextMenuDoc;
            if (!action || !doc) return;
            if (item.getAttribute("aria-disabled") === "true") return;
            if (item.getAttribute("aria-haspopup") === "menu") {
                this.showBookmarkSubmenu(item, true);
                return;
            }
            const trigger = this.contextMenuTrigger;
            const bounds = this.contextMenu.getBoundingClientRect();
            const position = event.clientX || event.clientY
                ? {x: event.clientX, y: event.clientY}
                : {x: bounds.left, y: bounds.bottom};
            const iconAnchor = action === "bookmark-icon" ? (trigger || item).getBoundingClientRect() : null;
            this.hideContextMenu(action === "rename" || action === "delete" || action === "card-color");
            if (action === "bookmark-icon") {
                event.stopPropagation();
                const {left: x, top: y, width: w, height: h} = iconAnchor;
                this.run(() => this.actions.pickBookmarkIcon({x, y, w, h, target: trigger || this.root}, value => {
                    if (!this.destroyed && typeof value === "string") this.store.updateBookmarkGroup(doc.id, {icon: value});
                }));
            } else {
                // The host's outside-click handler would cancel a pending native menu.
                if (action === "native-menu") event.stopPropagation();
                this.executeMenuAction(action, doc, position, item.dataset.color);
            }
        });
        this.bookmarkSubmenu.addEventListener("click", event => {
            const item = event.target.closest("[data-menu-action]");
            if (!item) return;
            const doc = this.contextMenuDoc;
            const groupId = item.dataset.groupId;
            if (!doc || !groupId || item.getAttribute("aria-disabled") === "true") return;
            this.hideContextMenu(true);
            this.chooseBookmarkTarget(doc, groupId);
        });
        this.contextMenu.addEventListener("pointerover", event => {
            if (this.mobile || event.pointerType === "touch") return;
            const trigger = event.target.closest('[aria-haspopup="menu"][data-menu-action]');
            if (trigger) this.showBookmarkSubmenu(trigger);
            else if (this.submenuTrigger) this.scheduleBookmarkSubmenuClose();
        });
        for (const menu of [this.contextMenu, this.bookmarkSubmenu]) {
            menu.addEventListener("pointerleave", () => this.scheduleBookmarkSubmenuClose());
        }
        this.bookmarkSubmenu.addEventListener("pointerenter", () => clearTimeout(this.submenuCloseTimer));
        this.contextMenu.addEventListener("keydown", event => {
            if (event.key === "ArrowRight" && event.target.matches('[aria-haspopup="menu"][data-menu-action]')) {
                event.preventDefault();
                this.showBookmarkSubmenu(event.target, true);
            }
        });
        this.bookmarkSubmenu.addEventListener("keydown", event => {
            if (event.key === "Escape" || event.key === "ArrowLeft") {
                event.stopPropagation();
                event.preventDefault();
                this.hideBookmarkSubmenu(true);
            } else if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
                const items = [...this.bookmarkSubmenu.querySelectorAll("button:not([hidden])")];
                if (!items.length) return;
                const index = items.indexOf(document.activeElement);
                const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
                    : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
                event.preventDefault();
                items[next].focus();
            }
        });
        this.onDocumentClick = event => {
            // SiYuan checks the target's current ancestors at window to detect outside clicks.
            // A synchronous re-render can detach the target while its event still bubbles.
            if (this.dock && !this.mobile && !this.root.contains(event.target) &&
                event.composedPath().includes(this.root) && this.root.closest(".layout--float")) {
                event.stopPropagation();
            }
            if (!this.closeNativeMenu && !this.contextMenu.contains(event.target) && !this.bookmarkSubmenu.contains(event.target)) this.hideContextMenu();
            if (!this.mobileOptionsPanel.hidden && !this.mobileOptions.contains(event.target)) {
                this.setMoreOpen(false);
            }
        };
        this.onDocumentKeydown = event => {
            if (event.key === "Escape") {
                this.clearCardSelection();
                this.clearReorderDrag();
                if (!this.bookmarkSubmenu.hidden && this.contextMenu.contains(event.target)) {
                    this.hideBookmarkSubmenu(true);
                    return;
                }
                if (!this.closeNativeMenu) this.hideContextMenu(this.contextMenu.contains(event.target));
                if (!this.mobileOptionsPanel.hidden && this.mobileOptions.contains(event.target)) {
                    this.setMoreOpen(false, true);
                } else if (event.target === this.search) this.showSearch(false, true);
            }
            if (event.key === "Escape" && !this.createDialog.hidden) this.closeCreateDialog(null);
            if (event.key === "Enter" && !event.isComposing && !this.createDialog.hidden && this.createDialog.contains(event.target)) {
                if (this.bookmarkSearch) {
                    if (event.target === this.createInput) {
                        event.preventDefault();
                        this.bookmarkSearchResults.querySelector("button")?.click();
                    }
                    return;
                }
                event.preventDefault();
                this.closeCreateDialog(this.createInput.hidden ? this.createChoice.value : this.createInput.value);
            }
        };
        this.onRootDragStart = event => {
            if (this.activePointerType !== "touch" && !this.touchReorder) return;
            event.preventDefault();
            event.stopPropagation();
        };
        this.onRootClick = event => {
            const card = event.target.closest(".ct-card[data-shelf-id]");
            if (card && (event.ctrlKey || event.metaKey) && !event.target.closest(".ct-card-footer, .ct-card-menu")) {
                event.stopPropagation();
                event.preventDefault();
                card.toggleAttribute("data-collect-selected");
                card.querySelector(".ct-card-main").setAttribute("aria-pressed", String(card.hasAttribute("data-collect-selected")));
                return;
            }
            if (card) this.clearCardSelection();
            if (!this.suppressClickUntil) return;
            if (Date.now() > this.suppressClickUntil) {
                this.suppressClickUntil = 0;
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            this.suppressClickUntil = 0;
        };
        this.onRootContextMenu = event => {
            if (this.activePointerType !== "touch" && !this.touchReorder) return;
            event.preventDefault();
            event.stopPropagation();
        };
        this.root.addEventListener("dragstart", this.onRootDragStart, true);
        this.root.addEventListener("click", this.onRootClick, true);
        this.root.addEventListener("contextmenu", this.onRootContextMenu, true);
        document.addEventListener("click", this.onDocumentClick);
        document.addEventListener("keydown", this.onDocumentKeydown);
        this.root.querySelector(".ct-tree-toggle").addEventListener("click", () => {
            if (this.treeVisible) this.store.cancelPendingSelection();
            this.setTreeVisible(!this.treeVisible);
            if (this.treeVisible) this.store.loadRecentDocs();
            if (this.narrowView) {
                this.animateNavigation(this.treeVisible ? this.treePane : this.main, this.treeVisible ? -1 : 1, 64);
            }
        });
        this.refresh.addEventListener("click", () => {
            this.setMoreOpen(false, true);
            this.store.refresh();
            this.calendarPrototype?.refresh({force: true});
        });
        this.expandWorkspace.addEventListener("click", () => {
            this.setMoreOpen(false, true);
            this.actions.workspace?.();
        });
        this.notebookToggle.addEventListener("click", () => this.run(() => this.store.toggleNotebookTrees()));
        this.search.addEventListener("input", () => this.updateFilter());
        this.unsubscribe = store.subscribe(change => {
            if (change.cardScope && (change.cardScope === "bookmarks") !== Boolean(this.bookmarkGroupId)) return;
            if (change.documentIcons) {
                for (const label of this.root.querySelectorAll("[data-icon-document-id]")) {
                    const value = change.documentIcons.get(label.dataset.iconDocumentId);
                    if (value === undefined) continue;
                    const previous = label.previousElementSibling;
                    if (previous?.matches("svg, .ct-tree-icon")) previous.remove();
                    const next = documentIcon({icon: value}, label.dataset.iconFallback);
                    if (next) label.before(next);
                }
                return;
            }
            if (change.readable) {
                // Bookmark views keep their own cards and requests outside the shared branch cache.
                this.cancelBookmarkNavigation();
                this.bookmarkController?.abort();
                this.bookmarkDocs = this.bookmarkDocs.filter(doc => !doc.notebookId || change.readable.has(doc.notebookId));
            }
            if (change.navigationPending) {
                this.cancelBookmarkNavigation();
                return;
            }
            if (change.treeFocus && !change.selection) {
                this.renderTree(change);
                return;
            }
            const active = document.activeElement;
            const localFocus = this.root.contains(active);
            const focusMobileTitle = change.selection && !change.treeFocus && this.narrowView &&
                (active === this.up || active?.closest(".ct-main, .ct-tree-pane")?.closest(".ct-workspace") === this.root);
            if (change.settings) {
                this.applyAppearance();
                this.syncDensityControls();
                this.layoutMasonryCards();
                return;
            }
            if (change.shelf) {
                this.syncShelfToggle();
                return;
            }
            if (change.calendarSync) {
                this.syncCalendarStateFromStore();
                return;
            }
            if (change.calendarVisibility) {
                this.calendarVisible = this.store.calendar.visible;
                this.syncCalendarToggle();
                this.syncTreeSections();
                if (this.calendarVisible) this.calendarPrototype?.refresh({force: true});
                this.renderCalendarResults();
                return;
            }
            if (change.calendarMode) {
                const mode = this.store.calendar.lastMode;
                if (this.calendarPrototype && this.calendarPrototype.mode !== mode) {
                    this.calendarPrototype.mode = mode;
                    if (mode === "diary") this.calendarPrototype.activitySelection = null;
                    this.calendarPrototype.render();
                    if (mode === "diary") this.store.clearCalendarActivity(true);
                    if (this.calendarVisible) this.calendarPrototype.refresh({force: true});
                }
                this.renderCalendarResults();
                this.renderStatus();
                return;
            }
            if (change.calendarView) {
                const week = this.store.calendar.week;
                if (this.calendarPrototype && this.calendarPrototype.week !== week) {
                    this.calendarPrototype.week = week;
                    this.calendarPrototype.render();
                    this.calendarPrototype.refresh();
                }
                return;
            }
            if (change.calendarActivity) {
                if (this.store.calendarActivity) this.clearBookmarkGroup();
                this.renderCalendarResults();
                if (!change.cards) {
                    this.renderContext();
                    this.renderStatus();
                    return;
                }
            }
            if (change.diarySettings) {
                this.calendarPrototype?.refresh({force: true});
                return;
            }
            if (change.bookmarkColor) {
                if (change.bookmarkColor === this.bookmarkGroupId) {
                    if (this.cardGrouping === "color") this.renderCards();
                    else for (const {doc, article} of this.cardNodes.values()) this.applyCardColor(article, doc);
                }
                return;
            }
            if (change.documentColor) {
                if (this.cardGrouping === "color" && !this.bookmarkGroupId) this.renderCards();
                const color = this.store.documentColor(change.documentColor);
                for (const node of this.root.querySelectorAll("[data-color-document-id]")) {
                    if (node.dataset.colorDocumentId !== change.documentColor) continue;
                    if (color) node.dataset.cardColor = color;
                    else delete node.dataset.cardColor;
                }
                return;
            }
            if (change.cardGroup) {
                const group = this.cardGroups?.find(group => group.stateKey === change.cardGroup);
                if (group) {
                    const top = group.toggle.getBoundingClientRect().top;
                    this.syncCardPage();
                    this.scroller.scrollTop += group.toggle.getBoundingClientRect().top - top;
                }
                return;
            }
            if (change.cardLayout) {
                this.updateCardLayout();
                return;
            }
            if (change.pinnedLayout) {
                this.cancelBranchAnimations(this.pinnedTree);
                this.renderPinnedDocs();
                this.syncTreeSections();
                return;
            }
            const position = change.selection && this.transitionPosition(this.renderedSelection, this.store.selection, change.returning);
            if (change.selection) {
                this.showLocatedNotebook = false;
                this.clearBookmarkGroup();
                if (this.calendarPrototype?.activitySelection) {
                    this.calendarPrototype.activitySelection = null;
                    this.calendarPrototype.selected = null;
                    this.calendarPrototype.render();
                }
            }
            if (change.treeBranch || change.bookmarkBranch) {
                const bookmark = Boolean(change.bookmarkBranch);
                const key = change.bookmarkBranch || change.treeBranch;
                for (const row of this.branchRows(key, bookmark)) this.syncTreeBranch(row, true);
                if (!bookmark && key.endsWith(":/")) this.syncNotebookToggle();
                if (this.store.error) this.renderStatus();
                return;
            }
            if (change.treeOrder) {
                this.reorderTreeBranch(change.treeOrder);
                if (!change.cards || this.bookmarkGroupId || this.cardPreferences.sort !== "tree" || isDateGrouping(this.cardGrouping)) return;
            }
            if (change.cards) {
                this.sortSelect.value = this.cardPreferences.sort;
                return this.renderCards();
            }
            if (change.bookmarks) this.renderBookmarkTree();
            if (change.bookmarks || change.bookmarkRefresh) {
                if (this.bookmarkGroupId) this.run(() => this.reloadBookmarkGroup());
            } else if (change.preview) this.updatePreview(change.preview);
            else if (change.recent) this.renderRecentDocs();
            else if (change.tree || change.treeSections) {
                if (change.treeSections) this.syncTreeSections();
                if (change.tree) {
                    // Collapse all clears nested branches too. Keep their rows visible during the slide out.
                    if (change.treeSections && !this.store.treeSections.notebooks && this.sectionAnimations.size) {
                        this.pendingTreeCollapse = true;
                        return;
                    }
                    this.renderTree();
                    if (change.reveal && this.treeVisible) this.revealTreeRow();
                    if (change.pinsChanged) this.renderRecentDocs();
                    if (change.pinsChanged && this.cardGrouping === "pinned") this.renderCards();
                    else this.renderStatus();
                }
            }
            else if (change.context) {
                this.renderContext();
                this.renderStatus();
            } else {
                const previous = this.renderedSelection;
                const next = this.store.selection;
                const fromTree = !change.treeFocus && this.narrowView && this.treeVisible;
                if (change.selection) {
                    this.query = this.search.value = position?.query || "";
                    this.showSearch(Boolean(position?.search));
                    this.limit = position?.limit || CARD_PAGE_SIZE;
                }
                this.render(change);
                if (change.selection && next) {
                    if (fromTree) this.setTreeVisible(false);
                    this.scroller.scrollTop = position?.top || 0;
                    if (this.treeVisible && !change.treeFocus) this.revealTreeRow();
                    if (change.treeFocus) this.navigationAnimation?.cancel();
                    else if (fromTree) this.animateNavigation(this.main, 1, 64);
                    else if (previous && (previous.path !== next.path || previous.notebookId !== next.notebookId)) {
                        const returning = previous.notebookId === next.notebookId &&
                            (next.path === "/" || previous.path.startsWith(next.path.replace(/\.sy$/, "") + "/"));
                        this.animateNavigation(this.grid, returning ? -1 : 1, 32);
                    }
                }
                if (position) this.restorePosition(position, localFocus);
                else if (focusMobileTitle) this.mobileTitle.focus({preventScroll: true});
                else if (change.selection && localFocus && !this.narrowView && !active.isConnected) {
                    this.breadcrumb.querySelector(".ct-crumb-current")?.focus({preventScroll: true});
                }
            }
        });
        this.updateLayout(root.getBoundingClientRect().width, true);
        this.layoutObserver = new ResizeObserver(entries => this.updateLayout(entries[0].contentRect.width));
        this.layoutObserver.observe(root);
        this.render();
        this.renderRecentDocs();
        if (this.treeVisible) this.revealTreeRow();
    }

    updateLayout(width, initial = false) {
        // A hidden workspace can report zero width. Keep its last visible layout.
        const wasNarrow = this.narrowView;
        if (width > 0) this.compact = width <= COMPACT_WIDTH;
        const narrowChanged = wasNarrow !== this.narrowView;
        if (initial || narrowChanged) {
            const saved = this.store.treeVisibility[this.treeLayout];
            this.treeVisible = typeof saved === "boolean" ? saved : !this.dock && !this.narrowView;
        }
        const compactLayout = this.mobile || (this.dock && this.compact);
        const compactLayoutChanged = compactLayout !== this.compactLayout;
        if (initial || compactLayoutChanged) {
            this.compactLayout = compactLayout;
            this.root.toggleAttribute("data-compact-layout", compactLayout);
            this.applyAppearance();
        }
        if (initial || narrowChanged) {
            this.root.toggleAttribute("data-narrow-view", this.narrowView);
            this.mobileTitle.parentElement.hidden = !this.narrowView;
            this.breadcrumb.hidden = this.narrowView;
            this.renderContext();
            (this.narrowView ? this.mobileOptions : this.densityToggle).before(this.locateCurrent);
            this.densityToggle.hidden = this.narrowView;
        }
        if (initial || compactLayoutChanged || narrowChanged) this.updateTreeVisibility();
        if (initial) this.applyCardLayout();
        else if (narrowChanged) this.updateCardLayout();
    }

    get narrowView() { return this.mobile || this.compact; }

    get treeLayout() { return this.root.dataset.host + (this.narrowView ? "-narrow" : "-wide"); }

    get cardPreferences() { return this.store.cardPreferences(Boolean(this.bookmarkGroupId)); }

    get cardGrouping() {
        return this.narrowView ? this.cardPreferences.narrowCardGrouping : this.cardPreferences.wideCardGrouping;
    }

    get cardLayout() {
        return this.narrowView ? this.cardPreferences.narrowCardLayout : this.cardPreferences.wideCardLayout;
    }

    applyAppearance() {
        this.root.style.setProperty("--ct-title-lines-setting", this.store.cardTitleLines === "auto" ? "" : this.store.cardTitleLines);
        const fontSize = this.mobile ? this.store.mobileFontSize : this.store.desktopFontSize;
        this.root.style.setProperty("--ct-font-size", fontSize + "px");
        this.root.style.setProperty("--ct-tree-row-spacing", this.store.treeRowSpacing + "px");
        const configuredHeight = this.compactLayout ? this.store.compactCardHeight : this.store.cardHeight;
        const compactDensity = this.cardPreferences.cardDensity === "compact";
        const cardHeight = compactDensity ? Math.min(configuredHeight, 180) : configuredHeight;
        this.root.style.setProperty("--ct-card-height", `${cardHeight}px`);
        this.root.toggleAttribute("data-short-cards", compactDensity || cardHeight <= 160);
        this.root.dataset.cardDensity = this.cardPreferences.cardDensity;
        this.root.style.setProperty("--ct-card-stroke", this.store.cardBorderEnabled ? this.store.cardBorderColor : "transparent");
    }

    setupToolbar() {
        const toolbar = this.root.querySelector(".ct-toolbar");
        this.mobileTitle = toolbar.querySelector(".ct-mobile-title");
        this.mobileParent = toolbar.querySelector(".ct-mobile-parent");
        this.up = toolbar.querySelector(".ct-up");
        this.searchToggle = toolbar.querySelector(".ct-search-toggle");
        this.shelfToggle = toolbar.querySelector(".ct-shelf-toggle");
        this.shelfBadge = toolbar.querySelector(".ct-shelf-badge");
        this.calendarToggle = toolbar.querySelector(".ct-calendar-toggle");
        this.syncCalendarTogglePlacement();
        this.mobileOptions = toolbar.querySelector(".ct-mobile-options");
        this.mobileOptionsPanel = toolbar.querySelector(".ct-mobile-options-panel");
        this.moreToggle = toolbar.querySelector(".ct-more-toggle");
        this.createNotebookAction = toolbar.querySelector(".ct-create-notebook");
        this.createEncryptedNotebookAction = toolbar.querySelector(".ct-create-encrypted-notebook");
        this.rebuildIndexAction = toolbar.querySelector(".ct-rebuild-index");
        this.treeSortOpen = toolbar.querySelector(".ct-tree-sort-open");
        this.treeSortOpen.addEventListener("click", () => {
            this.setMoreOpen(false);
            this.actions.openTreeSortMenu?.(this.treeSortOpen);
        });
        this.densityToggle = toolbar.querySelector(".ct-density-toggle");
        this.densitySelect = toolbar.querySelector(".ct-density-select");
        this.sortSelect = toolbar.querySelector(".ct-sort-select");
        this.recentSortSelect = toolbar.querySelector(".ct-recent-sort");
        this.layoutSelect = toolbar.querySelector(".ct-layout-select");
        this.densitySelect.addEventListener("change", () => this.store.setCardDensity(this.densitySelect.value, Boolean(this.bookmarkGroupId)));
        this.layoutSelect.addEventListener("change", () => this.store.setCardLayout(this.layoutSelect.value, this.narrowView, Boolean(this.bookmarkGroupId)));
        this.sortSelect.addEventListener("change", () => this.store.setSort(this.sortSelect.value, Boolean(this.bookmarkGroupId)));
        this.recentSortSelect.addEventListener("change", () => this.run(() => this.store.setRecentSort(this.recentSortSelect.value)));
        const command = (selector, action) => toolbar.querySelector(selector).addEventListener("click", () => {
            this.setMoreOpen(false, true);
            this.run(action);
        });
        command(".ct-collapse-tree", () => this.store.collapseTree());
        command(".ct-expand-sections", () => this.store.expandTreeSections());
        command(".ct-add-bookmark-document", () => this.searchBookmarkDocument(this.bookmarkGroupId));
        command(".ct-open-bookmark-group", () => this.openBookmarkGroupDocuments(this.bookmarkGroupId));
        command(".ct-create-notebook", () => this.actions.createNotebook?.());
        command(".ct-create-encrypted-notebook", () => this.actions.createEncryptedNotebook?.());
        command(".ct-rebuild-index", () => this.actions.rebuildIndex?.());
        this.mobileTitle.addEventListener("click", () => {
            if (!this.mobileTitle.hasAttribute("role")) return;
            const selection = this.store.selection;
            const notebookDocumentEnabled = window.siyuan?.config?.fileTree?.boxDocEnabled === true;
            if (selection?.id) this.actions.open(selection.id, this.dock);
            else if (notebookDocumentEnabled && selection?.notebookId && selection.path === "/") {
                this.actions.open(selection.notebookId, this.dock);
            }
        });
        this.mobileTitle.addEventListener("keydown", event => {
            if (this.mobileTitle.hasAttribute("role") && ["Enter", " "].includes(event.key)) {
                event.preventDefault();
                this.mobileTitle.click();
            }
        });
        this.locateCurrent = toolbar.querySelector(".ct-locate-current");
        this.locateMobile = toolbar.querySelector(".ct-locate-current-mobile");
        this.moreToggle.addEventListener("click", () => this.setMoreOpen(this.mobileOptionsPanel.hidden));
        this.shelfToggle.addEventListener("click", () => this.actions.toggleShelf?.());
        this.calendarToggle.addEventListener("click", () => this.actions.toggleCalendar?.(!this.calendarVisible));
        this.openCurrent = toolbar.querySelector(".ct-open-current");
        this.createDocument = toolbar.querySelector(".ct-create-document");
        this.createDocument.addEventListener("click", () => {
            this.setMoreOpen(false, true);
            this.run(() => this.createChild(this.store.selection));
        });
        this.groupingSelect = toolbar.querySelector(".ct-grouping-select");
        this.groupingSelect.addEventListener("change", () => this.store.setCardGrouping(this.groupingSelect.value, this.narrowView, Boolean(this.bookmarkGroupId)));
        if (this.actions.settings) {
            const settings = button("插件设置", "ct-mobile-option");
            settings.insertAdjacentHTML("afterbegin", menuIcon("gear"));
            settings.addEventListener("click", () => {
                this.setMoreOpen(false, true);
                this.actions.settings();
            });
            this.openCurrent.parentElement.append(settings);
        }
        this.up.addEventListener("click", () => this.run(() => this.goBack()));
        this.densityToggle.addEventListener("click", () => {
            this.store.setCardDensity(this.cardPreferences.cardDensity === "compact" ? "standard" : "compact", Boolean(this.bookmarkGroupId));
        });
        if (this.actions.locate) {
            const locate = () => this.run(() => this.actions.locate());
            this.locateCurrent.addEventListener("click", locate);
            this.locateMobile.addEventListener("click", () => {
                this.setMoreOpen(false);
                locate();
            });
        }
        this.searchToggle.addEventListener("click", () => this.showSearch(this.search.parentElement.hidden, true));
        this.openCurrent.addEventListener("click", () => {
            this.setMoreOpen(false, true);
            const id = this.store.selection?.id;
            if (id) this.actions.open(id, this.dock);
        });
        this.syncDensityControls();
        this.syncCalendarToggle();
        this.syncShelfToggle();
    }

    syncShelfToggle() {
        const open = Boolean(this.actions.shelfVisible?.());
        const count = this.store.shelfItems.length;
        this.shelfToggle.setAttribute("aria-expanded", String(open));
        this.shelfToggle.title = open ? "隐藏暂存架" : "显示暂存架";
        this.shelfToggle.setAttribute("aria-label", this.shelfToggle.title);
        this.shelfBadge.hidden = !count;
        this.shelfBadge.textContent = count ? String(count) : "";
    }

    syncCalendarToggle() {
        if (!this.calendarToggle) return;
        const visible = Boolean(this.calendarVisible);
        const label = visible ? "关闭日历" : "打开日历";
        this.calendarToggle.hidden = !this.calendarPrototype || (this.dock && !this.treeVisible);
        this.calendarToggle.setAttribute("aria-expanded", String(visible));
        this.calendarToggle.setAttribute("aria-label", label);
        this.calendarToggle.title = label;
    }

    syncCalendarTogglePlacement() {
        const mast = this.root.dataset.host === "tab" && !this.narrowView && this.treeVisible;
        const anchor = mast ? this.arkeMast?.querySelector(".ct-arke-mast-toggle") : this.densityToggle;
        if (anchor && this.calendarToggle.parentElement !== anchor.parentElement) {
            anchor.before(this.shelfToggle, this.calendarToggle);
        }
    }

    syncDensityControls() {
        const compact = this.cardPreferences.cardDensity === "compact";
        const label = compact ? "切换到标准卡片" : "切换到紧凑卡片";
        this.densityToggle.setAttribute("aria-pressed", String(compact));
        this.densityToggle.setAttribute("aria-label", label);
        this.densityToggle.title = label;
        this.densitySelect.value = this.cardPreferences.cardDensity;
    }

    syncMoreActions() {
        const inTree = this.narrowView && this.treeVisible;
        const selection = this.store.selection;
        const group = this.bookmarkGroupId;
        const panel = this.mobileOptionsPanel;
        panel.querySelector(".ct-tree-options").hidden = !inTree;
        panel.querySelector(".ct-card-options").hidden = inTree;
        panel.querySelector(".ct-add-bookmark-document").hidden = inTree || !group;
        panel.querySelector(".ct-open-bookmark-group").hidden = inTree || !group;
        this.locateCurrent.hidden = !this.actions.locate || (this.narrowView && !inTree);
        this.locateMobile.hidden = !this.actions.locate || !this.narrowView || inTree;
        this.expandWorkspace.hidden = inTree || !this.dock;
        this.openCurrent.hidden = inTree || Boolean(group) || !selection?.id;
        this.createDocument.hidden = inTree || Boolean(group) || !selection || Boolean(window.siyuan?.config?.readonly);
        this.createDocument.querySelector("span").textContent = selection?.id ? "新建子文档" : "新建文档";
        this.createDocument.querySelector("small").textContent = selection?.title || "";
        const readOnly = Boolean(window.siyuan?.config?.readonly);
        this.treeSortOpen.hidden = !selection || Boolean(group) || readOnly || !this.actions.openTreeSortMenu;
        this.createNotebookAction.hidden = !this.actions.createNotebook || readOnly;
        this.createEncryptedNotebookAction.hidden = !this.actions.createEncryptedNotebook || readOnly;
        this.rebuildIndexAction.hidden = !this.actions.rebuildIndex || readOnly;
    }

    updateFilter() {
        this.query = this.search.value;
        this.limit = CARD_PAGE_SIZE;
        this.renderCards();
    }

    showSearch(visible, interactive = false) {
        this.search.parentElement.hidden = !visible;
        this.searchToggle.setAttribute("aria-expanded", String(visible));
        const label = visible ? "关闭筛选" : "筛选本层笔记";
        this.searchToggle.setAttribute("aria-label", label);
        this.searchToggle.title = label;
        if (!interactive) return;
        if (visible) this.search.focus();
        else {
            this.searchToggle.focus();
            if (this.query) {
                this.search.value = "";
                this.updateFilter();
            }
        }
    }

    setMoreOpen(open, restoreFocus = false) {
        if (open) {
            this.syncMoreActions();
            this.mobileOptionsPanel.scrollTop = 0;
        }
        this.mobileOptionsPanel.hidden = !open;
        this.moreToggle.setAttribute("aria-expanded", String(open));
        if (restoreFocus) this.moreToggle.focus();
    }

    updateCardLayout() {
        const previousGrouping = this.root.dataset.grouping;
        this.applyCardLayout();
        if (previousGrouping !== this.cardGrouping) this.renderCards();
        else this.layoutMasonryCards();
    }

    applyCardLayout() {
        const layout = this.cardLayout;
        const dateGrouping = isDateGrouping(this.cardGrouping);
        this.root.toggleAttribute("data-compact-cards", this.compactLayout || layout === "list" || layout === "masonry");
        this.root.dataset.grouping = this.groupingSelect.value = this.cardGrouping;
        if (layout === "grid") delete this.root.dataset.layout;
        else this.root.dataset.layout = layout;
        for (const option of this.layoutSelect.options) {
            option.disabled = option.hidden = option.value === "masonry" ? !this.narrowView : option.value === "grid" && this.narrowView;
        }
        this.layoutSelect.value = layout;
        this.sortSelect.parentElement.hidden = dateGrouping;
        if (layout !== "masonry") {
            this.masonryObserver?.disconnect();
            return;
        }
        this.masonryObserver ??= new ResizeObserver(entries => {
            if (this.cardLayout !== "masonry") return;
            const visible = entries.find(({target}) => target.isConnected);
            if (!visible) return;
            const [gap, rowHeight] = this.masonryTracks(visible.target.parentElement);
            for (const {target, borderBoxSize} of entries) {
                if (!target.isConnected) continue;
                const height = borderBoxSize?.[0]?.blockSize ?? target.getBoundingClientRect().height;
                // Match the column gap with less than one track of rounding.
                const span = Math.ceil((height + gap) / rowHeight);
                target.style.setProperty("--ct-card-span", String(span));
            }
        });
        for (const {article} of this.cardNodes.values()) this.masonryObserver.observe(article);
    }

    layoutMasonryCards() {
        if (this.root.dataset.layout !== "masonry" || !this.cardNodes.size) return;
        const cards = [...this.cardNodes.values()];
        const [gap, rowHeight] = this.masonryTracks(cards[0].article.parentElement);
        // Batch reads before writes so the first visible frame already has final row spans.
        const heights = cards.map(({article}) => article.getBoundingClientRect().height);
        cards.forEach(({article}, index) => {
            article.style.setProperty("--ct-card-span", String(Math.ceil((heights[index] + gap) / rowHeight)));
        });
    }

    masonryTracks(container) {
        const {columnGap, gridAutoRows} = window.getComputedStyle(container);
        return [parseFloat(columnGap) || 0, parseFloat(gridAutoRows) || 1];
    }

    animateNavigation(pane, direction, distance) {
        this.navigationAnimation?.cancel();
        if (!pane.animate || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return;
        this.navigationAnimation = pane.animate([
            {transform: `translateX(${direction * distance}px)`},
            {transform: "translateX(0)"},
        ], {duration: 220, easing: "cubic-bezier(.25, 1, .5, 1)"});
    }

    // Positions belong to the individual view, not the shared selection. Keep only ancestors.
    transitionPosition(previous, next, returning) {
        if (this.bookmarkGroupId || !previous || !next || previous.notebookId !== next.notebookId) {
            this.returnPositions.clear();
            return;
        }
        const position = returning && this.returnPositions.get(next.path);
        const ancestors = new Set();
        for (let path = next.path; path !== "/";) {
            path = parentPath(path);
            ancestors.add(path);
        }
        for (const key of this.returnPositions.keys()) {
            if (!ancestors.has(key)) this.returnPositions.delete(key);
        }
        if (ancestors.has(previous.path)) {
            const top = this.scroller.getBoundingClientRect().top;
            const anchor = [...this.cardNodes.values()].find(({doc}) => doc.id === next.id)?.article;
            this.returnPositions.set(previous.path, {
                query: this.query, search: !this.search.parentElement.hidden, limit: this.limit,
                top: this.scroller.scrollTop, id: next.id,
                offset: anchor ? anchor.getBoundingClientRect().top - top : null,
            });
        }
        return position;
    }

    restorePosition(position, localFocus) {
        const anchor = [...this.cardNodes.values()].find(({doc}) => doc.id === position.id)?.article;
        if (!anchor) return;
        this.layoutMasonryCards();
        if (position.offset !== null && anchor.offsetHeight) {
            this.scroller.scrollTop += anchor.getBoundingClientRect().top - this.scroller.getBoundingClientRect().top - position.offset;
        }
        anchor.classList.add("ct-card--target");
        window.setTimeout(() => anchor.classList.remove("ct-card--target"), 1300);
        if (localFocus) {
            const control = anchor.querySelector(".ct-card-children") || anchor.querySelector(".ct-card-main");
            control?.focus({preventScroll: true});
        }
    }

    goBack() {
        const group = this.store.bookmarkGroup(this.bookmarkGroupId);
        if (group?.parentId) return this.selectBookmarkGroup(group.parentId);
        if (group) this.leaveBookmarkGroup();
        else if (this.store.selection?.id) return this.store.up();
        const treeToggle = this.root.querySelector(".ct-tree-toggle");
        treeToggle.click();
        treeToggle.focus();
    }

    setTreeVisible(visible) {
        this.treeVisible = visible;
        this.store.setTreeVisibility(this.treeLayout, visible);
        this.updateTreeVisibility();
        if (visible) this.revealPendingTreeDocument();
    }

    updateTreeVisibility() {
        this.root.dataset.treeVisible = String(this.treeVisible);
        const toggle = this.root.querySelector(".ct-tree-toggle");
        toggle.setAttribute("aria-expanded", String(this.treeVisible));
        this.treePane.hidden = !this.treeVisible;
        if (!this.treeVisible && this.showLocatedNotebook) {
            this.showLocatedNotebook = false;
            this.syncNotebookSection();
        }
        if (this.treeVisible) this.revealTreeRow();
        const label = this.narrowView ? (this.treeVisible ? "返回卡片" : "打开文档树") : "切换文档树";
        toggle.setAttribute("aria-label", label);
        toggle.title = label;
        this.syncMoreActions();
        this.setMoreOpen(false);
        this.searchToggle.hidden = this.compactLayout && this.treeVisible;
        this.syncCalendarTogglePlacement();
        this.syncCalendarToggle();
        this.renderCalendarResults();
        if (this.narrowView) this.renderMobileContext();
        else this.up.hidden = true;
    }

    executeMenuAction(action, doc, position, color) {
        if (this.destroyed) return;
        if (action === "card-color") {
            if (doc.bookmarkReference) this.store.setBookmarkColor(doc.bookmarkReference, doc.id, color);
            else this.store.setDocumentColor(doc.id, color);
        } else if (action === "bookmark-open-all") this.run(() => this.openBookmarkGroupDocuments(doc.id));
        else if (action.startsWith("bookmark-")) this.run(() => this.handleBookmarkAction(action, doc));
        else if (action === "pin" || action === "unpin") this.actions.pin?.(doc, action === "pin");
        else if (action === "create-child") this.run(() => this.createChild(doc));
        else if (action === "focus-tree") this.run(() => this.store.focusDocumentTree(doc, {selectDocument: !this.dock}));
        else if (action === "open-folder-doc") this.actions.open(doc.id, this.dock);
        else if (action === "open-notebook-document") this.actions.open(doc.notebookId, this.dock);
        else if (action === "rename") this.actions.rename?.(doc);
        else if (action === "delete") this.actions.delete?.(doc);
        else if (action === "create-notebook") this.actions.createNotebook?.();
        else if (action === "native-menu") {
            this.run(async () => {
                if (await this.actions.nativeMenu(doc, position) === false) throw new Error("暂时无法打开思源原生文档菜单");
            });
        }
    }

    chooseBookmarkTarget(doc, groupId) {
        if (doc.bookmarkReference) this.store.moveBookmark(doc.bookmarkReference, groupId, doc.id);
        else this.store.setBookmark(groupId, doc.id, true);
    }

    bookmarkMenuTargets(doc) {
        return this.store.bookmarkTargets(doc.id).filter(group => group.id !== doc.bookmarkReference).map(group => ({
            ...group, icon: group.icon && documentIcon(group, "iconFolder"),
        }));
    }

    contextItems(doc, background, readOnly, documentTree = false) {
        const items = [];
        const appendItem = (action, label, danger = false) => {
            const item = {action, label, icon: contextIcons[action], danger};
            items.push(item);
            return item;
        };
        const appendBookmarkTarget = () => {
            const move = Boolean(doc.bookmarkReference);
            const hasTargets = this.store.bookmarkGroups.some(group => group.id !== doc.bookmarkReference);
            const item = appendItem(move ? "bookmark-move-item" : "bookmark-add",
                move ? "移动到其他书签组" : hasTargets ? "添加到书签组" : "添加到书签组…");
            item.submenu = hasTargets;
            item.disabled = move && !hasTargets;
        };
        const ordinaryDocument = !background && doc.id && !isNotebookDocument(doc) && !doc.unavailable;
        if (doc.bookmarkReference || (ordinaryDocument && !doc.bookmarkGroup && !doc.bookmarkBlock)) {
            appendItem("card-color");
        }
        if (doc.bookmarkReference) {
            appendBookmarkTarget();
            appendItem("bookmark-remove", "移除书签");
        }
        if (doc.bookmarkGroup) {
            appendItem("bookmark-open-all", "打开组内全部页面");
            appendItem("bookmark-create", "新建子书签组");
            appendItem("bookmark-rename", "重命名");
            if (this.actions.pickBookmarkIcon) appendItem("bookmark-icon", "设置图标…");
            appendItem("bookmark-move", "移动分组…");
            appendItem("bookmark-add-document", "添加文档…");
            appendItem("bookmark-add-current", "添加当前文档块");
            appendItem("bookmark-add-clipboard", "从剪贴板中插入块");
            appendItem("bookmark-delete", "删除书签组", true);
        } else if (!doc.bookmarkBlock) {
            const pinned = this.pinnedDocIds.has(doc.id);
            const notebook = this.store.notebooks.find(item => item.id === doc.notebookId);
            if (!doc.unavailable && !readOnly) {
                appendItem("create-child", doc.path === "/" ? "新建文档" : "新建子文档");
            }
            if (documentTree && ordinaryDocument) appendItem("focus-tree", "聚焦到此文档");
            if (!background && doc.folder) appendItem("open-folder-doc", "打开正文");
            if (!background && doc.id && !doc.unavailable && !doc.bookmarkReference) appendBookmarkTarget();
            if (ordinaryDocument && this.actions.pin && this.store.pinnedDocsSupported && !notebook?.encrypted && !readOnly) {
                appendItem(pinned ? "unpin" : "pin", pinned ? "取消置顶" : "置顶");
            }
            if (ordinaryDocument && !readOnly) {
                if (this.actions.rename) appendItem("rename", "重命名");
                if (this.actions.delete) appendItem("delete", "删除文档", true);
            }
            if (!background && doc.path === "/" && !doc.unavailable && !readOnly && this.actions.createNotebook) {
                appendItem("create-notebook", "新建笔记本");
            }
            if (!background && (isNotebookRoot(doc) || isNotebookDocument(doc)) &&
                window.siyuan?.config?.fileTree?.boxDocEnabled && this.actions.open) {
                appendItem("open-notebook-document", "打开笔记本正文");
            }
            if (!background && !doc.unavailable && this.actions.nativeMenu) {
                appendItem("native-menu", doc.id ? "思源原生菜单…" : "笔记本管理菜单…");
            }
        }
        return items;
    }

    showContextMenu(doc, event, trigger, background = false, documentTree = false) {
        const readOnly = Boolean(window.siyuan?.config?.readonly);
        if (!doc?.notebookId && !doc?.bookmarkGroup && !doc?.bookmarkReference) return;
        if (background && !doc.bookmarkGroup && (doc.unavailable || readOnly)) return;
        event.preventDefault();
        event.stopPropagation();
        if (trigger && this.contextMenuTrigger === trigger && event.type === "click") {
            this.hideContextMenu(true);
            return;
        }
        this.hideContextMenu();
        this.setMoreOpen(false);
        const items = this.contextItems(doc, background, readOnly, documentTree);
        if (!this.mobile && doc.notebookId && items.some(item => item.action === "native-menu") &&
            showCombinedMenu(this, doc, items, event, trigger)) return;
        this.showLocalMenu(doc, items, event, trigger);
    }

    showLocalMenu(doc, items, event, trigger) {
        this.contextMenuDoc = doc;
        this.contextMenuTrigger = trigger;
        trigger?.setAttribute("aria-expanded", "true");
        this.contextMenu.replaceChildren();
        for (const {action, label, icon, danger, submenu, disabled} of items) {
            if (action === "card-color") {
                this.contextMenu.append(this.cardColorPicker(doc));
                continue;
            }
            if (action === "native-menu" && this.contextMenu.childElementCount) {
                const separator = element("div", "ct-context-menu-separator");
                separator.setAttribute("role", "separator");
                this.contextMenu.append(separator);
            }
            const item = contextItem(action, label, icon, danger ? "ct-context-menu-item--danger" : "");
            if (submenu) {
                item.setAttribute("aria-haspopup", "menu");
                item.setAttribute("aria-expanded", "false");
                item.insertAdjacentHTML("beforeend", menuIcon("caret-right"));
            } else if (disabled) {
                item.setAttribute("aria-disabled", "true");
                item.title = "没有其他书签组";
            }
            this.contextMenu.append(item);
        }
        const firstItem = this.contextMenu.querySelector("button");
        if (!firstItem) {
            this.contextMenuDoc = null;
            this.contextMenuTrigger = null;
            trigger?.setAttribute("aria-expanded", "false");
            return;
        }
        this.contextMenu.hidden = false;
        this.treeMenuDoc = items.some(item => item.action === "focus-tree") ? doc : null;
        this.contextMenu.scrollTop = 0;
        const bounds = this.root.getBoundingClientRect();
        const menuWidth = this.contextMenu.offsetWidth || 132;
        const menuHeight = this.contextMenu.offsetHeight || 36;
        let x = event.clientX;
        let y = event.clientY;
        if (trigger && (event.type === "click" || (!x && !y))) {
            const anchor = trigger.getBoundingClientRect();
            x = anchor.right - menuWidth;
            y = anchor.bottom + 4;
            if (y + menuHeight > bounds.bottom - 4) y = anchor.top - menuHeight - 4;
        }
        this.contextMenu.style.left = `${Math.max(4, Math.min(x - bounds.left, bounds.width - menuWidth - 4))}px`;
        this.contextMenu.style.top = `${Math.max(4, Math.min(y - bounds.top, bounds.height - menuHeight - 4))}px`;
        firstItem.focus({preventScroll: true});
    }

    cardColorPicker(doc) {
        const palette = element("div", "ct-card-color-picker");
        palette.setAttribute("role", "group");
        palette.setAttribute("aria-label", "设置卡片颜色");
        palette.append(element("div", "ct-card-color-picker-title", "设置卡片颜色"));
        const row = element("div", "ct-card-color-picker-row");
        const current = doc.bookmarkReference
            ? this.store.bookmarkColor(doc.bookmarkReference, doc.id)
            : this.store.documentColor(doc.id);
        for (const [color, label] of [...Object.entries(BOOKMARK_COLORS), ["", "恢复默认"]]) {
            const swatch = button(label, "ct-card-color-swatch");
            swatch.dataset.menuAction = "card-color";
            swatch.dataset.color = color;
            swatch.setAttribute("role", "menuitemradio");
            swatch.setAttribute("aria-checked", String(current === color));
            if (color) swatch.dataset.cardColor = color;
            swatch.replaceChildren(...(color ? [] : [icon("iconRefresh")]));
            row.append(swatch);
        }
        palette.append(row);
        return palette;
    }

    showBookmarkSubmenu(trigger, focus = false) {
        const doc = this.contextMenuDoc;
        if (!doc || trigger.getAttribute("aria-disabled") === "true") return;
        clearTimeout(this.submenuCloseTimer);
        const menu = this.bookmarkSubmenu;
        if (this.submenuTrigger === trigger) {
            if (focus) (menu.querySelector('button:not([aria-disabled="true"])') || menu.firstElementChild)?.focus();
            return;
        }
        this.hideBookmarkSubmenu();
        this.submenuTrigger = trigger;
        menu.setAttribute("aria-label", trigger.textContent.trim());
        const options = this.bookmarkMenuTargets(doc).map(group => {
            const item = contextItem("bookmark-select", group.title, "folder");
            if (group.icon) item.firstElementChild.replaceWith(group.icon);
            item.dataset.groupId = group.id;
            item.title = group.title;
            if (group.added && !doc.bookmarkReference) item.setAttribute("aria-disabled", "true");
            return item;
        });
        menu.replaceChildren(...options);
        menu.hidden = false;
        // Top-layer rendering escapes the dock's overflow without breaking its event bubbling.
        menu.showPopover?.();
        menu.scrollTop = 0;
        trigger.setAttribute("aria-expanded", "true");

        const {clientWidth, clientHeight} = document.documentElement;
        const viewportWidth = clientWidth || window.innerWidth;
        const viewportHeight = clientHeight || window.innerHeight;
        const parent = this.contextMenu.getBoundingClientRect();
        const anchor = trigger.getBoundingClientRect();
        const gap = 4;
        const right = viewportWidth - parent.right - 2 * gap;
        const left = parent.left - 2 * gap;
        menu.style.maxWidth = "";
        const openRight = menu.offsetWidth <= right || (menu.offsetWidth > left && right >= left);
        const room = openRight ? right : left;
        if (room >= 132) menu.style.maxWidth = room + "px";
        const width = menu.offsetWidth || 132;
        const x = openRight ? parent.right + gap : parent.left - gap - width;
        const y = anchor.top - 5;
        menu.style.left = `${Math.max(gap, Math.min(x, viewportWidth - width - gap))}px`;
        menu.style.top = `${Math.max(gap, Math.min(y, viewportHeight - menu.offsetHeight - gap))}px`;
        if (focus) (options.find(item => !item.hasAttribute("aria-disabled")) || options[0])?.focus();
    }

    scheduleBookmarkSubmenuClose() {
        clearTimeout(this.submenuCloseTimer);
        if (!this.submenuTrigger) return;
        this.submenuCloseTimer = setTimeout(() => {
            if (!this.bookmarkSubmenu.contains(document.activeElement)) this.hideBookmarkSubmenu();
        }, 220);
    }

    hideBookmarkSubmenu(restoreFocus = false) {
        clearTimeout(this.submenuCloseTimer);
        const trigger = this.submenuTrigger;
        if (!trigger) return;
        this.submenuTrigger = null;
        this.bookmarkSubmenu.hidePopover?.();
        this.bookmarkSubmenu.hidden = true;
        trigger.setAttribute("aria-expanded", "false");
        if (restoreFocus) trigger.focus({preventScroll: true});
    }

    hideContextMenu(restoreFocus = false) {
        this.recentMenuRequest = null;
        this.closeNativeMenu?.();
        if (!this.contextMenuDoc) return;
        const trigger = this.contextMenuTrigger;
        this.hideBookmarkSubmenu();
        this.contextMenu.hidden = true;
        this.contextMenuDoc = null;
        this.treeMenuDoc = null;
        this.contextMenuTrigger = null;
        trigger?.setAttribute("aria-expanded", "false");
        if (restoreFocus) trigger?.focus({preventScroll: true});
    }

    async createChild(doc) {
        if (!doc || this.creatingDocument) return;
        this.creatingDocument = true;
        try {
            const created = await this.store.createChild(doc);
            if (this.destroyed) return;
            if (created?.id) this.actions.open(created.id, this.dock);
        } finally {
            this.creatingDocument = false;
        }
    }

    openCreateDialog(heading = "新建子文档", value = "", choices, options = {}) {
        if (!this.createDialog.hidden) return Promise.resolve(null);
        this.createDialog.querySelector("h3").textContent = heading;
        const confirm = this.createDialog.querySelector(".ct-create-confirm");
        confirm.textContent = options.confirm || (choices || value ? "确定" : "创建");
        confirm.hidden = Boolean(options.search);
        this.createInput.placeholder = options.placeholder || (heading.includes("书签组") ? "输入书签组名称" : "输入文档标题");
        this.createInput.maxLength = options.maxLength || 128;
        this.createDialog.hidden = false;
        this.createInput.hidden = Boolean(choices);
        this.createChoice.hidden = !choices;
        this.createChoice.replaceChildren(...(choices || []).map(([id, label]) => {
            const option = element("option", "", label);
            option.value = id;
            return option;
        }));
        this.createInput.value = value;
        if (choices && choices.some(([id]) => id === value)) this.createChoice.value = value;
        (choices ? this.createChoice : this.createInput).focus();
        return new Promise(resolve => { this.createResolve = resolve; });
    }

    closeCreateDialog(value) {
        if (this.createDialog.hidden) return;
        this.createDialog.hidden = true;
        this.bookmarkSearch?.abort();
        this.bookmarkSearch = null;
        this.bookmarkSearchResults.hidden = true;
        this.bookmarkSearchResults.replaceChildren();
        const resolve = this.createResolve;
        this.createResolve = null;
        resolve?.(value === null ? null : String(value || "").trim());
    }

    render(change) {
        this.renderedSelection = this.store.selection;
        this.renderTree(change);
        this.renderContext();
        this.renderCards();
    }

    async selectDoc(doc) {
        await this.store.select(this.store.documentSelection(doc));
    }

    async selectTreeDoc(doc) {
        if (isNotebookRoot(doc) || isNotebookDocument(doc)) {
            const notebook = this.store.notebooks.find(item => item.id === doc.notebookId);
            if (notebook) await this.store.select(this.store.notebookSelection(notebook));
            return;
        }
        if (doc.id && this.store.isBelowCardEntryDepth(doc.path)) {
            return this.actions.open(doc.id, this.dock);
        }
        if (!doc.id || doc.folder || doc.subFileCount > 0) {
            await this.store.select(this.store.documentSelection(doc));
            return;
        }
        const parentPathValue = parentPath(doc.path);
        let selection;
        if (parentPathValue === "/") {
            const notebook = this.store.notebooks.find(item => item.id === doc.notebookId);
            if (notebook) selection = this.store.notebookSelection(notebook);
        } else {
            let parent = this.store.documents.get(documentKey(doc.notebookId, parentPathValue));
            if (!parent) {
                await this.store.loadBranch(doc.notebookId, parentPath(parentPathValue));
                parent = this.store.documents.get(documentKey(doc.notebookId, parentPathValue));
            }
            if (parent) selection = this.store.documentSelection(parent);
        }
        if (selection && await this.store.select(selection)) this.focusCard(doc);
    }

    focusCard(doc) {
        const group = this.cardGroups?.find(group => group.docs.some(item => item.id === doc.id));
        if (!group) return;
        this.includeCardGroup(group, group.docs.findIndex(item => item.id === doc.id));
        if (group.cards.hidden) this.store.setCardGroupCollapsed(group.stateKey, false);
        else this.syncCardPage();
        const record = [...this.cardNodes.values()].find(item => item.doc.id === doc.id);
        if (!record) return;
        record.article.classList.add("ct-card--target");
        record.article.scrollIntoView?.({block: "center", behavior: "smooth"});
        window.setTimeout(() => record.article.classList.remove("ct-card--target"), 1800);
    }

    async createBookmarkGroup(parentId) {
        const name = await this.openCreateDialog(parentId ? "新建子书签组" : "新建书签组");
        if (name === null) return;
        const group = this.store.createBookmarkGroup(name, parentId);
        if (!this.store.treeSections.bookmarks) this.store.toggleTreeSection("bookmarks");
        await this.selectBookmarkGroup(group.id);
    }

    async searchBookmarkDocument(groupId) {
        if (!this.createDialog.hidden) return;
        const result = this.openCreateDialog("添加文档", "", null, {search: true, placeholder: "搜索文档名称"});
        const lifecycle = this.bookmarkSearch = new AbortController();
        const list = this.bookmarkSearchResults;
        list.hidden = false;
        list.textContent = "输入文档名称开始搜索";
        let timer, request;
        lifecycle.signal.addEventListener("abort", () => {
            clearTimeout(timer);
            request?.abort();
        });
        this.createInput.addEventListener("input", () => {
            clearTimeout(timer);
            request?.abort();
            const query = this.createInput.value.trim();
            list.textContent = query ? "正在搜索…" : "输入文档名称开始搜索";
            if (!query) return;
            const {signal} = request = new AbortController();
            timer = setTimeout(async () => {
                try {
                    const docs = await this.store.api.searchDocuments(query, signal);
                    if (signal.aborted) return;
                    const existing = this.store.bookmarkGroup(groupId)?.docs || [];
                    const matches = docs.filter(doc => !existing.includes(doc.id)).slice(0, 30);
                    if (!matches.length) {
                        list.textContent = docs.length ? "匹配文档已在此书签组" : "未找到匹配文档";
                        return;
                    }
                    list.replaceChildren(...matches.map(doc => {
                        const item = element("button", "ct-bookmark-search-result");
                        item.type = "button";
                        item.append(element("span", "", doc.title), element("small", "", doc.path || ""));
                        item.addEventListener("click", () => this.closeCreateDialog(doc.id));
                        return item;
                    }));
                } catch (error) {
                    if (!signal.aborted) list.textContent = "搜索失败，请重试：" + error.message;
                }
            }, 180);
        }, {signal: lifecycle.signal});
        const id = await result;
        if (id && !this.destroyed) this.addToBookmarkGroup(groupId, [id]);
    }

    async addClipboardBookmark(groupId) {
        let text;
        try { text = await window.navigator.clipboard?.readText(); }
        catch { throw new Error("无法读取剪贴板，请检查剪贴板权限后重试"); }
        if (this.destroyed) return;
        if (text === undefined) throw new Error("当前环境不支持读取剪贴板");
        const blockId = clipboardBookmarkId(text);
        if (!blockId) throw new Error("请先复制思源的块 ID、块引用或块链接");
        const info = await this.store.api.blockInfo(blockId).catch(() => null);
        if (this.destroyed) return;
        if (!info?.rootID) throw new Error("找不到这个文档或块，或所在笔记本不可读取");
        this.addToBookmarkGroup(groupId, [blockId]);
    }

    addToBookmarkGroup(groupId, ids) {
        if (!this.store.bookmarkGroup(groupId)) return;
        const added = this.store.addBookmarks(groupId, ids);
        this.actions.notice?.(added ? `已添加 ${added} 项书签` : "所选书签已在此组");
    }

    clearCardSelection() {
        for (const card of this.root.querySelectorAll("[data-collect-selected]")) {
            card.removeAttribute("data-collect-selected");
            card.querySelector(".ct-card-main").removeAttribute("aria-pressed");
        }
    }

    dragItems(source) {
        const nodes = source.hasAttribute("data-collect-selected")
            ? [...this.root.querySelectorAll(".ct-card[data-collect-selected]")] : [source];
        return nodes.map(node => ({id: node.dataset.shelfId, kind: node.dataset.shelfKind}));
    }

    setBookmarkDropTarget(target) {
        if (target === this.bookmarkDropTarget) return;
        this.bookmarkDropTarget?.removeAttribute("data-bookmark-drop");
        this.bookmarkDropTarget = target;
        target?.setAttribute("data-bookmark-drop", "");
    }

    bindReorderSource(node, {type, id, parentId, canMouseStart = () => true, canTouchStart = () => true}) {
        if (!node || !id) return;
        node.draggable = true;
        node.dataset.reorderParent = parentId ?? "";
        node.addEventListener("dragstart", event => {
            if (node.hasAttribute("data-collect-selected") && this.dragItems(node).length > 1) return;
            if (this.activePointerType === "touch" || this.touchReorder || !canMouseStart(event.target)) {
                event.preventDefault();
                return;
            }
            this.startReorderDrag(event, type, id, parentId, node);
        });
        node.addEventListener("dragend", () => this.clearReorderDrag());
        node.addEventListener("dragover", event => this.reorderDragOver(event, type, node, parentId));
        node.addEventListener("drop", event => this.dropReorder(event, type, node, parentId));
        node.addEventListener("pointerdown", event => {
            if (event.pointerType === "touch") {
                this.beginTouchReorder(event, node, {type, id, parentId, canTouchStart});
            } else if (this.touchReorder) {
                this.touchReorder.finish(true);
                node.draggable = true;
            }
        });
    }

    beginReorderDrag(type, id, parentId, row) {
        if (!id || !row) return false;
        this.reorderDrag = {type, id, parentId, row};
        row.setAttribute("data-reorder-dragging", "");
        if (this.dock) this.root.classList.add("sy__file--disablehover");
        return true;
    }

    startReorderDrag(event, type, id, parentId, row) {
        if (!event.dataTransfer || !this.beginReorderDrag(type, id, parentId, row)) return;
        event.dataTransfer.effectAllowed = row.dataset.shelfId ? "copyMove" : "move";
        try { event.dataTransfer.setData("application/x-card-tree-reorder", `${type}:${id}`); }
        catch { /* Some embedded webviews reject custom drag formats. */ }
    }

    clearReorderDropTarget() {
        this.reorderDropTarget?.removeAttribute("data-reorder-drop");
        this.reorderDropTarget?.removeAttribute("data-reorder-position");
        this.reorderDropTarget = null;
    }

    clearReorderDrag() {
        this.clearReorderDropTarget();
        this.reorderDrag?.row?.removeAttribute("data-reorder-dragging");
        this.reorderDrag = null;
        this.root.classList.remove("ct-touch-dragging");
        if (this.dock) this.root.classList.remove("sy__file--disablehover");
    }

    canReorderDragTarget(drag, type, targetRow, parentId) {
        if (!drag || drag.type !== type || !targetRow) return "";
        const targetID = this.reorderTargetID(type, targetRow);
        if (!targetID || drag.id === targetID) return "";
        if (type === "bookmark-card" && drag.row.dataset.bookmarkReorderScope !== targetRow.dataset.bookmarkReorderScope) return "";
        if (["bookmark", "bookmark-card", "document", "document-card"].includes(type) && drag.parentId !== parentId) return "";
        return targetID;
    }

    reorderDragOver(event, type, targetRow, parentId) {
        const drag = this.reorderDrag;
        const targetID = this.canReorderDragTarget(drag, type, targetRow, parentId);
        if (!targetID) return;
        event.preventDefault();
        event.stopPropagation();
        const bounds = targetRow.getBoundingClientRect();
        const horizontal = type === "pinned" && this.store.pinnedLayout === "tiles" ||
            ["bookmark-card", "document-card"].includes(type) && this.cardLayout !== "list";
        const after = horizontal
            ? event.clientX >= bounds.left + bounds.width / 2
            : event.clientY >= bounds.top + bounds.height / 2;
        this.clearReorderDropTarget();
        this.reorderDropTarget = targetRow;
        targetRow.setAttribute("data-reorder-drop", "");
        targetRow.setAttribute("data-reorder-position", after ? "after" : "before");
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    }

    dropReorder(event, type, targetRow, parentId) {
        const drag = this.reorderDrag;
        const targetID = this.canReorderDragTarget(drag, type, targetRow, parentId);
        if (!targetID) return;
        event.preventDefault();
        event.stopPropagation();
        const bounds = targetRow.getBoundingClientRect();
        const horizontal = type === "pinned" && this.store.pinnedLayout === "tiles" ||
            ["bookmark-card", "document-card"].includes(type) && this.cardLayout !== "list";
        const after = horizontal
            ? event.clientX >= bounds.left + bounds.width / 2
            : event.clientY >= bounds.top + bounds.height / 2;
        this.clearReorderDrag();
        if (type === "pinned") this.run(() => this.store.reorderPinned(drag.id, targetID, after));
        else if (type === "bookmark") this.run(() => this.store.reorderBookmarkGroup(drag.id, targetID, after));
        else if (type === "bookmark-card") this.run(() => this.store.reorderBookmarkDocument(parentId, drag.id, targetID, after));
        else this.run(() => this.store.reorderTreeDocument(drag.id, targetID, after, parentId));
    }

    beginTouchReorder(event, node, config) {
        if (event.isPrimary === false || event.button > 0 || config.canTouchStart?.(event.target) === false) return;
        this.touchReorder?.finish(true);
        this.activePointerType = "touch";
        const source = node.closest("[data-shelf-id]") || node;
        this.touchReorder = longPress(event, node, {
            start: () => {
                this.root.classList.add("ct-touch-dragging");
                if (source.dataset.shelfId) this.shelfDnd.startTouch(source, this.narrowView || !this.treeVisible);
                if (config.type && !(this.shelfDnd.items?.length > 1)) {
                    this.beginReorderDrag(config.type, config.id, config.parentId, node);
                }
            },
            move: (x, y) => this.updateTouchReorderTarget(x, y),
            end: (gesture, cancelled, clientX, clientY) => {
                this.touchReorder = null;
                this.activePointerType = "";
                if (gesture.active && !cancelled) {
                    this.updateTouchReorderTarget(clientX, clientY);
                    this.suppressClickUntil = Date.now() + 500;
                }
                const drag = this.reorderDrag;
                const target = this.reorderDropTarget;
                this.shelfDnd.endTouch(cancelled, clientX, clientY);
                if (!cancelled && drag && target) {
                    this.dropReorder({clientX, clientY, preventDefault() {}, stopPropagation() {}}, drag.type, target, drag.parentId);
                } else this.clearReorderDrag();
            },
        });
    }

    activateTouchReorder(gesture) {
        gesture?.activate();
    }

    updateTouchReorderTarget(clientX, clientY) {
        const element = document.elementFromPoint?.(clientX, clientY);
        if (this.shelfDnd.moveTouch(element, clientX, clientY)) {
            this.clearReorderDropTarget();
            return;
        }
        const drag = this.reorderDrag;
        if (!drag) return;
        const selector = {
            pinned: ".ct-tree-row[data-pinned-root]",
            bookmark: ".ct-tree-row[data-bookmark-group-row]",
            "bookmark-card": ".ct-card[data-bookmark-reorder-id]",
            document: ".ct-tree-row[data-document-reorder-id]",
            "document-card": ".ct-card[data-document-reorder-id]",
        }[drag.type];
        const targetRow = element?.closest?.(selector) || null;
        const targetParent = targetRow?.dataset.reorderParent || null;
        if (!targetRow || !this.root.contains(targetRow) || targetRow.closest("[hidden], [inert]") ||
            !this.canReorderDragTarget(drag, drag.type, targetRow, targetParent)) {
            this.clearReorderDropTarget();
            return;
        }
        this.reorderDragOver({clientX, clientY, preventDefault() {}, stopPropagation() {}}, drag.type, targetRow, targetParent);
    }

    reorderTargetID(type, row) {
        if (type === "pinned") return row.dataset.pinnedRoot;
        if (type === "bookmark") return row.dataset.bookmarkGroupRow;
        if (type === "bookmark-card") return row.dataset.bookmarkReorderId;
        return row.dataset.documentReorderId;
    }

    handleBookmarkDrop(event) {
        const destination = event.target.closest("[data-bookmark-drop-group]");
        if (!destination && this.reorderDrag) return;
        const groupId = destination?.dataset.bookmarkDropGroup ??
            (event.currentTarget === this.scroller ? this.bookmarkGroupId : null);
        if (!groupId || !canCollect(event.dataTransfer)) {
            this.setBookmarkDropTarget(null);
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (event.type === "dragover") {
            event.dataTransfer.dropEffect = event.dataTransfer.effectAllowed === "move" ? "move" : "copy";
            this.setBookmarkDropTarget(destination || event.target.closest(".ct-card") || this.scroller);
            return;
        }
        this.setBookmarkDropTarget(null);
        const ids = shelfTransferItems(event.dataTransfer).map(item => item.id);
        if (ids.length) this.addToBookmarkGroup(groupId, ids);
        else this.actions.notice?.("没有可添加的思源文档或块");
    }

    async handleBookmarkAction(action, doc) {
        const id = doc.id;
        const group = this.store.bookmarkGroup(id);
        if (action === "bookmark-add") {
            const name = await this.openCreateDialog("新建书签组并添加文档");
            if (name === null) return;
            this.store.setBookmark(this.store.createBookmarkGroup(name).id, id, true);
            if (!this.store.treeSections.bookmarks) this.store.toggleTreeSection("bookmarks");
        } else if (action === "bookmark-remove") {
            this.store.setBookmark(doc.bookmarkReference, id, false);
        } else if (group) {
            if (action === "bookmark-create") return this.createBookmarkGroup(id);
            if (action === "bookmark-rename") {
                const name = await this.openCreateDialog("重命名书签组", group.name);
                if (name) this.store.updateBookmarkGroup(id, {name});
            }
            if (action === "bookmark-move") {
                const descendants = this.store.bookmarkDescendants(id);
                const choices = [["", "书签根目录"], ...this.store.bookmarkGroups
                    .filter(entry => !descendants.has(entry.id))
                    .map(entry => [entry.id, this.store.bookmarkPathTitle(entry.id)])];
                const target = await this.openCreateDialog("移动书签组", group.parentId ?? "", choices);
                if (target !== null) this.store.moveBookmarkGroup(id, target || null);
            }
            if (action === "bookmark-add-document") return this.searchBookmarkDocument(id);
            if (action === "bookmark-add-clipboard") return this.addClipboardBookmark(id);
            if (action === "bookmark-add-current") {
                const current = this.actions.currentDocumentId?.();
                if (current) this.addToBookmarkGroup(id, [current]);
                else this.actions.notice?.("当前没有打开的文档");
            }
            if (action === "bookmark-delete") this.actions.confirmBookmarkGroupRemoval?.(() => {
                const current = this.store.bookmarkGroup(this.bookmarkGroupId);
                if (current && this.store.bookmarkDescendants(id).has(current.id)) {
                    this.clearBookmarkGroup();
                    if (group.parentId) void this.selectBookmarkGroup(group.parentId);
                    else this.leaveBookmarkGroup();
                }
                this.store.removeBookmarkGroup(id);
            });
        }
    }

    async openBookmarkGroupDocuments(groupId) {
        const groupIds = this.store.bookmarkDescendants(groupId);
        const bookmarkIds = [...groupIds]
            .flatMap(id => this.store.bookmarkGroup(id)?.docs || [])
            .filter(Boolean);
        if (!bookmarkIds.length) {
            this.actions.notice?.("书签组内没有可打开的页面");
            return;
        }
        const group = {id: groupId, docs: [...new Set(bookmarkIds)]};
        const items = await this.store.loadBookmarkItems(group, this.store.controller.signal);
        const documentIds = [...new Set(items
            .filter(item => !item.unavailable)
            .map(item => item.rootID || (!item.bookmarkBlock ? item.id : ""))
            .filter(Boolean))];
        if (!documentIds.length) {
            this.actions.notice?.("书签组内没有可打开的页面");
            return;
        }
        documentIds.forEach(id => this.actions.open(id, this.dock));
    }

    cancelBookmarkNavigation() {
        this.bookmarkNavigation?.abort();
        this.bookmarkNavigation = null;
    }

    clearBookmarkGroup() {
        this.cancelBookmarkNavigation();
        this.bookmarkController?.abort();
        const wasShowingBookmarks = Boolean(this.bookmarkGroupId);
        this.bookmarkGroupId = null;
        this.bookmarkDocs = [];
        if (wasShowingBookmarks) {
            this.applyAppearance();
            this.syncDensityControls();
            this.applyCardLayout();
            this.bookmarkTree.querySelector('[aria-current="page"]')?.removeAttribute("aria-current");
        }
    }

    leaveBookmarkGroup() {
        const rememberExit = this.bookmarkGroupId && this.bookmarkGroupId === this.store.activeBookmarkGroupId;
        this.clearBookmarkGroup();
        if (rememberExit) this.store.setActiveBookmarkGroup(null);
        this.query = this.search.value = "";
        this.limit = CARD_PAGE_SIZE;
        this.render();
    }

    restoreBookmarkGroup() {
        const id = this.store.activeBookmarkGroupId;
        if (!this.destroyed && !this.bookmarkGroupId && !this.bookmarkNavigation && !this.store.pendingSelection && id) {
            return this.run(() => this.selectBookmarkGroup(id, {restore: true}));
        }
    }

    async selectBookmarkGroup(id, {restore = false} = {}) {
        let group = this.store.bookmarkGroup(id);
        if (this.destroyed || !group) return;
        this.cancelBookmarkNavigation();
        this.store.cancelPendingSelection();
        if (!restore) this.store.setActiveBookmarkGroup(id);
        let docs = [];
        if (group.docs.length) {
            const controller = new AbortController();
            this.bookmarkNavigation = controller;
            this.renderStatus();
            try {
                // The group can change during a sync while its items are loading.
                for (;;) {
                    docs = await this.store.loadBookmarkItems(group, controller.signal);
                    if (controller.signal.aborted) return;
                    const latest = this.store.bookmarkGroup(id);
                    if (!latest) return;
                    if (latest.docs === group.docs) break;
                    group = latest;
                }
                await this.store.preparePreviews(docs, controller.signal);
                if (controller.signal.aborted) return;
            } catch (error) {
                if (controller.signal.aborted) return;
                throw error;
            } finally {
                if (this.bookmarkNavigation === controller) {
                    this.bookmarkNavigation = null;
                    this.renderStatus();
                }
            }
        }
        this.bookmarkController?.abort();
        this.bookmarkGroupId = id;
        this.returnPositions.clear();
        this.bookmarkDocs = docs;
        this.renderTree();
        this.applyAppearance();
        this.syncDensityControls();
        this.applyCardLayout();
        this.query = this.search.value = "";
        this.limit = CARD_PAGE_SIZE;
        const fromTree = !restore && this.narrowView && this.treeVisible;
        this.renderContext();
        this.renderCards();
        if (fromTree) this.setTreeVisible(false);
        this.scroller.scrollTop = 0;
        if (fromTree) {
            this.animateNavigation(this.main, 1, 64);
            this.mobileTitle.focus({preventScroll: true});
        }
    }

    async reloadBookmarkGroup() {
        const group = this.store.bookmarkGroup(this.bookmarkGroupId);
        if (!group) return this.leaveBookmarkGroup();
        this.bookmarkController?.abort();
        const controller = new AbortController();
        this.bookmarkController = controller;
        try {
            const docs = await this.store.loadBookmarkItems(group, controller.signal);
            if (controller.signal.aborted) return;
            await this.store.preparePreviews(docs, controller.signal);
            if (controller.signal.aborted) return;
            this.bookmarkDocs = docs;
            this.renderContext();
            this.renderCards();
        } catch (error) {
            if (!controller.signal.aborted) throw error;
        }
    }

    renderBookmarkTree() {
        this.cancelBranchAnimations(this.bookmarkTree);
        const focused = this.bookmarkTree.contains(document.activeElement) && document.activeElement.dataset.bookmarkGroup;
        let nextFocus;
        const groups = this.store.bookmarkGroups;
        const byParent = new Map();
        for (const group of groups) {
            const siblings = byParent.get(group.parentId) || [];
            siblings.push(group);
            byParent.set(group.parentId, siblings);
        }
        const node = (group, depth) => {
            const li = element("li", "ct-tree-item");
            const row = element("div", "ct-tree-row");
            row.dataset.bookmarkDropGroup = group.id;
            row.dataset.bookmarkGroupRow = group.id;
            const canReorderStart = target => !target?.closest?.(".ct-tree-arrow, .ct-tree-menu");
            this.bindReorderSource(row, {
                type: "bookmark",
                id: group.id,
                parentId: group.parentId,
                canMouseStart: canReorderStart,
                canTouchStart: canReorderStart,
            });
            row.style.setProperty("--ct-depth", depth);
            const children = byParent.get(group.id) || [];
            const arrow = children.length
                ? button("展开子组", "ct-tree-arrow", "iconRight")
                : element("span", "ct-tree-marker ct-tree-leaf");
            if (children.length) {
                arrow.addEventListener("click", () => this.store.toggleBookmarkGroup(group.id));
            } else {
                arrow.setAttribute("aria-hidden", "true");
            }
            const label = button(group.name, "ct-bookmark-label");
            label.dataset.bookmarkGroup = group.id;
            if (this.bookmarkGroupId === group.id) label.setAttribute("aria-current", "page");
            if (focused === group.id) nextFocus = label;
            label.replaceChildren(documentIcon(group, "iconFolder"), element("span", "ct-tree-text", group.name));
            const count = group.docs.length + children.length;
            if (count) {
                label.append(element("span", "ct-tree-count", count));
                label.setAttribute("aria-description", count + " 项");
            }
            label.addEventListener("click", () => this.run(() => this.selectBookmarkGroup(group.id)));
            const menu = button("书签组菜单", "ct-button ct-tree-menu", "iconMore");
            menu.setAttribute("aria-haspopup", "menu");
            const target = {id: group.id, bookmarkGroup: true};
            menu.addEventListener("click", event => this.showContextMenu(target, event, menu));
            row.addEventListener("contextmenu", event => this.showContextMenu(target, event));
            row.append(arrow, label, menu);
            li.append(row);
            if (children.length) {
                this.branchBuilders.set(row, list => list.append(...children.map(child => node(child, depth + 1))));
                this.syncTreeBranch(row);
            }
            return li;
        };
        this.setBookmarkDropTarget(null);
        this.bookmarkTree.replaceChildren(...(byParent.get(null) || []).map(group => node(group, 0)));
        nextFocus?.focus({preventScroll: true});
    }

    renderTree({treeFocus = false} = {}) {
        const focusOnly = treeFocus && !this.pendingTreeCollapse;
        this.pendingTreeCollapse = false;
        this.cancelBranchAnimations(focusOnly ? this.tree : undefined);
        this.syncNotebookToggle();
        const focusedRoot = this.store.treeFocusRoot;
        const focusKey = focusedRoot ? documentKey(focusedRoot.notebookId, focusedRoot.path) : null;
        const previousFocusKey = this.renderedTreeFocusKey;
        const sidebarScroll = this.treePane.querySelector(".ct-sidebar-scroll");
        const enteringFocus = !previousFocusKey && focusKey;
        const exitingFocus = previousFocusKey && !focusKey;
        const changingFocusRoot = previousFocusKey && focusKey && previousFocusKey !== focusKey;
        if (enteringFocus) this.treeFocusScrollTop = sidebarScroll.scrollTop;
        this.renderedTreeFocusKey = focusKey;
        this.treeFocusBar.hidden = !focusedRoot;
        this.treeFocusLabel.textContent = focusedRoot ? `聚焦：${focusedRoot.title || "未命名文档"}` : "";
        const active = document.activeElement?.dataset?.treeKey;
        if (focusOnly) {
            this.syncPinnedTreeState();
        } else {
            this.pinnedDocIds = new Set(this.store.pinnedDocs.map(doc => doc.id));
            for (const {doc, pin, bookmarkPin} of this.cardNodes.values()) {
                const pinned = this.pinnedDocIds.has(doc.id);
                pin.hidden = !pinned || Boolean(doc.bookmarkReference);
                bookmarkPin.hidden = !pinned || !doc.bookmarkReference;
            }
            this.renderPinnedDocs();
            this.renderBookmarkTree();
        }
        // Build off-screen so the live tree never goes through an empty state.
        const items = document.createDocumentFragment();
        if (focusedRoot) {
            const root = this.store.documents.get(focusKey) || focusedRoot;
            items.append(this.treeNode(root, 1));
        } else {
            const roots = window.siyuan?.config?.fileTree?.showLockedNotebooks === true
                ? this.store.notebookRoots : this.store.notebooks;
            for (const notebook of roots) {
                const rootKey = documentKey(notebook.id, "/");
                const rootBranch = this.store.branches.get(rootKey);
                items.append(this.treeNode({
                    notebookId: notebook.id, path: "/", id: "", title: notebook.name, icon: notebook.icon,
                    locked: notebook.locked, unavailable: notebook.locked && window.siyuan.config.readonly,
                    subFileCount: notebook.locked ? 0 : rootBranch ? rootBranch.length : 0,
                }, 1));
            }
            this.renderClosedNotebooks(items);
        }
        this.tree.replaceChildren(items);
        if (active) {
            const row = [...this.treePane.querySelectorAll("[data-tree-key]")].find(node => node.dataset.treeKey === active);
            row?.focus({preventScroll: true});
        }
        if (!focusOnly) this.syncTreeSections();
        else this.syncNotebookSection();
        if (enteringFocus || changingFocusRoot) {
            // Keep the sidebar in place whenever the focus bar and root already fit.
            const top = this.treeFocusBar.offsetTop - sidebarScroll.offsetTop;
            const row = this.tree.querySelector('[role="treeitem"]');
            const bottom = this.tree.offsetTop - sidebarScroll.offsetTop + row.offsetHeight;
            sidebarScroll.scrollTop = Math.min(top, Math.max(sidebarScroll.scrollTop, bottom - sidebarScroll.clientHeight));
        } else if (exitingFocus && this.treeFocusScrollTop !== null) {
            sidebarScroll.scrollTop = this.treeFocusScrollTop;
            this.treeFocusScrollTop = null;
        }
    }

    renderClosedNotebooks(container) {
        const notebooks = this.store.closedNotebooks;
        if (!notebooks.length) return;
        const item = element("li", "ct-tree-item ct-closed-notebooks");
        item.setAttribute("role", "none");

        const row = element("div", "ct-tree-row ct-closed-notebooks-toggle");
        row.setAttribute("role", "treeitem");
        row.setAttribute("aria-level", "1");
        row.dataset.treeKey = "closed-notebooks";
        row.style.setProperty("--ct-depth", "0");
        const expanded = this.store.closedNotebooksExpanded;
        row.setAttribute("aria-expanded", String(expanded));
        row.tabIndex = 0;
        const toggle = button(expanded ? "折叠已关闭笔记本" : "展开已关闭笔记本", "ct-tree-arrow", "iconRight");
        toggle.tabIndex = -1;
        toggle.classList.toggle("ct-tree-arrow--expanded", expanded);
        const label = () => {
            const text = expanded ? "折叠已关闭笔记本" : "展开已关闭笔记本";
            toggle.title = text;
            toggle.setAttribute("aria-label", text);
        };
        label();
        row.append(toggle, icon("iconFilesRoot"), element("span", "ct-tree-text", "已关闭笔记本"),
            element("span", "ct-tree-count", notebooks.length));

        const list = element("ul", "ct-tree-group ct-closed-notebook-list");
        list.setAttribute("role", "group");
        list.hidden = !expanded;
        list.toggleAttribute("inert", !expanded);
        list.style.setProperty("--ct-level", "1");
        const readonly = window.siyuan?.config?.readonly === true;
        for (const notebook of notebooks) {
            const child = element("li", "ct-tree-item");
            child.setAttribute("role", "none");
            const childRow = element("div", "ct-tree-row ct-closed-notebook-row");
            childRow.setAttribute("role", "treeitem");
            childRow.setAttribute("aria-level", "2");
            childRow.dataset.treeKey = `closed-notebook:${notebook.id}`;
            childRow.style.setProperty("--ct-depth", "1");
            childRow.tabIndex = readonly ? -1 : 0;
            childRow.title = readonly ? `${notebook.name}（只读模式下无法打开）` : `重新打开笔记本：${notebook.name}`;
            if (readonly) childRow.setAttribute("aria-disabled", "true");
            const marker = element("span", "ct-tree-marker ct-tree-leaf");
            marker.setAttribute("aria-hidden", "true");
            childRow.append(marker, documentIcon({path: "/", icon: notebook.icon}),
                element("span", "ct-tree-text", notebook.name || "未命名笔记本"));
            const open = button("打开", "ct-button ct-closed-notebook-open");
            open.disabled = readonly;
            open.title = readonly ? "只读模式下无法打开笔记本" : `打开笔记本：${notebook.name}`;
            open.addEventListener("click", event => {
                event.stopPropagation();
                if (!readonly) this.run(() => this.store.openNotebook(notebook));
            });
            childRow.append(open);
            if (!readonly) {
                childRow.addEventListener("keydown", event => {
                    if (event.target !== childRow) return;
                    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                        event.preventDefault();
                        const rows = [...this.tree.querySelectorAll("[role='treeitem']:not([aria-disabled='true'])")]
                            .filter(node => !node.closest("[hidden], [inert]"));
                        const index = rows.indexOf(childRow);
                        const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1
                            : index + (event.key === "ArrowDown" ? 1 : -1);
                        rows[Math.max(0, Math.min(rows.length - 1, next))]?.focus();
                    }
                });
            }
            child.append(childRow);
            list.append(child);
        }

        const setExpanded = open => {
            if (this.store.closedNotebooksExpanded !== open) this.store.toggleClosedNotebooks();
        };
        const toggleGroup = () => this.store.toggleClosedNotebooks();
        toggle.addEventListener("click", event => { event.stopPropagation(); toggleGroup(); });
        row.addEventListener("click", event => {
            if (event.target.closest(".ct-tree-arrow")) return;
            toggleGroup();
        });
        row.addEventListener("keydown", event => {
            if (event.target !== row) return;
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                toggleGroup();
            } else if (event.key === "ArrowRight" && !this.store.closedNotebooksExpanded) {
                event.preventDefault();
                setExpanded(true);
            } else if (event.key === "ArrowLeft" && this.store.closedNotebooksExpanded) {
                event.preventDefault();
                setExpanded(false);
            } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                const rows = [...this.tree.querySelectorAll("[role='treeitem']:not([aria-disabled='true'])")]
                    .filter(node => !node.closest("[hidden], [inert]"));
                const index = rows.indexOf(row);
                const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1
                    : index + (event.key === "ArrowDown" ? 1 : -1);
                rows[Math.max(0, Math.min(rows.length - 1, next))]?.focus();
            }
        });
        item.append(row, list);
        container.append(item);
    }

    syncPinnedTreeState() {
        // Pinned copies share expansion and selection with the notebook tree.
        const selection = !this.bookmarkGroupId && this.store.selection;
        const selected = selection && documentKey(selection.notebookId, selection.path);
        for (const row of this.pinnedTree.querySelectorAll("[data-branch-key]")) {
            if (!this.pinnedTree.contains(row)) continue;
            const key = row.dataset.branchKey;
            const current = String(key === selected);
            if (row.getAttribute("aria-selected") !== current) row.setAttribute("aria-selected", current);
            const expanded = row.getAttribute("aria-expanded");
            if (expanded === null || expanded === String(this.store.expanded.has(key))) continue;
            const list = row.nextElementSibling;
            if (list) {
                this.cancelBranchAnimations(list);
                list.remove();
            }
            this.syncTreeBranch(row);
        }
    }

    renderPinnedDocs() {
        const tiles = this.store.pinnedLayout === "tiles";
        const toggle = this.pinnedLayoutButton;
        toggle.title = tiles ? "切换为置顶文档树" : "切换为双列置顶卡片";
        toggle.setAttribute("aria-label", toggle.title);
        toggle.innerHTML = menuIcon(tiles ? "list-regular" : "squares-four-regular");
        this.pinned.dataset.empty = String(this.store.pinnedDocs.length === 0);
        this.pinnedTree.classList.toggle("ct-pinned-tiles", tiles);
        this.tileTitleObserver.disconnect();
        this.pinnedTree.replaceChildren(...this.store.pinnedDocs.map(doc => this.treeNode(doc, 1, doc.id)));
        if (tiles) {
            for (const title of this.pinnedTree.querySelectorAll(".ct-tree-text")) this.tileTitleObserver.observe(title);
        }
    }

    setupArkeSidebar() {
        const mast = element("div", "ct-arke-mast");
        this.arkeMast = mast;
        mast.append(icon(PLUGIN_ICON), element("span", "ct-arke-mast-title", "卡片文档树"));
        const toggle = button("", "ct-button ct-arke-mast-toggle");
        toggle.title = "收起文档树";
        toggle.setAttribute("aria-label", toggle.title);
        toggle.innerHTML = menuIcon("sidebar-simple-regular");
        toggle.addEventListener("click", () => this.root.querySelector(".ct-tree-toggle").click());
        mast.append(toggle);
        this.treePane.prepend(mast);

        this.tileTitleObserver = new ResizeObserver(entries => {
            for (const {target} of entries) {
                target.classList.toggle("ct-tree-text--fade", target.scrollWidth > target.clientWidth);
            }
        });
        this.pinnedLayoutButton = this.pinned.querySelector(".ct-pinned-layout");
        this.pinnedLayoutButton.addEventListener("click", () => this.store.togglePinnedLayout());
        this.recentSortButton = this.recent.querySelector(".ct-arke-recent-sort");
        this.recentSortButton.addEventListener("click", () => this.run(() => this.store.setRecentSort(
            this.store.recentSort === "updated" ? "viewedAt" : "updated")));
    }

    setupArkeToolbar() {
        this.arkeParentShortcut = button("", "ct-button ct-arke-parent-shortcut");
        this.arkeParentShortcut.title = "返回上一级";
        this.arkeParentShortcut.setAttribute("aria-label", this.arkeParentShortcut.title);
        this.arkeParentShortcut.insertAdjacentHTML("afterbegin", menuIcon("caret-left"));
        this.arkeParentShortcut.addEventListener("click", () => this.run(() => this.goBack()));
        this.root.querySelector(".ct-toolbar-title").before(this.arkeParentShortcut);

        this.arkeAddHere = button("", "ct-button ct-arke-add-here");
        this.arkeAddHere.append(icon("iconAdd"), element("span", "", "新建"));
        this.arkeAddHere.addEventListener("click", () => {
            if (this.bookmarkGroupId) this.run(() => this.searchBookmarkDocument(this.bookmarkGroupId));
            else this.run(() => this.createChild(this.store.selection));
        });
        this.locateCurrent.before(this.arkeAddHere);
        this.syncArkeTools();
    }

    syncArkeTools() {
        if (!this.arkeAddHere) return;
        const group = this.store.bookmarkGroup(this.bookmarkGroupId);
        const hasParent = Boolean(this.store.selection?.id || group);
        this.arkeParentShortcut.hidden = !hasParent;
        this.arkeParentShortcut.classList.toggle("in-bookmarks", Boolean(group));
        this.arkeAddHere.disabled = !this.store.selection && !group;
        this.arkeAddHere.title = group ? "添加文档到书签组" : `在「${this.store.selection?.title || "当前层级"}」下新建文档`;
        this.arkeAddHere.setAttribute("aria-label", this.arkeAddHere.title);
        this.arkeAddHere.lastElementChild.textContent = group ? "添加" : "新建";
        this.recentSortButton.title = this.store.recentSort === "updated" ? "切换至最近浏览" : "切换至最近修改";
        this.recentSortButton.setAttribute("aria-label", this.recentSortButton.title);
    }

    enableArkeResize() {
        const handle = element("div", "ct-arke-divider");
        handle.tabIndex = 0;
        handle.setAttribute("role", "separator");
        handle.setAttribute("aria-orientation", "vertical");
        handle.title = "拖动调整侧栏宽度。可用左右方向键调整，Home 恢复默认";
        this.treePane.append(handle);
        let manual;
        let drag;
        const update = () => {
            const width = this.root.clientWidth;
            const max = Math.min(420, Math.floor(width * .4));
            const min = Math.min(width <= 680 ? 180 : 208, max);
            const standard = width <= 680 ? 180 : 230;
            const gap = width <= 680 ? 8 : 10;
            const cols = Math.floor((width - standard - gap) / (235 + gap));
            const preset = Math.min(width <= 680 ? 214 : 266, Math.max(standard, width - cols * (235 + gap) - gap));
            const value = Math.min(max, Math.max(min, manual ?? preset));
            this.root.style.setProperty("--ct-arke-side-width", value + "px");
            handle.setAttribute("aria-valuemin", String(min));
            handle.setAttribute("aria-valuemax", String(max));
            handle.setAttribute("aria-valuenow", String(value));
        };
        handle.addEventListener("pointerdown", event => {
            if (event.button !== 0) return;
            event.preventDefault();
            handle.setPointerCapture(event.pointerId);
            drag = event.clientX - this.treePane.offsetWidth;
            this.root.classList.add("ct-arke-resizing");
        });
        handle.addEventListener("pointermove", event => {
            if (drag == null) return;
            manual = event.clientX - drag;
            update();
        });
        handle.addEventListener("lostpointercapture", () => {
            drag = undefined;
            this.root.classList.remove("ct-arke-resizing");
        });
        handle.addEventListener("keydown", event => {
            if (!["ArrowLeft", "ArrowRight", "Home"].includes(event.key)) return;
            event.preventDefault();
            manual = event.key === "Home" ? undefined : this.treePane.offsetWidth + (event.key === "ArrowLeft" ? -12 : 12);
            update();
        });
        this.arkeResizeObserver = new ResizeObserver(() => update());
        this.arkeResizeObserver.observe(this.root);
        update();
    }

    syncNotebookToggle() {
        const open = this.store.expandedNotebooks.length > 0;
        const toggle = this.notebookToggle;
        toggle.disabled = !this.store.notebooks.length;
        if (toggle.getAttribute("aria-expanded") === String(open)) return;
        toggle.setAttribute("aria-expanded", String(open));
        toggle.title = open ? "折叠笔记本内的文档树" : "展开笔记本内的文档树";
        toggle.setAttribute("aria-label", toggle.title);
        toggle.innerHTML = menuIcon(open ? "arrows-in-simple-regular" : "arrows-out-simple-regular");
    }

    focusTreeDocument(doc, {focus = true} = {}) {
        // A manual locate may reveal a hidden section for this view without changing sidebar preferences.
        if (focus) {
            this.pendingTreeDocument = null;
            if (!this.treeVisible) this.setTreeVisible(true);
            if (!this.notebooksVisible) {
                this.showLocatedNotebook = true;
                this.syncNotebookSection();
            }
        }
        const key = documentKey(doc.notebookId, doc.path);
        const row = [...this.tree.querySelectorAll("[data-tree-key]")].find(item => item.dataset.treeKey === key);
        if (!row || row.closest("[hidden]") || row.closest("[inert]") || !this.treeVisible) {
            this.pendingTreeDocument = {doc, focus};
            return;
        }
        this.pendingTreeDocument = null;
        const reveal = () => {
            if (focus) row.focus({preventScroll: true});
            row.scrollIntoView?.({block: "center"});
            row.classList.add("ct-tree-row--target");
            window.setTimeout(() => row.classList.remove("ct-tree-row--target"), 1800);
        };
        const opening = this.sectionAnimations.get(this.tree);
        if (opening) opening.addEventListener("finish", reveal, {once: true});
        else reveal();
    }

    revealPendingTreeDocument() {
        const pending = this.pendingTreeDocument;
        if (!pending || !this.treeVisible) return;
        const key = documentKey(pending.doc.notebookId, pending.doc.path);
        const row = [...this.tree.querySelectorAll("[data-tree-key]")].find(item => item.dataset.treeKey === key);
        if (!row || row.closest("[hidden]") || row.closest("[inert]")) return;
        this.focusTreeDocument(pending.doc, {focus: pending.focus});
    }

    revealTreeRow() {
        if (!this.store.autoExpandTree) return;
        // At the notebook root, leave the recent list and the user's scroll position in view.
        if (!this.bookmarkGroupId && !this.store.selection?.id) return;
        const row = this.bookmarkGroupId ? this.bookmarkTree.querySelector('[aria-current="page"]')
            : this.tree.querySelector('[aria-selected="true"]');
        if (!row?.offsetHeight || row.closest("[inert]")) return;
        const scroller = this.treePane.querySelector(".ct-sidebar-scroll");
        const bounds = scroller.getBoundingClientRect();
        const rect = row.getBoundingClientRect();
        if (rect.top < bounds.top || rect.bottom > bounds.bottom - 28) {
            scroller.scrollTop += rect.top - bounds.top - scroller.clientHeight * .28;
        }
    }

    get notebooksVisible() {
        return this.store.treeSectionVisibility.notebooks || Boolean(this.store.treeFocusRoot) || this.showLocatedNotebook;
    }

    syncTreeSections() {
        if (this.pendingTreeCollapse) this.renderTree();
        const scroll = this.treePane.querySelector(".ct-tree-scroll");
        const order = this.calendarPrototype ? ["calendar", ...this.store.treeSectionOrder] : this.store.treeSectionOrder;
        for (const name of order) scroll.append(this.treeSections[name]);
        for (const [name, section] of Object.entries(this.treeSections)) {
            const available = name === "calendar"
                ? section.dataset.available === "true"
                : !["pinned", "recent"].includes(name) || section.dataset.empty === "false";
            const visible = name === "calendar" ? available && this.calendarVisible :
                name === "notebooks" ? this.notebooksVisible : this.store.treeSectionVisibility[name] && available;
            section.hidden = !visible;
            if (name === "calendar") continue;
            const toggle = section.querySelector(".ct-tree-section-toggle");
            const open = this.store.treeSections[name];
            if (toggle.getAttribute("aria-expanded") === String(open)) continue;
            const content = section.querySelector(":scope > .ct-tree-section-content");
            toggle.setAttribute("aria-expanded", String(open));
            this.animateTreeList(content, open, this.sectionAnimations, () => {
                if (this.pendingTreeCollapse && !this.sectionAnimations.size) this.renderTree();
            });
        }
        this.notebookToggle.hidden = this.treeSections.notebooks.hidden || !this.store.treeSections.notebooks;
        this.syncArkeTools();
        this.revealPendingTreeDocument();
    }

    refreshCalendar({force = false} = {}) {
        this.calendarVisible = this.store.calendar.visible;
        this.syncCalendarToggle();
        this.calendarPrototype?.refresh({force});
        this.syncTreeSections();
        this.renderCalendarResults();
    }

    syncCalendarStateFromStore() {
        this.calendarVisible = this.store.calendar.visible;
        this.syncCalendarToggle();
        this.syncTreeSections();
        const prototype = this.calendarPrototype;
        if (prototype) {
            const mode = this.store.calendar.lastMode;
            const week = this.store.calendar.week;
            let changed = false;
            if (prototype.mode !== mode) {
                prototype.mode = mode;
                if (mode === "diary") prototype.activitySelection = null;
                changed = true;
            }
            if (prototype.week !== week) {
                prototype.week = week;
                changed = true;
            }
            if (changed) prototype.render();
            if (mode === "diary") this.store.clearCalendarActivity(true);
            if (this.calendarVisible) prototype.refresh({force: true});
        }
        this.renderCalendarResults();
        this.renderStatus();
    }

    renderCalendarResults() {
        if (!this.calendarResults || !this.calendarResultsGrid) return;
        const activity = this.store.calendarActivity;
        const mode = this.calendarPrototype?.mode || this.store.calendar.lastMode;
        const visible = Boolean(activity && mode === "activity" && this.calendarVisible &&
            this.dock && this.compactLayout && this.treeVisible);
        if (!visible) {
            this.calendarResults.hidden = true;
            this.calendarResultsGrid.replaceChildren();
            this.calendarCardNodes.clear();
            return;
        }
        const docs = Array.isArray(activity.docs) ? activity.docs : [];
        this.calendarResults.hidden = false;
        this.calendarResultsTitle.textContent = activity.date || "当天文档";
        this.calendarResultsCount.textContent = `${docs.length} 篇`;
        this.calendarResultsGrid.replaceChildren();
        this.calendarCardNodes.clear();
        if (!docs.length) {
            this.calendarResultsGrid.append(element("p", "ct-calendar-results-empty", "这一天没有创建或修改过的文档。"));
            return;
        }
        const fragment = document.createDocumentFragment();
        for (const doc of docs) {
            const card = this.card(doc, "calendar", {nodes: this.calendarCardNodes, reorder: false, compact: true});
            card.setAttribute("role", "listitem");
            fragment.append(card);
            this.store.hydrate(doc);
        }
        this.calendarResultsGrid.append(fragment);
    }

    syncNotebookSection() {
        const section = this.treeSections.notebooks;
        const visible = this.notebooksVisible;
        const open = this.store.treeSections.notebooks;
        section.hidden = !visible;
        const toggle = section.querySelector(".ct-tree-section-toggle");
        toggle.setAttribute("aria-expanded", String(open));
        const content = section.querySelector(":scope > .ct-tree-section-content");
        content.hidden = !open;
        content.toggleAttribute("inert", !open);
        this.notebookToggle.hidden = !visible || !open;
        this.syncArkeTools();
        this.revealPendingTreeDocument();
    }

    animateTreeList(list, open, animations, finish) {
        list.toggleAttribute("inert", !open);
        // Reverse from the visible frame, not the previous target height.
        const active = animations.get(list);
        const smooth = this.treeVisible && list.animate && list.childElementCount &&
            !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
        const from = smooth ? list.offsetHeight : 0;
        const opacity = active ? window.getComputedStyle(list).opacity : Number(!open);
        active?.cancel();
        animations.delete(list);
        if (open) list.hidden = false;
        const to = smooth && open ? list.offsetHeight : 0;
        if (from === to) {
            list.hidden = !open;
            return finish();
        }
        const animation = list.animate([
            {height: from + "px", opacity},
            {height: to + "px", opacity: Number(open)},
        ], {duration: 180, easing: "cubic-bezier(.3, .05, .3, 1)", fill: "both"});
        animations.set(list, animation);
        animation.onfinish = () => {
            if (animations.get(list) !== animation) return;
            animations.delete(list);
            list.hidden = !open;
            animation.cancel();
            finish();
        };
    }

    cancelBranchAnimations(root) {
        for (const [list, animation] of this.branchAnimations) {
            if (root && !root.contains(list)) continue;
            this.branchAnimations.delete(list);
            animation.cancel();
        }
    }

    *branchRows(key, bookmark = false) {
        // A branch may also be visible under one or more pinned ancestors.
        const root = bookmark ? this.bookmarkTree : this.treePane;
        const selector = bookmark ? "[data-bookmark-drop-group]" : "[data-branch-key][aria-expanded]";
        for (const row of root.querySelectorAll(selector)) {
            const id = bookmark ? row.dataset.bookmarkDropGroup : row.dataset.branchKey;
            if (id === key && this.branchBuilders.has(row)) yield row;
        }
    }

    reorderTreeBranch(key) {
        const scroller = this.treePane.querySelector(".ct-sidebar-scroll");
        const top = scroller.scrollTop;
        const focused = document.activeElement;
        const docs = this.store.branches.get(key);
        for (const row of this.branchRows(key)) {
            const list = row.nextElementSibling;
            if (!list) continue;
            // Move the existing rows together with their expanded descendants and handlers.
            const items = new Map([...list.children].map(item => [item.firstElementChild?.dataset.branchKey, item]));
            const ordered = docs.map(doc => items.get(documentKey(doc.notebookId, doc.path)));
            if (ordered.every(Boolean)) list.replaceChildren(...ordered);
            else {
                list.replaceChildren();
                this.branchBuilders.get(row)(list);
            }
        }
        if (focused?.isConnected && document.activeElement !== focused) focused.focus({preventScroll: true});
        scroller.scrollTop = top;
    }

    syncTreeBranch(row, animate = false) {
        const bookmark = row.dataset.bookmarkDropGroup;
        const open = bookmark ? this.store.expandedBookmarkGroups.has(bookmark) : this.store.expanded.has(row.dataset.branchKey);
        const arrow = row.firstElementChild;
        const label = (open ? "折叠" : "展开") + (bookmark ? "子组" : "");
        arrow.title = label;
        arrow.setAttribute("aria-label", label);
        arrow.classList.toggle("ct-tree-arrow--expanded", open);
        (bookmark ? arrow : row).setAttribute("aria-expanded", String(open));

        let list = row.nextElementSibling;
        if (open && !bookmark && !this.store.branches.has(row.dataset.branchKey)) {
            row.setAttribute("aria-busy", "true");
            if (animate) return;
        } else row.removeAttribute("aria-busy");
        if (open && !list) {
            list = element("ul", "ct-tree-group");
            if (!bookmark) list.setAttribute("role", "group");
            list.style.setProperty("--ct-level", String(Number(row.style.getPropertyValue("--ct-depth")) + 1));
            this.branchBuilders.get(row)(list);
            list.hidden = animate;
            row.after(list);
        } else if (open && list.firstElementChild?.classList.contains("ct-tree-loading")) {
            list.replaceChildren();
            this.branchBuilders.get(row)(list);
            list.hidden = true;
        } else if (!list || (open && !list.hasAttribute("inert"))) return;
        if (!animate) return;
        this.animateTreeList(list, open, this.branchAnimations, () => {
            if (!open) {
                this.cancelBranchAnimations(list);
                list.remove();
            }
        });
    }

    async showRecentContextMenu(doc, event, row) {
        event.preventDefault();
        event.stopPropagation();
        this.hideContextMenu();
        const request = this.store.resolveRecentDocument(doc);
        this.recentMenuRequest = request;
        try {
            const target = await request;
            if (this.recentMenuRequest !== request || !this.recentList.contains(row) || row.closest("[hidden], [inert]")) return;
            this.showContextMenu(target, event, row);
        } catch (error) {
            if (this.recentMenuRequest === request) this.actions.menuError?.(error);
        } finally {
            if (this.recentMenuRequest === request) this.recentMenuRequest = null;
        }
    }

    markDocumentColor(node, id) {
        node.dataset.colorDocumentId = id;
        const color = this.store.documentColor(id);
        if (color) node.dataset.cardColor = color;
    }

    appendDocumentLabel(parent, doc, label, fallback = doc.path === "/" ? "iconFilesRoot" : "iconFile") {
        // The label stays in place even when a card has no icon or an image fails to load.
        const id = doc.id || doc.rootID;
        const live = id && !doc.locked && !doc.unavailable && !doc.bookmarkGroup && !doc.bookmarkBlock;
        if (live) {
            label.dataset.iconDocumentId = id;
            label.dataset.iconFallback = fallback;
        }
        const value = live ? this.store.documentIcons.get(id) ?? doc.icon : doc.icon;
        const graphic = doc.locked ? icon("iconLock") : doc.bookmarkBlock ? icon("iconQuote") : documentIcon({icon: value}, fallback);
        if (graphic) parent.append(graphic);
        parent.append(label);
    }

    renderRecentDocs() {
        const docs = this.store.recentDocs.slice(0, this.store.recentDocCount);
        this.recent.dataset.empty = String(docs.length === 0);
        const title = RECENT_DOC_LABELS[this.store.recentSort];
        this.recentTitle.textContent = title;
        this.recentSortSelect.value = this.store.recentSort;
        this.recentList.setAttribute("aria-label", title);
        const activeId = this.recentList.contains(document.activeElement) && document.activeElement.dataset.recentId;
        let nextFocus;
        this.recentList.replaceChildren(...docs.map(doc => {
            const title = doc.title || "未命名文档";
            const row = element("div", "ct-tree-row ct-recent-row");
            row.dataset.shelfId = doc.rootID;
            row.dataset.shelfKind = "doc";
            row.dataset.shelfTargetId = doc.rootID;
            row.draggable = true;
            this.markDocumentColor(row, doc.rootID);
            const open = button(title, "ct-recent-open");
            open.dataset.recentId = doc.rootID;
            open.title = "打开正文：" + title;
            open.setAttribute("aria-label", title + "，打开正文");
            if (activeId === doc.rootID) nextFocus = open;
            open.replaceChildren();
            this.appendDocumentLabel(open, doc, element("span", "ct-tree-text", title));
            if (this.pinnedDocIds.has(doc.rootID)) open.append(pinIndicator());
            open.append(openIndicator());
            open.addEventListener("click", () => this.actions.open(doc.rootID, this.dock));
            const menu = button("最近文档菜单：" + title, "ct-button ct-tree-menu", "iconMore");
            menu.dataset.recentId = doc.rootID;
            menu.setAttribute("aria-haspopup", "menu");
            menu.setAttribute("aria-expanded", "false");
            menu.addEventListener("click", event => this.showRecentContextMenu(doc, event, menu));
            row.addEventListener("contextmenu", event => this.showRecentContextMenu(doc, event, menu));
            row.append(open, menu);
            const item = element("li");
            item.append(row);
            return item;
        }));
        nextFocus?.focus({preventScroll: true});
        this.syncTreeSections();
        this.syncArkeTools();
    }

    treeNode(doc, depth, pinnedRoot, reorderParentKey) {
        const path = treeDocumentPath(doc);
        const key = documentKey(doc.notebookId, path);
        const selected = !this.bookmarkGroupId && this.store.selection &&
            documentKey(this.store.selection.notebookId, this.store.selection.path) === key;
        const li = element("li", "ct-tree-item");
        li.setAttribute("role", "none");
        const row = element("div", "ct-tree-row");
        row.setAttribute("role", "treeitem");
        row.setAttribute("aria-level", String(depth));
        row.setAttribute("aria-selected", String(Boolean(selected)));
        row.dataset.branchKey = key;
        row.dataset.treeKey = pinnedRoot ? `pin:${pinnedRoot}:${key}` : key;
        if (doc.id && !doc.unavailable && !doc.locked && !isNotebookDocument(doc)) {
            row.dataset.shelfId = doc.id;
            row.dataset.shelfKind = "doc";
            row.dataset.shelfTargetId = doc.id;
            row.draggable = true;
        }
        const canReorderStart = target => !target?.closest?.(".ct-tree-arrow, .ct-tree-menu, .ct-tree-create-child");
        if (pinnedRoot && depth === 1 && !window.siyuan?.config?.readonly && !doc.unavailable) {
            row.dataset.pinnedRoot = doc.id;
            this.bindReorderSource(row, {
                type: "pinned",
                id: doc.id,
                parentId: null,
                canMouseStart: canReorderStart,
                canTouchStart: canReorderStart,
            });
        }
        if (reorderParentKey && !window.siyuan?.config?.readonly && !doc.unavailable && doc.id) {
            row.dataset.documentReorderId = doc.id;
            this.bindReorderSource(row, {
                type: "document",
                id: doc.id,
                parentId: reorderParentKey,
                canMouseStart: canReorderStart,
                canTouchStart: canReorderStart,
            });
        }
        row.tabIndex = doc.unavailable ? -1 : 0;
        if (doc.id && path !== "/" && !doc.unavailable) this.markDocumentColor(row, doc.id);
        if (doc.unavailable) row.setAttribute("aria-disabled", "true");
        row.title = doc.locked ? doc.title + (doc.unavailable ? "（已锁定）" : "（已锁定，点击解锁）") : doc.title;
        if (doc.locked) row.setAttribute("aria-label", row.title);
        const notebookDocument = window.siyuan?.config?.fileTree?.boxDocEnabled === true &&
            (isNotebookRoot(doc) || isNotebookDocument(doc));
        const hoverDoc = notebookDocument
            ? {...doc, id: doc.id || doc.notebookId, notebookDocument: true}
            : doc;
        if ((doc.id || notebookDocument) && !doc.unavailable && !doc.locked) {
            this.treeHoverPreview?.bind(row, hoverDoc);
        }
        row.style.setProperty("--ct-depth", depth - 1);
        const tile = pinnedRoot && this.store.pinnedLayout === "tiles";
        const available = !doc.locked && !doc.unavailable;
        const branchLoaded = this.store.branches.has(key);
        const hasChildren = !tile && available && (doc.subFileCount > 0 || (path === "/" && !branchLoaded));
        if (hasChildren) {
            const toggle = button("展开", "ct-tree-arrow", "iconRight");
            toggle.tabIndex = -1;
            toggle.addEventListener("click", event => {
                event.stopPropagation();
                this.store.toggle(doc.notebookId, path);
            });
            row.append(toggle);
        } else if (!tile) {
            const marker = element("span", "ct-tree-marker");
            marker.setAttribute("aria-hidden", "true");
            if (available) marker.classList.add("ct-tree-leaf");
            row.append(marker);
        }
        const text = element("span", "ct-tree-text", doc.title);
        const ordinaryDocument = doc.id && !isNotebookDocument(doc);
        if (available && ordinaryDocument) text.title = "Ctrl + 点击打开正文（macOS：⌘ + 点击）";
        this.appendDocumentLabel(row, doc, text, doc.folder ? "iconFolder" : undefined);
        const canCreateChild = !pinnedRoot && available && !window.siyuan?.config?.readonly &&
            this.store.showCreateChildButton && (isNotebookRoot(doc) || ordinaryDocument);
        if (canCreateChild) {
            const create = button(path === "/" ? "新建文档" : "新建子文档", "ct-button ct-tree-create-child", "iconAdd");
            create.addEventListener("click", event => {
                event.stopPropagation();
                this.run(() => this.createChild(doc));
            });
            row.append(create);
        }
        if (!tile && doc.subFileCount > 0) row.append(element("span", "ct-tree-count", doc.subFileCount));
        if (!pinnedRoot && this.pinnedDocIds.has(doc.id)) row.append(pinIndicator());
        if (!doc.locked && (doc.id || path === "/")) {
            const menu = button(doc.id ? "笔记菜单" : "笔记本菜单", "ct-button ct-tree-menu", "iconMore");
            menu.setAttribute("aria-haspopup", "menu");
            menu.setAttribute("aria-expanded", "false");
            menu.addEventListener("click", event => this.showContextMenu(doc, event, menu, false, !pinnedRoot));
            row.append(menu);
            row.addEventListener("contextmenu", event => this.showContextMenu(doc, event, null, false, !pinnedRoot));
        }
        li.append(row);
        if (doc.unavailable) return li;
        const activate = () => {
            if (doc.locked) this.actions.unlockNotebook?.(doc.notebookId);
            else if (pinnedRoot) this.actions.open(doc.id, this.dock);
            else this.run(() => this.selectTreeDoc(doc));
        };
        if (available && ordinaryDocument) {
            text.addEventListener("click", event => {
                if ((!event.ctrlKey && !event.metaKey) || event.altKey || event.shiftKey) return;
                event.preventDefault();
                event.stopPropagation();
                this.actions.open(doc.id, this.dock);
            });
        }
        row.addEventListener("click", activate);
        row.addEventListener("keydown", event => {
            if (event.target !== row) return;
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                activate();
            } else if (event.key === "ArrowRight" && hasChildren && !this.store.expanded.has(key)) {
                event.preventDefault();
                this.store.toggle(doc.notebookId, path);
            } else if (event.key === "ArrowLeft" && hasChildren && this.store.expanded.has(key)) {
                event.preventDefault();
                this.store.toggle(doc.notebookId, path);
            } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                const rows = [...row.closest("[role='tree']").querySelectorAll("[role='treeitem']:not([aria-disabled='true'])")]
                    .filter(item => !item.closest("[inert]"));
                const index = rows.indexOf(row);
                const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : index + (event.key === "ArrowDown" ? 1 : -1);
                rows[Math.max(0, Math.min(rows.length - 1, next))]?.focus();
            }
        });
        if (hasChildren) {
            this.branchBuilders.set(row, list => {
                const children = this.store.branches.get(key);
                const reorderable = this.store.branchSortModes.get(key) === CUSTOM_TREE_SORT_MODE;
                if (children) children.forEach(child => list.append(this.treeNode(child, depth + 1, pinnedRoot, reorderable ? key : null)));
                else list.append(element("li", "ct-tree-loading", "加载中…"));
            });
            this.syncTreeBranch(row);
        }
        return li;
    }

    renderContext() {
        const group = this.store.bookmarkGroup(this.bookmarkGroupId);
        const selection = this.store.selection;
        this.breadcrumb.replaceChildren();
        const notebook = this.store.notebooks.find(item => item.id === selection?.notebookId);
        const notebookButton = button(notebook?.name || "卡片文档树", "ct-crumb ct-notebook-crumb");
        if (notebook) {
            const notebookSelection = this.store.notebookSelection(notebook);
            this.setContextTitle(notebookButton, notebook.name, notebookSelection);
            const notebookDocumentEnabled = window.siyuan?.config?.fileTree?.boxDocEnabled === true;
            if (notebookDocumentEnabled && !selection?.id && selection?.path === "/") {
                notebookButton.title = `打开笔记本正文：${notebook.name}`;
                notebookButton.setAttribute("aria-label", notebookButton.title);
                notebookButton.addEventListener("click", () => this.actions.open(notebook.id, this.dock));
            } else {
                notebookButton.addEventListener("click", () => this.store.select(notebookSelection, {returning: true}));
            }
        } else notebookButton.disabled = true;
        let current = notebookButton;
        let ancestors;
        if (selection?.id) {
            ancestors = element("div", "ct-crumb-ancestors");
            ancestors.append(notebookButton);
            const parts = selection.path.split("/").filter(Boolean);
            for (let i = 0; i < parts.length - 1; i++) {
                const path = "/" + parts.slice(0, i + 1).join("/").replace(/\.sy$/, "") + ".sy";
                const doc = this.store.documents.get(documentKey(selection.notebookId, path));
                const crumb = button(doc?.title || "父文档", "ct-crumb");
                if (doc) crumb.addEventListener("click", () => this.store.select(this.store.documentSelection(doc), {returning: true}));
                else crumb.disabled = true;
                const separator = element("span", "ct-crumb-separator", "/");
                separator.setAttribute("aria-hidden", "true");
                ancestors.append(separator, crumb);
            }
            const separator = element("span", "ct-crumb-separator", "/");
            separator.setAttribute("aria-hidden", "true");
            current = button(selection.title, "ct-crumb");
            current.dataset.shelfTargetId = selection.id;
            this.setContextTitle(current, selection.title, selection);
            current.title = `打开笔记：${selection.title}`;
            current.setAttribute("aria-label", current.title);
            current.addEventListener("click", () => this.actions.open(selection.id, this.dock));
            this.breadcrumb.append(ancestors, separator);
        }
        current.classList.add("ct-crumb-current");
        current.setAttribute("aria-current", "page");
        this.breadcrumb.append(current);
        if (ancestors && !this.narrowView) ancestors.scrollLeft = ancestors.scrollWidth;
        if (group) {
            const root = button("书签", "ct-crumb");
            root.addEventListener("click", () => this.leaveBookmarkGroup());
            this.breadcrumb.replaceChildren(root);
            for (const entry of this.store.bookmarkPath(group.id)) {
                const crumb = button(entry.name, "ct-crumb");
                if (entry.id === group.id) {
                    crumb.classList.add("ct-crumb-current");
                    crumb.setAttribute("aria-current", "page");
                    crumb.replaceChildren(documentIcon(entry, "iconFolder"), element("span", "ct-context-text", entry.name));
                } else crumb.addEventListener("click", () => this.run(() => this.selectBookmarkGroup(entry.id)));
                this.breadcrumb.append(element("span", "ct-crumb-separator", "/"), crumb);
            }
        }
        this.sortSelect.value = this.cardPreferences.sort;
        this.sortSelect.querySelector('[value="tree"]').textContent = group ? "自定义顺序" : "文档树顺序";
        this.refresh.disabled = this.store.loading;
        this.syncMoreActions();
        this.syncArkeTools();
        if (this.narrowView) this.renderMobileContext();
    }

    setContextTitle(node, title, selection) {
        const label = element("span", "ct-context-text", title);
        node.replaceChildren();
        if (!selection) return node.append(label);
        const context = selection.id
            ? this.store.documents.get(documentKey(selection.notebookId, selection.path)) || selection
            : {path: "/", icon: this.store.notebooks.find(item => item.id === selection.notebookId)?.icon};
        this.appendDocumentLabel(node, context, label);
    }

    renderMobileContext() {
        const group = this.store.bookmarkGroup(this.bookmarkGroupId);
        const title = this.treeVisible ? "文档树" : group?.name || this.store.selection?.title || "卡片文档树";
        this.setContextTitle(this.mobileTitle, title, this.treeVisible || group ? null : this.store.selection);
        if (!this.treeVisible && group) this.mobileTitle.prepend(documentIcon(group, "iconFolder"));
        this.mobileTitle.title = title;
        const selection = this.store.selection;
        const path = selection?.id ? parentPath(selection.path) : null;
        const parent = group ? (this.store.bookmarkGroup(group.parentId)?.name || "书签") : path === "/"
            ? this.store.notebooks.find(book => book.id === selection.notebookId)?.name
            : path && this.store.documents.get(documentKey(selection.notebookId, path))?.title;
        this.mobileParent.textContent = parent || "";
        this.mobileParent.title = parent || "";
        this.mobileParent.hidden = this.treeVisible || !parent;
        const notebookDocumentEnabled = window.siyuan?.config?.fileTree?.boxDocEnabled === true;
        const notebookRoot = notebookDocumentEnabled && selection?.notebookId && !selection.id && selection.path === "/";
        const canOpen = !this.treeVisible && !group && (selection?.id || notebookRoot);
        if (canOpen) {
            this.mobileTitle.setAttribute("role", "button");
            this.mobileTitle.setAttribute("aria-label", notebookRoot ? `打开笔记本正文：${title}` : "打开笔记：" + title);
            this.mobileTitle.title = notebookRoot ? `打开笔记本正文：${title}` : "打开正文 · " + this.store.hPathFromDocuments(selection);
        } else {
            this.mobileTitle.removeAttribute("role");
            this.mobileTitle.removeAttribute("aria-label");
        }
        this.mobileTitle.tabIndex = canOpen ? 0 : -1;
        this.up.hidden = this.treeVisible || (!group && !selection?.id);
        this.up.title = (group ? group.parentId : selection?.id) ? "返回上一级" : "返回文档树";
        this.up.setAttribute("aria-label", this.up.title);
    }

    renderStatus() {
        const count = this.visibleCards().length;
        const badge = this.root.querySelector(".ct-context-count");
        const loading = this.store.loading && !this.bookmarkGroupId && !this.store.selection;
        const failed = !this.bookmarkGroupId && this.store.error;
        const countLabel = this.bookmarkGroupId ? count + " 项书签" : this.store.calendarActivity
            ? `${this.store.calendarActivity.date} · ${count} 篇当天文档`
            : `${count} 篇${this.query ? "匹配笔记" : "子笔记"}`;
        const label = loading ? (this.bookmarkNavigation ? "正在读取书签" : "正在读取子笔记") : failed ? "加载失败" : countLabel;
        badge.textContent = loading ? "…" : failed ? "!" : String(count);
        badge.setAttribute("aria-label", label);
        badge.title = label;
    }

    visibleCards() {
        const sort = isDateGrouping(this.cardGrouping) ? "updated" : this.cardPreferences.sort;
        if (!this.bookmarkGroupId) return this.store.visibleCards(this.query, sort);
        const groups = this.store.bookmarkGroups.filter(group => group.parentId === this.bookmarkGroupId)
            .map(group => ({id: group.id, title: group.name, icon: group.icon, bookmarkGroup: true}));
        const bookmarkSort = isDateGrouping(this.cardGrouping) ? "tree" : sort;
        return [...this.store.visibleCards(this.query, sort, groups), ...this.store.visibleCards(this.query, bookmarkSort, this.bookmarkDocs)];
    }

    renderCards() {
        this.hideContextMenu();
        this.renderCalendarResults();
        this.observer?.disconnect();
        this.masonryObserver?.disconnect();
        this.cardNodes.clear();
        this.setBookmarkDropTarget(null);
        this.grid.after(this.moreCards);
        this.grid.replaceChildren();
        this.cardGroups = [];
        this.updateCardPagination(0);
        this.renderStatus();
        if (!this.bookmarkGroupId && this.store.loading && !this.store.selection) {
            for (let i = 0; i < 4; i++) {
                const skeleton = element("div", "ct-skeleton");
                skeleton.setAttribute("aria-hidden", "true");
                for (let j = 0; j < 5; j++) skeleton.append(element("span"));
                this.grid.append(skeleton);
            }
            return;
        }
        if (!this.bookmarkGroupId && this.store.error) {
            const empty = this.empty("无法加载子笔记", this.store.error);
            const retry = button("重新加载", "b3-button");
            retry.addEventListener("click", () => this.store.refresh());
            empty.append(retry);
            this.grid.append(empty);
            return;
        }
        const docs = this.visibleCards();
        if (!docs.length) {
            if (this.bookmarkGroupId) {
                this.grid.append(this.query
                    ? this.empty("没有匹配的标题", "试试其他关键词。")
                    : this.empty("书签组为空", "将文档或块拖到这里添加书签，也可以通过右键菜单添加。"));
                return;
            }
            const headline = this.query ? "没有匹配的标题" : !this.store.notebooks.length ? "没有已打开的笔记本" : "还没有子笔记";
            const detail = this.query ? "试试其他关键词，筛选仅匹配本层标题。" : !this.store.notebooks.length ? "在思源中打开或解锁笔记本后，点击刷新。" : this.store.selection?.id ? "此处展示当前笔记的直接子文档。可以打开当前笔记查看正文。" : "此处展示笔记本下的一级文档。在思源中创建文档后，点击刷新。";
            this.grid.append(this.empty(headline, detail));
            return;
        }
        if (typeof IntersectionObserver !== "undefined") {
            this.observer = new IntersectionObserver(entries => {
                entries.forEach(entry => {
                    if (!entry.isIntersecting) return;
                    const record = this.cardNodes.get(entry.target.dataset.previewKey);
                    if (record) this.store.hydrate(record.doc);
                    this.observer.unobserve(entry.target);
                });
            }, {root: this.scroller, rootMargin: "180px"});
        }
        this.cardGroups = this.groupCards(docs);
        this.syncCardPage();
    }

    groupCards(docs) {
        const mode = this.cardGrouping;
        if (mode === "none") return [{docs, cards: this.grid, shown: 0}];
        const groups = new Map();
        const currentYear = new Date().getFullYear();
        const selection = this.store.selection;
        const scope = this.bookmarkGroupId ? ["bookmark", this.bookmarkGroupId]
            : ["document", selection?.notebookId, selection?.id];
        const dateGrouping = isDateGrouping(mode);
        for (const doc of docs) {
            let group;
            if (dateGrouping) group = dateCardGroup(documentUpdateTime(doc), mode, currentYear);
            else if (mode === "pinned") group = this.pinnedDocIds.has(doc.id)
                ? {key: "pinned", label: "已置顶"} : {key: "unpinned", label: "未置顶"};
            else {
                const color = this.cardColor(doc);
                group = {key: color || "uncolored", label: BOOKMARK_COLORS[color] || "未着色", color};
            }
            if (!groups.has(group.key)) groups.set(group.key, {...group, docs: []});
            groups.get(group.key).docs.push(doc);
        }
        // Date keys also order days, weeks and months across separate bookmark sources.
        const keys = dateGrouping ? [...groups.keys()].filter(key => key !== "undated").sort().reverse().concat("undated")
            : mode === "pinned" ? ["pinned", "unpinned"] : [...Object.keys(BOOKMARK_COLORS), "uncolored"];
        return keys.filter(key => groups.has(key)).map(key => {
            const group = groups.get(key);
            group.stateKey = JSON.stringify([...scope, mode, key]);
            this.createCardGroup(group);
            return group;
        });
    }

    createCardGroup(group) {
        const section = element("section", "ct-card-group");
        const heading = element("h3", "ct-card-group-heading");
        const toggle = button(group.label, "ct-card-group-toggle");
        const count = element("span", "ct-card-group-count", group.docs.length);
        if (group.color) count.dataset.cardColor = group.color;
        toggle.replaceChildren(icon("iconRight"), element("span", "ct-card-group-label", group.label), count);
        toggle.setAttribute("aria-label", `${group.label}，${group.docs.length} 项`);
        const cards = element("div", "ct-card-layout");
        Object.assign(group, {section, toggle, cards, shown: 0});
        toggle.addEventListener("click", () => {
            if (cards.hidden) this.includeCardGroup(group);
            this.store.setCardGroupCollapsed(group.stateKey, !cards.hidden);
        });
        heading.append(toggle);
        section.append(heading, cards);
        this.grid.append(section);
    }

    includeCardGroup(target, offset = 0) {
        let index = offset;
        for (const group of this.cardGroups) {
            if (group === target) break;
            if (!this.store.collapsedCardGroups.has(group.stateKey)) index += group.docs.length;
        }
        this.limit = Math.max(this.limit, Math.ceil((index + 1) / CARD_PAGE_SIZE) * CARD_PAGE_SIZE);
    }

    syncCardPage() {
        let available = this.limit;
        let remaining = 0;
        let firstPending;
        for (const group of this.cardGroups) {
            const expanded = !this.store.collapsedCardGroups.has(group.stateKey);
            if (group.toggle) {
                group.toggle.setAttribute("aria-expanded", String(expanded));
                group.cards.hidden = !expanded;
            }
            const shown = expanded ? Math.min(available, group.docs.length) : 0;
            available -= shown;
            if (expanded && shown < group.docs.length) {
                firstPending ??= group;
                remaining += group.docs.length - shown;
            }
            for (const doc of group.docs.slice(shown, group.shown)) {
                const key = this.store.previewKey(doc);
                const node = this.cardNodes.get(key).article;
                this.observer?.unobserve(node);
                this.masonryObserver?.unobserve(node);
                node.remove();
                this.cardNodes.delete(key);
            }
            for (const doc of group.docs.slice(group.shown, shown)) {
                const node = this.card(doc, group.key);
                group.cards.append(node);
                if (this.cardLayout === "masonry") this.masonryObserver.observe(node);
                if (doc.folder || doc.bookmarkGroup || doc.unavailable) continue;
                if (this.observer) this.observer.observe(node);
                else this.store.hydrate(doc);
            }
            group.shown = shown;
        }
        // Keep the pagination sentinel at the cutoff, before headings for later groups.
        if (firstPending?.section) {
            if (firstPending.shown) firstPending.section.append(this.moreCards);
            else firstPending.section.before(this.moreCards);
        } else this.grid.after(this.moreCards);
        this.layoutMasonryCards();
        this.updateCardPagination(remaining);
    }

    loadMoreCards() {
        if (this.moreCards.hidden) return;
        this.limit += CARD_PAGE_SIZE;
        this.syncCardPage();
    }

    updateCardPagination(remaining) {
        this.pageObserver?.unobserve(this.moreCards);
        this.moreCards.replaceChildren();
        this.moreCards.hidden = remaining <= 0;
        if (this.moreCards.hidden) return;
        if (this.pageObserver) this.pageObserver.observe(this.moreCards);
        else {
            const load = button(`继续显示（剩余 ${remaining} 篇）`, "b3-button b3-button--outline");
            load.addEventListener("click", () => this.loadMoreCards());
            this.moreCards.append(load);
        }
    }

    empty(headline, detail) {
        const node = element("div", "ct-empty");
        node.append(icon("iconFileText"), element("h3", "", headline), element("p", "", detail));
        const action = (label, iconName, handler) => {
            const control = button(label, "ct-empty-action");
            control.insertAdjacentHTML("afterbegin", menuIcon(iconName));
            control.addEventListener("click", () => this.run(handler));
            node.append(control);
        };
        if (this.store.error && !this.bookmarkGroupId) return node;
        if (this.query) {
            action("清除筛选", "arrow-left-regular", () => {
                this.search.value = "";
                this.updateFilter();
                this.search.focus();
            });
        } else if (this.bookmarkGroupId) {
            action("添加文档", "file-plus", () => this.searchBookmarkDocument(this.bookmarkGroupId));
            if (this.actions.currentDocumentId) action("添加当前文档", "bookmark-simple", () => {
                const id = this.actions.currentDocumentId();
                if (id) this.addToBookmarkGroup(this.bookmarkGroupId, [id]);
                else this.actions.notice?.("请先打开一篇文档");
            });
        } else if (this.store.selection && !window.siyuan?.config?.readonly) {
            action("新建文档", "file-plus", () => this.createChild(this.store.selection));
        }
        return node;
    }

    cardColor(doc) {
        if (doc.bookmarkReference) return this.store.bookmarkColor(doc.bookmarkReference, doc.id);
        return doc.bookmarkGroup || doc.unavailable ? "" : this.store.documentColor(doc.id);
    }

    applyCardColor(node, doc) {
        if (!doc.bookmarkReference && !doc.bookmarkGroup && !doc.unavailable) this.markDocumentColor(node, doc.id);
        else {
            const color = this.cardColor(doc);
            if (color) node.dataset.cardColor = color;
            else delete node.dataset.cardColor;
        }
    }

    card(doc, groupKey, {nodes = this.cardNodes, reorder = true, compact = false} = {}) {
        const key = this.store.previewKey(doc);
        const article = element("article", "ct-card");
        if (compact) article.classList.add("ct-card--calendar-result");
        article.dataset.docId = doc.id;
        article.dataset.previewKey = key;
        const shelfDrag = Boolean(doc.id && !doc.unavailable && !doc.locked && !doc.bookmarkGroup && !isNotebookDocument(doc));
        if (shelfDrag) {
            article.dataset.shelfId = doc.id;
            article.dataset.shelfKind = doc.bookmarkBlock ? "block" : "doc";
            if (!doc.bookmarkBlock) article.dataset.shelfTargetId = doc.id;
        }
        if (this.bookmarkGroupId && isDateGrouping(this.cardGrouping)) article.dataset.bookmarkReorderScope = groupKey;
        if (doc.bookmarkGroup) article.dataset.bookmarkDropGroup = doc.id;
        const canMouseDragCard = target => !target?.closest?.(".ct-card-footer, button:not(.ct-card-main), a, input, select, textarea");
        const canTouchDragCard = target => !target?.closest?.(".ct-card-footer, .ct-card-menu, .ct-card-children, .ct-card-retry, a, input, select, textarea");
        if (reorder && this.canReorderBookmarkCard(doc)) {
            article.dataset.bookmarkReorderId = doc.id;
            this.bindReorderSource(article, {
                type: "bookmark-card",
                id: doc.id,
                parentId: this.bookmarkGroupId,
                canMouseStart: canMouseDragCard,
                canTouchStart: canTouchDragCard,
            });
        } else if (reorder && this.canReorderTreeCard(doc)) {
            const branchKey = documentKey(this.store.selection.notebookId, this.store.selection.path);
            article.dataset.documentReorderId = doc.id;
            this.bindReorderSource(article, {
                type: "document-card",
                id: doc.id,
                parentId: branchKey,
                canMouseStart: canMouseDragCard,
                canTouchStart: canTouchDragCard,
            });
        }
        this.applyCardColor(article, doc);
        // Keep the action label available to assistive technology and tooltips,
        // while leaving the card header to display the document title only once.
        const main = button("", "ct-card-main");
        if (shelfDrag && !article.draggable) main.draggable = true;
        main.title = doc.title;
        const actionLabel = doc.folder || doc.bookmarkGroup ? "进入目录" : doc.bookmarkBlock ? "定位块" : "打开笔记";
        article.classList.toggle("ct-card--folder", Boolean(doc.folder || doc.bookmarkGroup));
        article.classList.toggle("ct-card--bookmark-group", Boolean(doc.bookmarkGroup));
        main.setAttribute("aria-label", actionLabel + "：" + doc.title);
        main.disabled = Boolean(doc.unavailable);
        const openCard = () => {
            if (doc.bookmarkGroup) this.run(() => this.selectBookmarkGroup(doc.id));
            else if (doc.folder) this.run(() => this.selectDoc(doc));
            else if (doc.bookmarkBlock) this.run(() => this.actions.openBlock(doc.id, this.dock));
            else this.actions.open(doc.id, this.dock);
        };
        const cover = element("div", "ct-card-cover");
        cover.hidden = true;
        const title = element("h3", "ct-card-title");
        this.appendDocumentLabel(title, doc, element("span", "ct-card-title-text", doc.title),
            doc.folder || doc.bookmarkGroup ? "iconFolder" : "");
        const excerpt = element("p", "ct-card-excerpt", doc.bookmarkBlock ? "正在读取块摘要…" : "正在读取正文摘要…");
        excerpt.hidden = Boolean(doc.folder || doc.bookmarkGroup || doc.unavailable);
        main.append(cover, title, excerpt);
        main.addEventListener("click", openCard);
        article.addEventListener("click", event => {
            if (event.target?.closest?.(".ct-card-main, .ct-card-menu, .ct-card-children, button, a, input, select, textarea")) return;
            if (!doc.unavailable) openCard();
        });
        const footer = element("footer", "ct-card-footer");
        const date = element("time", "ct-card-date");
        const updateTime = documentUpdateTime(doc);
        if (updateTime !== null) {
            const value = new Date(updateTime);
            date.dateTime = value.toISOString();
            const today = new Date();
            const yesterday = new Date(today);
            yesterday.setDate(today.getDate() - 1);
            const clock = [value.getHours(), value.getMinutes()].map(n => String(n).padStart(2, "0")).join(":");
            const year = value.getFullYear() === today.getFullYear() ? "" : String(value.getFullYear()).slice(-2) + "/";
            date.textContent = value.toDateString() === today.toDateString() || this.cardGrouping === "day" ? clock
                : value.toDateString() === yesterday.toDateString() ? "昨天" : year + (value.getMonth() + 1) + "/" + value.getDate();
            date.title = "更新于 " + value.toLocaleString("zh-CN");
            date.setAttribute("aria-label", date.title);
        }
        const bookmarkType = doc.bookmarkGroup ? "书签组" : doc.bookmarkBlock ? "块书签" : "";
        footer.append(bookmarkType
            ? element("span", `ct-card-date${doc.bookmarkGroup ? " ct-card-bookmark-group-kind" : ""}`, bookmarkType)
            : date);
        const menu = button(`更多操作：${doc.title}`, "ct-button ct-card-menu");
        menu.textContent = "";
        menu.disabled = !doc.id;
        menu.setAttribute("aria-haspopup", "menu");
        menu.setAttribute("aria-expanded", "false");
        menu.addEventListener("click", event => this.showContextMenu(doc, event, menu));
        if (!this.mobile) article.addEventListener("contextmenu", event => this.showContextMenu(doc, event, menu));
        footer.append(menu);
        const bookmarkMeta = doc.bookmarkReference ? element("span", "ct-card-bookmark-meta") : null;
        if (!doc.folder && doc.subFileCount > 0) {
            const children = button(`${doc.subFileCount} 篇子笔记`, "ct-card-children");
            children.title = `浏览 ${doc.subFileCount} 篇子笔记`;
            const label = element("span", "", String(doc.subFileCount));
            label.append(element("span", "ct-card-children-suffix", " 篇子笔记"));
            children.innerHTML = menuIcon("tree-structure-regular");
            children.append(label);
            children.insertAdjacentHTML("beforeend", menuIcon("caret-right-regular"));
            children.addEventListener("click", () => this.run(() => this.selectDoc(doc)));
            (bookmarkMeta || footer).append(children);
        }
        const bookmarkPin = pinIndicator();
        bookmarkPin.hidden = !this.pinnedDocIds.has(doc.id) || !doc.bookmarkReference;
        if (bookmarkMeta) {
            bookmarkMeta.append(bookmarkPin);
            footer.append(bookmarkMeta);
        }
        const retry = button("重试摘要", "ct-card-retry");
        retry.hidden = true;
        retry.addEventListener("click", () => this.store.retryPreview(doc));
        const pin = element("span", "ct-card-pin");
        pin.setAttribute("role", "img");
        pin.setAttribute("aria-label", "已置顶");
        pin.hidden = !this.pinnedDocIds.has(doc.id) || Boolean(doc.bookmarkReference);
        pin.append(icon("iconPin"));
        article.append(main, retry, footer, pin);
        if (this.dock && this.treeHoverPreview && doc.id && !doc.bookmarkGroup && !doc.unavailable && !doc.locked) {
            this.treeHoverPreview.bind(article, doc);
        }
        nodes.set(key, {doc, article, excerpt, cover, retry, pin, bookmarkPin});
        this.updatePreview(key);
        return article;
    }

    canReorderBookmarkCard(doc) {
        return Boolean(this.bookmarkGroupId && doc.id && !doc.bookmarkGroup && !doc.unavailable &&
            (this.cardPreferences.sort === "tree" || isDateGrouping(this.cardGrouping)) &&
            (this.cardGrouping === "none" || isDateGrouping(this.cardGrouping)) && !this.query &&
            !window.siyuan?.config?.readonly);
    }

    canReorderTreeCard(doc) {
        const selection = this.store.selection;
        if (this.bookmarkGroupId || !selection?.notebookId || !doc.id || doc.bookmarkGroup || doc.unavailable ||
            this.cardGrouping !== "none" || this.cardPreferences.sort !== "tree" || this.query ||
            window.siyuan?.config?.readonly) return false;
        return this.store.branchSortModes.get(documentKey(selection.notebookId, selection.path)) === CUSTOM_TREE_SORT_MODE;
    }

    updatePreview(key) {
        const preview = this.store.previews.get(key);
        const records = [this.cardNodes.get(key), this.calendarCardNodes?.get(key)].filter(Boolean);
        if (!records.length || !preview) return;
        for (const record of records) {
            const empty = record.doc.bookmarkBlock ? "此块没有可预览的文本" : "这篇笔记还没有正文";
            record.excerpt.textContent = preview.error ? "摘要暂时不可读取" : preview.excerpt || empty;
            record.excerpt.classList.toggle("ct-card-excerpt--empty", Boolean(preview.error || !preview.excerpt));
            record.excerpt.classList.toggle("ct-card-excerpt--no-content", !preview.error && !preview.excerpt);
            record.retry.hidden = !preview.error;
            if (preview.error) record.retry.title = preview.error;
            if (preview.image && !record.cover.firstChild) {
                const image = element("img");
                image.alt = "";
                image.draggable = false;
                image.loading = "lazy";
                image.src = preview.image;
                image.addEventListener("error", () => { record.cover.hidden = true; });
                record.cover.replaceChildren(image);
                record.cover.hidden = false;
            }
        }
    }

    async run(action) {
        try { await action(); }
        catch (error) {
            if (this.destroyed) return;
            if (this.actions.error) this.actions.error(error);
            else {
                this.store.error = error.message;
                this.store.emit();
            }
        }
    }

    destroy() {
        this.destroyed = true;
        this.touchReorder?.finish(true);
        this.shelfDnd.dispose();
        this.treeHoverPreview?.destroy();
        this.calendarPrototype?.destroy();
        this.clearReorderDrag();
        this.suppressClickUntil = 0;
        this.navigationAnimation?.cancel();
        for (const animation of this.sectionAnimations.values()) animation.cancel();
        this.sectionAnimations.clear();
        this.cancelBranchAnimations();
        this.closeCreateDialog(null);
        this.cancelBookmarkNavigation();
        this.bookmarkController?.abort();
        this.unsubscribe();
        this.observer?.disconnect();
        this.layoutObserver.disconnect();
        this.arkeResizeObserver?.disconnect();
        this.tileTitleObserver.disconnect();
        this.masonryObserver?.disconnect();
        this.pageObserver?.disconnect();
        this.scrollbarCleanups.forEach(cleanup => cleanup());
        document.removeEventListener("click", this.onDocumentClick);
        document.removeEventListener("keydown", this.onDocumentKeydown);
        this.root.removeEventListener("dragstart", this.onRootDragStart, true);
        this.root.removeEventListener("click", this.onRootClick, true);
        this.root.removeEventListener("contextmenu", this.onRootContextMenu, true);
        this.hideContextMenu();
        this.cardNodes.clear();
        this.root.replaceChildren();
        this.root.classList.remove("ct-workspace");
        this.root.classList.remove("ct-arke", "ct-arke-resizing");
        this.root.removeAttribute("data-short-cards");
        this.root.removeAttribute("data-compact-layout");
        this.root.removeAttribute("data-narrow-view");
        this.root.style.removeProperty("--ct-title-lines-setting");
        this.root.style.removeProperty("--ct-tree-row-spacing");
        this.root.style.removeProperty("--ct-arke-side-width");
        this.root.removeAttribute("data-compact-cards");
        delete this.root.dataset.cardDensity;
        delete this.root.dataset.host;
        delete this.root.dataset.treeVisible;
        delete this.root.dataset.mobile;
        delete this.root.dataset.layout;
    }
}
