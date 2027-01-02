import {CARD_GROUP_LABELS} from "./card-grouping.js";
import {childDocumentPath, documentKey, documentUpdateTime, extractPreview, parentPath} from "./content.js";

export const DEFAULT_CARD_HEIGHT = 300;
const DEFAULT_COMPACT_CARD_HEIGHT = 180;
export const MIN_CARD_HEIGHT = 100;
export const MAX_CARD_HEIGHT = 640;
export const MIN_FONT_SIZE = 11;
export const MAX_FONT_SIZE = 18;
export const MIN_TREE_ROW_SPACING = -8;
export const MAX_TREE_ROW_SPACING = 16;
export const MIN_CARD_ENTRY_DEPTH = 1;
export const MAX_CARD_ENTRY_DEPTH = 10;
export const LOCATE_MODE_LABELS = {depth: "按卡片页进入层级定位", tree: "始终定位到文档树", card: "始终定位到卡片"};
export const CARD_TITLE_LINES = ["auto", "1", "2", "3"];
export const BOOKMARK_COLORS = {red: "红色", orange: "橙色", green: "绿色", blue: "蓝色", purple: "紫色"};
export const RECENT_DOC_LABELS = {viewedAt: "最近浏览", updated: "最近修改"};
export const DEFAULT_RECENT_DOC_COUNT = 10;
export const MAX_RECENT_DOC_COUNT = 256;
export const CUSTOM_TREE_SORT_MODE = 6;
const DEFAULT_CARD_BORDER_COLOR = "#c4cad1";
const DEFAULT_DESKTOP_FONT_SIZE = 13;
const DEFAULT_MOBILE_FONT_SIZE = 12;
const WIDE_CARD_LAYOUTS = ["grid", "list"];
const NARROW_CARD_LAYOUTS = ["list", "masonry"];
const CARD_PREFERENCE_CHOICES = {
    sort: ["tree", "updated", "title"],
    cardDensity: ["standard", "compact"],
    wideCardLayout: WIDE_CARD_LAYOUTS,
    narrowCardLayout: NARROW_CARD_LAYOUTS,
    wideCardGrouping: Object.keys(CARD_GROUP_LABELS),
    narrowCardGrouping: Object.keys(CARD_GROUP_LABELS),
};
const MAX_COLLAPSED_CARD_GROUPS = 300;
export const TREE_SECTION_ORDER = ["pinned", "recent", "bookmarks", "notebooks"];
export const TREE_SECTION_LABELS = {
    pinned: "置顶文档",
    recent: "最近",
    bookmarks: "书签",
    notebooks: "笔记本",
};

function isLockedNotebook(item) {
    return item.locked || (item.encrypted && (item.closed || !item.unlocked || (item.state && item.state !== "Unlocked")));
}

function normalizeCalendarSettings(value) {
    return {
        enabled: value?.enabled !== false,
        visible: value?.visible === true,
        lastMode: value?.lastMode === "activity" ? "activity" : "diary",
        week: value?.week !== false,
    };
}

function normalizeDiarySettings(value) {
    return {
        notebookId: typeof value?.notebookId === "string" ? value.notebookId : "",
    };
}

function normalizeShelfDropOperation(value) {
    return ["copy", "move", "ref"].includes(value) ? value : "copy";
}

function normalizeShelfState(value) {
    if (!value || typeof value !== "object" || typeof value.visible !== "boolean") {
        return {visible: false, minimized: false};
    }
    return {visible: value.visible, minimized: value.minimized === true};
}

function normalizeTreeSectionOrder(value) {
    const order = [];
    if (Array.isArray(value)) {
        for (const name of value) {
            if (TREE_SECTION_ORDER.includes(name) && !order.includes(name)) order.push(name);
        }
    }
    for (const name of TREE_SECTION_ORDER) if (!order.includes(name)) order.push(name);
    return order;
}

function normalizeTreeSectionVisibility(value) {
    return Object.fromEntries(TREE_SECTION_ORDER.map(name => [name, value?.[name] !== false]));
}

function ancestorPaths(path) {
    const paths = [];
    while (path !== "/") {
        path = parentPath(path);
        paths.unshift(path);
    }
    return paths;
}

function normalizeBorderColor(value) {
    return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : DEFAULT_CARD_BORDER_COLOR;
}

function normalizeTreeFocusRoot(value) {
    if (!value || typeof value !== "object" || typeof value.id !== "string" || !value.id ||
        typeof value.notebookId !== "string" || !value.notebookId || typeof value.path !== "string" ||
        !value.path.startsWith("/") || value.path === "/" || !value.path.endsWith(".sy")) return null;
    return {id: value.id, notebookId: value.notebookId, path: value.path};
}

export function normalizeCardHeight(value, fallback = DEFAULT_CARD_HEIGHT) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(MIN_CARD_HEIGHT, Math.min(MAX_CARD_HEIGHT, Math.round(number / 10) * 10));
}

function normalizeFontSize(value, fallback) {
    const number = Number(value);
    if (!Number.isInteger(number) || number < MIN_FONT_SIZE || number > MAX_FONT_SIZE) return fallback;
    return number;
}

function normalizeTreeRowSpacing(value, fallback = 0) {
    const px = typeof value === "string" && value.trim() ? Number(value) : value;
    return Number.isInteger(px) && px >= MIN_TREE_ROW_SPACING && px <= MAX_TREE_ROW_SPACING ? px : fallback;
}

function normalizeCardEntryDepth(value, fallback = MIN_CARD_ENTRY_DEPTH) {
    const depth = typeof value === "string" && value.trim() ? Number(value) : value;
    return Number.isInteger(depth) && depth >= MIN_CARD_ENTRY_DEPTH && depth <= MAX_CARD_ENTRY_DEPTH ? depth : fallback;
}

function normalizeRecentDocCount(value, fallback = DEFAULT_RECENT_DOC_COUNT) {
    const count = typeof value === "string" ? Number(value) : value;
    return Number.isInteger(count) && count >= 1 && count <= MAX_RECENT_DOC_COUNT ? count : fallback;
}

const validBookmarkGroup = group => group?.id && typeof group.name === "string" && Array.isArray(group.docs);

export function normalizeShelfItems(value) {
    if (!Array.isArray(value)) return [];
    const items = [];
    const seen = new Set();
    for (const item of value) {
        const id = typeof item === "string" ? item : item?.id;
        const kind = typeof item === "object" && item?.kind === "block" ? "block" :
            typeof item === "object" && item?.kind === "doc" ? "doc" : "unknown";
        if (typeof id !== "string" || !id || seen.has(id)) continue;
        seen.add(id);
        items.push({id, kind});
    }
    return items;
}

function withoutBookmark(group, blockId) {
    const next = {...group, docs: group.docs.filter(id => id !== blockId)};
    if (group.colors && Object.hasOwn(group.colors, blockId)) {
        next.colors = {...group.colors};
        delete next.colors[blockId];
        if (!Object.keys(next.colors).length) delete next.colors;
    }
    return next;
}

