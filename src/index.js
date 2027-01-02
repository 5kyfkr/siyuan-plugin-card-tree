import {Plugin, Setting, Dialog, Menu, confirm, getActiveEditor, getActiveTab, getAllEditor, getAllTabs, getFrontend, openDocTreeMenu, openEmoji, openInputDialog, openMobileFileById, openTab, showMessage} from "siyuan";
import {KernelAPI} from "./api.js";
import {DiaryService} from "./diary-service.js";
import {CardTreeStore, normalizeShelfItems, CARD_TITLE_LINES, MIN_CARD_HEIGHT, MAX_CARD_HEIGHT, MIN_FONT_SIZE, MAX_FONT_SIZE, MIN_TREE_ROW_SPACING, MAX_TREE_ROW_SPACING, MIN_CARD_ENTRY_DEPTH, MAX_CARD_ENTRY_DEPTH, LOCATE_MODE_LABELS, RECENT_DOC_LABELS, DEFAULT_RECENT_DOC_COUNT, MAX_RECENT_DOC_COUNT, TREE_SECTION_ORDER, TREE_SECTION_LABELS} from "./store.js";
import {CardTreeView} from "./view.js";
import {PLUGIN_ICON, PLUGIN_ICON_SYMBOL} from "./plugin-icon.js";
import {nativeTreeMenuDocument, nativeTreeSelection, requestNotebookUnlock} from "./native-tree.js";
import {NativeTreeHoverPreview} from "./hover-preview.js";
import {documentTabTarget, documentTabTargets} from "./tab-bookmarks.js";
import {ShelfDialog} from "./shelf-dialog.js";
import {executeShelfOperation, resolveShelfItems} from "./shelf-ops.js";
import {loadShelfState} from "./shelf-frame.js";
import {shelfCursorPlacement} from "./shelf-dnd.js";

const TAB_TYPE = "card-workspace";
const DOCK_TYPE = "child-cards";
const SETTINGS_FILE = "settings.json";
const NOTEBOOK_COMMANDS = new Set(["mount", "unmount", "closeBox", "removeBox", "opened-notebook", "lockNotebook", "unlockNotebook"]);
const TREE_COMMANDS = new Set([
    ...NOTEBOOK_COMMANDS,
    "create", "rename", "removeDoc", "removeDocByID", "removeDocs", "moveDocs",
    "renamenotebook", "boxDocFeatureChanged",
    "heading2doc", "li2doc", "createdailynote", "docsImported", "notebookIconChanged",
]);
const DIARY_TREE_COMMANDS = new Set(["createdailynote", "removeDoc", "removeDocByID", "removeDocs"]);
const TREE_SORT_GROUPS = [
    [["fileNameASC", 0, "文件名升序"], ["fileNameDESC", 1, "文件名降序"],
        ["fileNameNatASC", 4, "文件名自然升序"], ["fileNameNatDESC", 5, "文件名自然降序"]],
    [["createdASC", 9, "创建时间升序"], ["createdDESC", 10, "创建时间降序"],
        ["modifiedASC", 2, "修改时间升序"], ["modifiedDESC", 3, "修改时间降序"]],
    [["refCountASC", 7, "引用数升序"], ["refCountDESC", 8, "引用数降序"]],
    [["docSizeASC", 11, "文档大小升序"], ["docSizeDESC", 12, "文档大小降序"]],
    [["subDocCountASC", 13, "子文档数升序"], ["subDocCountDESC", 14, "子文档数降序"]],
    [["customSort", 6, "自定义排序"]],
];

function applyDocumentIcons(store, transactions) {
    if (!Array.isArray(transactions)) return false;
    const icons = new Map();
    let iconsOnly = true;
    for (const transaction of transactions) {
        if (!Array.isArray(transaction?.doOperations)) continue;
        for (const op of transaction.doOperations) {
            const attrs = op?.data;
            if (op?.action !== "updateAttrs" || !op.id || op.id !== op.rootID ||
                !attrs?.old || typeof attrs.old !== "object" || Array.isArray(attrs.old) ||
                !attrs?.new || typeof attrs.new !== "object" || Array.isArray(attrs.new) ||
                (attrs.new.icon != null && typeof attrs.new.icon !== "string") || attrs.old.icon === attrs.new.icon) {
                iconsOnly = false;
                continue;
            }
            // SiYuan omits icon from the new attributes when the user removes it.
            icons.set(op.id, attrs.new.icon || "");
            if (Object.keys({...attrs.old, ...attrs.new}).some(key =>
                key !== "icon" && attrs.old[key] !== attrs.new[key])) iconsOnly = false;
        }
    }
    if (!icons.size) return false;
    store.updateDocumentIcons(icons);
    return iconsOnly;
}

