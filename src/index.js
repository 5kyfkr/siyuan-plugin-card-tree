import {Plugin, Setting, Dialog, confirm, getActiveEditor, getFrontend, openDocTreeMenu, openEmoji, openInputDialog, openMobileFileById, openTab, showMessage} from "siyuan";
import {KernelAPI} from "./api.js";
import {CardTreeStore, CARD_TITLE_LINES, MIN_CARD_HEIGHT, MAX_CARD_HEIGHT, MIN_FONT_SIZE, MAX_FONT_SIZE, RECENT_DOC_LABELS} from "./store.js";
import {CardTreeView} from "./view.js";
import {nativeTreeSelection} from "./native-tree.js";
import {NativeTreeHoverPreview} from "./hover-preview.js";

const TAB_TYPE = "card-workspace";
const DOCK_TYPE = "child-cards";
const SETTINGS_FILE = "settings.json";
const TREE_COMMANDS = new Set([
    "create", "rename", "removeDoc", "moveDocs", "sort", "docSortModeChanged",
    "mount", "unmount", "closeBox", "removeBox", "renamenotebook", "opened-notebook",
    "heading2doc", "li2doc", "createdailynote", "docsImported", "notebookIconChanged",
    "lockNotebook", "unlockNotebook", "boxDocFeatureChanged",
]);

