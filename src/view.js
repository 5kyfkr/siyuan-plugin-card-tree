import {documentKey, documentUpdateTime, parentPath} from "./content.js";
import {overlayScrollbar} from "./scrollbar.js";

const COMPACT_WIDTH = 560; // Matches the narrow workspace container query.
const CARD_PAGE_SIZE = 40;
let nextSortMenuId = 0;
const timelineWeekday = new Intl.DateTimeFormat("zh-CN", {weekday: "short"});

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

function documentIcon(doc) {
    const fallback = () => icon(doc.path === "/" ? "iconFilesRoot" : "iconFile");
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
    image.addEventListener("error", () => image.replaceWith(fallback()), {once: true});
    image.src = src;
    return image;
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
        this.dock = host === "dock";
        this.compact = false;
        this.compactLayout = false;
        this.treeVisible = !this.dock && !mobile;
        this.cardNodes = new Map();
        this.destroyed = false;
        this.root.classList.add("ct-workspace");
        this.root.dataset.host = host;
        this.applyAppearance();
        this.root.innerHTML = `
            <div class="ct-toolbar">
                <button type="button" class="ct-button ct-tree-toggle" aria-label="切换文档树" title="切换文档树"><svg aria-hidden="true"><use href="#iconFiles"></use></svg></button>
                <button type="button" class="ct-button ct-up" aria-label="返回上一级" title="返回上一级" hidden><svg aria-hidden="true"><use href="#iconLeft"></use></svg></button>
                <div class="ct-toolbar-title">
                    <nav class="ct-breadcrumb" aria-label="当前路径"></nav>
                    <h2 class="ct-mobile-title" tabindex="-1" hidden></h2>
                    <span class="ct-context-count" role="status" aria-live="polite"></span>
                </div>
                <button type="button" class="ct-button ct-locate-current" aria-label="定位当前文档" title="定位当前文档"><svg aria-hidden="true"><use href="#iconFocus"></use></svg></button>
                <button type="button" class="ct-button ct-density-toggle" aria-label="切换卡片密度" title="切换卡片密度" aria-pressed="false"><svg aria-hidden="true"><use href="#iconList"></use></svg></button>
                <button type="button" class="ct-button ct-search-toggle" aria-label="筛选本层笔记" title="筛选本层笔记" aria-expanded="false"><svg aria-hidden="true"><use href="#iconSearch"></use></svg></button>
                <div class="ct-mobile-options">
                    <button type="button" class="ct-button ct-more-toggle" aria-label="更多" title="更多" aria-expanded="false"><svg aria-hidden="true"><use href="#iconMore"></use></svg></button>
                    <div class="ct-mobile-options-panel" hidden>
                        <div class="ct-sort">
                            <div class="ct-mobile-option-heading">排序</div>
                            <button type="button" class="ct-mobile-option ct-sort-trigger" aria-haspopup="listbox" aria-expanded="false">
                                <span class="ct-sort-value"></span>
                                <svg aria-hidden="true"><use href="#iconRight"></use></svg>
                            </button>
                            <div class="ct-mobile-option ct-timeline-sort" hidden>最近更新</div>
                            <div class="ct-sort-menu" role="listbox" aria-label="排序选项" hidden>
                                <button type="button" class="ct-mobile-option ct-sort-option" role="option" tabindex="-1" data-sort="tree">文档树顺序</button>
                                <button type="button" class="ct-mobile-option ct-sort-option" role="option" tabindex="-1" data-sort="updated">最近更新</button>
                                <button type="button" class="ct-mobile-option ct-sort-option" role="option" tabindex="-1" data-sort="title">标题排序</button>
                            </div>
                        </div>
                        <div class="ct-layout-options">
                            <div class="ct-mobile-option-heading">视图</div>
                            <button type="button" data-layout="grid" class="ct-mobile-option">卡片网格</button>
                            <button type="button" data-layout="list" class="ct-mobile-option" hidden>单列卡片</button>
                            <button type="button" data-layout="masonry" class="ct-mobile-option" hidden>双列瀑布</button>
                            <button type="button" data-layout="timeline" class="ct-mobile-option">时间轴</button>
                        </div>
                        <div class="ct-density-options">
                            <div class="ct-mobile-option-heading">卡片密度</div>
                            <div class="ct-density-segment" role="group" aria-label="卡片密度">
                                <button type="button" class="ct-mobile-option" data-density="standard" aria-pressed="true">标准</button>
                                <button type="button" class="ct-mobile-option" data-density="compact" aria-pressed="false">紧凑</button>
                            </div>
                        </div>
                        <button type="button" class="ct-mobile-option ct-locate-current-mobile">定位当前文档</button>
                        <button type="button" class="ct-mobile-option ct-open-current" hidden>打开当前笔记</button>
                        <button type="button" class="ct-mobile-option ct-refresh">刷新文档和摘要</button>
                        <button type="button" class="ct-mobile-option ct-expand-workspace">在工作台打开</button>
                    </div>
                </div>
            </div>
            <div class="ct-body">
                <nav class="ct-tree-pane" aria-label="笔记本和文档树">
                    <section class="ct-tree-section ct-recent" hidden>
                        <button type="button" class="ct-tree-section-toggle"><svg aria-hidden="true"><use href="#iconHistory"></use></svg>最近浏览</button>
                        <div class="ct-scroll-area"><div class="ct-tree-scroll" tabindex="0" role="region" aria-label="最近浏览滚动区域"><ul class="ct-tree ct-recent-list" aria-label="最近浏览的文档"></ul></div></div>
                    </section>
                    <section class="ct-tree-section ct-pinned" hidden>
                        <button type="button" class="ct-tree-section-toggle"><svg aria-hidden="true"><use href="#iconPin"></use></svg>置顶文档</button>
                        <div class="ct-scroll-area"><div class="ct-tree-scroll" tabindex="0" role="region" aria-label="置顶文档滚动区域"><ul class="ct-tree ct-pinned-tree" role="tree" aria-label="置顶文档"></ul></div></div>
                    </section>
                    <div class="ct-tree-heading"><span>笔记本</span><button type="button" class="ct-button ct-collapse" title="折叠全部" aria-label="折叠全部"><svg aria-hidden="true"><use href="#iconContract"></use></svg></button></div>
                    <div class="ct-scroll-area"><div class="ct-tree-scroll" tabindex="0" role="region" aria-label="文档树滚动区域"><ul class="ct-tree ct-notebook-tree" role="tree" aria-label="文档树"></ul></div></div>
                </nav>
                <main class="ct-main">
                    <label class="ct-search" hidden><svg aria-hidden="true"><use href="#iconSearch"></use></svg><input class="b3-text-field ct-search-input" type="search" placeholder="筛选本层笔记标题" aria-label="筛选本层笔记标题"></label>
                    <div class="ct-scroll-area"><div class="ct-card-scroll" tabindex="0" role="region" aria-label="子笔记卡片滚动区域"><div class="ct-grid" aria-label="子笔记卡片"></div><div class="ct-more"></div></div></div>
                </main>
            </div>
            <div class="ct-context-menu" role="menu" hidden></div>
            <div class="ct-create-dialog" role="dialog" aria-modal="true" aria-labelledby="ct-create-dialog-title" hidden>
                <div class="ct-create-dialog-card">
                    <h3 id="ct-create-dialog-title">新建子笔记</h3>
                    <input class="ct-create-dialog-input" type="text" maxlength="128" placeholder="输入笔记标题" />
                    <div class="ct-create-dialog-actions"><button type="button" class="ct-button ct-create-cancel">取消</button><button type="button" class="ct-button ct-create-confirm">创建</button></div>
                </div>
            </div>`;
        this.treePane = root.querySelector(".ct-tree-pane");
        this.tree = root.querySelector(".ct-notebook-tree");
        this.pinned = root.querySelector(".ct-pinned");
        this.pinnedTree = root.querySelector(".ct-pinned-tree");
        this.recent = root.querySelector(".ct-recent");
        this.recentList = root.querySelector(".ct-recent-list");
        this.treeSections = {pinned: this.pinned, recent: this.recent};
        for (const [name, section] of Object.entries(this.treeSections)) {
            section.querySelector(".ct-tree-section-toggle").addEventListener("click", () => this.store.toggleTreeSection(name));
        }
        this.syncTreeSections();
        this.main = root.querySelector(".ct-main");
        this.grid = root.querySelector(".ct-grid");
        this.scroller = root.querySelector(".ct-card-scroll");
        this.moreCards = this.scroller.querySelector(".ct-more");
        if (typeof IntersectionObserver !== "undefined") {
            this.pageObserver = new IntersectionObserver(([entry]) => {
                if (entry.isIntersecting) this.loadMoreCards();
            }, {root: this.scroller});
        }
        this.scrollbarCleanups = [this.scroller, ...this.treePane.querySelectorAll(".ct-tree-scroll")].map(overlayScrollbar);
        this.breadcrumb = root.querySelector(".ct-breadcrumb");
        this.search = root.querySelector(".ct-search-input");
        this.sort = root.querySelector(".ct-sort");
        this.sortTrigger = this.sort.querySelector(".ct-sort-trigger");
        this.sortValue = this.sort.querySelector(".ct-sort-value");
        this.timelineSort = this.sort.querySelector(".ct-timeline-sort");
        this.sortMenu = this.sort.querySelector(".ct-sort-menu");
        this.sortOptions = Array.from(this.sortMenu.querySelectorAll("[data-sort]"));
        this.sortMenu.id = `ct-sort-menu-${++nextSortMenuId}`;
        this.sortTrigger.setAttribute("aria-controls", this.sortMenu.id);
        this.refresh = root.querySelector(".ct-refresh");
        this.expandWorkspace = root.querySelector(".ct-expand-workspace");
        this.expandWorkspace.hidden = !this.dock;
        this.setupToolbar();
        this.contextMenu = root.querySelector(".ct-context-menu");
        this.scroller.addEventListener("scroll", () => this.hideContextMenu());
        this.createDialog = root.querySelector(".ct-create-dialog");
        this.createInput = root.querySelector(".ct-create-dialog-input");
        this.createResolve = null;
        root.querySelector(".ct-create-cancel").addEventListener("click", () => this.closeCreateDialog(null));
        root.querySelector(".ct-create-confirm").addEventListener("click", () => this.closeCreateDialog(this.createInput.value));
        this.createDialog.addEventListener("click", event => {
            if (event.target === this.createDialog) this.closeCreateDialog(null);
        });
        this.contextMenu.addEventListener("click", event => {
            const action = event.target.closest("[data-menu-action]")?.dataset.menuAction;
            const doc = this.contextMenuDoc;
            const trigger = this.contextMenuTrigger;
            const bounds = this.contextMenu.getBoundingClientRect();
            const position = event.clientX || event.clientY
                ? {x: event.clientX, y: event.clientY}
                : {x: bounds.left, y: bounds.bottom};
            this.hideContextMenu(action === "rename" || action === "delete");
            if ((action === "pin" || action === "unpin") && doc) this.actions.pin?.(doc, action === "pin");
            else if (action === "create-child" && doc) this.run(() => this.createChild(doc, trigger));
            else if (action === "rename" && doc) this.actions.rename?.(doc);
            else if (action === "delete" && doc) this.actions.delete?.(doc);
            else if (action === "native-menu" && doc) {
                // SiYuan's window click handler would cancel the pending native menu as an outside click.
                event.stopPropagation();
                this.run(() => this.actions.nativeMenu?.(doc, position));
            }
        });
        this.onDocumentClick = event => {
            // SiYuan checks the target's current ancestors at window to detect outside clicks.
            // A synchronous re-render can detach the target while its event still bubbles.
            if (this.dock && !this.mobile && !this.root.contains(event.target) &&
                event.composedPath().includes(this.root) && this.root.closest(".layout--float")) {
                event.stopPropagation();
            }
            if (!this.contextMenu.contains(event.target)) this.hideContextMenu();
            if (!this.mobileOptionsPanel.hidden && !this.mobileOptions.contains(event.target)) {
                this.setMoreOpen(false);
            } else if (!this.sortMenu.hidden && !this.sort.contains(event.target)) {
                this.setSortOpen(false);
            }
        };
        this.onDocumentKeydown = event => {
            if (event.key === "Escape") {
                this.hideContextMenu(this.contextMenu.contains(event.target));
                if (!this.mobileOptionsPanel.hidden && this.mobileOptions.contains(event.target)) {
                    if (!this.sortMenu.hidden) this.setSortOpen(false, true);
                    else this.setMoreOpen(false, true);
                } else if (event.target === this.search) this.showSearch(false, true);
            }
            if (event.key === "Escape" && !this.createDialog.hidden) this.closeCreateDialog(null);
            if (event.key === "Enter" && !this.createDialog.hidden) {
                event.preventDefault();
                this.closeCreateDialog(this.createInput.value);
            }
        };
        document.addEventListener("click", this.onDocumentClick);
        document.addEventListener("keydown", this.onDocumentKeydown);
        this.root.querySelector(".ct-tree-toggle").addEventListener("click", () => {
            this.treeVisible = !this.treeVisible;
            this.updateTreeVisibility();
            if (this.treeVisible) this.store.loadRecentDocs();
            if (this.narrowView) {
                this.animateNavigation(this.treeVisible ? this.treePane : this.main, this.treeVisible ? -1 : 1, 64);
            }
        });
        this.refresh.addEventListener("click", () => {
            this.setMoreOpen(false, true);
            this.store.refresh();
        });
        this.expandWorkspace.addEventListener("click", () => {
            this.setMoreOpen(false, true);
            this.actions.workspace?.();
        });
        this.root.querySelector(".ct-collapse").addEventListener("click", () => this.store.collapseTree());
        this.sortTrigger.addEventListener("click", () => this.setSortOpen(this.sortMenu.hidden, true));
        this.sortOptions.forEach(option => option.addEventListener("click", () => {
            if (option.dataset.sort !== this.store.sort) this.store.setSort(option.dataset.sort);
            this.setSortOpen(false, true);
        }));
        this.sort.addEventListener("keydown", event => this.handleSortKey(event));
        this.sort.addEventListener("focusout", event => {
            if (!this.sortMenu.hidden && !this.sort.contains(event.relatedTarget)) this.setSortOpen(false);
        });
        this.search.addEventListener("input", () => this.updateFilter());
        this.unsubscribe = store.subscribe(change => {
            const active = document.activeElement;
            const focusMobileTitle = change.selection && this.compactLayout &&
                (active === this.up || active?.closest(".ct-main, .ct-tree-pane")?.closest(".ct-workspace") === this.root);
            if (change.settings) {
                this.applyAppearance();
                this.syncDensityControls();
                return;
            }
            if (change.cardLayout) {
                this.updateCardLayout();
                return;
            }
            if (change.preview) this.updatePreview(change.preview);
            else if (change.recent) this.renderRecentDocs();
            else if (change.tree || change.treeSections) {
                if (change.treeSections) this.syncTreeSections();
                if (change.tree) { this.renderTree(); this.renderStatus(); }
            }
            else if (change.context) this.renderContext();
            else {
                const previous = this.renderedSelection;
                const next = this.store.selection;
                const fromTree = this.narrowView && this.treeVisible;
                if (change.selection) {
                    if (this.narrowView) {
                        this.treeVisible = false;
                        this.updateTreeVisibility();
                    }
                    this.query = "";
                    this.search.value = "";
                    this.showSearch(false);
                    this.limit = CARD_PAGE_SIZE;
                    this.scroller.scrollTop = 0;
                }
                this.render();
                if (change.selection && next) {
                    if (fromTree) this.animateNavigation(this.main, 1, 64);
                    else if (previous && (previous.path !== next.path || previous.notebookId !== next.notebookId)) {
                        const returning = previous.notebookId === next.notebookId &&
                            (next.path === "/" || previous.path.startsWith(next.path.replace(/\.sy$/, "") + "/"));
                        this.animateNavigation(this.grid, returning ? -1 : 1, 32);
                    }
                }
                if (focusMobileTitle) this.mobileTitle.focus({preventScroll: true});
            }
        });
        this.updateLayout(root.getBoundingClientRect().width, true);
        this.layoutObserver = new ResizeObserver(entries => this.updateLayout(entries[0].contentRect.width));
        this.layoutObserver.observe(root);
        this.render();
        this.renderRecentDocs();
    }

    updateLayout(width, initial = false) {
        // A hidden workspace can report zero width. Keep its last visible layout.
        const wasNarrow = this.narrowView;
        if (width > 0) this.compact = width <= COMPACT_WIDTH;
        const narrowChanged = wasNarrow !== this.narrowView;
        const tabWidthChanged = narrowChanged && !this.mobile && this.root.dataset.host === "tab";
        if (tabWidthChanged) {
            if (this.narrowView) this.wideTreeVisible = this.treeVisible;
            this.treeVisible = !this.narrowView && this.wideTreeVisible;
        }
        const compactLayout = this.mobile || (this.dock && this.compact);
        const compactLayoutChanged = compactLayout !== this.compactLayout;
        if (initial || compactLayoutChanged) {
            this.compactLayout = compactLayout;
            this.root.toggleAttribute("data-compact-layout", compactLayout);
            this.applyAppearance();
            this.mobileTitle.hidden = !compactLayout;
            this.breadcrumb.hidden = compactLayout;
            this.renderContext();
        }
        if (initial || narrowChanged) {
            this.root.querySelector(".ct-locate-current").hidden = this.narrowView || !this.actions.locate;
            this.densityToggle.hidden = this.narrowView;
        }
        if (initial || compactLayoutChanged || tabWidthChanged) this.updateTreeVisibility();
        if (initial) this.applyCardLayout();
        else if (narrowChanged) this.updateCardLayout();
    }

    get narrowView() { return this.mobile || this.compact; }

    get cardLayout() { return this.narrowView ? this.store.narrowCardLayout : this.store.wideCardLayout; }

    applyAppearance() {
        const fontSize = this.mobile ? this.store.mobileFontSize : this.store.desktopFontSize;
        this.root.style.setProperty("--ct-font-size", fontSize + "px");
        const configuredHeight = this.compactLayout ? this.store.compactCardHeight : this.store.cardHeight;
        const compactDensity = this.store.cardDensity === "compact";
        const cardHeight = compactDensity ? Math.min(configuredHeight, 180) : configuredHeight;
        this.root.style.setProperty("--ct-card-height", `${cardHeight}px`);
        this.root.toggleAttribute("data-short-cards", compactDensity || cardHeight <= 160);
        this.root.dataset.cardDensity = this.store.cardDensity;
        this.root.style.setProperty("--ct-card-stroke", this.store.cardBorderEnabled ? this.store.cardBorderColor : "transparent");
    }

    setupToolbar() {
        const toolbar = this.root.querySelector(".ct-toolbar");
        this.mobileTitle = toolbar.querySelector(".ct-mobile-title");
        this.up = toolbar.querySelector(".ct-up");
        this.searchToggle = toolbar.querySelector(".ct-search-toggle");
        this.mobileOptions = toolbar.querySelector(".ct-mobile-options");
        this.mobileOptionsPanel = toolbar.querySelector(".ct-mobile-options-panel");
        this.moreToggle = toolbar.querySelector(".ct-more-toggle");
        this.densityToggle = toolbar.querySelector(".ct-density-toggle");
        this.densityChoices = Array.from(toolbar.querySelectorAll("[data-density]"));
        this.locateMobile = toolbar.querySelector(".ct-locate-current-mobile");
        this.moreToggle.addEventListener("click", () => this.setMoreOpen(this.mobileOptionsPanel.hidden));
        this.openCurrent = toolbar.querySelector(".ct-open-current");
        this.layoutChoices = toolbar.querySelectorAll(".ct-layout-options [data-layout]");
        if (this.actions.settings) {
            const settings = button("插件设置", "ct-mobile-option");
            settings.addEventListener("click", () => {
                this.setMoreOpen(false, true);
                this.actions.settings();
            });
            this.openCurrent.parentElement.append(settings);
        }
        this.up.addEventListener("click", () => this.run(() => this.store.up()));
        this.densityToggle.addEventListener("click", () => {
            this.store.setCardDensity(this.store.cardDensity === "compact" ? "standard" : "compact");
        });
        this.densityChoices.forEach(choice => choice.addEventListener("click", () => {
            this.store.setCardDensity(choice.dataset.density);
            this.setMoreOpen(false, true);
        }));
        if (this.actions.locate) {
            const locate = () => this.run(() => this.actions.locate());
            toolbar.querySelector(".ct-locate-current").addEventListener("click", locate);
            this.locateMobile.addEventListener("click", () => {
                this.setMoreOpen(false);
                locate();
            });
        } else {
            toolbar.querySelector(".ct-locate-current").hidden = true;
            this.locateMobile.hidden = true;
        }
        this.searchToggle.addEventListener("click", () => this.showSearch(this.search.parentElement.hidden, true));
        this.openCurrent.addEventListener("click", () => {
            this.setMoreOpen(false, true);
            const id = this.store.selection?.id;
            if (id) this.actions.open(id);
        });
        this.layoutChoices.forEach(choice => choice.addEventListener("click", () => {
            this.store.setCardLayout(choice.dataset.layout, this.narrowView);
            if (this.narrowView && this.treeVisible) {
                this.treeVisible = false;
                this.updateTreeVisibility();
            }
            this.setMoreOpen(false, true);
        }));
        this.syncDensityControls();
    }

    syncDensityControls() {
        const compact = this.store.cardDensity === "compact";
        const label = compact ? "切换到标准卡片" : "切换到紧凑卡片";
        this.densityToggle.setAttribute("aria-pressed", String(compact));
        this.densityToggle.setAttribute("aria-label", label);
        this.densityToggle.title = label;
        this.densityChoices.forEach(choice => {
            choice.setAttribute("aria-pressed", String(choice.dataset.density === this.store.cardDensity));
        });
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

    setSortOpen(open, restoreFocus = false) {
        this.sortMenu.hidden = !open;
        this.sortTrigger.setAttribute("aria-expanded", String(open));
        if (open) this.sortOptions.find(option => option.dataset.sort === this.store.sort)?.focus();
        else if (restoreFocus) this.sortTrigger.focus();
    }

    handleSortKey(event) {
        const {key} = event;
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return;
        const index = this.sortOptions.indexOf(event.target);
        if (index === -1) {
            if (key === "ArrowDown" || key === "ArrowUp") {
                event.preventDefault();
                this.setSortOpen(true);
            }
            return;
        }
        event.preventDefault();
        const last = this.sortOptions.length - 1;
        if (key === "Home") this.sortOptions[0].focus();
        else if (key === "End") this.sortOptions[last].focus();
        else if (key === "ArrowDown") this.sortOptions[Math.min(last, index + 1)].focus();
        else this.sortOptions[Math.max(0, index - 1)].focus();
    }

    setMoreOpen(open, restoreFocus = false) {
        if (!open) this.setSortOpen(false);
        this.mobileOptionsPanel.hidden = !open;
        this.moreToggle.setAttribute("aria-expanded", String(open));
        if (restoreFocus) this.moreToggle.focus();
    }

    updateCardLayout() {
        const wasTimeline = this.root.dataset.layout === "timeline";
        this.applyCardLayout();
        if (wasTimeline !== (this.cardLayout === "timeline")) this.renderCards();
    }

    applyCardLayout() {
        const layout = this.cardLayout;
        const timeline = layout === "timeline";
        this.root.toggleAttribute("data-compact-cards", this.compactLayout || layout === "list" || layout === "masonry");
        if (layout === "grid") delete this.root.dataset.layout;
        else this.root.dataset.layout = layout;
        for (const choice of this.layoutChoices) {
            const mode = choice.dataset.layout;
            choice.hidden = mode !== "timeline" && (mode === "grid" ? this.narrowView : !this.narrowView);
            choice.setAttribute("aria-pressed", String(mode === layout));
        }
        this.sortTrigger.hidden = timeline;
        this.timelineSort.hidden = !timeline;
        if (timeline) this.setSortOpen(false);
        if (layout !== "masonry") {
            this.masonryObserver?.disconnect();
            return;
        }
        this.masonryObserver ??= new ResizeObserver(entries => {
            const {columnGap, gridAutoRows} = window.getComputedStyle(this.grid);
            const gap = parseFloat(columnGap);
            const rowHeight = parseFloat(gridAutoRows);
            for (const {target, borderBoxSize} of entries) {
                const height = borderBoxSize?.[0]?.blockSize ?? target.getBoundingClientRect().height;
                // Match the column gap with less than one track of rounding.
                const span = Math.ceil((height + gap) / rowHeight);
                target.style.setProperty("--ct-card-span", String(span));
            }
        });
        for (const {article} of this.cardNodes.values()) this.masonryObserver.observe(article);
    }

    animateNavigation(pane, direction, distance) {
        this.navigationAnimation?.cancel();
        if (!pane.animate || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return;
        this.navigationAnimation = pane.animate([
            {transform: `translateX(${direction * distance}px)`, opacity: .70},
            {transform: "translateX(0)", opacity: 1},
        ], {duration: 220, easing: "cubic-bezier(.25, 1, .5, 1)"});
    }

    updateTreeVisibility() {
        this.root.dataset.treeVisible = String(this.treeVisible);
        const toggle = this.root.querySelector(".ct-tree-toggle");
        toggle.setAttribute("aria-expanded", String(this.treeVisible));
        this.treePane.hidden = !this.treeVisible;
        const label = this.compactLayout ? (this.treeVisible ? "返回卡片" : "打开文档树") : "切换文档树";
        toggle.setAttribute("aria-label", label);
        toggle.title = label;
        this.setMoreOpen(false);
        this.searchToggle.hidden = this.compactLayout && this.treeVisible;
        if (this.compactLayout) this.renderMobileContext();
        else this.up.hidden = true;
    }

    showContextMenu(doc, event, trigger) {
        if (!doc?.id) return;
        event.preventDefault();
        event.stopPropagation();
        if (trigger && this.contextMenuTrigger === trigger && event.type === "click") {
            this.hideContextMenu(true);
            return;
        }
        this.hideContextMenu();
        this.setMoreOpen(false);
        this.contextMenuDoc = doc;
        this.contextMenuTrigger = trigger;
        trigger?.setAttribute("aria-expanded", "true");
        this.contextMenu.replaceChildren();
        const appendItem = (action, label, className = "") => {
            const item = element("button", `ct-context-menu-item ${className}`.trim(), label);
            item.type = "button";
            item.dataset.menuAction = action;
            item.setAttribute("role", "menuitem");
            this.contextMenu.append(item);
            return item;
        };
        const pinned = this.pinnedDocIds.has(doc.id);
        const notebook = this.store.notebooks.find(item => item.id === doc.notebookId);
        if (!doc.unavailable) appendItem("create-child", "新建子笔记");
        if (this.actions.pin && this.store.pinnedDocsSupported && !notebook?.encrypted && !window.siyuan?.config?.readonly) {
            appendItem(pinned ? "unpin" : "pin", pinned ? "取消置顶" : "置顶");
        }
        if (!doc.unavailable && this.actions.rename) appendItem("rename", "重命名");
        if (!doc.unavailable && this.actions.delete) appendItem("delete", "删除文档", "ct-context-menu-item--danger");
        if (!doc.unavailable && this.actions.nativeMenu) {
            const separator = element("div", "ct-context-menu-separator");
            separator.setAttribute("role", "separator");
            this.contextMenu.append(separator);
            appendItem("native-menu", "思源原生菜单…");
        }
        const firstItem = this.contextMenu.firstElementChild;
        if (!firstItem) {
            this.contextMenuDoc = null;
            this.contextMenuTrigger = null;
            trigger?.setAttribute("aria-expanded", "false");
            return;
        }
        this.contextMenu.hidden = false;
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

    hideContextMenu(restoreFocus = false) {
        this.recentMenuRequest = null;
        if (!this.contextMenu || this.contextMenu.hidden) return;
        const trigger = this.contextMenuTrigger;
        this.contextMenu.hidden = true;
        this.contextMenuDoc = null;
        this.contextMenuTrigger = null;
        trigger?.setAttribute("aria-expanded", "false");
        if (restoreFocus) trigger?.focus({preventScroll: true});
    }

    async createChild(doc, trigger) {
        const title = await this.openCreateDialog();
        if (title === null) {
            trigger?.focus({preventScroll: true});
            return;
        }
        const created = await this.store.createChild(doc, title);
        await this.store.select(this.store.documentSelection(doc));
        this.renderTree();
        if (created?.id) this.actions.open(created.id);
    }

    openCreateDialog() {
        this.createDialog.hidden = false;
        this.createInput.value = "";
        this.createInput.focus();
        return new Promise(resolve => { this.createResolve = resolve; });
    }

    closeCreateDialog(value) {
        if (this.createDialog.hidden) return;
        this.createDialog.hidden = true;
        const resolve = this.createResolve;
        this.createResolve = null;
        resolve?.(value === null ? null : String(value || "").trim());
    }

    render() {
        this.renderedSelection = this.store.selection;
        this.renderTree();
        this.renderContext();
        this.renderCards();
    }

    async selectDoc(doc) {
        await this.store.select(this.store.documentSelection(doc));
    }

    async selectTreeDoc(doc) {
        if (doc.id === doc.notebookId) {
            const notebook = this.store.notebooks.find(item => item.id === doc.notebookId);
            if (notebook) await this.store.select(this.store.notebookSelection(notebook));
            return;
        }
        if (!doc.id || doc.subFileCount > 0) {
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
        if (!selection) return;
        await this.store.select(selection);
        this.focusCard(doc);
    }

    focusCard(doc) {
        const index = this.visibleCards().findIndex(item => item.id === doc.id);
        if (index < 0) return;
        if (index >= this.limit) this.loadMoreCards(Math.ceil((index + 1) / CARD_PAGE_SIZE) * CARD_PAGE_SIZE);
        const record = [...this.cardNodes.values()].find(item => item.doc.id === doc.id);
        if (!record) return;
        record.article.classList.add("ct-card--target");
        record.article.scrollIntoView?.({block: "center", behavior: "smooth"});
        window.setTimeout(() => record.article.classList.remove("ct-card--target"), 1800);
    }

    renderTree() {
        const active = document.activeElement?.dataset?.treeKey;
        const pins = this.store.pinnedDocs;
        this.pinnedDocIds = new Set(pins.map(doc => doc.id));
        for (const {doc, pin} of this.cardNodes.values()) pin.hidden = !this.pinnedDocIds.has(doc.id);
        this.pinned.hidden = pins.length === 0;
        this.pinnedTree.replaceChildren(...pins.map(doc => this.treeNode(doc, 1, doc.id)));
        this.tree.replaceChildren();
        for (const notebook of this.store.notebooks) {
            this.tree.append(this.treeNode({
                notebookId: notebook.id, path: "/", id: "", title: notebook.name, icon: notebook.icon,
                subFileCount: notebook.subFileCount || 1,
            }, 1));
        }
        if (active) {
            const row = [...this.treePane.querySelectorAll("[data-tree-key]")].find(node => node.dataset.treeKey === active);
            row?.focus({preventScroll: true});
        }
    }

    syncTreeSections() {
        for (const [name, section] of Object.entries(this.treeSections)) {
            const [toggle, content] = section.children;
            const open = this.store.treeSections[name];
            toggle.setAttribute("aria-expanded", String(open));
            content.hidden = !open;
        }
    }

    async showRecentContextMenu(doc, event, row) {
        event.preventDefault();
        event.stopPropagation();
        this.hideContextMenu();
        const request = this.store.resolveRecentDocument(doc);
        this.recentMenuRequest = request;
        try {
            const target = await request;
            if (this.recentMenuRequest !== request || !this.recentList.contains(row) || row.closest("[hidden]")) return;
            this.showContextMenu(target, event, row);
        } catch (error) {
            if (this.recentMenuRequest === request) this.actions.menuError?.(error);
        } finally {
            if (this.recentMenuRequest === request) this.recentMenuRequest = null;
        }
    }

    renderRecentDocs() {
        this.recent.hidden = this.store.recentDocs.length === 0;
        const activeId = this.recentList.contains(document.activeElement) && document.activeElement.dataset.recentId;
        let nextFocus;
        this.recentList.replaceChildren(...this.store.recentDocs.map(doc => {
            const title = doc.title || "未命名文档";
            const row = button(title, "ct-tree-row ct-recent-row");
            row.dataset.recentId = doc.rootID;
            row.setAttribute("aria-haspopup", "menu");
            row.setAttribute("aria-expanded", "false");
            if (activeId === doc.rootID) nextFocus = row;
            row.replaceChildren(documentIcon(doc), element("span", "ct-tree-text", title));
            row.addEventListener("click", () => this.actions.open(doc.rootID));
            row.addEventListener("contextmenu", event => this.showRecentContextMenu(doc, event, row));
            const item = element("li");
            item.append(row);
            return item;
        }));
        nextFocus?.focus({preventScroll: true});
    }

    treeNode(doc, depth, pinnedRoot) {
        const path = doc.id === doc.notebookId ? "/" : (doc.path || `/${doc.id}.sy`);
        const key = documentKey(doc.notebookId, path);
        const selected = this.store.selection && documentKey(this.store.selection.notebookId, this.store.selection.path) === key;
        const expanded = this.store.expanded.has(key);
        const li = element("li", "ct-tree-item");
        li.setAttribute("role", "none");
        const row = element("div", "ct-tree-row" + (selected ? " ct-tree-row--selected" : ""));
        row.setAttribute("role", "treeitem");
        row.setAttribute("aria-level", String(depth));
        row.setAttribute("aria-selected", String(Boolean(selected)));
        row.dataset.treeKey = pinnedRoot ? `pin:${pinnedRoot}:${key}` : key;
        row.tabIndex = doc.unavailable ? -1 : 0;
        if (doc.unavailable) row.setAttribute("aria-disabled", "true");
        row.title = doc.title;
        row.style.setProperty("--ct-depth", depth - 1);
        const hasChildren = !doc.unavailable && (path === "/" || doc.subFileCount > 0);
        if (hasChildren) row.setAttribute("aria-expanded", String(expanded));
        const toggle = button(expanded ? "折叠" : "展开", "ct-tree-arrow", "iconRight");
        toggle.tabIndex = -1;
        toggle.disabled = !hasChildren;
        toggle.classList.toggle("ct-tree-arrow--expanded", expanded);
        toggle.addEventListener("click", event => {
            event.stopPropagation();
            this.store.toggle(doc.notebookId, path);
        });
        row.append(toggle, documentIcon(doc), element("span", "ct-tree-text", doc.title));
        if (doc.subFileCount > 0) row.append(element("span", "ct-tree-count", doc.subFileCount));
        if (doc.id) {
            const menu = button("笔记菜单", "ct-button ct-tree-menu", "iconMore");
            menu.setAttribute("aria-haspopup", "menu");
            menu.setAttribute("aria-expanded", "false");
            menu.addEventListener("click", event => this.showContextMenu(doc, event, menu));
            row.append(menu);
            row.addEventListener("contextmenu", event => this.showContextMenu(doc, event));
        }
        li.append(row);
        if (doc.unavailable) return li;
        row.addEventListener("click", () => this.run(() => this.selectTreeDoc(doc)));
        row.addEventListener("dblclick", () => { if (doc.id) this.actions.open(doc.id); });
        row.addEventListener("keydown", event => {
            if (event.target !== row) return;
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                this.run(() => this.selectTreeDoc(doc));
            } else if (event.key === "ArrowRight" && hasChildren && !expanded) {
                event.preventDefault();
                this.store.toggle(doc.notebookId, path);
            } else if (event.key === "ArrowLeft" && expanded) {
                event.preventDefault();
                this.store.toggle(doc.notebookId, path);
            } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                const rows = [...row.closest("[role='tree']").querySelectorAll("[role='treeitem']:not([aria-disabled='true'])")];
                const index = rows.indexOf(row);
                const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : index + (event.key === "ArrowDown" ? 1 : -1);
                rows[Math.max(0, Math.min(rows.length - 1, next))]?.focus();
            }
        });
        if (hasChildren && expanded) {
            const group = element("ul", "ct-tree-group");
            group.setAttribute("role", "group");
            const children = this.store.branches.get(key);
            if (children) children.forEach(child => group.append(this.treeNode(child, depth + 1, pinnedRoot)));
            else group.append(element("li", "ct-tree-loading", "加载中…"));
            li.append(group);
        }
        return li;
    }

    renderContext() {
        const selection = this.store.selection;
        this.breadcrumb.replaceChildren();
        const notebook = this.store.notebooks.find(item => item.id === selection?.notebookId);
        const notebookButton = button(notebook?.name || "卡片文档树", "ct-crumb ct-notebook-crumb");
        if (notebook) {
            const notebookSelection = this.store.notebookSelection(notebook);
            this.setContextTitle(notebookButton, notebook.name, notebookSelection);
            notebookButton.addEventListener("click", () => this.store.select(notebookSelection));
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
                if (doc) crumb.addEventListener("click", () => this.selectDoc(doc));
                else crumb.disabled = true;
                const separator = element("span", "ct-crumb-separator", "/");
                separator.setAttribute("aria-hidden", "true");
                ancestors.append(separator, crumb);
            }
            const separator = element("span", "ct-crumb-separator", "/");
            separator.setAttribute("aria-hidden", "true");
            current = button(selection.title, "ct-crumb");
            this.setContextTitle(current, selection.title, selection);
            current.title = `打开笔记：${selection.title}`;
            current.setAttribute("aria-label", current.title);
            current.addEventListener("click", () => this.actions.open(selection.id));
            this.breadcrumb.append(ancestors, separator);
        }
        current.classList.add("ct-crumb-current");
        current.setAttribute("aria-current", "page");
        this.breadcrumb.append(current);
        if (ancestors && !this.compactLayout) ancestors.scrollLeft = ancestors.scrollWidth;
        for (const option of this.sortOptions) {
            const selected = option.dataset.sort === this.store.sort;
            option.setAttribute("aria-selected", String(selected));
            if (selected) {
                this.sortValue.textContent = option.textContent;
                this.sortTrigger.setAttribute("aria-label", `排序：${option.textContent}`);
            }
        }
        this.refresh.disabled = this.store.loading;
        this.openCurrent.hidden = !selection?.id;
        if (this.compactLayout) this.renderMobileContext();
    }

    setContextTitle(node, title, selection) {
        node.replaceChildren(element("span", "ct-context-text", title));
        if (!selection) return;
        const context = selection.id
            ? this.store.documents.get(documentKey(selection.notebookId, selection.path)) || selection
            : {path: "/", icon: this.store.notebooks.find(item => item.id === selection.notebookId)?.icon};
        node.prepend(documentIcon(context));
    }

    renderMobileContext() {
        const title = this.treeVisible ? "文档树" : this.store.selection?.title || "卡片文档树";
        this.setContextTitle(this.mobileTitle, title, this.treeVisible ? null : this.store.selection);
        this.mobileTitle.title = title;
        this.up.hidden = this.treeVisible || !this.store.selection?.id;
    }

    renderStatus() {
        const count = this.store.visibleCards(this.query).length;
        const badge = this.root.querySelector(".ct-context-count");
        const label = this.store.loading ? "正在读取子笔记" : this.store.error ? "加载失败" : `${count} 篇${this.query ? "匹配笔记" : "子笔记"}`;
        badge.textContent = this.store.loading || this.store.error ? (this.store.loading ? "…" : "!") : String(count);
        badge.setAttribute("aria-label", label);
        badge.title = label;
    }

    visibleCards() {
        return this.store.visibleCards(this.query, this.cardLayout === "timeline" ? "updated" : this.store.sort);
    }

    renderCards() {
        this.hideContextMenu();
        this.observer?.disconnect();
        this.masonryObserver?.disconnect();
        this.cardNodes.clear();
        this.grid.replaceChildren();
        this.updateCardPagination(0);
        this.timelineGroups = this.cardLayout === "timeline" ? new Map() : null;
        this.renderStatus();
        if (this.store.loading) {
            for (let i = 0; i < 4; i++) {
                const skeleton = element("div", "ct-skeleton");
                skeleton.setAttribute("aria-hidden", "true");
                for (let j = 0; j < 5; j++) skeleton.append(element("span"));
                this.grid.append(skeleton);
            }
            return;
        }
        if (this.store.error) {
            const empty = this.empty("无法加载子笔记", this.store.error);
            const retry = button("重新加载", "b3-button");
            retry.addEventListener("click", () => this.store.refresh());
            empty.append(retry);
            this.grid.append(empty);
            return;
        }
        const docs = this.visibleCards();
        if (!docs.length) {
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
        this.appendCards(docs.slice(0, this.limit));
        this.updateCardPagination(docs.length);
    }

    appendCards(docs) {
        const groups = this.timelineGroups;
        const currentYear = new Date().getFullYear();
        for (const doc of docs) {
            const node = this.card(doc);
            const parent = groups ? this.timelineGroup(groups, documentUpdateTime(doc), currentYear) : this.grid;
            parent.append(node);
            if (this.root.dataset.layout === "masonry") this.masonryObserver.observe(node);
            if (this.observer) this.observer.observe(node);
            else this.store.hydrate(doc);
        }
    }

    loadMoreCards(limit = this.limit + CARD_PAGE_SIZE) {
        if (this.moreCards.hidden) return;
        const docs = this.visibleCards();
        const start = this.limit;
        this.limit = limit;
        this.appendCards(docs.slice(start, limit));
        this.updateCardPagination(docs.length);
    }

    updateCardPagination(total) {
        this.pageObserver?.unobserve(this.moreCards);
        this.moreCards.replaceChildren();
        const remaining = total - this.limit;
        this.moreCards.hidden = remaining <= 0;
        if (this.moreCards.hidden) return;
        if (this.pageObserver) this.pageObserver.observe(this.moreCards);
        else {
            const load = button(`继续显示（剩余 ${remaining} 篇）`, "b3-button b3-button--outline");
            load.addEventListener("click", () => this.loadMoreCards());
            this.moreCards.append(load);
        }
    }

    timelineGroup(groups, time, currentYear) {
        const date = time === null ? null : new Date(time);
        const year = date?.getFullYear();
        const month = date ? date.getMonth() + 1 : 0;
        const day = date?.getDate();
        const key = date
            ? `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
            : "undated";
        if (groups.has(key)) return groups.get(key);

        const group = element("section", "ct-timeline-group");
        const label = element("div", "ct-timeline-date");
        if (date) {
            const weekday = timelineWeekday.format(date);
            const stamp = element("time", "ct-timeline-stamp");
            stamp.dateTime = key;
            const detail = element("span", "ct-timeline-detail");
            detail.append(element("span", "", `${month}月`), element("span", "ct-timeline-divider", "/"), element("span", "", weekday));
            stamp.append(element("span", "ct-timeline-day", day), detail);
            if (year !== currentYear) stamp.append(element("span", "ct-timeline-year", year));
            label.append(stamp);
            group.setAttribute("aria-label", `${year}年${month}月${day}日，${weekday}`);
        } else {
            label.textContent = "日期未知";
            group.setAttribute("aria-label", "日期未知");
        }
        label.setAttribute("aria-hidden", "true");
        const cards = element("div", "ct-timeline-cards");
        group.append(label, cards);
        this.grid.append(group);
        groups.set(key, cards);
        return cards;
    }

    empty(headline, detail) {
        const node = element("div", "ct-empty");
        node.append(icon("iconFileText"), element("h3", "", headline), element("p", "", detail));
        return node;
    }

    card(doc) {
        const key = this.store.previewKey(doc);
        const article = element("article", "ct-card");
        article.dataset.docId = doc.id;
        article.dataset.previewKey = key;
        // Keep the action label available to assistive technology and tooltips,
        // while leaving the card header to display the document title only once.
        const main = button("", "ct-card-main");
        main.title = doc.title;
        main.setAttribute("aria-label", `打开笔记：${doc.title}`);
        const cover = element("div", "ct-card-cover");
        cover.hidden = true;
        const title = element("h3", "ct-card-title");
        title.append(documentIcon(doc), element("span", "ct-card-title-text", doc.title));
        const excerpt = element("p", "ct-card-excerpt", "正在读取正文摘要…");
        main.append(cover, title, excerpt);
        main.addEventListener("click", () => this.actions.open(doc.id));
        const footer = element("footer", "ct-card-footer");
        const date = element("time", "ct-card-date");
        const updateTime = documentUpdateTime(doc);
        if (updateTime !== null) {
            const value = new Date(updateTime);
            date.dateTime = value.toISOString();
            const day = value.getFullYear() === new Date().getFullYear()
                ? value.toLocaleDateString("zh-CN", {month: "short", day: "numeric"})
                : `${value.getFullYear()}/${value.getMonth() + 1}/${value.getDate()}`;
            const hour = String(value.getHours()).padStart(2, "0");
            const minute = String(value.getMinutes()).padStart(2, "0");
            date.append(
                element("span", "ct-card-date-label", day),
                element("span", "ct-card-clock", ` ${hour}:${minute}`),
            );
            date.title = "更新于 " + value.toLocaleString("zh-CN");
        }
        footer.append(date);
        const menu = button(`更多操作：${doc.title}`, "ct-button ct-card-menu");
        menu.textContent = "";
        menu.disabled = !doc.id;
        menu.setAttribute("aria-haspopup", "menu");
        menu.setAttribute("aria-expanded", "false");
        menu.addEventListener("click", event => this.showContextMenu(doc, event, menu));
        if (!this.mobile) article.addEventListener("contextmenu", event => this.showContextMenu(doc, event, menu));
        footer.append(menu);
        if (doc.subFileCount > 0) {
            const children = button(`${doc.subFileCount} 篇子笔记`, "ct-card-children");
            const label = element("span", "", `${doc.subFileCount} 篇`);
            label.append(element("span", "ct-card-children-suffix", "子笔记"));
            children.replaceChildren(label, icon("iconRight"));
            children.addEventListener("click", () => this.selectDoc(doc));
            footer.append(children);
        }
        const retry = button("重试摘要", "ct-card-retry");
        retry.hidden = true;
        retry.addEventListener("click", () => this.store.retryPreview(doc));
        const pin = element("span", "ct-card-pin");
        pin.setAttribute("role", "img");
        pin.setAttribute("aria-label", "已置顶");
        pin.hidden = !this.pinnedDocIds.has(doc.id);
        pin.append(icon("iconPin"));
        article.append(main, retry, footer, pin);
        this.cardNodes.set(key, {doc, article, excerpt, cover, retry, pin});
        this.updatePreview(key);
        return article;
    }

    updatePreview(key) {
        const record = this.cardNodes.get(key);
        const preview = this.store.previews.get(key);
        if (!record || !preview) return;
        record.excerpt.textContent = preview.error ? "摘要暂时不可读取" : preview.excerpt || "这篇笔记还没有正文";
        record.excerpt.classList.toggle("ct-card-excerpt--empty", Boolean(preview.error || !preview.excerpt));
        record.excerpt.classList.toggle("ct-card-excerpt--no-content", !preview.error && !preview.excerpt);
        record.retry.hidden = !preview.error;
        if (preview.error) record.retry.title = preview.error;
        if (preview.image && !record.cover.firstChild) {
            const image = element("img");
            image.alt = "";
            image.loading = "lazy";
            image.src = preview.image;
            image.addEventListener("error", () => { record.cover.hidden = true; });
            record.cover.replaceChildren(image);
            record.cover.hidden = false;
        }
    }

    async run(action) {
        try { await action(); }
        catch (error) { this.store.error = error.message; this.store.emit(); }
    }

    destroy() {
        this.destroyed = true;
        this.navigationAnimation?.cancel();
        this.unsubscribe();
        this.observer?.disconnect();
        this.layoutObserver.disconnect();
        this.masonryObserver?.disconnect();
        this.pageObserver?.disconnect();
        this.scrollbarCleanups.forEach(cleanup => cleanup());
        document.removeEventListener("click", this.onDocumentClick);
        document.removeEventListener("keydown", this.onDocumentKeydown);
        this.hideContextMenu();
        this.cardNodes.clear();
        this.root.replaceChildren();
        this.root.classList.remove("ct-workspace");
        this.root.removeAttribute("data-short-cards");
        this.root.removeAttribute("data-compact-layout");
        this.root.removeAttribute("data-compact-cards");
        delete this.root.dataset.cardDensity;
        delete this.root.dataset.host;
        delete this.root.dataset.treeVisible;
        delete this.root.dataset.layout;
    }
}