export default class CardTreePlugin extends Plugin {
    async onload() {
        this.views = new Map();
        this.disposed = false;
        this.followTabGeneration = 0;
        this.followTabTimer = null;
        this.storeStartPromise = null;
        this.pendingSettings = null;
        this.shelfDialog = null;
        this.shelfEdits = new Map();
        this.shelfTasks = new AbortController();
        this.pendingBookmarkSave = false;
        this.writeQueue = Promise.resolve();
        this.frontend = getFrontend();
        this.mobile = ["mobile", "browser-mobile"].includes(this.frontend);
        this.usesWorkspaceTab = !this.mobile && this.frontend !== "desktop-window";
        let settings = {};
        try { settings = await this.loadData(SETTINGS_FILE) || {}; }
        catch (error) { console.warn("[card-tree] Settings could not be loaded", error); }
        if (this.disposed) return;
        this.store = new CardTreeStore(new KernelAPI(), settings, (data, bookmarksChanged) => this.scheduleSave(data, bookmarksChanged));
        this.calendarDirty = {visible: false, lastMode: false, week: false, notebookId: false};
        this.calendarLocalVersions = {visible: 0, lastMode: 0, week: 0, notebookId: 0};
        this.unsubscribeSettingsSync = this.store.subscribe(change => {
            if (change.calendarSync) return;
            const mark = field => {
                this.calendarDirty[field] = true;
                this.calendarLocalVersions[field]++;
            };
            if (change.calendarVisibility) mark("visible");
            if (change.calendarMode) mark("lastMode");
            if (change.calendarView) mark("week");
            if (change.diarySettings) mark("notebookId");
            if (change.shelfAdded) for (const item of change.shelfAdded) this.shelfEdits.set(item.id, item);
            if (change.shelfRemoved) for (const id of change.shelfRemoved) this.shelfEdits.set(id, null);
        });
        this.diaryService = new DiaryService(this.store.api, () => this.store.diary, () => this.store.loadReadableNotebooks(),
            () => this.app?.appId || window.siyuan?.app?.appId || window.siyuan?.config?.appId || "");
        this.hoverPreview = new NativeTreeHoverPreview(this.store.api, this.eventBus);
        this.hoverPreview.setEnabled(!this.mobile && this.store.hoverPreviewEnabled);
        this.cardHeightDrafts = {cardHeight: this.store.cardHeight, compactCardHeight: this.store.compactCardHeight};
        this.setting = new Setting({
            width: this.mobile ? "94vw" : "720px",
            height: this.mobile ? "84vh" : "620px",
            confirmCallback: () => {
                this.store.setCardHeight(this.cardHeightDrafts.cardHeight);
                this.store.setCardHeight(this.cardHeightDrafts.compactCardHeight, true);
            },
        });
        const conditionalSwitches = new Map();
        const addSwitch = (title, description, checked, onChange, disabled = false, visible) => this.setting.addItem({
            title, description,
            createActionElement: () => {
                const input = document.createElement("input");
                input.className = "b3-switch";
                input.type = "checkbox";
                input.setAttribute("role", "switch");
                input.setAttribute("aria-label", title);
                input.checked = checked();
                input.disabled = disabled;
                if (visible) {
                    const updateVisibility = () => input.closest(".b3-label")?.classList.toggle("fn__none", !visible());
                    conditionalSwitches.set(title, updateVisibility);
                    // SiYuan wraps the returned control in its setting row synchronously.
                    queueMicrotask(updateVisibility);
                }
                input.addEventListener("change", () => {
                    onChange(input.checked);
                    conditionalSwitches.forEach(update => update());
                });
                return input;
            },
        });
        this.setting.addItem({
            title: "日记笔记本",
            description: "未指定时优先使用思源上次写日记的笔记本，其次使用唯一可用的笔记本。日记路径、模板和日期属性跟随思源设置。",
            createActionElement: () => this.createDiaryNotebookSetting(),
        });
        addSwitch("文档树悬停内容预览", "在原生文档信息提示中显示正文摘要和首张本地图片。默认开启，仅桌面鼠标悬停生效。",
            () => this.store.hoverPreviewEnabled, enabled => {
                this.store.setHoverPreviewEnabled(enabled);
                this.hoverPreview.setEnabled(!this.mobile && enabled);
            }, this.mobile);
        addSwitch("显示新建子文档按钮", "在「笔记本」分组的笔记本行和文档行显示加号，点击直接创建并打开空标题文档。桌面端悬停时显示，移动端常显。默认开启。",
            () => this.store.showCreateChildButton, enabled => this.store.setShowCreateChildButton(enabled));
        addSwitch("文档树自动跟随展开", "浏览卡片时，自动展开文档树中的上级路径并滚动到当前层级。默认关闭，仍可手动定位。",
            () => this.store.autoExpandTree, enabled => this.store.setAutoExpandTree(enabled));
        addSwitch("跟随当前页签展开文档树", "切换思源文档页签时，自动展开并定位对应的文档树路径，不切换卡片页或编辑器焦点。默认关闭。",
            () => this.store.followActiveTab, enabled => {
                this.store.setFollowActiveTab(enabled);
                if (enabled) this.scheduleActiveTabFollow(getActiveEditor(false)?.protyle);
                else this.cancelActiveTabFollow();
            });
        addSwitch("切换页签时恢复展开状态", "开启页签跟随后，切换文档时收起上次自动展开的路径，保留原先展开和手动展开的分支。默认开启。",
            () => this.store.restoreTreeAfterTabSwitch, enabled => this.store.setRestoreTreeAfterTabSwitch(enabled),
            false, () => this.store.followActiveTab);
        this.setting.addItem({
            title: "暂存架拖入正文时",
            description: "默认复制。复制或移动文档时，文档会成为子文档，并在落点插入引用。选择插入块引用时仅引用原文。",
            createActionElement: () => {
                const select = document.createElement("select");
                select.className = "b3-select";
                select.setAttribute("aria-label", "暂存架拖入正文时");
                for (const [value, label] of [["copy", "复制块"], ["move", "移动块"], ["ref", "插入块引用"]]) {
                    const option = document.createElement("option");
                    option.value = value;
                    option.textContent = label;
                    select.append(option);
                }
                select.value = this.store.shelfDropOperation;
                select.addEventListener("change", () => this.store.setShelfDropOperation(select.value));
                return select;
            },
        });
        this.setting.addItem({
            title: "卡片页进入层级",
            description: "设置点击普通文档后进入卡片页的最低层级。笔记本直属文档为第 1 层，低于设定层级时点击标题打开正文。开启思源“启用顶层笔记本文档”后，笔记本根行仍进入卡片页，可点击顶栏名称或从节点菜单打开笔记本正文。默认第 1 层。",
            createActionElement: () => {
                const select = document.createElement("select");
                select.className = "b3-select";
                select.setAttribute("aria-label", "卡片页进入层级");
                for (let depth = MIN_CARD_ENTRY_DEPTH; depth <= MAX_CARD_ENTRY_DEPTH; depth++) {
                    const option = document.createElement("option");
                    option.value = String(depth);
                    option.textContent = depth === 1 ? "第 1 层（笔记本直属）" : `第 ${depth} 层`;
                    select.append(option);
                }
                select.value = String(this.store.minCardEntryDepth);
                select.addEventListener("change", () => this.store.setMinCardEntryDepth(select.value));
                return select;
            },
        });
        this.setting.addItem({
            title: "当前文档定位方式",
            description: "侧栏和工作台的「定位当前文档」按钮、菜单及快捷键共用此设置。默认按「卡片页进入层级」定位，低于该层级时在文档树中高亮，达到或超过该层级时定位到卡片。",
            createActionElement: () => {
                const select = document.createElement("select");
                select.className = "b3-select";
                select.setAttribute("aria-label", "当前文档定位方式");
                for (const [value, label] of Object.entries(LOCATE_MODE_LABELS)) {
                    const option = document.createElement("option");
                    option.value = value;
                    option.textContent = label;
                    select.append(option);
                }
                select.value = this.store.locateMode;
                select.addEventListener("change", () => this.store.setLocateMode(select.value));
                return select;
            },
        });
        const heightRange = `范围 ${MIN_CARD_HEIGHT}–${MAX_CARD_HEIGHT} px。`;
        for (const [key, title, description] of [
            ["cardHeight", "卡片高度上限", "适用于桌面工作台和宽停靠面板。网格中每行按内容调整高度，超出上限的摘要会截短。"],
            ["compactCardHeight", "窄屏卡片高度上限", "适用于手机和窄停靠面板。卡片随内容调整，超出高度的摘要会截短。"],
        ]) {
            this.setting.addItem({
                title,
                description: description + heightRange,
                createActionElement: () => {
                    const input = document.createElement("input");
                    input.className = "b3-text-field";
                    input.type = "number";
                    input.min = String(MIN_CARD_HEIGHT);
                    input.max = String(MAX_CARD_HEIGHT);
                    input.step = "10";
                    this.cardHeightDrafts[key] = input.value = String(this.store[key]);
                    input.title = title + "（像素）";
                    input.addEventListener("input", () => { this.cardHeightDrafts[key] = input.value; });
                    return input;
                },
            });
        }
        this.setting.addItem({
            title: "卡片边线",
            description: "默认关闭。开启后可以选择边线颜色，适用于桌面和移动端。",
            createActionElement: () => {
                const controls = document.createElement("div");
                controls.className = "ct-border-settings";
                const toggle = document.createElement("input");
                toggle.className = "b3-switch";
                toggle.type = "checkbox";
                toggle.checked = this.store.cardBorderEnabled;
                toggle.setAttribute("aria-label", "显示卡片边线");
                const color = document.createElement("input");
                color.type = "color";
                color.value = this.store.cardBorderColor;
                color.disabled = !toggle.checked;
                color.setAttribute("aria-label", "卡片边线颜色");
                toggle.addEventListener("change", () => {
                    color.disabled = !toggle.checked;
                    this.store.setCardBorder(toggle.checked, color.value);
                });
                color.addEventListener("change", () => this.store.setCardBorder(toggle.checked, color.value));
                controls.append(toggle, color);
                return controls;
            },
        });
        this.setting.addItem({
            title: "最近文档",
            description: "使用思源的最近文档记录，按浏览时间或修改时间排列。",
            createActionElement: () => {
                const select = document.createElement("select");
                select.className = "b3-select";
                select.setAttribute("aria-label", "最近文档");
                for (const [value, label] of Object.entries(RECENT_DOC_LABELS)) {
                    const option = document.createElement("option");
                    option.value = value;
                    option.textContent = label;
                    select.append(option);
                }
                select.value = this.store.recentSort;
                select.addEventListener("change", () => this.store.setRecentSort(select.value));
                return select;
            },
        });
        this.setting.addItem({
            title: "最近文档数量",
            description: `设置「最近浏览」或「最近修改」的最多显示条数，范围 1–${MAX_RECENT_DOC_COUNT}，默认 ${DEFAULT_RECENT_DOC_COUNT} 条。`,
            createActionElement: () => {
                const input = document.createElement("input");
                input.className = "b3-text-field";
                input.type = "number";
                input.min = "1";
                input.max = String(MAX_RECENT_DOC_COUNT);
                input.step = "1";
                input.value = String(this.store.recentDocCount);
                input.setAttribute("aria-label", "最近文档数量");
                input.addEventListener("change", () => {
                    this.store.setRecentDocCount(input.value);
                    input.value = String(this.store.recentDocCount);
                });
                return input;
            },
        });
        this.setting.addItem({
            title: "侧栏分区",
            description: "调整置顶、最近、书签、笔记本的显示状态和顺序。",
            createActionElement: () => {
                const controls = document.createElement("div");
                controls.className = "ct-tree-section-settings";
                const rows = new Map();
                const sync = () => {
                    const order = this.store.treeSectionOrder;
                    for (const [name, row] of rows) {
                        row.querySelector("select").value = String(order.indexOf(name) + 1);
                        row.querySelector("input").checked = this.store.treeSectionVisibility[name];
                    }
                };
                const updateOrder = (name, value) => {
                    const next = [...this.store.treeSectionOrder];
                    const from = next.indexOf(name);
                    const to = Math.max(0, Math.min(next.length - 1, Number(value) - 1));
                    if (from !== to) [next[from], next[to]] = [next[to], next[from]];
                    this.store.setTreeSectionPreferences(next, this.store.treeSectionVisibility);
                    sync();
                };
                for (const name of TREE_SECTION_ORDER) {
                    const row = document.createElement("label");
                    row.className = "ct-tree-section-setting-row";
                    const title = document.createElement("span");
                    title.textContent = TREE_SECTION_LABELS[name];
                    const order = document.createElement("select");
                    order.className = "b3-select";
                    order.setAttribute("aria-label", TREE_SECTION_LABELS[name] + "顺序");
                    for (let index = 1; index <= TREE_SECTION_ORDER.length; index++) {
                        const option = document.createElement("option");
                        option.value = String(index);
                        option.textContent = String(index);
                        order.append(option);
                    }
                    order.addEventListener("change", () => updateOrder(name, order.value));
                    const visible = document.createElement("input");
                    visible.className = "b3-switch";
                    visible.type = "checkbox";
                    visible.setAttribute("role", "switch");
                    visible.setAttribute("aria-label", "显示" + TREE_SECTION_LABELS[name]);
                    visible.addEventListener("change", () => {
                        this.store.setTreeSectionPreferences(this.store.treeSectionOrder, {
                            ...this.store.treeSectionVisibility,
                            [name]: visible.checked,
                        });
                        sync();
                    });
                    row.append(title, order, visible);
                    rows.set(name, row);
                    controls.append(row);
                }
                sync();
                return controls;
            },
        });
        this.setting.addItem({
            title: "文档树行间距",
            description: `在默认行高上增减像素（${MIN_TREE_ROW_SPACING} 至 +${MAX_TREE_ROW_SPACING} px）。负值更紧凑，正值更宽松，0 恢复默认。`,
            createActionElement: () => {
                const input = document.createElement("input");
                input.className = "b3-text-field";
                input.type = "number";
                input.min = String(MIN_TREE_ROW_SPACING);
                input.max = String(MAX_TREE_ROW_SPACING);
                input.step = "1";
                input.value = String(this.store.treeRowSpacing);
                input.setAttribute("aria-label", "文档树行间距（像素）");
                input.addEventListener("change", () => {
                    this.store.setTreeRowSpacing(input.value);
                    input.value = String(this.store.treeRowSpacing);
                });
                return input;
            },
        });
        this.setting.addItem({
            title: "卡片标题行数",
            description: "自动模式根据卡片密度和高度决定标题的最大行数。",
            createActionElement: () => {
                const select = document.createElement("select");
                select.className = "b3-select";
                select.setAttribute("aria-label", "卡片标题行数");
                for (const value of CARD_TITLE_LINES) {
                    const option = document.createElement("option");
                    option.value = value;
                    option.textContent = value === "auto" ? "自动" : value + " 行";
                    select.append(option);
                }
                select.value = this.store.cardTitleLines;
                select.addEventListener("change", () => this.store.setCardTitleLines(select.value));
                return select;
            },
        });
        for (const mobile of [false, true]) {
            const title = mobile ? "移动端字号" : "桌面端字号";
            this.setting.addItem({
                title,
                description: mobile ? "调整移动侧栏和全屏工作台的卡片与文档树字号。" : "调整桌面工作台和停靠面板的卡片与文档树字号。",
                createActionElement: () => {
                    const select = document.createElement("select");
                    select.className = "b3-select";
                    select.setAttribute("aria-label", title);
                    for (let size = MIN_FONT_SIZE; size <= MAX_FONT_SIZE; size++) {
                        const option = document.createElement("option");
                        option.value = String(size);
                        option.textContent = size + " px";
                        select.append(option);
                    }
                    select.value = String(mobile ? this.store.mobileFontSize : this.store.desktopFontSize);
                    select.addEventListener("change", () => this.store.setFontSize(mobile, select.value));
                    return select;
                },
            });
        }
        this.addIcons(PLUGIN_ICON_SYMBOL);
        const plugin = this;
        if (this.usesWorkspaceTab) {
            this.addTab({
                type: TAB_TYPE,
                init() { plugin.mountWorkspaceTab(this); },
            });
        }
        this.addDock({
            type: DOCK_TYPE,
            data: {},
            config: {
                position: "RightTop", size: {width: 420, height: 500},
                icon: PLUGIN_ICON, title: "卡片文档树", hotkey: "", index: 0, show: true,
            },
            init() { plugin.mount(this.element, "dock"); },
            destroy() { plugin.unmount(this.element); },
        });
        this.addTopBar({icon: PLUGIN_ICON, title: "打开卡片文档树", position: "right", callback: () => this.openWorkspace()});
        this.addCommand({langKey: "openCardTree", langText: "打开卡片文档树页签", callback: () => this.openWorkspace()});
        this.addCommand({langKey: "locateCurrentDocument", langText: "定位当前文档", callback: () => this.locateCurrentDocument()});
        this.addCommand({langKey: "focusDocumentTree", langText: this.i18n?.focusDocumentTree || "聚焦到当前文档",
            hotkey: "⌥⌘J", callback: context => this.focusCurrentDocument(context)});
        // SiYuan dispatches shortcuts on keydown but omits the event from the command context.
        this.onShortcutKeydown = event => { this.shortcutRepeating = event.repeat; };
        window.addEventListener("keydown", this.onShortcutKeydown, true);
        this.onNativeClick = event => {
            if (event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !this.views.size) return;
            const selection = nativeTreeSelection(event.target);
            if (selection) this.store.select(selection);
        };
        this.onWS = event => {
            if (this.disposed) return;
            const cmd = event.detail?.cmd;
            if (NOTEBOOK_COMMANDS.has(cmd)) return this.onSync();
            const data = event.detail?.data;
            // The store outlives the last view. Mixed transactions still need the preview refresh below.
            if (cmd === "transactions" && applyDocumentIcons(this.store, data)) return;
            if (cmd === "transactions" || TREE_COMMANDS.has(cmd)) this.hoverPreview.invalidate();
            if (DIARY_TREE_COMMANDS.has(cmd)) this.refreshDiaryViews({force: true});
            if (!this.views.size && !this.shelfDialog) return;
            if (cmd === "docSortModeChanged" || cmd === "filetreeSortChanged" || cmd === "sort") {
                // Manual reordering reports the parent directory; sort modes report a document path.
                const path = data?.parentPath || data?.path || "/";
                const parent = path === "/" || path.endsWith(".sy") ? path : path + ".sy";
                return this.store.refreshTreeOrder(data?.box || data?.notebook, parent, !data?.parentPath);
            }
            if (TREE_COMMANDS.has(cmd)) this.scheduleRefresh();
            else if (cmd === "settingChanged" && ["fileTree", "*"].includes(event.detail.data?.namespace)) {
                this.syncTreeSettings();
            } else if (cmd === "transactions") {
                clearTimeout(this.contentTimer);
                this.contentTimer = setTimeout(() => {
                    if (!this.disposed && !this.store.loading) this.store.invalidatePreviews();
                }, 1800);
            }
        };
        this.onSync = () => {
            this.hoverPreview.invalidate();
            this.shelfDialog?.choose(null);
            this.shelfDialog?.render();
            // The shared store survives closing the last view, including the mobile workspace.
            if (this.store.started || this.views.size) this.scheduleRefresh();
        };
        this.onRecentDoc = () => {
            if (!this.views.size) return;
            clearTimeout(this.recentTimer);
            // SiYuan records the view asynchronously after switching editors.
            this.recentTimer = setTimeout(() => this.store.loadRecentDocs(), 500);
        };
        this.onSwitchProtyle = ({detail} = {}) => this.scheduleActiveTabFollow(detail?.protyle);
        this.eventBus.on("loaded-protyle-static", this.onRecentDoc);
        this.eventBus.on("switch-protyle", this.onRecentDoc);
        this.eventBus.on("switch-protyle", this.onSwitchProtyle);
        this.onBlockMenu = ({detail}) => this.addBlockBookmarkMenu(detail);
        this.eventBus.on("click-blockicon", this.onBlockMenu);
        this.onDocumentMenu = ({detail}) => this.addBookmarkMenu(detail?.menu, detail?.data?.rootID, "文档");
        this.eventBus.on("click-editortitleicon", this.onDocumentMenu);
        this.eventBus.on("ws-main", this.onWS);
        this.onSyncEnd = () => {
            this.onSync();
            return this.onDataChanged();
        };
        this.eventBus.on("sync-end", this.onSyncEnd);
        this.onWindowFocus = () => { if (this.views.size || this.shelfDialog) void this.onDataChanged(); };
        window.addEventListener("focus", this.onWindowFocus);
        this.eventBus.on("opened-notebook", this.onSync);
        this.eventBus.on("closed-notebook", this.onSync);
        document.addEventListener("click", this.onNativeClick, true);
        this.lastTabContextHeader = null;
        this.onTabContextMenu = event => {
            if (this.mobile) return;
            // Remember which tab was right-clicked before SiYuan builds its menu.
            this.lastTabContextHeader = event.target?.closest?.('[data-type="tab-header"]') || null;
        };
        window.addEventListener("contextmenu", this.onTabContextMenu, true);
        this.onCommonMenuOpen = ({detail} = {}) => {
            if (detail?.name !== "tab") return;
            try {
                this.addTabMenuItems(detail.menu, this.lastTabContextHeader);
            } catch (error) {
                console.warn("[card-tree] Could not extend the tab menu", error);
            }
        };
        this.eventBus.on("common-menu-open", this.onCommonMenuOpen);
        const configuredShelfState = settings?.shelfState && typeof settings.shelfState.visible === "boolean"
            ? this.store.shelfState : loadShelfState();
        if (configuredShelfState) this.store.setShelfState(configuredShelfState.visible, configuredShelfState.minimized);
        const shelfState = this.store.shelfState;
        if (!this.disposed && shelfState.visible) {
            // Start the shared store before restoring the shelf so its rows resolve against readable notebooks.
            this.storeStartPromise ||= this.store.start();
            this.toggleShelf(true, {minimized: shelfState.minimized});
        }
    }