export class CardTreeStore {
    constructor(api, settings = {}, persist = () => {}, parse = extractPreview) {
        this.api = api;
        this.persist = persist;
        this.parse = parse;
        this.notebooks = [];
        this.notebookRoots = [];
        this.closedNotebooks = [];
        this.closedNotebooksExpanded = settings.closedNotebooksExpanded !== false;
        this.bookmarkGroups = Array.isArray(settings.bookmarkGroups)
            ? settings.bookmarkGroups.filter(validBookmarkGroup)
            : [];
        this.shelfItems = normalizeShelfItems(settings.shelfItems);
        this.shelfDropOperation = normalizeShelfDropOperation(settings.shelfDropOperation);
        this.shelfState = normalizeShelfState(settings.shelfState);
        this.expandedBookmarkGroups = new Set(Array.isArray(settings.expandedBookmarkGroups)
            ? settings.expandedBookmarkGroups.filter(id => this.bookmarkGroup(id))
            : []);
        this.activeBookmarkGroupId = this.bookmarkGroup(settings.activeBookmarkGroupId)?.id ?? null;
        this.treeVisibility = {...settings.treeVisibility};
        this.autoExpandTree = settings.autoExpandTree === true;
        this.followActiveTab = settings.followActiveTab === true;
        this.restoreTreeAfterTabSwitch = settings.restoreTreeAfterTabSwitch !== false;
        this.minCardEntryDepth = normalizeCardEntryDepth(settings.minCardEntryDepth);
        this.locateMode = Object.hasOwn(LOCATE_MODE_LABELS, settings.locateMode) ? settings.locateMode : "depth";
        this.foldedNotebookIds = Array.isArray(settings.foldedNotebookIds) ? settings.foldedNotebookIds : [];
        this.treeRowSpacing = normalizeTreeRowSpacing(settings.treeRowSpacing);
        this.documentColors = {...settings.documentColors};
        this.pinnedDocs = [];
        this.pinnedLayout = settings.pinnedLayout === "tree" ? "tree" : "tiles";
        this.recentDocs = [];
        this.pinnedDocsSupported = false;
        this.recentSort = settings.recentSort === "updated" ? "updated" : "viewedAt";
        this.recentDocCount = normalizeRecentDocCount(settings.recentDocCount);
        this.selection = null;
        this.pendingSelection = null;
        this.cards = [];
        this.branches = new Map();
        this.branchSortModes = new Map();
        this.documents = new Map();
        this.documentIcons = new Map();
        this.branchRequests = new Map();
        this.expanded = new Set(Array.isArray(settings.expanded) ? settings.expanded : []);
        this.treeFocusRoot = null;
        this.restoredTreeFocus = normalizeTreeFocusRoot(settings.treeFocusRoot);
        this.treeFocusExpanded = null;
        this.treeFocusGeneration = 0;
        this.followTabExpanded = new Set();
        this.treeSections = {
            pinned: settings.treeSections?.pinned === true,
            recent: settings.treeSections?.recent !== false,
            notebooks: settings.treeSections?.notebooks !== false,
            bookmarks: settings.treeSections?.bookmarks === true,
        };
        this.treeSectionOrder = normalizeTreeSectionOrder(settings.treeSectionOrder);
        this.treeSectionVisibility = normalizeTreeSectionVisibility(settings.treeSectionVisibility);
        this.calendar = normalizeCalendarSettings(settings.calendar);
        this.diary = normalizeDiarySettings(settings.diary);
        this.previews = new Map();
        this.previewRequests = new Map();
        this.previewQueue = [];
        this.activePreviews = 0;
        this.previewEpoch = 0;
        this.sort = CARD_PREFERENCE_CHOICES.sort.includes(settings.sort) ? settings.sort : "tree";
        this.cardTitleLines = CARD_TITLE_LINES.includes(settings.cardTitleLines) ? settings.cardTitleLines : "auto";
        this.cardDensity = settings.cardDensity === "compact" ? "compact" : "standard";
        this.cardHeight = normalizeCardHeight(settings.cardHeight);
        this.compactCardHeight = normalizeCardHeight(settings.compactCardHeight, DEFAULT_COMPACT_CARD_HEIGHT);
        this.cardBorderEnabled = settings.cardBorderEnabled === true;
        this.cardBorderColor = normalizeBorderColor(settings.cardBorderColor);
        this.desktopFontSize = normalizeFontSize(settings.desktopFontSize, DEFAULT_DESKTOP_FONT_SIZE);
        this.mobileFontSize = normalizeFontSize(settings.mobileFontSize, DEFAULT_MOBILE_FONT_SIZE);
        // Older settings applied the timeline to every width.
        const legacyTimeline = settings.timeline === true;
        const legacyNarrowLayout = settings.mobileLayout === "masonry" ? "masonry" : "list";
        this.wideCardLayout = WIDE_CARD_LAYOUTS.includes(settings.wideCardLayout)
            ? settings.wideCardLayout
            : settings.wideCardLayout === "timeline" || legacyTimeline ? "list" : "grid";
        this.narrowCardLayout = NARROW_CARD_LAYOUTS.includes(settings.narrowCardLayout)
            ? settings.narrowCardLayout : legacyNarrowLayout;
        for (const width of ["wide", "narrow"]) {
            const layout = settings[width + "CardLayout"];
            const grouping = settings[width + "CardGrouping"];
            const layouts = width === "wide" ? WIDE_CARD_LAYOUTS : NARROW_CARD_LAYOUTS;
            const wasTimeline = layout === "timeline" || (!layouts.includes(layout) && legacyTimeline);
            this[width + "CardGrouping"] = Object.hasOwn(CARD_GROUP_LABELS, grouping)
                ? grouping : wasTimeline ? "day" : "none";
        }
        this.bookmarkCardPreferences = Object.fromEntries(Object.entries(CARD_PREFERENCE_CHOICES).map(([key, choices]) => [
            key, choices.includes(settings.bookmarkCardPreferences?.[key]) ? settings.bookmarkCardPreferences[key] : this[key],
        ]));
        this.collapsedCardGroups = new Set(Array.isArray(settings.collapsedCardGroups)
            ? settings.collapsedCardGroups.filter(key => typeof key === "string").slice(-MAX_COLLAPSED_CARD_GROUPS) : []);
        this.hoverPreviewEnabled = settings.hoverPreviewEnabled !== false;
        this.showCreateChildButton = settings.showCreateChildButton !== false;
        this.loading = false;
        this.error = "";
        this.listeners = new Set();
        this.generation = 0;
        this.controller = new AbortController();
        this.notebookRequest = null;
        this.restored = settings.selection;
        this.started = false;
        this.disposed = false;
        this.calendarActivity = null;
        this.cardsBeforeCalendarActivity = null;
    }