export default class CardTreePlugin extends Plugin {
    async onload() {
        this.views = new Map();
        this.disposed = false;
        this.pendingLocate = null;
        this.storeStartPromise = null;
        this.pendingSettings = null;
        this.writeQueue = Promise.resolve();
        this.frontend = getFrontend();
        this.mobile = ["mobile", "browser-mobile"].includes(this.frontend);
        this.usesWorkspaceTab = !this.mobile && this.frontend !== "desktop-window";
        let settings = {};
        try { settings = await this.loadData(SETTINGS_FILE) || {}; }
        catch (error) { console.warn("[card-tree] Settings could not be loaded", error); }
        if (this.disposed) return;
        this.store = new CardTreeStore(new KernelAPI(), settings, data => this.scheduleSave(data));
        this.hoverPreview = new NativeTreeHoverPreview(this.store.api, this.eventBus);
        this.hoverPreview.setEnabled(!this.mobile && this.store.hoverPreviewEnabled);
        this.cardHeightDrafts = {cardHeight: this.store.cardHeight, compactCardHeight: this.store.compactCardHeight};
        this.setting = new Setting({
            width: this.mobile ? "92vw" : "560px",
            height: this.mobile ? "80vh" : "460px",
            confirmCallback: () => {
                this.store.setCardHeight(this.cardHeightDrafts.cardHeight);
                this.store.setCardHeight(this.cardHeightDrafts.compactCardHeight, true);
            },
        });
        this.setting.addItem({
            title: "文档树悬停内容预览",
            description: "在原生文档信息提示中显示正文摘要和首张本地图片。默认开启，仅桌面鼠标悬停生效。",
            createActionElement: () => {
                const input = document.createElement("input");
                input.className = "b3-switch";
                input.type = "checkbox";
                input.setAttribute("role", "switch");
                input.setAttribute("aria-label", "文档树悬停内容预览");
                input.checked = this.store.hoverPreviewEnabled;
                input.disabled = this.mobile;
                input.addEventListener("change", () => {
                    this.store.setHoverPreviewEnabled(input.checked);
                    this.hoverPreview.setEnabled(!this.mobile && input.checked);
                });
                return input;
            },
        });
        const heightRange = `范围 ${MIN_CARD_HEIGHT}–${MAX_CARD_HEIGHT} px。`;
        for (const [key, title, description] of [
            ["cardHeight", "卡片固定高度", "桌面工作台和宽停靠面板的卡片使用固定高度。"],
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
                icon: "iconFiles", title: "子笔记卡片", index: 0, show: true,
            },
            init() { plugin.mount(this.element, "dock"); },
            destroy() { plugin.unmount(this.element); },
        });
        this.addTopBar({icon: "iconFiles", title: "打开卡片文档树", position: "right", callback: () => this.openWorkspace()});
        this.addCommand({langKey: "openCardTree", langText: "打开卡片文档树", callback: () => this.openWorkspace()});
        this.addCommand({langKey: "locateCurrentDocument", langText: "定位当前文档", callback: () => this.locateCurrentDocument()});
        this.onNativeClick = event => {
            if (event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !this.views.size) return;
            const selection = nativeTreeSelection(event.target);
            if (selection) this.store.select(selection);
        };
        this.onWS = event => {
            if (this.disposed) return;
            const cmd = event.detail?.cmd;
            if (cmd === "transactions" || TREE_COMMANDS.has(cmd)) this.hoverPreview.invalidate();
            if (!this.views.size) return;
            if (TREE_COMMANDS.has(cmd)) this.scheduleRefresh();
            else if (cmd === "transactions") {
                clearTimeout(this.contentTimer);
                this.contentTimer = setTimeout(() => {
                    if (!this.disposed && !this.store.loading) this.store.invalidatePreviews();
                }, 1800);
            }
        };
        this.onSync = () => {
            this.hoverPreview.invalidate();
            if (this.views.size) this.scheduleRefresh();
        };
        this.onRecentDoc = () => {
            if (!this.views.size) return;
            clearTimeout(this.recentTimer);
            // SiYuan records the view asynchronously after switching editors.
            this.recentTimer = setTimeout(() => this.store.loadRecentDocs(), 500);
        };
        this.eventBus.on("loaded-protyle-static", this.onRecentDoc);
        this.eventBus.on("switch-protyle", this.onRecentDoc);
        this.onBlockMenu = ({detail}) => this.addBlockBookmarkMenu(detail);
        this.eventBus.on("click-blockicon", this.onBlockMenu);
        this.eventBus.on("ws-main", this.onWS);
        this.eventBus.on("sync-end", this.onSync);
        this.eventBus.on("opened-notebook", this.onSync);
        this.eventBus.on("closed-notebook", this.onSync);
        document.addEventListener("click", this.onNativeClick, true);
    }

    onLayoutReady() {
        if (this.disposed || !this.usesWorkspaceTab) return;
        for (const tab of this.getOpenedTab()[TAB_TYPE] || []) this.mountWorkspaceTab(tab);

        // An active tab may have been restored before its factory was registered.
        const header = document.querySelector('.layout__wnd--active .layout-tab-bar [data-type="tab-header"].item--focus[data-initdata]');
        if (!header) return;
        let saved;
        try { saved = JSON.parse(header.dataset.initdata); }
        catch { return; }
        if (saved?.instance === "Custom" && saved.customModelType === this.name + TAB_TYPE) header.click();
    }

    mountWorkspaceTab(tab) {
        const root = tab?.element;
        if (!root || this.disposed || this.views.has(root)) return;
        this.mount(root, "tab");
        // A retained model still points to the old plugin's cleanup callback.
        tab.destroy = () => this.unmount(root);
    }

    mount(root, host) {
        if (!root || this.disposed || this.views.has(root)) return;
        let view;
        view = new CardTreeView(root, this.store, {
            open: (id, mainPane) => this.openDocument(id, mainPane),
            openBlock: (id, mainPane) => this.openBookmarkBlock(id, mainPane),
            pickBookmarkIcon: typeof openEmoji === "function" ? (position, selectedCB) => openEmoji({
                position, selectedCB,
            }) : undefined,
            workspace: () => this.openWorkspace(),
            settings: () => this.openSetting(),
            currentDocumentId: () => getActiveEditor(false)?.protyle?.block?.rootID,
            confirmBookmarkGroupRemoval: remove => confirm("删除书签组", "将移除此组及下级分组的书签记录，不会删除原文档或块。", remove),
            locate: () => this.locateCurrentDocument(view),
            rename: doc => this.renameDocument(doc),
            delete: doc => this.confirmDeleteDocument(doc),
            error: error => showMessage(error.message, 5000, "error"),
            menuError: error => showMessage("无法打开文档菜单：" + error.message, 3500, "error"),
            pin: async (doc, pinned) => {
                try { await this.store.setPinned(doc, pinned); }
                catch (error) { showMessage((pinned ? "置顶失败：" : "取消置顶失败：") + error.message, 3500, "error"); }
            },
            nativeMenu: typeof openDocTreeMenu === "function" ? async (doc, position) => {
                const opened = await openDocTreeMenu({
                    position,
                    items: [{notebookId: doc.notebookId, id: doc.id || undefined}],
                });
                if (!opened) showMessage("暂时无法打开思源原生文档菜单", 3500, "error");
            } : undefined,
        }, host, this.mobile);
        this.views.set(root, view);
        this.storeStartPromise ||= this.store.start();
        Promise.resolve(this.storeStartPromise).then(() => {
            this.watchPinnedDocs();
            view.restoreBookmarkGroup();
        });
        if (this.pendingLocate) {
            const pending = this.pendingLocate;
            this.pendingLocate = null;
            Promise.resolve(this.storeStartPromise).then(() => this.revealDocument(pending, view));
        }
    }

    async locateCurrentDocument(view) {
        const protyle = getActiveEditor(false)?.protyle;
        const target = {id: protyle?.block?.rootID, notebookId: protyle?.notebookId};
        if (!target.id) {
            showMessage("当前没有打开的文档", 2500, "info");
            return;
        }
        view ||= this.views.values().next().value;
        if (!view) {
            this.pendingLocate = target;
            this.openWorkspace();
            return;
        }
        await this.revealDocument(target, view);
    }

    async revealDocument(target, view) {
        try {
            await (this.storeStartPromise || this.store.start());
            const doc = await this.store.locateDocument(target.id, target.notebookId);
            if (!doc) {
                showMessage("当前文档不在已打开或已解锁的笔记本中", 3500, "info");
                return;
            }
            view?.focusCard(doc);
        } catch (error) {
            showMessage("定位当前文档失败：" + error.message, 5000, "error");
        }
    }

    addBlockBookmarkMenu({menu, blockElements} = {}) {
        if (this.disposed || blockElements?.length !== 1) return;
        const id = blockElements[0]?.getAttribute("data-node-id");
        if (!id || !menu) return;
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
                    title: "新建书签组并添加块",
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
                    await this.store.deleteDocument(doc);
                    showMessage("文档已删除", 2500, "info");
                } catch (error) {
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

    openWorkspace() {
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
            this.mount(root, this.mobile ? "mobile" : "dialog");
            return;
        }
        openTab({
            app: this.app,
            custom: {id: this.name + TAB_TYPE, title: "卡片文档树", icon: "iconFiles"},
            afterOpen: tab => this.mountWorkspaceTab(tab),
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

    scheduleRefresh() {
        clearTimeout(this.refreshTimer);
        this.refreshTimer = setTimeout(() => {
            if (!this.disposed) Promise.resolve(this.store.refresh()).then(() => this.watchPinnedDocs());
        }, 500);
    }

    scheduleSave(settings) {
        this.pendingSettings = settings;
        clearTimeout(this.saveTimer);
        this.saveTimer = setTimeout(() => this.flushSettings(), 400);
    }

    flushSettings() {
        if (!this.pendingSettings) return this.writeQueue;
        const settings = this.pendingSettings;
        this.pendingSettings = null;
        this.writeQueue = this.writeQueue.then(() => this.saveData(SETTINGS_FILE, settings)).catch(error => {
            console.warn("[card-tree] Settings could not be saved", error);
        });
        return this.writeQueue;
    }

    async onunload() {
        this.disposed = true;
        this.hoverPreview?.destroy();
        this.workspaceDialog?.destroy();
        clearTimeout(this.saveTimer);
        clearTimeout(this.refreshTimer);
        clearTimeout(this.contentTimer);
        clearTimeout(this.recentTimer);
        clearTimeout(this.pinsRefreshTimer);
        clearTimeout(this.pinsReconnectTimer);
        if (this.pinsSocket) {
            this.pinsSocket.onclose = null;
            this.pinsSocket.close();
            this.pinsSocket = null;
        }
        document.removeEventListener("click", this.onNativeClick, true);
        if (this.onWS) this.eventBus.off("ws-main", this.onWS);
        if (this.onBlockMenu) this.eventBus.off("click-blockicon", this.onBlockMenu);
        if (this.onRecentDoc) {
            this.eventBus.off("loaded-protyle-static", this.onRecentDoc);
            this.eventBus.off("switch-protyle", this.onRecentDoc);
        }
        if (this.onSync) {
            this.eventBus.off("sync-end", this.onSync);
            this.eventBus.off("opened-notebook", this.onSync);
            this.eventBus.off("closed-notebook", this.onSync);
        }
        this.views?.forEach(view => view.destroy());
        this.views?.clear();
        this.store?.dispose();
        await this.flushSettings();
    }
}