    addTabMenuItems(menuElement, header) {
        if (this.disposed || !menuElement) return;
        const menu = window.siyuan?.menus?.menu;
        if (!menu?.element || menu.element !== menuElement || typeof menu.addItem !== "function") return;
        const tabs = getAllTabs?.("Editor") || [];
        const tab = header?.isConnected ? tabs.find(item => item.id === header.dataset.id) : null;
        const current = documentTabTarget(tab);
        const all = documentTabTargets(tabs);
        if (!all.length) return;
        if (menuElement.querySelector('[data-id="card-tree-tab-bookmark-current"], [data-id="card-tree-tab-bookmark-all"]')) return;

        const makeTargets = (documents, scope) => {
            const items = this.store.bookmarkGroups.map(group => {
                const missing = documents.some(doc => !group.docs.includes(doc.id));
                return {
                    id: `card-tree-tab-bookmark-${scope}-${group.id}`,
                    icon: group.icon || "iconFolder",
                    label: this.store.bookmarkPathTitle(group.id).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
                    disabled: !missing,
                    click: () => this.addTabDocumentsToBookmark(group.id, documents),
                };
            });
            if (items.length) items.push({type: "separator"});
            items.push({
                id: `card-tree-tab-bookmark-create-${scope}`,
                label: "新建书签组并添加…",
                icon: "iconAdd",
                click: () => this.createBookmarkGroupForTabs(documents),
            });
            return items;
        };
        menu.addItem({type: "separator", id: "card-tree-tab-bookmark-divider"});
        if (current) {
            menu.addItem({
                id: "card-tree-tab-bookmark-current",
                label: "添加到书签",
                icon: "iconBookmark",
                submenu: makeTargets([current], "current"),
            });
        }
        menu.addItem({
            id: "card-tree-tab-bookmark-all",
            label: "全部添加到书签",
            icon: "iconBookmark",
            submenu: makeTargets(all, "all"),
        });
        if (current) {
            menu.addItem({
                id: "card-tree-tab-shelf",
                label: "添加到暂存架",
                icon: "iconInbox",
                click: () => this.addShelfItems([current], {asDocuments: true}),
            });
        }
    }