    subscribe(listener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    emit(change = {}) {
        if (!this.disposed) this.listeners.forEach(listener => listener(change));
    }

    settings() {
        return {
            selection: this.selection || (!this.started ? this.restored : null) || null,
            closedNotebooksExpanded: this.closedNotebooksExpanded,
            expanded: [...(this.treeFocusExpanded || this.expanded)]
                .filter(key => !this.followTabExpanded.has(key)).slice(-300),
            treeFocusRoot: this.treeFocusRoot
                ? {id: this.treeFocusRoot.id, notebookId: this.treeFocusRoot.notebookId, path: this.treeFocusRoot.path}
                : this.restoredTreeFocus ? {...this.restoredTreeFocus} : null,
            treeSections: {...this.treeSections},
            treeSectionOrder: [...this.treeSectionOrder],
            treeSectionVisibility: {...this.treeSectionVisibility},
            bookmarkGroups: this.bookmarkGroups,
            shelfItems: this.shelfItems.map(item => ({...item})),
            shelfDropOperation: this.shelfDropOperation,
            shelfState: {...this.shelfState},
            expandedBookmarkGroups: [...this.expandedBookmarkGroups],
            activeBookmarkGroupId: this.activeBookmarkGroupId,
            treeVisibility: {...this.treeVisibility},
            autoExpandTree: this.autoExpandTree,
            followActiveTab: this.followActiveTab,
            restoreTreeAfterTabSwitch: this.restoreTreeAfterTabSwitch,
            minCardEntryDepth: this.minCardEntryDepth,
            locateMode: this.locateMode,
            foldedNotebookIds: this.foldedNotebookIds,
            treeRowSpacing: this.treeRowSpacing,
            documentColors: this.documentColors,
            pinnedLayout: this.pinnedLayout,
            recentSort: this.recentSort,
            recentDocCount: this.recentDocCount,
            sort: this.sort,
            cardDensity: this.cardDensity,
            cardTitleLines: this.cardTitleLines,
            cardHeight: this.cardHeight,
            compactCardHeight: this.compactCardHeight,
            cardBorderEnabled: this.cardBorderEnabled,
            cardBorderColor: this.cardBorderColor,
            desktopFontSize: this.desktopFontSize,
            mobileFontSize: this.mobileFontSize,
            wideCardLayout: this.wideCardLayout,
            narrowCardLayout: this.narrowCardLayout,
            wideCardGrouping: this.wideCardGrouping,
            narrowCardGrouping: this.narrowCardGrouping,
            bookmarkCardPreferences: {...this.bookmarkCardPreferences},
            collapsedCardGroups: [...this.collapsedCardGroups],
            hoverPreviewEnabled: this.hoverPreviewEnabled,
            showCreateChildButton: this.showCreateChildButton,
            calendar: {...this.calendar},
            diary: {...this.diary},
        };
    }

    save(bookmarksChanged = false) { this.persist(this.settings(), bookmarksChanged); }

    addShelfItems(items) {
        const existing = new Set(this.shelfItems.map(item => item.id));
        const added = [];
        for (const item of normalizeShelfItems(items)) {
            if (existing.has(item.id)) continue;
            existing.add(item.id);
            added.push(item);
        }
        if (!added.length) return 0;
        this.shelfItems = [...this.shelfItems, ...added];
        this.save();
        this.emit({shelf: true, shelfAdded: added});
        return added.length;
    }

    removeShelfItems(ids) {
        const remove = new Set(Array.isArray(ids) ? ids : [ids]);
        const next = this.shelfItems.filter(item => !remove.has(item.id));
        if (next.length === this.shelfItems.length) return 0;
        const removed = this.shelfItems.length - next.length;
        this.shelfItems = next;
        this.save();
        this.emit({shelf: true, shelfRemoved: remove});
        return removed;
    }

    applySyncedShelfItems(value) {
        const next = normalizeShelfItems(value);
        if (JSON.stringify(next) === JSON.stringify(this.shelfItems)) return false;
        this.shelfItems = next;
        this.emit({shelf: true, shelfSync: true});
        return true;
    }

    setShelfDropOperation(operation) {
        const next = normalizeShelfDropOperation(operation);
        if (next === this.shelfDropOperation) return;
        this.shelfDropOperation = next;
        this.save();
        this.emit({shelfSettings: true});
    }

    setShelfState(visible, minimized = false) {
        const next = {visible: Boolean(visible), minimized: Boolean(minimized)};
        if (next.visible === this.shelfState.visible && next.minimized === this.shelfState.minimized) return;
        this.shelfState = next;
        this.save();
        this.emit({shelfSettings: true});
    }

    setNotebooks(items) {
        // Only tree roots may include locked notebooks. Navigation, bookmarks and restoration use the readable list.
        this.notebookRoots = [];
        this.notebooks = [];
        this.closedNotebooks = [];
        for (const item of items) {
            if (isLockedNotebook(item)) {
                this.notebookRoots.push({id: item.id, name: item.name, locked: true});
            } else if (item.closed) {
                this.closedNotebooks.push(item);
            } else {
                this.notebookRoots.push(item);
                this.notebooks.push(item);
            }
        }
    }

    // Share only the pending read. Applying it to the tree belongs to start/refresh.
    async loadNotebookList() {
        const {signal} = this.controller;
        if (this.notebookRequest?.signal === signal) return this.notebookRequest.promise;
        const promise = this.api.notebooks(signal);
        this.notebookRequest = {signal, promise};
        try {
            return await promise;
        } finally {
            if (this.notebookRequest?.signal === signal) this.notebookRequest = null;
        }
    }

    async loadReadableNotebooks() {
        const items = await this.loadNotebookList();
        return items.filter(item => item?.id && !item.closed && !isLockedNotebook(item));
    }

    async start() {
        if (this.started || this.disposed) return;
        this.started = true;
        this.loading = true;
        this.emit();
        const signal = this.controller.signal;
        const sections = Promise.all([this.loadPinnedDocs(), this.loadRecentDocs()]);
        try {
            const notebooks = await this.loadNotebookList();
            if (signal.aborted || this.disposed) return;
            this.setNotebooks(notebooks);
            const notebook = this.notebooks.find(item => item.id === this.restored?.notebookId) || this.notebooks[0];
            if (notebook) {
                const selection = this.restored?.notebookId === notebook.id ? this.restored : this.notebookSelection(notebook);
                if (!this.restored) this.expanded.add(documentKey(notebook.id, "/"));
                await this.select(selection, {refresh: true});
                await this.loadExpanded();
            } else {
                this.loading = false;
                this.emit();
            }
            await this.restoreTreeFocus();
        } catch (error) {
            if (signal.aborted || this.disposed) return;
            this.error = error.message;
            this.loading = false;
            this.emit();
        }
        await sections;
    }

    async openNotebook(notebook) {
        if (!notebook?.id || !this.api.openNotebook) return;
        await this.api.openNotebook(notebook.id, this.controller.signal);
        await this.refresh(this.notebookSelection(notebook));
    }

    async loadRecentDocs() {
        if (this.disposed || !this.api.recentDocs) return;
        const signal = this.controller.signal;
        const request = this.api.recentDocs(signal, this.recentSort);
        this.recentDocsRequest = request;
        try {
            const docs = await request;
            if (this.disposed || signal.aborted || this.recentDocsRequest !== request) return;
            this.recentDocs = docs;
            this.emit({recent: true});
        } catch {
            // The history is optional and can be unavailable on older or read-only hosts.
        }
    }

    async resolveRecentDocument(doc) {
        const info = await this.api.blockInfo(doc.rootID, this.controller.signal);
        const notebook = this.notebooks.find(item => item.id === info?.box);
        if (!notebook || info.rootID !== doc.rootID || !info.path?.endsWith(".sy")) {
            throw new Error("文档已不可用，请刷新最近文档");
        }
        return {id: doc.rootID, notebookId: notebook.id, path: info.path, title: info.rootTitle || doc.title};
    }

    async loadPinnedDocs() {
        if (this.disposed || !this.api.pinnedDocs) return;
        const signal = this.controller.signal;
        const request = this.api.pinnedDocs(signal);
        this.pinnedDocsRequest = request;
        try {
            const docs = await request;
            if (this.disposed || signal.aborted || this.pinnedDocsRequest !== request) return;
            this.pinnedDocsSupported = true;
            const previousPins = new Set(this.pinnedDocs.map(doc => doc.id));
            const pinsChanged = previousPins.size !== docs.length || docs.some((doc, index) =>
                !previousPins.has(doc.id) || this.pinnedDocs[index]?.id !== doc.id);
            const treeChanged = pinsChanged || docs.some((doc, index) =>
                ["notebookId", "path", "title", "unavailable", "subFileCount", "icon"].some(key =>
                    key === "icon"
                        ? (this.documentIcons.get(doc.id) ?? doc.icon) !==
                            (this.documentIcons.get(doc.id) ?? this.pinnedDocs[index]?.icon)
                        : doc[key] !== this.pinnedDocs[index]?.[key]));
            if (!treeChanged) {
                // reloadDocInfo also follows an icon-only edit. Keep existing rows and event handlers.
                docs.forEach((doc, index) => Object.assign(this.pinnedDocs[index], doc));
                return;
            }
            this.pinnedDocs = docs;
            this.emit({tree: true, pinsChanged});
        } catch {
            // Older SiYuan versions do not have the pinned documents endpoint.
        }
    }

    async setPinned(doc, pinned) {
        await this.api.updatePinnedDoc(doc.id, pinned, this.controller.signal);
        await this.loadPinnedDocs();
    }

    async reorderPinned(id, targetID, after = false) {
        if (!id || !targetID || id === targetID) return;
        const from = this.pinnedDocs.findIndex(doc => doc.id === id);
        const target = this.pinnedDocs.findIndex(doc => doc.id === targetID);
        if (from < 0 || target < 0) return;
        const next = [...this.pinnedDocs];
        const [moved] = next.splice(from, 1);
        let insert = next.findIndex(doc => doc.id === targetID);
        if (insert < 0) return;
        if (after) insert++;
        next.splice(insert, 0, moved);
        if (next.every((doc, index) => doc.id === this.pinnedDocs[index]?.id)) return;
        this.pinnedDocs = next;
        this.emit({tree: true, pinsChanged: true, pinnedOrder: true});
        try {
            await this.api.updatePinnedDoc(id, true, this.controller.signal, {targetID, after});
            await this.loadPinnedDocs();
        } catch (error) {
            await this.loadPinnedDocs();
            throw error;
        }
    }

    reorderBookmarkDocument(groupId, sourceID, targetID, after = false) {
        const group = this.bookmarkGroup(groupId);
        if (!group || !sourceID || !targetID || sourceID === targetID) return false;
        const from = group.docs.indexOf(sourceID);
        const target = group.docs.indexOf(targetID);
        if (from < 0 || target < 0) return false;
        const docs = [...group.docs];
        const [moved] = docs.splice(from, 1);
        let insert = docs.indexOf(targetID);
        if (insert < 0) return false;
        if (after) insert++;
        docs.splice(insert, 0, moved);
        if (docs.every((id, index) => id === group.docs[index])) return false;
        this.updateBookmarkGroup(groupId, {docs});
        return true;
    }

    treeSortConfiguration(selection = this.selection) {
        if (!selection?.notebookId) return null;
        if (!selection.id) {
            const notebook = this.notebooks.find(item => item.id === selection.notebookId);
            return {kind: "notebook", id: selection.notebookId, mode: notebook?.sortMode};
        }
        const document = this.documents.get(documentKey(selection.notebookId, selection.path));
        return {kind: "document", id: selection.id, mode: document?.childrenSortMode ?? null};
    }

    async setTreeSortMode(sortMode, selection = this.selection) {
        const target = this.treeSortConfiguration(selection);
        if (!target) return false;
        const notebookId = selection.notebookId;
        const path = selection.path;
        if (target.kind === "notebook") {
            if (![0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].includes(sortMode) ||
                typeof this.api.setNotebookSortMode !== "function") return false;
            await this.api.setNotebookSortMode(notebookId, sortMode, this.controller.signal);
            const notebook = this.notebooks.find(item => item.id === notebookId);
            if (notebook) notebook.sortMode = sortMode;
        } else {
            if (!(sortMode === null || [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].includes(sortMode)) ||
                typeof this.api.setDocumentSortMode !== "function") return false;
            await this.api.setDocumentSortMode(target.id, sortMode, this.controller.signal);
            const document = this.documents.get(documentKey(notebookId, path));
            if (document) document.childrenSortMode = sortMode;
            this.branchSortModes.delete(documentKey(notebookId, path));
        }
        await this.refreshTreeOrder(notebookId, path, true);
        return true;
    }

    async setGlobalTreeSortMode(sortMode) {
        if (![0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].includes(sortMode) ||
            typeof this.api.setGlobalTreeSortMode !== "function") return false;
        await this.api.setGlobalTreeSortMode(sortMode, this.controller.signal);
        const fileTree = globalThis.window?.siyuan?.config?.fileTree;
        if (fileTree) fileTree.sort = sortMode;
        await this.refreshTreeOrder(null, "/", true);
        return true;
    }

    async reorderTreeDocument(sourceID, targetID, after, branchKey) {
        const docs = this.branches.get(branchKey);
        if (this.branchSortModes.get(branchKey) !== CUSTOM_TREE_SORT_MODE || !docs ||
            typeof this.api.reorderDocuments !== "function") return false;
        const source = docs.find(doc => doc.id === sourceID);
        const target = docs.find(doc => doc.id === targetID);
        if (!source || !target || source.notebookId !== target.notebookId ||
            documentKey(source.notebookId, parentPath(source.path)) !== branchKey) return false;
        const path = parentPath(source.path);
        const result = await this.api.reorderDocuments(sourceID, targetID, after, this.controller.signal);
        if (result?.changed === false) return false;
        await this.refreshTreeOrder(source.notebookId, path, false);
        return true;
    }

    notebookSelection(notebook) {
        return {notebookId: notebook.id, path: "/", title: notebook.name, id: ""};
    }

    documentSelection(doc) {
        return {notebookId: doc.notebookId, path: doc.path, title: doc.title || doc.name, id: doc.id};
    }

    async loadBranch(notebookId, path, mode = "cached") {
        if (!this.notebooks.some(item => item.id === notebookId)) return [];
        const key = documentKey(notebookId, path);
        if (mode === "cached" && this.branches.has(key)) return this.branches.get(key);
        if (this.branchRequests.has(key)) return this.branchRequests.get(key);
        const signal = this.controller.signal;
        const reuse = mode === "reorder" ? this.branches.get(key) : undefined;
        const request = (async () => {
            const result = typeof this.api.childrenWithMetadata === "function"
                ? await this.api.childrenWithMetadata(notebookId, path, signal, reuse)
                : await this.api.children(notebookId, path, signal, reuse);
            const docs = Array.isArray(result) ? result : result?.docs || [];
            const effectiveSortMode = Array.isArray(result) ? result[0]?.effectiveSortMode : result?.effectiveSortMode;
            if (this.disposed || signal.aborted) return [];
            this.branches.set(key, docs);
            if (Number.isInteger(effectiveSortMode)) this.branchSortModes.set(key, effectiveSortMode);
            else this.branchSortModes.delete(key);
            docs.forEach(doc => this.documents.set(documentKey(notebookId, doc.path), doc));
            return docs;
        })();
        this.branchRequests.set(key, request);
        try { return await request; }
        finally { if (this.branchRequests.get(key) === request) this.branchRequests.delete(key); }
    }

    async select(selection, {refresh = false, returning = false, focusRoot = null, preserveTreeFocus = false} = {}) {
        if (this.disposed || !this.notebooks.some(item => item.id === selection.notebookId)) return false;
        this.calendarActivity = null;
        this.cardsBeforeCalendarActivity = null;
        const generation = ++this.generation;
        const focusGeneration = this.treeFocusGeneration;
        const key = documentKey(selection.notebookId, selection.path);
        let docs = this.branches.get(key);
        let error = "";
        const context = selection.id && !this.documents.has(key)
            ? this.loadBranch(selection.notebookId, parentPath(selection.path)).catch(() => {}) : null;
        if (!docs) {
            if (!refresh) {
                this.pendingSelection = selection;
                this.emit({navigationPending: true});
            }
            try { docs = await this.loadBranch(selection.notebookId, selection.path); }
            catch (failure) { error = failure.message; }
            if (generation !== this.generation || this.disposed) return false;
        }
        const previewDocs = (docs || []).filter(doc => !doc.folder && !doc.bookmarkGroup && !doc.unavailable).slice(0, 8);
        if ((!refresh || this.selection) && previewDocs.some(doc => !this.previews.has(this.previewKey(doc)))) {
            await this.preparePreviews(previewDocs);
            if (generation !== this.generation || this.disposed) return false;
        }

        // Commit focus and cards together, unless the user left or changed focus while previews loaded.
        if (focusRoot && focusGeneration !== this.treeFocusGeneration) return false;
        this.pendingSelection = null;
        if (!refresh) this.activeBookmarkGroupId = null;
        let current = this.documents.get(key);
        this.selection = current ? this.documentSelection(current) : {...selection};
        let treeFocusChanged = Boolean(focusRoot);
        if (focusRoot) this.setTreeFocusRoot(focusRoot);
        else if (this.treeFocusRoot && !preserveTreeFocus) {
            if (this.selection.notebookId === this.treeFocusRoot.notebookId &&
                this.selection.id === this.treeFocusRoot.id) {
                this.treeFocusRoot = {...this.treeFocusRoot, path: this.selection.path, title: this.selection.title};
            } else if (this.selection.notebookId !== this.treeFocusRoot.notebookId ||
                !this.isPathWithin(this.selection.path, this.treeFocusRoot.path)) {
                this.resetTreeFocus(false, false);
                treeFocusChanged = true;
            }
        }
        // Breadcrumbs still need ancestor titles after a jump from a bookmark or the native tree.
        const missing = [];
        if (!refresh && !error && selection.id) {
            if (this.autoExpandTree) this.preserveTreePath(selection.notebookId, selection.path);
            for (const path of ancestorPaths(selection.path)) {
                const ancestorKey = documentKey(selection.notebookId, path);
                if (this.autoExpandTree) this.expanded.add(ancestorKey);
                if (!this.branches.has(ancestorKey)) missing.push(path);
            }
        }
        this.cards = this.branches.get(key) || docs || [];
        this.error = error;
        this.loading = false;
        this.save();
        this.emit(refresh
            ? (treeFocusChanged ? {selection: true, returning: true, treeFocus: true} : {})
            : {selection: true, returning, treeFocus: treeFocusChanged});
        if (missing.length) this.loadMissingAncestors(selection.notebookId, missing, generation);
        if (context && !current) context.then(() => {
            current = this.documents.get(key);
            if (generation !== this.generation || !current || this.selection?.id !== current.id) return;
            Object.assign(this.selection, this.documentSelection(current));
            this.save();
            this.emit({context: true});
        });
        return !error;
    }

    async loadMissingAncestors(notebookId, missing, generation) {
        for (const path of missing) {
            const key = documentKey(notebookId, path);
            if (generation !== this.generation || this.disposed) return;
            if (this.autoExpandTree && !this.expanded.has(key)) return;
            try { await this.loadBranch(notebookId, path); }
            catch {
                if (generation === this.generation) this.expanded.delete(key);
                break;
            }
        }
        if (generation === this.generation && !this.disposed) {
            this.emit(this.autoExpandTree ? {tree: true, reveal: true} : {context: true});
        }
    }

    cancelPendingSelection() {
        if (!this.pendingSelection) return;
        this.generation++;
        this.pendingSelection = null;
        this.loading = false;
        this.emit({context: true});
    }

    bookmarkGroup(id) {
        return this.bookmarkGroups.find(group => group.id === id);
    }

    bookmarkPath(id) {
        const path = [];
        const visited = new Set();
        let group = this.bookmarkGroup(id);
        while (group && !visited.has(group.id)) {
            visited.add(group.id);
            path.unshift(group);
            group = this.bookmarkGroup(group.parentId);
        }
        return path;
    }

    bookmarkTargets(blockId) {
        return this.bookmarkGroups.map(group => ({
            id: group.id,
            title: this.bookmarkPathTitle(group.id),
            icon: group.icon,
            added: group.docs.includes(blockId),
        }));
    }

    bookmarkPathTitle(id) {
        return this.bookmarkPath(id).map(group => group.name).join(" / ");
    }

    bookmarkDescendants(id) {
        const ids = new Set([id]);
        for (const parent of ids) {
            for (const group of this.bookmarkGroups) {
                if (group.parentId === parent) ids.add(group.id);
            }
        }
        return ids;
    }

    changeBookmarkGroups(groups, change = {bookmarks: true}) {
        this.bookmarkGroups = groups;
        this.save(true);
        this.emit(change);
    }

    applySyncedBookmarkGroups(groups) {
        if (!Array.isArray(groups) || !groups.every(validBookmarkGroup) ||
            JSON.stringify(groups) === JSON.stringify(this.bookmarkGroups)) return;
        this.bookmarkGroups = groups;
        for (const id of this.expandedBookmarkGroups) {
            if (!this.bookmarkGroup(id)) this.expandedBookmarkGroups.delete(id);
        }
        if (!this.bookmarkGroup(this.activeBookmarkGroupId)) this.activeBookmarkGroupId = null;
        this.emit({bookmarks: true});
    }

    setActiveBookmarkGroup(id) {
        const path = this.bookmarkPath(id);
        this.activeBookmarkGroupId = path.at(-1)?.id ?? null;
        if (this.autoExpandTree) {
            for (const group of path.slice(0, -1)) this.expandedBookmarkGroups.add(group.id);
        }
        this.save();
        this.emit({tree: true});
    }

    setTreeVisibility(layout, visible) {
        if (this.treeVisibility[layout] === visible) return;
        this.treeVisibility[layout] = visible;
        this.save();
    }

    async focusDocumentTree(doc, {selectDocument = true} = {}) {
        if (this.disposed || !doc?.id || doc.unavailable || doc.locked || doc.id === doc.notebookId) return false;
        const generation = ++this.treeFocusGeneration;
        const selectionGeneration = this.generation;
        const signal = this.controller.signal;
        const stale = () => this.disposed || signal.aborted || generation !== this.treeFocusGeneration ||
            selectionGeneration !== this.generation;
        // Resolve editor and native tree targets without expanding ancestors before the focus snapshot.
        if (!doc.path) {
            const info = await this.api.blockInfo(doc.id, signal, doc.notebookId);
            if (stale() || !info?.path?.endsWith(".sy") || (info.rootID && info.rootID !== doc.id)) return false;
            doc = {...doc, notebookId: info.box || doc.notebookId, path: info.path, title: info.rootTitle || doc.title};
        }
        if (doc.id === doc.notebookId || doc.path === "/" ||
            !this.notebooks.some(notebook => notebook.id === doc.notebookId)) return false;
        const key = documentKey(doc.notebookId, doc.path);
        await this.loadBranch(doc.notebookId, doc.path);
        if (stale()) return false;

        const root = this.documents.get(key) || doc;
        const alreadySelected = !this.activeBookmarkGroupId && !this.pendingSelection && !this.error &&
            this.selection?.notebookId === root.notebookId && this.selection.path === root.path &&
            this.cards === this.branches.get(key);
        if (selectDocument && !alreadySelected) {
            return this.select(this.documentSelection(root), {focusRoot: root});
        }
        this.setTreeFocusRoot(root);
        this.save();
        this.emit({treeFocus: true});
        return true;
    }

    setTreeFocusRoot(root) {
        if (!this.treeFocusRoot) this.treeFocusExpanded = new Set(this.expanded);
        this.treeFocusRoot = {...root, title: root.title || root.name || "未命名文档"};
        this.restoredTreeFocus = null;
        this.expanded.add(documentKey(root.notebookId, root.path));
        this.treeSections.notebooks = true;
    }

    async restoreTreeFocus() {
        const saved = this.treeFocusRoot
            ? {id: this.treeFocusRoot.id, notebookId: this.treeFocusRoot.notebookId, path: this.treeFocusRoot.path}
            : this.restoredTreeFocus;
        if (!saved) return false;
        const generation = this.generation;
        const focusGeneration = this.treeFocusGeneration;
        const signal = this.controller.signal;
        const stale = () => signal.aborted || this.disposed || generation !== this.generation ||
            focusGeneration !== this.treeFocusGeneration;
        const clear = () => {
            if (stale()) return false;
            if (this.treeFocusRoot) this.resetTreeFocus();
            else if (this.restoredTreeFocus) {
                this.restoredTreeFocus = null;
                this.save();
            }
            return false;
        };
        let notebookId = saved.notebookId;
        let path = saved.path;
        if (!this.notebooks.some(notebook => notebook.id === notebookId)) return clear();
        if (this.api.blockInfo) {
            try {
                const info = await this.api.blockInfo(saved.id, signal);
                if (stale()) return false;
                if (info?.path?.endsWith(".sy")) {
                    notebookId = info.box || notebookId;
                    path = info.path;
                }
            } catch {
                if (stale()) return false;
            }
        }
        if (!this.notebooks.some(notebook => notebook.id === notebookId)) return clear();
        try { await this.loadBranch(notebookId, parentPath(path)); }
        catch { return clear(); }
        if (stale()) return false;
        const root = this.documents.get(documentKey(notebookId, path));
        if (!root || root.id !== saved.id) return clear();
        this.restoredTreeFocus = null;
        return this.focusDocumentTree(root, {selectDocument: false});
    }

    exitTreeFocus() {
        return this.resetTreeFocus();
    }

    resetTreeFocus(save = true, emit = true) {
        if (!this.treeFocusRoot) return false;
        this.treeFocusGeneration++;
        this.treeFocusRoot = null;
        this.restoredTreeFocus = null;
        if (this.treeFocusExpanded) this.expanded = new Set(this.treeFocusExpanded);
        this.treeFocusExpanded = null;
        if (save) this.save();
        if (emit) this.emit({treeFocus: true});
        return true;
    }

    toggleBookmarkGroup(id) {
        if (this.expandedBookmarkGroups.has(id)) this.expandedBookmarkGroups.delete(id);
        else this.expandedBookmarkGroups.add(id);
        this.save();
        this.emit({bookmarkBranch: id});
    }

    createBookmarkGroup(name, parentId = null) {
        if (!name?.trim()) throw new Error("请输入分组名称");
        const group = {
            id: Array.from(window.crypto.getRandomValues(new Uint32Array(2)), value => value.toString(36)).join("-"),
            parentId: this.bookmarkGroup(parentId)?.id ?? null,
            name: name.trim(),
            docs: [],
        };
        this.changeBookmarkGroups([...this.bookmarkGroups, group]);
        return group;
    }

    updateBookmarkGroup(id, changes) {
        const group = this.bookmarkGroup(id);
        if (!group) return;
        const groups = this.bookmarkGroups.map(entry => entry === group ? {...group, ...changes} : entry);
        this.changeBookmarkGroups(groups);
    }

    moveBookmarkGroup(id, parentId) {
        if (parentId && (!this.bookmarkGroup(parentId) || this.bookmarkDescendants(id).has(parentId))) return;
        this.updateBookmarkGroup(id, {parentId});
    }

    reorderBookmarkGroup(id, targetID, after = false) {
        const source = this.bookmarkGroup(id);
        const target = this.bookmarkGroup(targetID);
        if (!source || !target || source === target || source.parentId !== target.parentId) return;
        const siblings = this.bookmarkGroups.filter(group => group.parentId === source.parentId);
        const from = siblings.indexOf(source);
        if (from < 0 || siblings.indexOf(target) < 0) return;
        const ordered = [...siblings];
        const [moved] = ordered.splice(from, 1);
        let insert = ordered.indexOf(target);
        if (after) insert++;
        ordered.splice(insert, 0, moved);
        if (ordered.every((group, index) => group === siblings[index])) return;
        const slots = this.bookmarkGroups.flatMap((group, index) => group.parentId === source.parentId ? [index] : []);
        const next = [...this.bookmarkGroups];
        slots.forEach((slot, index) => { next[slot] = ordered[index]; });
        this.changeBookmarkGroups(next);
    }

    removeBookmarkGroup(id) {
        const removed = this.bookmarkDescendants(id);
        if (removed.has(this.activeBookmarkGroupId)) this.activeBookmarkGroupId = null;
        for (const groupId of removed) this.expandedBookmarkGroups.delete(groupId);
        this.changeBookmarkGroups(this.bookmarkGroups.filter(group => !removed.has(group.id)));
    }

    setBookmark(groupId, blockId, present) {
        if (present) return this.addBookmarks(groupId, [blockId]);
        const group = this.bookmarkGroup(groupId);
        if (!group?.docs.includes(blockId)) return;
        this.changeBookmarkGroups(this.bookmarkGroups.map(entry => entry === group ? withoutBookmark(group, blockId) : entry));
    }

    addBookmarks(groupId, blockIds) {
        const group = this.bookmarkGroup(groupId);
        if (!group) return 0;
        const existing = new Set(group.docs);
        const added = [...new Set(blockIds)].filter(id => id && !existing.has(id));
        if (added.length) this.updateBookmarkGroup(groupId, {docs: [...group.docs, ...added]});
        return added.length;
    }

    updateDocumentIcons(icons) {
        // One override per document also covers independent snapshots and reads already in flight.
        for (const [id, icon] of icons) this.documentIcons.set(id, icon);
        this.emit({documentIcons: icons});
    }

    documentColor(id) {
        const color = this.documentColors[id];
        return Object.hasOwn(BOOKMARK_COLORS, color) ? color : "";
    }

    setDocumentColor(id, color) {
        if (!id || (color && !Object.hasOwn(BOOKMARK_COLORS, color)) || this.documentColor(id) === color) return;
        const colors = {...this.documentColors};
        if (color) colors[id] = color;
        else delete colors[id];
        this.documentColors = colors;
        this.save();
        this.emit({documentColor: id});
    }

    bookmarkColor(groupId, blockId) {
        const color = this.bookmarkGroup(groupId)?.colors?.[blockId];
        return Object.hasOwn(BOOKMARK_COLORS, color) ? color : "";
    }

    setBookmarkColor(groupId, blockId, color) {
        const group = this.bookmarkGroup(groupId);
        if (!group?.docs.includes(blockId) || (color && !Object.hasOwn(BOOKMARK_COLORS, color)) ||
            this.bookmarkColor(groupId, blockId) === color) return;
        const colors = {...group.colors};
        if (color) colors[blockId] = color;
        else delete colors[blockId];
        this.changeBookmarkGroups(this.bookmarkGroups.map(entry => entry === group ? {...entry, colors} : entry),
            {bookmarkColor: groupId});
    }

    moveBookmark(fromId, toId, blockId) {
        const from = this.bookmarkGroup(fromId);
        const to = this.bookmarkGroup(toId);
        if (!from?.docs.includes(blockId) || !to || from === to) return;
        let target = to.docs.includes(blockId) ? to : {...to, docs: [...to.docs, blockId]};
        const color = this.bookmarkColor(fromId, blockId);
        if (color && !this.bookmarkColor(toId, blockId)) target = {...target, colors: {...to.colors, [blockId]: color}};
        const source = withoutBookmark(from, blockId);
        this.changeBookmarkGroups(this.bookmarkGroups.map(group => group === from ? source : group === to ? target : group));
    }

    async loadBookmarkItems(group, signal) {
        const items = [];
        for (let offset = 0; offset < group.docs.length && !signal.aborted; offset += 12) {
            const batch = await Promise.all(group.docs.slice(offset, offset + 12).map(async id => {
                try {
                    const info = await this.api.blockInfo(id, signal);
                    const notebook = this.notebooks.find(item => item.id === info?.box);
                    if (info?.rootID && notebook && info.path?.endsWith(".sy")) {
                        const bookmarkBlock = id !== info.rootID;
                        return {id, rootID: info.rootID, notebookId: notebook.id, path: info.path, title: info.rootTitle || "未命名文档",
                            icon: bookmarkBlock ? "" : info.rootIcon, bookmarkBlock};
                    }
                } catch (error) {
                    if (signal.aborted) throw error;
                }
                return {id, title: "书签暂不可用", unavailable: true};
            }));
            items.push(...batch.map(doc => ({...doc, bookmarkReference: group.id})));
        }
        const metadataNeeded = items.filter(doc => {
            if (doc.unavailable || doc.bookmarkBlock) return false;
            const cached = this.documents.get(documentKey(doc.notebookId, doc.path));
            if (cached?.id === doc.id && cached.subFileCount !== undefined) {
                doc.subFileCount = cached.subFileCount;
                doc.mtime = cached.mtime;
                return false;
            }
            return true;
        });
        if (this.api.docsInfo) {
            for (let offset = 0; offset < metadataNeeded.length && !signal.aborted; offset += 40) {
                const batch = metadataNeeded.slice(offset, offset + 40);
                try {
                    const metadata = await this.api.docsInfo(batch.map(doc => doc.id), signal);
                    for (const doc of batch) Object.assign(doc, metadata.get(doc.id));
                } catch (error) {
                    if (signal.aborted) throw error;
                    // A metadata failure should still leave the bookmarks openable.
                    break;
                }
            }
        }
        return items;
    }

    toggleTreeSection(section) {
        this.treeSections[section] = !this.treeSections[section];
        this.save();
        this.emit({treeSections: true});
    }

    setCalendarVisible(visible) {
        const next = Boolean(visible);
        if (next === this.calendar.visible) return;
        this.calendar.visible = next;
        this.save();
        this.emit({calendarVisibility: true, treeSections: true});
    }

    setCalendarMode(mode) {
        const next = mode === "activity" ? "activity" : "diary";
        if (next === this.calendar.lastMode) return;
        this.calendar.lastMode = next;
        this.save();
        this.emit({calendarMode: true});
    }

    setCalendarWeek(week) {
        const next = Boolean(week);
        if (next === this.calendar.week) return;
        this.calendar.week = next;
        this.save();
        this.emit({calendarView: true});
    }

    setDiarySettings(value = {}) {
        const next = normalizeDiarySettings({...this.diary, ...value});
        if (JSON.stringify(next) === JSON.stringify(this.diary)) return;
        this.diary = next;
        this.save();
        this.emit({diarySettings: true});
    }

    applySyncedCalendarSettings(value = {}) {
        const previousCalendar = this.calendar;
        const previousDiary = this.diary;
        const nextCalendar = normalizeCalendarSettings({...this.calendar, ...(value.calendar || {})});
        const nextDiary = normalizeDiarySettings({...this.diary, ...(value.diary || {})});
        const visibleChanged = previousCalendar.visible !== nextCalendar.visible;
        const modeChanged = previousCalendar.lastMode !== nextCalendar.lastMode;
        const viewChanged = previousCalendar.week !== nextCalendar.week;
        const diaryChanged = previousDiary.notebookId !== nextDiary.notebookId;
        const enabledChanged = previousCalendar.enabled !== nextCalendar.enabled;
        if (!visibleChanged && !modeChanged && !viewChanged && !diaryChanged && !enabledChanged) return false;
        this.calendar = nextCalendar;
        this.diary = nextDiary;
        const change = {calendarSync: true};
        if (visibleChanged || enabledChanged) Object.assign(change, {calendarVisibility: true, treeSections: true});
        if (modeChanged) change.calendarMode = true;
        if (viewChanged) change.calendarView = true;
        if (diaryChanged) change.diarySettings = true;
        this.emit(change);
        return true;
    }

    setCalendarActivity(docs, date) {
        if (!this.calendarActivity) this.cardsBeforeCalendarActivity = this.cards;
        this.calendarActivity = {date, docs: Array.isArray(docs) ? docs : []};
        this.cards = this.calendarActivity.docs;
        this.error = "";
        this.loading = false;
        this.emit({calendarActivity: true, cards: true, context: true});
    }

    clearCalendarActivity(emit = false) {
        if (!this.calendarActivity) return;
        this.calendarActivity = null;
        if (this.cardsBeforeCalendarActivity) this.cards = this.cardsBeforeCalendarActivity;
        this.cardsBeforeCalendarActivity = null;
        if (emit) this.emit({calendarActivity: true, cards: true, context: true});
    }

    setTreeSectionPreferences(order, visibility) {
        const nextOrder = normalizeTreeSectionOrder(order);
        const nextVisibility = normalizeTreeSectionVisibility(visibility);
        const orderChanged = nextOrder.some((name, index) => name !== this.treeSectionOrder[index]);
        const visibilityChanged = TREE_SECTION_ORDER.some(name => nextVisibility[name] !== this.treeSectionVisibility[name]);
        if (!orderChanged && !visibilityChanged) return;
        this.treeSectionOrder = nextOrder;
        this.treeSectionVisibility = nextVisibility;
        this.save();
        this.emit({treeSections: true});
    }

    togglePinnedLayout() {
        this.pinnedLayout = this.pinnedLayout === "tiles" ? "tree" : "tiles";
        this.save();
        this.emit({pinnedLayout: true});
    }

    async setRecentSort(sort) {
        if (!Object.hasOwn(RECENT_DOC_LABELS, sort) || sort === this.recentSort) return;
        this.recentSort = sort;
        this.recentDocs = [];
        this.save();
        this.emit({recent: true});
        await this.loadRecentDocs();
    }

    setRecentDocCount(value) {
        const count = normalizeRecentDocCount(value, this.recentDocCount);
        if (count === this.recentDocCount) return;
        this.recentDocCount = count;
        this.save();
        this.emit({recent: true});
    }

    expandTreeSections() {
        for (const name of Object.keys(this.treeSections)) this.treeSections[name] = true;
        this.closedNotebooksExpanded = true;
        this.save();
        this.emit({treeSections: true});
    }

    toggleClosedNotebooks() {
        this.closedNotebooksExpanded = !this.closedNotebooksExpanded;
        this.save();
        this.emit({tree: true});
    }

    get expandedNotebooks() {
        return this.notebooks.filter(book => this.expanded.has(documentKey(book.id, "/")));
    }

    toggleNotebookTrees() {
        // Only toggle roots. Descendant keys preserve depth and are shared with pinned documents.
        const open = this.expandedNotebooks;
        const restore = this.notebooks.filter(book => this.foldedNotebookIds.includes(book.id));
        this.foldedNotebookIds = open.map(book => book.id);
        const books = open.length ? open : restore.length ? restore : this.notebooks;
        return Promise.all(books.map(book => this.toggle(book.id, "/")));
    }

    collapseTree() {
        this.expanded.clear();
        this.followTabExpanded.clear();
        this.foldedNotebookIds = [];
        this.expandedBookmarkGroups.clear();
        this.closedNotebooksExpanded = false;
        for (const name of Object.keys(this.treeSections)) this.treeSections[name] = false;
        this.save();
        this.emit({tree: true, treeSections: true});
    }

    async toggle(notebookId, path) {
        const key = documentKey(notebookId, path);
        this.preserveTreePath(notebookId, path);
        if (this.expanded.has(key)) this.expanded.delete(key);
        else {
            this.expanded.add(key);
            if (!this.branches.has(key)) {
                const {signal} = this.controller;
                this.emit({treeBranch: key}); // Rotate the arrow while the first load is pending.
                let failure;
                try { await this.loadBranch(notebookId, path); }
                catch (error) { failure = error; }
                if (signal.aborted || !this.expanded.has(key)) return;
                if (failure) {
                    this.expanded.delete(key);
                    this.error = failure.message;
                }
            }
        }
        this.save();
        this.emit({treeBranch: key});
    }

    async refreshTreeOrder(box, parent, recursive = true) {
        const {signal} = this.controller;
        const keys = new Set([...this.branches.keys(), ...this.branchRequests.keys()]);
        for (const key of keys) {
            if (signal.aborted) return;
            const separator = key.indexOf(":");
            const notebookId = key.slice(0, separator);
            const path = key.slice(separator + 1);
            if (box && box !== notebookId) continue;
            // A sort mode is inherited by descendants. A manual drag only reorders siblings.
            const affected = recursive ? parent === "/" || this.isPathWithin(path, parent) : path === parent;
            if (!affected) continue;
            const selected = doc => doc?.notebookId === notebookId && doc.path === path;
            try {
                // A load already in flight may still contain the preceding order.
                if (this.branchRequests.has(key)) await this.branchRequests.get(key);
                if (signal.aborted) return;
                const previous = this.branches.get(key);
                if (!previous) continue;
                if (!this.expanded.has(key) && !selected(this.selection) && !selected(this.pendingSelection)) {
                    this.branches.delete(key);
                    this.branchSortModes.delete(key);
                    continue;
                }
                const previousSortMode = this.branchSortModes.get(key);
                const docs = await this.loadBranch(notebookId, path, "reorder");
                if (signal.aborted) return;
                const sameOrder = docs.length === previous.length && docs.every((doc, i) => doc.id === previous[i].id);
                if (sameOrder && previousSortMode === this.branchSortModes.get(key)) continue;
                const cards = selected(this.selection);
                if (cards) this.cards = docs;
                this.emit({treeOrder: key, cards});
            } catch (error) {
                if (!signal.aborted) console.warn("[card-tree] Could not refresh document order", error);
            }
        }
    }

    async loadExpanded() {
        const signal = this.controller.signal;
        for (const key of [...this.expanded]) {
            if (this.disposed || signal.aborted) return;
            const separator = key.indexOf(":");
            const notebookId = key.slice(0, separator);
            try { await this.loadBranch(notebookId, key.slice(separator + 1)); } catch { this.expanded.delete(key); }
        }
        this.emit({tree: true});
    }

    previewKey(doc) { return `${doc.notebookId}:${doc.id}:${doc.mtime}`; }

    async preparePreviews(docs, signal = this.controller.signal, limit = 8) {
        const candidates = docs.filter(doc => !doc.folder && !doc.bookmarkGroup && !doc.unavailable).slice(0, limit);
        await Promise.all(candidates.map(async doc => {
            const key = this.previewKey(doc);
            if (this.previews.has(key)) return;
            try {
                const data = await this.api.preview(doc, signal);
                if (!signal.aborted && !this.disposed) this.previews.set(key, this.parse(data.content));
            } catch (error) {
                if (!signal.aborted && !this.disposed) this.previews.set(key, {error: error.message});
            }
        }));
    }

    hydrate(doc) {
        const key = this.previewKey(doc);
        if (this.disposed || this.previews.has(key) || this.previewRequests.has(key)) return;
        this.previewRequests.set(key, true);
        this.previewQueue.push({doc, key, signal: this.controller.signal, epoch: this.previewEpoch});
        this.drainPreviews();
    }

    drainPreviews() {
        while (!this.disposed && this.activePreviews < 4 && this.previewQueue.length) {
            const job = this.previewQueue.shift();
            if (job.signal.aborted || job.epoch !== this.previewEpoch) continue;
            const stillListed = job.doc.bookmarkReference
                ? this.bookmarkGroups.some(group => group.docs.includes(job.doc.id))
                : this.cards.some(doc => this.previewKey(doc) === job.key);
            if (!stillListed) {
                this.previewRequests.delete(job.key);
                continue;
            }
            this.activePreviews++;
            this.api.preview(job.doc, job.signal).then(data => {
                if (!job.signal.aborted && !this.disposed && job.epoch === this.previewEpoch) this.previews.set(job.key, this.parse(data.content));
            }).catch(error => {
                if (!job.signal.aborted && !this.disposed && job.epoch === this.previewEpoch) this.previews.set(job.key, {error: error.message});
            }).finally(() => {
                this.activePreviews--;
                if (!job.signal.aborted && job.epoch === this.previewEpoch) this.previewRequests.delete(job.key);
                if (this.previews.size > 300) this.previews.delete(this.previews.keys().next().value);
                this.emit({preview: job.key});
                this.drainPreviews();
            });
        }
    }

    retryPreview(doc) {
        this.previews.delete(this.previewKey(doc));
        this.hydrate(doc);
    }

    async createChild(doc, title = "", folder = false) {
        if (!doc?.notebookId || !doc.path) throw new Error("无法确定新建文档的位置");
        const name = String(title || "").trim().replaceAll("/", "／");
        const id = await this.api.createDoc(doc.notebookId, doc.path, name, this.controller.signal);
        let folderError;
        if (folder) {
            try { await this.api.markFolder(id, this.controller.signal); }
            catch (error) { folderError = error; }
        }
        const branchKey = documentKey(doc.notebookId, doc.path);
        this.branches.delete(branchKey);
        this.branchSortModes.delete(branchKey);
        const children = await this.loadBranch(doc.notebookId, doc.path, "reload");
        const created = children.find(item => item.id === id);
        if (created && folder && !folderError) created.folder = true;
        const parent = this.documents.get(branchKey);
        if (parent) parent.subFileCount = children.length;
        this.emit({tree: true});
        if (this.selection && documentKey(this.selection.notebookId, this.selection.path) === branchKey) {
            this.cards = children;
            this.emit({cards: true});
        }
        if (folderError) throw new Error("文档已创建，目录标记保存失败：" + folderError.message);
        return created || {id, folder, notebookId: doc.notebookId, title: name || "未命名文档",
            path: childDocumentPath(doc.path, id), subFileCount: 0};
    }

    hPathFromDocuments(doc) {
        const names = [];
        let current = doc;
        while (current?.id) {
            names.unshift(String(current.title || current.name || "未命名文档").trim() || "未命名文档");
            const path = parentPath(current.path);
            if (path === "/") break;
            current = this.documents.get(documentKey(doc.notebookId, path));
            if (!current) break;
        }
        return "/" + names.map(name => name.replaceAll("/", "／")).join("/");
    }

    invalidatePreviews() {
        this.previewEpoch++;
        this.previews.clear();
        this.previewRequests.clear();
        this.previewQueue = [];
        this.emit({cards: true});
    }

    cardPreferences(bookmarks = false) {
        return bookmarks ? this.bookmarkCardPreferences : this;
    }

    setCardPreference(key, value, bookmarks = false) {
        if (!Object.hasOwn(CARD_PREFERENCE_CHOICES, key) || !CARD_PREFERENCE_CHOICES[key].includes(value)) return;
        const preferences = this.cardPreferences(bookmarks);
        if (preferences[key] === value) return;
        if (bookmarks) this.bookmarkCardPreferences = {...preferences, [key]: value};
        else this[key] = value;
        this.save();
        const change = key === "sort" ? {cards: true} : key === "cardDensity" ? {settings: true} : {cardLayout: true};
        this.emit({...change, cardScope: bookmarks ? "bookmarks" : "documents"});
    }

    setSort(sort, bookmarks = false) {
        this.setCardPreference("sort", sort, bookmarks);
    }

    setCardDensity(density, bookmarks = false) {
        this.setCardPreference("cardDensity", density, bookmarks);
    }

    setCardHeight(value, compact = false) {
        const key = compact ? "compactCardHeight" : "cardHeight";
        const fallback = compact ? DEFAULT_COMPACT_CARD_HEIGHT : DEFAULT_CARD_HEIGHT;
        const next = normalizeCardHeight(value, fallback);
        if (next === this[key]) return;
        this[key] = next;
        this.save();
        this.emit({settings: true});
    }

    setCardBorder(enabled, color) {
        this.cardBorderEnabled = Boolean(enabled);
        this.cardBorderColor = normalizeBorderColor(color);
        this.save();
        this.emit({settings: true});
    }

    setTreeRowSpacing(value) {
        const spacing = normalizeTreeRowSpacing(value, this.treeRowSpacing);
        if (spacing === this.treeRowSpacing) return;
        this.treeRowSpacing = spacing;
        this.save();
        this.emit({settings: true});
    }

    setFontSize(mobile, value) {
        const key = mobile ? "mobileFontSize" : "desktopFontSize";
        const next = normalizeFontSize(value, this[key]);
        if (next === this[key]) return;
        this[key] = next;
        this.save();
        this.emit({settings: true});
    }

    setCardTitleLines(value) {
        if (!CARD_TITLE_LINES.includes(value) || this.cardTitleLines === value) return;
        this.cardTitleLines = value;
        this.save();
        this.emit({settings: true});
    }

    setCardLayout(layout, narrow = false, bookmarks = false) {
        this.setCardPreference(narrow ? "narrowCardLayout" : "wideCardLayout", layout, bookmarks);
    }

    setCardGrouping(mode, narrow = false, bookmarks = false) {
        this.setCardPreference(narrow ? "narrowCardGrouping" : "wideCardGrouping", mode, bookmarks);
    }

    setCardGroupCollapsed(key, collapsed) {
        if (collapsed) {
            this.collapsedCardGroups.add(key);
            if (this.collapsedCardGroups.size > MAX_COLLAPSED_CARD_GROUPS) {
                this.collapsedCardGroups.delete(this.collapsedCardGroups.values().next().value);
            }
        } else this.collapsedCardGroups.delete(key);
        this.save();
        this.emit({cardGroup: key});
    }

    setAutoExpandTree(enabled) {
        this.autoExpandTree = Boolean(enabled);
        this.save();
    }

    setFollowActiveTab(enabled) {
        this.followActiveTab = Boolean(enabled);
        if (!this.followActiveTab) this.followTabExpanded.clear();
        this.save();
    }

    setRestoreTreeAfterTabSwitch(enabled) {
        this.restoreTreeAfterTabSwitch = Boolean(enabled);
        if (!this.restoreTreeAfterTabSwitch) this.followTabExpanded.clear();
        this.save();
    }

    setMinCardEntryDepth(value) {
        const depth = normalizeCardEntryDepth(value, this.minCardEntryDepth);
        if (depth === this.minCardEntryDepth) return;
        this.minCardEntryDepth = depth;
        this.save();
    }

    isBelowCardEntryDepth(path) {
        const depth = path ? path.split("/").filter(Boolean).length : 1;
        return depth < this.minCardEntryDepth;
    }

    setLocateMode(mode) {
        if (!Object.hasOwn(LOCATE_MODE_LABELS, mode) || mode === this.locateMode) return;
        this.locateMode = mode;
        this.save();
    }

    setHoverPreviewEnabled(enabled) {
        this.hoverPreviewEnabled = Boolean(enabled);
        this.save();
    }

    setShowCreateChildButton(enabled) {
        this.showCreateChildButton = Boolean(enabled);
        this.save();
        this.emit({tree: true});
    }

    preserveTreePath(notebookId, path) {
        // A manual action keeps the whole path visible on subsequent tab switches.
        for (const branch of [...ancestorPaths(path), path]) {
            this.followTabExpanded.delete(documentKey(notebookId, branch));
        }
    }

    async locateDocument(id, notebookId, {treeOnly = false, followTab = false, isCurrent = () => true} = {}) {
        if (!id || typeof this.api.blockInfo !== "function" || !isCurrent()) return null;
        const {signal} = this.controller;
        const info = await this.api.blockInfo(id, signal);
        if (signal.aborted || !isCurrent()) return null;
        const targetNotebookId = info?.box || notebookId;
        const notebook = this.notebooks.find(item => item.id === targetNotebookId);
        if (signal.aborted || !notebook) return null;

        // A notebook document has no .sy path. Its root row sits above the first document level.
        const isNotebook = id === targetNotebookId;
        const path = isNotebook ? "/" : info?.path;
        if (!isNotebook && (typeof path !== "string" || !path.endsWith(".sy"))) return null;
        treeOnly ||= this.locateMode === "tree" || (this.locateMode === "depth" && this.isBelowCardEntryDepth(path));
        const ancestors = isNotebook ? ["/"] : ancestorPaths(path);
        let siblings;
        for (const branch of ancestors) {
            if (!isCurrent()) return null;
            if (siblings && !siblings.some(doc => doc.path === branch)) return null;
            siblings = await this.loadBranch(targetNotebookId, branch, "reload");
            if (signal.aborted || !isCurrent()) return null;
        }
        const target = isNotebook ? {
            id, notebookId: targetNotebookId, path, title: notebook.name, icon: notebook.icon, subFileCount: siblings.length,
        } : siblings.find(doc => doc.id === id);
        if (!target || !isCurrent()) return null;
        // Restore the pre-focus branches before expanding the new path, and only for a successful manual locate.
        if (treeOnly && !followTab && this.treeFocusRoot && (this.treeFocusRoot.notebookId !== targetNotebookId ||
            !this.isPathWithin(path, this.treeFocusRoot.path))) {
            this.resetTreeFocus(false, false);
        }
        const restore = followTab && this.restoreTreeAfterTabSwitch;
        if (restore) {
            // Restore only after the next target is ready, so stale or failed requests keep the current tree.
            for (const key of this.followTabExpanded) this.expanded.delete(key);
            this.followTabExpanded.clear();
        } else this.preserveTreePath(targetNotebookId, path);
        for (const branch of ancestors) {
            const key = documentKey(targetNotebookId, branch);
            if (restore && !this.expanded.has(key)) this.followTabExpanded.add(key);
            this.expanded.add(key);
        }
        if (treeOnly) {
            this.treeSections.notebooks = true;
            this.save();
            this.emit({tree: true, treeSections: true});
        } else {
            const parent = !isNotebook && this.documents.get(documentKey(targetNotebookId, parentPath(path)));
            await this.select(parent ? this.documentSelection(parent) : this.notebookSelection(notebook));
        }
        return {...target, treeOnly};
    }

    async renameDocument(doc, title) {
        const name = String(title || "").trim();
        if (this.disposed || !doc?.id || !name || name === doc.title) return false;
        await this.api.renameDoc(doc.notebookId, doc.path, name);
        if (!this.disposed) await this.refresh();
        return true;
    }

    async deleteDocument(doc) {
        if (this.disposed || !doc?.id) return false;
        await this.api.removeDoc(doc.notebookId, doc.path);
        if (!this.disposed) {
            this.clearExpandedSubtree(doc.notebookId, doc.path);
            await this.refresh();
        }
        return true;
    }

    clearExpandedSubtree(notebookId, path, save = true) {
        const prefix = `${notebookId}:`;
        let changed = false;
        for (const key of this.expanded) {
            if (!key.startsWith(prefix)) continue;
            if (this.isPathWithin(key.slice(prefix.length), path)) {
                this.expanded.delete(key);
                this.followTabExpanded.delete(key);
                changed = true;
            }
        }
        if (changed && save) this.save();
    }

    isPathWithin(path, ancestor) {
        for (let current = path; current && current !== "/"; current = parentPath(current)) {
            if (current === ancestor) return true;
        }
        return false;
    }

    async survivingSelection(selection, signal) {
        let path = parentPath(selection.path);
        while (path !== "/") {
            const docs = await this.api.children(selection.notebookId, parentPath(path), signal);
            const parent = docs.find(doc => doc.path === path);
            if (parent) return this.documentSelection(parent);
            path = parentPath(path);
        }
        const notebook = this.notebooks.find(item => item.id === selection.notebookId);
        return notebook ? this.notebookSelection(notebook) : {...selection, path: "/", id: ""};
    }

    visibleCards(query = "", sort = this.sort, source = this.cards) {
        const terms = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
        const cards = source.filter(doc => terms.every(term => doc.title.toLocaleLowerCase().includes(term)));
        if (sort === "updated") {
            cards.sort((a, b) => {
                const first = documentUpdateTime(a) ?? Number.MIN_SAFE_INTEGER;
                const second = documentUpdateTime(b) ?? Number.MIN_SAFE_INTEGER;
                return second - first;
            });
        }
        if (sort === "title") cards.sort((a, b) => a.title.localeCompare(b.title, "zh-CN", {numeric: true}));
        return cards;
    }

    async up() {
        const selection = this.selection;
        if (!selection?.id) return;
        const path = parentPath(selection.path);
        if (path === "/") {
            const notebook = this.notebooks.find(item => item.id === selection.notebookId);
            if (notebook) await this.select(this.notebookSelection(notebook), {returning: true});
            return;
        }
        const parent = this.documents.get(documentKey(selection.notebookId, path));
        if (parent) await this.select(this.documentSelection(parent), {returning: true});
        else {
            // Resolve a restored selection's parent from its sibling list.
            const generation = this.generation;
            await this.loadBranch(selection.notebookId, parentPath(path));
            if (this.generation !== generation) return;
            const resolved = this.documents.get(documentKey(selection.notebookId, path));
            if (resolved) await this.select(this.documentSelection(resolved), {returning: true});
        }
    }

    async refresh(selection = this.pendingSelection || this.selection) {
        const navigating = Boolean(this.pendingSelection);
        const generation = ++this.generation;
        this.controller.abort();
        this.controller = new AbortController();
        const signal = this.controller.signal;
        this.previewEpoch++;
        this.branches.clear();
        this.branchSortModes.clear();
        this.branchRequests.clear();
        this.documents.clear();
        this.documentIcons.clear();
        this.previews.clear();
        this.previewRequests.clear();
        this.previewQueue = [];
        this.error = "";
        this.loading = true;
        this.emit(this.selection ? {context: true} : {});
        const sections = Promise.all([this.loadPinnedDocs(), this.loadRecentDocs()]);
        try {
            // Check access before trying to resolve the previous document or its siblings.
            const items = await this.loadNotebookList();
            if (signal.aborted || generation !== this.generation || this.disposed) return;
            const previous = this.notebooks;
            this.setNotebooks(items);
            const notebooks = this.notebooks;
            const readable = new Set(notebooks.map(item => item.id));
            const selectionClosed = this.selection && !readable.has(this.selection.notebookId);
            if (selectionClosed) {
                this.selection = null;
                this.cards = [];
            }
            if (selectionClosed || previous.some(item => !readable.has(item.id))) {
                this.emit({readable, selection: selectionClosed && !this.activeBookmarkGroupId});
            }
            if (selection && !readable.has(selection.notebookId)) selection = null;
            if (selection?.id && typeof this.api.blockInfo === "function") {
                try {
                    const info = await this.api.blockInfo(selection.id, signal);
                    if (signal.aborted || generation !== this.generation || this.disposed) return;
                    if (info?.path && info.path.endsWith(".sy")) {
                        if (info.path !== selection.path) this.clearExpandedSubtree(selection.notebookId, selection.path, false);
                        selection = {...selection, notebookId: info.box || selection.notebookId, path: info.path};
                    } else {
                        throw new Error("无法读取文档路径");
                    }
                } catch (error) {
                    if (signal.aborted || generation !== this.generation || this.disposed) return;
                    const siblings = await this.api.children(selection.notebookId, parentPath(selection.path), signal);
                    const current = siblings.find(doc => doc.id === selection.id);
                    selection = current ? this.documentSelection(current) : await this.survivingSelection(selection, signal);
                }
            }
            if (signal.aborted || generation !== this.generation || this.disposed) return;
            const notebook = notebooks.find(item => item.id === selection?.notebookId) || notebooks[0];
            if (notebook) {
                const sameNotebook = notebook.id === selection?.notebookId;
                await this.select(sameNotebook ? selection : this.notebookSelection(notebook), {
                    refresh: !navigating && (!selection || sameNotebook || this.activeBookmarkGroupId !== null),
                    preserveTreeFocus: Boolean(this.treeFocusRoot && selection && this.selection &&
                        selection.notebookId === this.selection.notebookId && selection.id === this.selection.id),
                });
            }
            else {
                this.pendingSelection = null;
                this.selection = null;
                this.cards = [];
                this.loading = false;
                this.emit();
            }
            await this.loadExpanded();
            await this.restoreTreeFocus();
        } catch (error) {
            if (signal.aborted || generation !== this.generation || this.disposed) return;
            this.pendingSelection = null;
            this.error = error.message;
            this.loading = false;
            this.emit();
        }
        await sections;
        if (!signal.aborted) this.emit({bookmarkRefresh: true});
    }

    dispose() {
        this.disposed = true;
        this.generation++;
        this.controller.abort();
        this.previewQueue = [];
        this.documentIcons.clear();
        this.listeners.clear();
    }
}