    async addTabDocumentsToBookmark(groupId, documents) {
        try {
            this.storeStartPromise ||= this.store.start();
            await this.storeStartPromise;
            if (this.disposed) return;
            const group = this.store.bookmarkGroup(groupId);
            if (!group) throw new Error("这个书签组已不存在，请重新打开页签菜单");
            const added = this.store.addBookmarks(groupId, documents.map(doc => doc.id));
            if (!this.store.treeSections.bookmarks) this.store.toggleTreeSection("bookmarks");
            showMessage(added ? `已添加 ${added} 篇文档到书签组` : "这些文档已在此书签组中", 2500, "info");
        } catch (error) {
            if (!this.disposed) showMessage("添加到插件书签失败：" + error.message, 4000, "error");
        }
    }

    async addShelfItems(items, {asDocuments = false} = {}) {
        try {
            await this.storeStartPromise;
            if (this.disposed) return;
            // The tab menu also works before any card tree view has started.
            const notebooks = this.store.started ? this.store.notebooks : await this.store.loadReadableNotebooks();
            const resolved = await resolveShelfItems(this.store.api, items, this.shelfTasks.signal, notebooks);
            const valid = resolved.filter(item => !item.unavailable);
            if (!valid.length) throw new Error("内容不可用，请检查笔记本是否已解锁");
            // A lazy editor tab can identify a focused block instead of the document root.
            const added = this.store.addShelfItems(asDocuments ? valid.map(item => ({id: item.info.rootID, kind: "doc"})) : valid);
            const skipped = resolved.length - valid.length;
            const message = added ? `已添加 ${added} 项到暂存架` : "这些内容已在暂存架中";
            showMessage(message + (skipped ? `，跳过 ${skipped} 项不可读内容` : ""), 2500, "info");
        } catch (error) {
            if (!this.disposed) showMessage("添加到暂存架失败：" + error.message, 4000, "error");
        }
    }

    toggleShelf(open, {minimized = false} = {}) {
        if (this.disposed) return;
        const visible = open ?? !this.shelfDialog?.visible;
        if (this.shelfDialog) {
            if (!visible) {
                // Hiding the shelf also dismisses an operation menu or confirmation
                // that is anchored to its contents.
                this.shelfPrompt?.abort();
                this.shelfPrompt = null;
                this.shelfMenu?.close();
            }
            // An explicit open comes from drag hover and reveals the full panel.
            if (open === true) this.shelfDialog.expand();
            else this.shelfDialog.setVisible(visible);
            this.shelfDialog.sync();
            return;
        }
        if (!visible) return;
        const syncToggles = () => {
            for (const view of this.views.values()) view.syncShelfToggle();
        };
        this.shelfDialog = new ShelfDialog(Dialog, this.store, {
            ready: this.storeStartPromise,
            mobile: this.mobile,
            minimized,
            onVisibilityChange: syncToggles,
            onStateChange: state => this.store.setShelfState(state.visible, state.minimized),
            current: () => this.currentBookmarkDocumentId(),
            open: id => this.openDocument(id),
            openBlock: id => this.openBookmarkBlock(id),
            add: items => this.addShelfItems(items),
            place: (...args) => this.requestShelfPlacement(...args),
            menu: (...args) => this.openShelfMenu(...args),
            bookmark: (group, ids) => this.store.addBookmarks(group, ids),
            editorId: node => getAllEditor?.()?.find(editor => editor?.protyle?.wysiwyg?.element === node)?.protyle.block?.rootID,
            busy: () => this.shelfBusy || Boolean(this.shelfPrompt),
            closed: () => {
                this.shelfDialog = null;
                this.shelfPrompt?.abort();
                this.shelfPrompt = null;
                this.shelfMenu?.close();
                syncToggles();
            },
        });
        syncToggles();
    }

    openShelfMenu(items, targetId, position) {
        if (!items.length || !targetId || this.disposed || this.shelfBusy || this.shelfPrompt) return;
        if (position?.target?.matches?.(".protyle-wysiwyg")) {
            return this.requestShelfPlacement(items, targetId, this.store.shelfDropOperation, false, position);
        }
        this.shelfMenu?.close();
        const menu = this.shelfMenu = new Menu("card-tree-shelf-actions", () => {
            if (this.shelfMenu === menu) this.shelfMenu = null;
        }, true);
        for (const [operation, label, icon] of [
            ["copy", "复制到这里", "iconCopy"], ["move", "移动到这里", "iconMove"], ["ref", "插入块引用", "iconLink"],
        ]) {
            menu.addItem({label, icon, click: () => this.requestShelfPlacement(items, targetId, operation, false, position)});
        }
        menu.open(position);
    }

    async requestShelfPlacement(items, targetId, operation, includeChildren = false, position) {
        if (this.disposed || this.shelfBusy || this.shelfPrompt || !items.length || !targetId) return;
        const move = operation === "move";
        const docs = items.filter(item => item.kind !== "block");
        const cursor = position ? null : shelfCursorPlacement(node =>
            getAllEditor?.()?.find(editor => editor?.protyle?.wysiwyg?.element === node)?.protyle.block?.rootID);
        const location = position?.location || (cursor?.editorId === targetId ? cursor : undefined);
        const place = (copyChildren = includeChildren) => this.placeShelfItems(items, targetId, operation, copyChildren, location);
        if (!move && (operation !== "copy" || !docs.length)) return place();
        const api = this.store.api;
        const {signal} = this.shelfPrompt = new AbortController();
        this.shelfDialog?.sync();
        const [target, metadata] = await Promise.all([
            api.blockInfo(targetId, signal).catch(() => null),
            move ? null : api.docsInfo(docs.map(item => item.id), signal).catch(() => null),
        ]);
        const finish = callback => {
            if (signal.aborted || this.shelfPrompt?.signal !== signal) return;
            this.shelfPrompt = null;
            this.shelfDialog?.sync();
            if (!this.disposed && this.shelfDialog) return callback?.();
        };
        if (signal.aborted || this.disposed || !this.shelfDialog) return;
        if (!target || target.rootID !== targetId) return finish(() => showMessage("请选择可读取的目标文档", 3000, "error"));
        if (!move && docs.every(item => metadata?.get(item.id)?.subFileCount === 0)) return finish(place);
        const text = document.createElement("span");
        text.textContent = "将 " + items.length + " 项放到「" + (target.rootTitle || "未命名文档") + "」。" +
            (move ? "原位置将不再保留。" : "");
        if (docs.length) {
            text.textContent += move ? "文档及其下级文档将一起移入目标文档下。" : "副本将成为目标的子文档。";
            if (location) text.textContent += "同时在正文指定位置插入子文档引用。";
        }
        if (items.length > docs.length) text.textContent += location ? "块将插入指定位置。" : "块将追加到文末。";
        const prompt = confirm(move ? "确认移动" : "复制文档", text.innerHTML, () => finish(place), () => finish(), false,
            move ? undefined : {label: "同时复制子文档", callback: () => finish(() => place(true))}, move ? "移动" : "不含子文档");
        signal.addEventListener("abort", () => prompt?.destroy?.(), {once: true});
    }

    async placeShelfItems(items, targetId, operation, includeChildren = false, position) {
        if (this.disposed || this.shelfBusy) return;
        this.shelfBusy = true;
        this.shelfDialog?.sync();
        let completed = [];
        let refresh = false;
        try {
            if (window.siyuan?.config?.readonly) throw new Error("当前工作空间为只读模式");
            const notebooks = await this.store.loadReadableNotebooks();
            const current = new Set(this.store.shelfItems.map(item => item.id));
            if (items.some(item => !current.has(item.id))) throw new Error("暂存内容已变化，请重新选择");
            completed = await executeShelfOperation({
                api: this.store.api, items, targetId, operation, notebooks, includeChildren, position, signal: this.shelfTasks.signal,
            });
            refresh = true;
            const label = {copy: "已复制", move: "已移动", ref: "已插入块引用"}[operation];
            if (!this.disposed) showMessage(label + " " + completed.length + " 项", 2500, "info");
        } catch (error) {
            completed = error.completed || [];
            refresh = Boolean(error.completed);
            const prefix = completed.length ? `已完成 ${completed.length} 项，后续操作失败：` : "暂存架操作失败：";
            if (!this.disposed) showMessage(prefix + error.message, 6000, "error");
        } finally {
            this.shelfBusy = false;
            if (!this.disposed) {
                if (operation === "move" && completed.length) this.store.removeShelfItems(completed);
                if (refresh) this.scheduleRefresh();
                this.shelfDialog?.sync();
            }
        }
    }

    createBookmarkGroupForTabs(documents) {
        openInputDialog({
            title: "新建书签组并添加文档",
            placeholder: "输入书签组名称",
            confirmText: "创建并添加",
            onConfirm: async (value, dialog) => {
                const name = String(value || "").trim();
                if (!name || this.disposed) return;
                try {
                    this.storeStartPromise ||= this.store.start();
                    await this.storeStartPromise;
                    if (this.disposed) return;
                    const group = this.store.createBookmarkGroup(name);
                    const added = this.store.addBookmarks(group.id, documents.map(doc => doc.id));
                    if (!this.store.treeSections.bookmarks) this.store.toggleTreeSection("bookmarks");
                    dialog.destroy();
                    showMessage(`已创建书签组并添加 ${added} 篇文档`, 2500, "info");
                } catch (error) {
                    if (!this.disposed) showMessage("创建书签组失败：" + error.message, 4000, "error");
                }
            },
        });
    }

    onLayoutReady() {
        if (this.disposed || !this.usesWorkspaceTab) return;
        for (const tab of this.getOpenedTab()[TAB_TYPE] || []) this.mountWorkspaceTab(tab);

        // Saved tabs can have a visible header before SiYuan creates their model.
        const modelType = this.name + TAB_TYPE;
        for (const header of document.querySelectorAll('.layout-tab-bar [data-type="tab-header"][data-initdata]')) {
            if (!header.dataset.initdata.includes(modelType)) continue;
            let saved;
            try { saved = JSON.parse(header.dataset.initdata); }
            catch { continue; }
            if (saved?.instance !== "Custom" || saved.customModelType !== modelType) continue;
            this.syncWorkspaceTabIcon(header);
            if (header.matches(".layout__wnd--active .layout-tab-bar .item--focus")) header.click();
        }
    }

    mountWorkspaceTab(model) {
        const root = model?.element;
        if (!root || this.disposed) return;
        if (model.tab) {
            model.tab.icon = PLUGIN_ICON;
            this.syncWorkspaceTabIcon(model.tab.headElement);
        }
        if (this.views.has(root)) return;
        this.mount(root, "tab");
        // A retained model still points to the old plugin's cleanup callback.
        model.destroy = () => this.unmount(root);
    }

    syncWorkspaceTabIcon(header) {
        const use = header?.querySelector(":scope > svg use");
        if (!use) return;
        const icon = "#" + PLUGIN_ICON;
        use.setAttribute("href", icon);
        use.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", icon);
    }

    createDiaryNotebookSetting() {
        const wrapper = document.createElement("div");
        wrapper.className = "fn__flex";
        const select = document.createElement("select");
        select.className = "b3-select fn__flex-1";
        select.setAttribute("aria-label", "日记笔记本");
        select.addEventListener("change", () => {
            if (select.value) this.store.setDiarySettings({notebookId: select.value});
        });
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "b3-button b3-button--outline";
        retry.textContent = "重试";
        wrapper.append(select, retry);

        const load = async () => {
            retry.classList.add("fn__none");
            select.title = "";
            select.disabled = true;
            select.replaceChildren(new window.Option("正在读取笔记本…", ""));
            try {
                const notebooks = await this.store.loadReadableNotebooks();
                const selected = this.diaryService.notebookId(notebooks);
                select.replaceChildren();
                if (!selected) {
                    let prompt = "请选择日记笔记本";
                    if (!notebooks.length) prompt = "请先打开或解锁笔记本";
                    else if (this.store.diary.notebookId) prompt = "当前笔记本不可用，请重新选择";
                    const placeholder = new window.Option(prompt, "");
                    placeholder.disabled = true;
                    select.append(placeholder);
                }
                for (const {name, id} of notebooks) select.append(new window.Option(name, id));
                select.value = selected;
                select.disabled = !notebooks.length;
                retry.classList.toggle("fn__none", Boolean(notebooks.length));
            } catch (error) {
                select.replaceChildren(new window.Option("读取笔记本失败", ""));
                select.title = error.message;
                retry.classList.remove("fn__none");
            }
        };
        retry.addEventListener("click", load);
        load();
        return wrapper;
    }

    mount(root, host) {
        if (!root || this.disposed || this.views.has(root)) return;
        let view;
        view = new CardTreeView(root, this.store, {
            open: (id, mainPane) => this.openDocument(id, mainPane),
            unlockNotebook: id => {
                if (!requestNotebookUnlock(id)) showMessage("请在思源原生文档树中解锁此笔记本", 3500, "info");
            },
            openBlock: (id, mainPane) => this.openBookmarkBlock(id, mainPane),
            addShelfItems: items => this.addShelfItems(items),
            shelfMenu: (...args) => this.openShelfMenu(...args),
            toggleShelf: open => this.toggleShelf(open),
            shelfVisible: () => this.shelfDialog?.visible,
            toggleCalendar: visible => this.store.setCalendarVisible(visible),
            calendarPrototype: this.store.calendar.enabled ? {
                mode: this.store.calendar.lastMode,
                week: this.store.calendar.week,
                onLoad: ({start, end, force, mode}) => {
                    if (!this.store.calendar.visible) return;
                    return this.diaryService.loadRange(start, end, {signal: this.store.controller.signal, force, mode});
                },
                onOpen: async (key, notebook, {created = false, doc} = {}) => {
                    const target = created && doc?.id ? doc :
                        await this.diaryService.createDiary(new Date(key + "T12:00:00"), this.store.controller.signal);
                    if (!target?.id) throw new Error("无法定位该日期的日记文档");
                    this.openDocument(target.id);
                    const wasCreated = created || target.id !== doc?.id;
                    if (wasCreated) this.scheduleRefresh();
                    return {doc: target, created: wasCreated};
                },
                onCreate: key => this.diaryService.createDiary(new Date(key + "T12:00:00"), this.store.controller.signal),
                onActivitySelect: async key => {
                    const items = await this.diaryService.activityDocuments(new Date(key + "T12:00:00"), this.store.controller.signal);
                    this.store.setCalendarActivity(items, key);
                },
                onActivityClear: () => this.store.clearCalendarActivity(true),
                onModeChange: mode => {
                    this.store.setCalendarMode(mode);
                    if (mode === "diary") this.store.clearCalendarActivity(true);
                },
                onViewChange: week => this.store.setCalendarWeek(week),
                onError: error => {
                    if (!this.disposed && this.store.calendar.visible && error.name !== "AbortError") {
                        showMessage("日历加载失败：" + error.message, 4000, "error");
                    }
                },
            } : undefined,
            pickBookmarkIcon: typeof openEmoji === "function" ? (position, selectedCB) => openEmoji({
                position, selectedCB,
            }) : undefined,
            workspace: () => this.openWorkspace(),
            settings: () => this.openSetting(),
            currentDocumentId: () => this.currentBookmarkDocumentId(),
            confirmBookmarkGroupRemoval: remove => confirm("删除书签组", "将移除此组及下级分组的书签记录，不会删除原文档或块。", remove),
            locate: () => this.locateCurrentDocument(view),
            rename: doc => this.renameDocument(doc),
            delete: doc => this.confirmDeleteDocument(doc),
            notice: message => showMessage(message, 2500, "info"),
            error: error => showMessage(error.message, 5000, "error"),
            menuError: error => showMessage("无法打开文档菜单：" + error.message, 3500, "error"),
            openTreeSortMenu: trigger => this.openTreeSortMenu(view, trigger),
            pin: async (doc, pinned) => {
                try { await this.store.setPinned(doc, pinned); }
                catch (error) { showMessage((pinned ? "置顶失败：" : "取消置顶失败：") + error.message, 3500, "error"); }
            },
            nativeMenu: typeof openDocTreeMenu === "function" ? (doc, position) => openDocTreeMenu({
                position,
                items: [{notebookId: doc.notebookId, id: doc.id || undefined}],
            }) : undefined,
            rebuildIndex: () => this.rebuildDataIndex(),
            createNotebook: () => this.createNotebook(),
            createEncryptedNotebook: () => this.createEncryptedNotebook(),
        }, host, this.mobile);
        this.views.set(root, view);
        this.storeStartPromise ||= this.store.start();
        if (this.views.size === 1 && this.store.followActiveTab) {
            this.scheduleActiveTabFollow(getActiveEditor(false)?.protyle);
        }
        Promise.resolve(this.storeStartPromise).then(() => {
            this.watchPinnedDocs();
            view.restoreBookmarkGroup();
        });
    }

    openTreeSortMenu(view, trigger) {
        const sortMode = window.siyuan?.config?.fileTree?.sort;
        if (!this.store.selection || window.siyuan?.config?.readonly) return;
        this.treeSortMenu?.close();
        let menu;
        menu = new Menu("card-tree-sort", () => {
            if (this.treeSortMenu === menu) this.treeSortMenu = null;
        }, true);
        this.treeSortMenu = menu;
        const languages = window.siyuan?.languages || {};
        const addOption = ([key, mode, fallback]) => menu.addItem({
            id: key,
            label: languages[key] || fallback,
            iconHTML: "",
            checked: sortMode === mode,
            click: () => view.run(() => this.store.setGlobalTreeSortMode(mode)),
        });
        TREE_SORT_GROUPS.forEach((group, index) => {
            if (index) menu.addItem({type: "separator"});
            group.forEach(addOption);
        });
        const bounds = trigger.getBoundingClientRect();
        menu.open({x: bounds.left, y: bounds.bottom, w: bounds.width, h: bounds.height, target: trigger});
    }

    currentBookmarkDocumentId() {
        const active = getActiveEditor(false)?.protyle?.block?.rootID;
        if (active) return active;
        // A custom workspace tab can be active while the document tabs are still open.
        let latestId;
        let latestTime = 0;
        for (const editor of getAllEditor?.() || []) {
            const protyle = editor?.protyle;
            const time = Number(protyle?.model?.parent?.headElement?.dataset?.activetime);
            const id = protyle?.block?.rootID;
            if (id && time > latestTime) {
                latestId = id;
                latestTime = time;
            }
        }
        return latestId;
    }

    scheduleActiveTabFollow(protyle) {
        clearTimeout(this.followTabTimer);
        this.followTabTimer = null;
        const generation = ++this.followTabGeneration;
        const target = {id: protyle?.block?.rootID, notebookId: protyle?.notebookId};
        if (this.disposed || !this.store?.followActiveTab || !this.views.size || !target.id || !target.notebookId) return;
        this.followTabTimer = setTimeout(() => {
            this.followTabTimer = null;
            void this.followActiveTabDocument(target, generation);
        }, 120);
    }

    cancelActiveTabFollow() {
        clearTimeout(this.followTabTimer);
        this.followTabTimer = null;
        this.followTabGeneration++;
    }

    async followActiveTabDocument(target, generation) {
        try {
            await this.storeStartPromise;
            if (this.disposed || !this.store.followActiveTab || generation !== this.followTabGeneration) return;
            const isCurrent = () => !this.disposed && this.store.followActiveTab && generation === this.followTabGeneration;
            const doc = await this.store.locateDocument(target.id, target.notebookId, {treeOnly: true, followTab: true, isCurrent});
            if (!doc || this.disposed || !this.store.followActiveTab || generation !== this.followTabGeneration) return;
            for (const view of this.views.values()) view.focusTreeDocument(doc, {focus: false});
        } catch (error) {
            if (!this.disposed && error?.name !== "AbortError") console.warn("[card-tree] Could not follow the active tab", error);
        }
    }

    treeFocusTarget(views, context) {
        const menuView = views.find(view => view.treeMenuDoc);
        if (menuView) {
            const doc = menuView.treeMenuDoc;
            menuView.hideContextMenu();
            return {doc, view: menuView};
        }
        const menu = window.siyuan?.menus?.menu;
        const nativeDoc = nativeTreeMenuDocument(menu);
        if (nativeDoc) {
            menu.remove();
            return {doc: nativeDoc};
        }
        if (this.store.treeFocusRoot && views.some(view => view.treeVisible)) return {exit: true};

        const tab = getActiveTab?.();
        const active = document.activeElement;
        // A visible dock shares the selection with the workspace, even while typing in an editor.
        if (context?.focus !== "editor" && !active?.closest(".protyle")) {
            const panel = context?.dock || document.querySelector(".layout__tab--active");
            const view = views.find(item => item.root.contains(active)) ||
                views.find(item => panel ? panel.contains(item.root) :
                    tab?.panelElement?.contains(item.root) || tab?.model?.element === item.root ||
                    item.root.dataset.host === "dialog" || item.root.dataset.host === "mobile");
            if (view && !(view.narrowView && view.treeVisible) && !view.bookmarkGroupId &&
                !this.store.calendarActivity && this.store.selection?.id) {
                return {doc: this.store.selection, view, cards: true};
            }
        }
        const protyle = context?.protyle || (tab ? tab.model?.editor?.protyle : getActiveEditor(false)?.protyle);
        if (protyle?.block?.rootID) {
            return {doc: {id: protyle.block.rootID, notebookId: protyle.notebookId, title: protyle.title?.content}};
        }
    }

    visibleViews() {
        return [...this.views.values()].filter(({root}) => root.isConnected &&
            !root.closest("[hidden], .fn__none, [inert]") &&
            // SiYuan sets the target opacity before the floating panel finishes sliding off screen.
            root.closest(".layout--float")?.style.opacity !== "0" &&
            root.checkVisibility?.({checkOpacity: true, checkVisibilityCSS: true}) !== false);
    }

    async focusCurrentDocument(context) {
        if (this.disposed || (context?.source === "shortcut" && this.shortcutRepeating)) return;
        const views = this.visibleViews();
        const target = this.treeFocusTarget(views, context);
        if (target?.exit) {
            this.cancelActiveTabFollow();
            this.store.exitTreeFocus();
            return;
        }
        if (!target || target.doc.id === target.doc.notebookId) {
            showMessage("当前没有可聚焦的文档", 2500, "info");
            return;
        }
        const view = target.view || views.find(item => item.dock) || views[0];
        this.cancelActiveTabFollow();
        try {
            this.storeStartPromise ||= this.store.start();
            await this.storeStartPromise;
            if (this.disposed || view?.destroyed) return;
            const focused = await this.store.focusDocumentTree(target.doc, {selectDocument: Boolean(view) && !target.cards && !view.dock});
            if (this.disposed || view?.destroyed) return;
            if (!focused) {
                showMessage("未能聚焦，请确认文档所在笔记本已打开且已解锁", 3500, "info");
                return;
            }
            if (view && !view.treeVisible) view.setTreeVisible(true);
        } catch (error) {
            if (!this.disposed && error.name !== "AbortError") showMessage("聚焦文档失败：" + error.message, 5000, "error");
        }
    }

    async locateCurrentDocument(view) {
        const protyle = getActiveEditor(false)?.protyle;
        const target = {id: protyle?.block?.rootID, notebookId: protyle?.notebookId};
        if (view && !target.id) target.id = this.currentBookmarkDocumentId();
        if (!target.id) {
            showMessage("当前没有打开的文档", 2500, "info");
            return;
        }
        if (!view) {
            const views = this.visibleViews();
            view = views.find(item => item.root.contains(document.activeElement)) || views.find(item => item.dock) || views[0];
        }
        if (!view) {
            this.openWorkspace(opened => {
                if (opened) void this.revealDocument(target, opened);
            });
            return;
        }
        await this.revealDocument(target, view);
    }

    async revealDocument(target, view) {
        this.cancelActiveTabFollow();
        try {
            await (this.storeStartPromise || this.store.start());
            if (this.disposed || view.destroyed) return;
            const doc = await this.store.locateDocument(target.id, target.notebookId);
            if (this.disposed || view.destroyed) return;
            if (!doc) {
                showMessage("当前文档不在已打开或已解锁的笔记本中", 3500, "info");
                return;
            }
            if (doc.treeOnly) view.focusTreeDocument(doc);
            else {
                if (view.narrowView && view.treeVisible) view.setTreeVisible(false);
                view.focusCard(doc);
            }
        } catch (error) {
            showMessage("定位当前文档失败：" + error.message, 5000, "error");
        }
    }

    async rebuildDataIndex() {
        if (this.disposed) return;
        try {
            await this.store.api.rebuildDataIndex(this.store.controller.signal);
            if (!this.disposed) {
                await this.store.refresh();
                showMessage("索引已重建", 2500, "info");
            }
        } catch (error) {
            if (!this.disposed && error?.name !== "AbortError") showMessage("重建索引失败：" + error.message, 5000, "error");
        }
    }

    createNotebook() {
        let pending = false;
        openInputDialog({
            title: "新建笔记本",
            placeholder: "输入笔记本名称",
            confirmText: "创建",
            onConfirm: async (value, dialog) => {
                const name = String(value || "").trim();
                if (pending || !name || this.disposed) return;
                pending = true;
                try {
                    await this.store.api.createNotebook(name, this.store.controller.signal);
                    dialog.destroy();
                    await this.store.refresh();
                    showMessage("笔记本已创建", 2500, "info");
                } catch (error) {
                    if (!this.disposed && error?.name !== "AbortError") showMessage("新建笔记本失败：" + error.message, 5000, "error");
                } finally {
                    pending = false;
                }
            },
        });
    }

    async createEncryptedNotebook() {
        if (this.disposed) return;
        try {
            const status = await this.store.api.encryptedNotebookStatus(this.store.controller.signal);
            if (status?.enabled === false || status?.state === "Disabled") {
                showMessage("请先在思源设置中启用加密笔记本", 4500, "info");
                return;
            }
        } catch (error) {
            if (!this.disposed && error?.name !== "AbortError") {
                showMessage("无法读取加密笔记本状态：" + error.message, 5000, "error");
            }
            return;
        }

        let clearFields = () => {};
        const dialog = new Dialog({
            title: "新建加密笔记本",
            content: `
                <div class="ct-encrypted-notebook-dialog">
                    <label class="ct-encrypted-notebook-field">
                        <span>笔记本名称</span>
                        <input class="b3-text-field ct-encrypted-notebook-name" type="text" maxlength="128" autocomplete="off" placeholder="输入笔记本名称">
                    </label>
                    <label class="ct-encrypted-notebook-field">
                        <span>主密码</span>
                        <input class="b3-text-field ct-encrypted-notebook-password" type="password" autocomplete="new-password" placeholder="输入加密笔记本主密码">
                    </label>
                    <label class="ct-encrypted-notebook-field">
                        <span>确认主密码</span>
                        <input class="b3-text-field ct-encrypted-notebook-confirm" type="password" autocomplete="new-password" placeholder="再次输入主密码">
                    </label>
                    <p class="ct-encrypted-notebook-hint">主密码用于解锁所有加密笔记本，插件不会保存。</p>
                    <div class="ct-encrypted-notebook-actions">
                        <button type="button" class="b3-button b3-button--cancel ct-encrypted-notebook-cancel">取消</button>
                        <button type="button" class="b3-button b3-button--primary ct-encrypted-notebook-submit">创建</button>
                    </div>
                </div>`,
            width: "420px",
            destroyCallback: () => clearFields(),
        });
        const root = dialog.element.querySelector(".ct-encrypted-notebook-dialog");
        if (!root) {
            dialog.destroy();
            showMessage("无法打开新建加密笔记本窗口", 5000, "error");
            return;
        }
        const name = root.querySelector(".ct-encrypted-notebook-name");
        const password = root.querySelector(".ct-encrypted-notebook-password");
        const confirmation = root.querySelector(".ct-encrypted-notebook-confirm");
        const submit = root.querySelector(".ct-encrypted-notebook-submit");
        const cancel = root.querySelector(".ct-encrypted-notebook-cancel");
        let pending = false;
        clearFields = () => {
            name.value = "";
            password.value = "";
            confirmation.value = "";
        };
        const close = () => {
            clearFields();
            dialog.destroy();
        };
        cancel.addEventListener("click", close);
        const submitForm = async () => {
            const notebookName = name.value.trim();
            const secret = password.value;
            if (pending || this.disposed) return;
            if (!notebookName) {
                name.focus();
                showMessage("请输入笔记本名称", 2500, "info");
                return;
            }
            if (!secret) {
                password.focus();
                showMessage("请输入主密码", 2500, "info");
                return;
            }
            if (secret !== confirmation.value) {
                confirmation.focus();
                showMessage("两次输入的主密码不一致", 2500, "info");
                return;
            }
            pending = true;
            submit.disabled = true;
            try {
                const result = await this.store.api.createEncryptedNotebook(notebookName, secret, this.store.controller.signal);
                close();
                const created = result?.notebook;
                await this.store.refresh(created?.id ? this.store.notebookSelection(created) : undefined);
                showMessage("加密笔记本已创建", 2500, "info");
            } catch (error) {
                if (!this.disposed && error?.name !== "AbortError") {
                    showMessage("新建加密笔记本失败：" + error.message, 5000, "error");
                    submit.disabled = false;
                    pending = false;
                }
            }
        };
        submit.addEventListener("click", submitForm);
        [name, password, confirmation].forEach(input => input.addEventListener("keydown", event => {
            if (event.key === "Enter") {
                event.preventDefault();
                submit.click();
            }
        }));
        name.focus();
    }

    addBlockBookmarkMenu({menu, blockElements} = {}) {
        if (this.disposed || blockElements?.length !== 1) return;
        this.addBookmarkMenu(menu, blockElements[0]?.getAttribute("data-node-id"), "块");
    }

    addBookmarkMenu(menu, id, kind) {
        if (this.disposed || !id || !menu) return;
        const targets = this.store.bookmarkTargets(id);
        const item = {id: "card-tree-add-block-bookmark", icon: "iconBookmark", label: "添加到书签组"};
        if (targets.length) {
            const label = document.createElement("span");
            item.submenu = targets.map(group => {
                // SiYuan's menu label accepts HTML; group names are plain text.
                label.textContent = group.title;
                return {label: label.innerHTML, icon: "iconFolder", disabled: group.added,
                    click: () => { if (!this.disposed) this.store.setBookmark(group.id, id, true); }};
            });
        } else {
            item.label += "…";
            item.click = () => {
                openInputDialog({
                    title: "新建书签组并添加" + kind,
                    placeholder: "输入书签组名称",
                    confirmText: "创建",
                    onConfirm: (value, dialog) => {
                        const name = value.trim();
                        if (!name || this.disposed) return;
                        this.store.setBookmark(this.store.createBookmarkGroup(name).id, id, true);
                        if (!this.store.treeSections.bookmarks) this.store.toggleTreeSection("bookmarks");
                        dialog.destroy();
                    },
                });
            };
        }
        menu.addItem(item);
    }

    renameDocument(doc) {
        let pending = false;
        openInputDialog({
            title: "重命名文档",
            value: doc.title || "",
            confirmText: "重命名",
            onConfirm: async (value, dialog) => {
                const title = String(value || "").trim();
                if (pending || !title || title === doc.title) return;
                pending = true;
                try {
                    await this.store.renameDocument(doc, title);
                    dialog.destroy();
                    showMessage("文档已重命名", 2500, "info");
                } catch (error) {
                    showMessage("重命名失败：" + error.message, 5000, "error");
                } finally {
                    pending = false;
                }
            },
        });
    }

    confirmDeleteDocument(doc) {
        const title = document.createElement("span");
        title.textContent = doc.title || "未命名文档";
        confirm(
            "确认删除文档",
            `确定删除「${title.innerHTML}」及其所有子文档吗？`,
            async () => {
                try {
                    if (!await this.store.deleteDocument(doc)) return;
                    this.refreshDiaryViews({force: true});
                    showMessage("文档已删除", 2500, "info");
                } catch (error) {
                    if (error?.name === "AbortError") return;
                    showMessage("删除失败：" + error.message, 5000, "error");
                    return false;
                }
            },
            undefined,
            true,
        );
    }

    unmount(root) {
        this.views.get(root)?.destroy();
        this.views.delete(root);
    }

    openWorkspace(onReady) {
        if (this.disposed) return;
        if (!this.usesWorkspaceTab) {
            if (this.workspaceDialog) return;
            const dialog = new Dialog({
                title: "卡片文档树",
                content: '<div class="ct-dialog-root"></div>',
                width: this.mobile ? "100vw" : "min(960px, 92vw)",
                height: this.mobile ? "100dvh" : "85vh",
                containerClassName: this.mobile ? "ct-workspace-dialog ct-workspace-dialog--mobile" : "ct-workspace-dialog",
                destroyCallback: () => {
                    this.unmount(root);
                    if (this.workspaceDialog === dialog) this.workspaceDialog = null;
                },
            });
            const root = dialog.element.querySelector(".ct-dialog-root");
            this.workspaceDialog = dialog;
            this.shelfDialog?.raise();
            this.mount(root, this.mobile ? "mobile" : "dialog");
            onReady?.(this.views.get(root));
            return;
        }
        openTab({
            app: this.app,
            custom: {id: this.name + TAB_TYPE, title: "卡片文档树", icon: PLUGIN_ICON},
            afterOpen: tab => {
                this.mountWorkspaceTab(tab);
                onReady?.(this.views.get(tab?.element));
            },
        });
    }

    async openBookmarkBlock(id, mainPane) {
        const fold = await this.store.api.blockFold(id, this.store.controller.signal);
        if (this.disposed) return;
        // Follow native bookmark navigation: open folded blocks in focus mode.
        const action = ["cb-get-hl"];
        if (!fold?.isFolded) action.push("cb-get-context", "cb-get-rootscroll");
        else if (this.mobile) action.push("cb-get-all");
        return this.openDocument(id, mainPane, {action, zoomIn: Boolean(fold?.isFolded)});
    }

    openDocument(id, mainPane = false, blockOptions) {
        try {
            if (this.mobile) {
                this.workspaceDialog?.destroy();
                return blockOptions
                    ? openMobileFileById(this.app, id, blockOptions.action, "start")
                    : openMobileFileById(this.app, id);
            }
            if (this.frontend === "desktop-window") this.workspaceDialog?.destroy();
            const hasWorkspace = [...this.views.values()].some(view => view.root.dataset.host === "tab");
            return openTab({app: this.app, doc: {id, ...blockOptions}, position: hasWorkspace && !mainPane ? "right" : undefined});
        } catch (error) {
            showMessage("打开笔记失败：" + error.message, 5000, "error");
        }
    }

    watchPinnedDocs() {
        if (this.disposed || this.pinsSocket || !this.store.pinnedDocsSupported || !this.app?.appId) return;
        // The kernel sends pinnedDocsChanged on the filetree socket, not ws-main.
        const url = new URL("/ws", window.location.href);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        url.search = new URLSearchParams({
            app: this.app.appId, id: `${this.name}-pins-${Date.now()}`, type: "filetree",
        });
        const socket = new WebSocket(url);
        this.pinsSocket = socket;
        socket.onopen = () => this.store.loadPinnedDocs();
        socket.onmessage = event => {
            let cmd;
            try { ({cmd} = JSON.parse(event.data)); }
            catch { return; }
            if (cmd !== "pinnedDocsChanged" && cmd !== "reloadFiletree" && cmd !== "reloadDocInfo" && !TREE_COMMANDS.has(cmd)) return;
            clearTimeout(this.pinsRefreshTimer);
            this.pinsRefreshTimer = setTimeout(() => this.store.loadPinnedDocs(), 150);
        };
        socket.onclose = event => {
            if (this.pinsSocket !== socket) return;
            this.pinsSocket = null;
            if (!event.reason.includes("unauthenticated")) this.pinsReconnectTimer = setTimeout(() => this.watchPinnedDocs(), 3000);
        };
    }

    syncTreeSettings() {
        // SiYuan replaces fileTree asynchronously after notifying plugins. Wait for that snapshot on slow hosts.
        clearTimeout(this.treeSettingsTimer);
        const previous = window.siyuan?.config?.fileTree;
        const visible = previous?.showLockedNotebooks;
        const check = delay => {
            const current = window.siyuan?.config?.fileTree;
            if (current?.showLockedNotebooks !== visible) this.store.emit({tree: true});
            else if (current === previous && delay < 1600) this.treeSettingsTimer = setTimeout(() => check(delay * 2), delay);
        };
        check(50);
    }

    scheduleRefresh() {
        clearTimeout(this.refreshTimer);
        this.refreshTimer = setTimeout(() => {
            if (!this.disposed) Promise.resolve(this.store.refresh()).then(() => {
                this.watchPinnedDocs();
                this.shelfDialog?.render();
                this.refreshDiaryViews({force: true});
            });
        }, 500);
    }

    refreshDiaryViews({force = false} = {}) {
        this.diaryService?.invalidate();
        for (const view of this.views.values()) view.refreshCalendar?.({force});
    }

    scheduleSave(settings, bookmarksChanged) {
        this.pendingSettings = settings;
        this.pendingBookmarkSave ||= bookmarksChanged;
        clearTimeout(this.saveTimer);
        // Commit bookmark edits promptly so the next SiYuan sync can include them.
        this.saveTimer = setTimeout(() => this.flushSettings(), this.pendingBookmarkSave ? 0 : 400);
    }

    queueSettingsTask(task) {
        this.writeQueue = this.writeQueue.then(task).catch(error => {
            console.warn("[card-tree] Settings could not be updated", error);
        });
        return this.writeQueue;
    }

    mergeCalendarSettings(local = {}, latest = {}, dirty = {}) {
        const localCalendar = local.calendar || {};
        const remoteCalendar = latest && typeof latest === "object" && latest.calendar && typeof latest.calendar === "object"
            ? latest.calendar : {};
        const localDiary = local.diary || {};
        const remoteDiary = latest && typeof latest === "object" && latest.diary && typeof latest.diary === "object"
            ? latest.diary : {};
        const localMode = localCalendar.lastMode === "activity" ? "activity" : "diary";
        const remoteMode = remoteCalendar.lastMode === "activity" || remoteCalendar.lastMode === "diary"
            ? remoteCalendar.lastMode : localMode;
        return {
            calendar: {
                enabled: typeof remoteCalendar.enabled === "boolean" ? remoteCalendar.enabled : localCalendar.enabled !== false,
                visible: dirty.visible ? localCalendar.visible === true
                    : typeof remoteCalendar.visible === "boolean" ? remoteCalendar.visible : localCalendar.visible === true,
                lastMode: dirty.lastMode ? localMode : remoteMode,
                week: dirty.week ? localCalendar.week !== false
                    : typeof remoteCalendar.week === "boolean" ? remoteCalendar.week : localCalendar.week !== false,
            },
            diary: {
                notebookId: dirty.notebookId ? String(localDiary.notebookId || "")
                    : typeof remoteDiary.notebookId === "string" ? remoteDiary.notebookId : String(localDiary.notebookId || ""),
            },
        };
    }

    applyRemoteCalendarSettings(settings) {
        if (this.disposed || !this.store || !settings || typeof settings !== "object") return false;
        const merged = this.mergeCalendarSettings(
            {calendar: {...this.store.calendar}, diary: {...this.store.diary}},
            settings,
            this.calendarDirty,
        );
        return this.store.applySyncedCalendarSettings(merged);
    }

    onDataChanged() {
        if (this.disposed || !this.store) return this.writeQueue;
        const groups = this.store.bookmarkGroups;
        return this.queueSettingsTask(async () => {
            if (this.disposed) return;
            const settings = await this.loadData(SETTINGS_FILE);
            if (this.disposed) return;
            if (!this.pendingBookmarkSave && groups === this.store.bookmarkGroups) {
                this.store.applySyncedBookmarkGroups(settings?.bookmarkGroups);
            }
            if (!this.shelfEdits.size && Array.isArray(settings?.shelfItems)) this.store.applySyncedShelfItems(settings.shelfItems);
            this.applyRemoteCalendarSettings(settings);
        });
    }

    flushSettings() {
        if (!this.pendingSettings) return this.writeQueue;
        const settings = this.pendingSettings;
        const bookmarksChanged = this.pendingBookmarkSave;
        const dirty = {...this.calendarDirty};
        const versions = {...this.calendarLocalVersions};
        this.pendingSettings = null;
        this.pendingBookmarkSave = false;
        return this.queueSettingsTask(async () => {
            const latest = await this.loadData(SETTINGS_FILE);
            // Merge only local additions/removals. Ordinary settings saves must preserve remote shelf edits.
            const edits = new Map(this.shelfEdits);
            const storedShelf = Array.isArray(latest?.shelfItems) ? latest.shelfItems : settings.shelfItems;
            const shelf = new Map(normalizeShelfItems(storedShelf).map(item => [item.id, item]));
            for (const [id, item] of edits) {
                if (item) shelf.set(id, item);
                else shelf.delete(id);
            }
            settings.shelfItems = [...shelf.values()];
            if (!bookmarksChanged) {
                // A navigation or appearance save can be queued before a remote bookmark update.
                if (Array.isArray(latest?.bookmarkGroups)) {
                    if (!this.disposed && settings.bookmarkGroups === this.store.bookmarkGroups) {
                        this.store.applySyncedBookmarkGroups(latest.bookmarkGroups);
                    }
                    settings.bookmarkGroups = latest.bookmarkGroups;
                }
            }
            const merged = this.mergeCalendarSettings(settings, latest, dirty);
            settings.calendar = merged.calendar;
            settings.diary = merged.diary;
            const response = await this.saveData(SETTINGS_FILE, settings);
            if (response?.code) throw new Error(response.msg || "保存插件数据失败");
            if (!this.disposed) this.applyRemoteCalendarSettings(settings);
            for (const [id, item] of edits) {
                if (this.shelfEdits.get(id) === item) this.shelfEdits.delete(id);
            }
            if (!this.disposed && !this.shelfEdits.size) this.store.applySyncedShelfItems(settings.shelfItems);
            for (const field of Object.keys(versions)) {
                if (this.calendarLocalVersions[field] === versions[field]) this.calendarDirty[field] = false;
            }
        });
    }

    async onunload() {
        this.disposed = true;
        this.treeSortMenu?.close();
        this.treeSortMenu = null;
        this.hoverPreview?.destroy();
        this.workspaceDialog?.destroy();
        this.shelfTasks?.abort();
        this.shelfPrompt?.abort();
        this.shelfMenu?.close();
        this.shelfDialog?.destroy();
        clearTimeout(this.saveTimer);
        clearTimeout(this.refreshTimer);
        clearTimeout(this.treeSettingsTimer);
        clearTimeout(this.contentTimer);
        clearTimeout(this.recentTimer);
        this.cancelActiveTabFollow();
        clearTimeout(this.pinsRefreshTimer);
        clearTimeout(this.pinsReconnectTimer);
        if (this.pinsSocket) {
            this.pinsSocket.onclose = null;
            this.pinsSocket.close();
            this.pinsSocket = null;
        }
        document.removeEventListener("click", this.onNativeClick, true);
        if (this.onShortcutKeydown) window.removeEventListener("keydown", this.onShortcutKeydown, true);
        if (this.onTabContextMenu) window.removeEventListener("contextmenu", this.onTabContextMenu, true);
        if (this.onCommonMenuOpen) this.eventBus.off("common-menu-open", this.onCommonMenuOpen);
        if (this.onWS) this.eventBus.off("ws-main", this.onWS);
        if (this.onBlockMenu) this.eventBus.off("click-blockicon", this.onBlockMenu);
        if (this.onDocumentMenu) this.eventBus.off("click-editortitleicon", this.onDocumentMenu);
        if (this.onRecentDoc) {
            this.eventBus.off("loaded-protyle-static", this.onRecentDoc);
            this.eventBus.off("switch-protyle", this.onRecentDoc);
        }
        if (this.onSwitchProtyle) this.eventBus.off("switch-protyle", this.onSwitchProtyle);
        if (this.onSync) {
            this.eventBus.off("sync-end", this.onSyncEnd);
            window.removeEventListener("focus", this.onWindowFocus);
            this.eventBus.off("opened-notebook", this.onSync);
            this.eventBus.off("closed-notebook", this.onSync);
        }
        this.views?.forEach(view => view.destroy());
        this.views?.clear();
        this.unsubscribeSettingsSync?.();
        this.unsubscribeSettingsSync = null;
        this.store?.dispose();
        await this.flushSettings();
    }
}
