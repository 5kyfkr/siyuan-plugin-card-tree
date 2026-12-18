import {CARD_GROUP_LABELS} from "./card-grouping.js";
import {documentKey, documentUpdateTime, extractPreview, parentPath} from "./content.js";

export const DEFAULT_CARD_HEIGHT = 300;
const DEFAULT_COMPACT_CARD_HEIGHT = 180;
export const MIN_CARD_HEIGHT = 100;
export const MAX_CARD_HEIGHT = 640;
export const MIN_FONT_SIZE = 11;
export const MAX_FONT_SIZE = 18;
export const MIN_TREE_ROW_SPACING = -8;
export const MAX_TREE_ROW_SPACING = 16;
export const CARD_TITLE_LINES = ["auto", "1", "2", "3"];
export const BOOKMARK_COLORS = {red: "红色", orange: "橙色", green: "绿色", blue: "蓝色", purple: "紫色"};
export const RECENT_DOC_LABELS = {viewedAt: "最近浏览", updated: "最近修改"};
export const DEFAULT_RECENT_DOC_COUNT = 10;
export const MAX_RECENT_DOC_COUNT = 256;
const DEFAULT_CARD_BORDER_COLOR = "#c4cad1";
const DEFAULT_DESKTOP_FONT_SIZE = 13;
const DEFAULT_MOBILE_FONT_SIZE = 12;
const WIDE_CARD_LAYOUTS = ["grid", "list"];
const NARROW_CARD_LAYOUTS = ["list", "masonry"];
const MAX_COLLAPSED_CARD_GROUPS = 300;

function normalizeBorderColor(value) {
    return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : DEFAULT_CARD_BORDER_COLOR;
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

function normalizeRecentDocCount(value, fallback = DEFAULT_RECENT_DOC_COUNT) {
    const count = typeof value === "string" ? Number(value) : value;
    return Number.isInteger(count) && count >= 1 && count <= MAX_RECENT_DOC_COUNT ? count : fallback;
}

const validBookmarkGroup = group => group?.id && typeof group.name === "string" && Array.isArray(group.docs);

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
        this.bookmarkGroups = Array.isArray(settings.bookmarkGroups)
            ? settings.bookmarkGroups.filter(validBookmarkGroup)
            : [];
        this.expandedBookmarkGroups = new Set(Array.isArray(settings.expandedBookmarkGroups)
            ? settings.expandedBookmarkGroups.filter(id => this.bookmarkGroup(id))
            : []);
        this.activeBookmarkGroupId = this.bookmarkGroup(settings.activeBookmarkGroupId)?.id ?? null;
        this.treeVisibility = {...settings.treeVisibility};
        this.treeRowSpacing = normalizeTreeRowSpacing(settings.treeRowSpacing);
        this.documentColors = {...settings.documentColors};
        this.pinnedDocs = [];
        this.recentDocs = [];
        this.pinnedDocsSupported = false;
        this.recentSort = settings.recentSort === "updated" ? "updated" : "viewedAt";
        this.recentDocCount = normalizeRecentDocCount(settings.recentDocCount);
        this.selection = null;
        this.pendingSelection = null;
        this.cards = [];
        this.branches = new Map();
        this.documents = new Map();
        this.branchRequests = new Map();
        this.expanded = new Set(Array.isArray(settings.expanded) ? settings.expanded : []);
        this.treeSections = {
            pinned: settings.treeSections?.pinned === true,
            recent: settings.treeSections?.recent !== false,
            notebooks: settings.treeSections?.notebooks !== false,
            bookmarks: settings.treeSections?.bookmarks === true,
        };
        this.previews = new Map();
        this.previewRequests = new Map();
        this.previewQueue = [];
        this.activePreviews = 0;
        this.previewEpoch = 0;
        this.sort = ["tree", "updated", "title"].includes(settings.sort) ? settings.sort : "tree";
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
        this.collapsedCardGroups = new Set(Array.isArray(settings.collapsedCardGroups)
            ? settings.collapsedCardGroups.filter(key => typeof key === "string").slice(-MAX_COLLAPSED_CARD_GROUPS) : []);
        this.hoverPreviewEnabled = settings.hoverPreviewEnabled !== false;
        this.loading = false;
        this.error = "";
        this.listeners = new Set();
        this.generation = 0;
        this.controller = new AbortController();
        this.restored = settings.selection;
        this.started = false;
        this.disposed = false;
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
            expanded: [...this.expanded].slice(-300),
            treeSections: {...this.treeSections},
            bookmarkGroups: this.bookmarkGroups,
            expandedBookmarkGroups: [...this.expandedBookmarkGroups],
            activeBookmarkGroupId: this.activeBookmarkGroupId,
            treeVisibility: {...this.treeVisibility},
            treeRowSpacing: this.treeRowSpacing,
            documentColors: this.documentColors,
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
            collapsedCardGroups: [...this.collapsedCardGroups],
            hoverPreviewEnabled: this.hoverPreviewEnabled,
        };
    }

    save(bookmarksChanged = false) { this.persist(this.settings(), bookmarksChanged); }

    setNotebooks(items) {
        // Only tree roots may include locked notebooks. Navigation, bookmarks and restoration use the readable list.
        this.notebookRoots = [];
        this.notebooks = [];
        for (const item of items) {
            if (item.encrypted && (item.closed || !item.unlocked || (item.state && item.state !== "Unlocked"))) {
                this.notebookRoots.push({id: item.id, name: item.name, locked: true});
            } else if (!item.closed) {
                this.notebookRoots.push(item);
                this.notebooks.push(item);
            }
        }
    }

    async start() {
        if (this.started || this.disposed) return;
        this.started = true;
        this.loading = true;
        this.emit();
        const signal = this.controller.signal;
        const sections = Promise.all([this.loadPinnedDocs(), this.loadRecentDocs()]);
        try {
            const notebooks = await this.api.notebooks(signal);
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
        } catch (error) {
            if (signal.aborted || this.disposed) return;
            this.error = error.message;
            this.loading = false;
            this.emit();
        }
        await sections;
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
            const previousPins = new Set(this.pinnedDocs.map(doc => doc.id));
            const pinsChanged = previousPins.size !== docs.length || docs.some(doc => !previousPins.has(doc.id));
            this.pinnedDocs = docs;
            this.pinnedDocsSupported = true;
            this.emit({tree: true, pinsChanged});
        } catch {
            // Older SiYuan versions do not have the pinned documents endpoint.
        }
    }

    async setPinned(doc, pinned) {
        await this.api.updatePinnedDoc(doc.id, pinned, this.controller.signal);
        await this.loadPinnedDocs();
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
        const request = this.api.children(notebookId, path, signal, reuse).then(docs => {
            if (this.disposed || signal.aborted) return [];
            this.branches.set(key, docs);
            docs.forEach(doc => this.documents.set(documentKey(notebookId, doc.path), doc));
            return docs;
        });
        this.branchRequests.set(key, request);
        try { return await request; }
        finally { if (this.branchRequests.get(key) === request) this.branchRequests.delete(key); }
    }

    async select(selection, {refresh = false, returning = false} = {}) {
        if (this.disposed || !this.notebooks.some(item => item.id === selection.notebookId)) return false;
        const generation = ++this.generation;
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

        this.pendingSelection = null;
        if (!refresh) this.activeBookmarkGroupId = null;
        let current = this.documents.get(key);
        this.selection = current ? this.documentSelection(current) : {...selection};
        // Reveal the path without expanding the selected node or unrelated siblings.
        const missing = [];
        if (!refresh && !error && selection.id) {
            let path = selection.path;
            while (path !== "/") {
                path = parentPath(path);
                const ancestorKey = documentKey(selection.notebookId, path);
                this.expanded.add(ancestorKey);
                if (!this.branches.has(ancestorKey)) missing.push(path);
            }
        }
        this.cards = this.branches.get(key) || docs || [];
        this.error = error;
        this.loading = false;
        this.save();
        this.emit(refresh ? {} : {selection: true, returning});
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
        // Native tree clicks and bookmarks can skip unloaded levels. Load root first.
        for (const path of missing.reverse()) {
            const key = documentKey(notebookId, path);
            if (generation !== this.generation || this.disposed || !this.expanded.has(key)) return;
            try { await this.loadBranch(notebookId, path); }
            catch {
                if (generation === this.generation) this.expanded.delete(key);
                break;
            }
        }
        if (generation === this.generation && !this.disposed) this.emit({tree: true, reveal: true});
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
        for (const group of path.slice(0, -1)) this.expandedBookmarkGroups.add(group.id);
        this.save();
        this.emit({tree: true});
    }

    setTreeVisibility(layout, visible) {
        if (this.treeVisibility[layout] === visible) return;
        this.treeVisibility[layout] = visible;
        this.save();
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
                        return {id, notebookId: notebook.id, path: info.path, title: info.rootTitle || "未命名文档",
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
        this.save();
        this.emit({treeSections: true});
    }

    collapseTree() {
        this.expanded.clear();
        this.expandedBookmarkGroups.clear();
        for (const name of Object.keys(this.treeSections)) this.treeSections[name] = false;
        this.save();
        this.emit({tree: true, treeSections: true});
    }

    async toggle(notebookId, path) {
        const key = documentKey(notebookId, path);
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
                if (!previous || previous.length < 2) continue;
                if (!this.expanded.has(key) && !selected(this.selection) && !selected(this.pendingSelection)) {
                    this.branches.delete(key);
                    continue;
                }
                const docs = await this.loadBranch(notebookId, path, "reorder");
                if (signal.aborted) return;
                if (docs.length === previous.length && docs.every((doc, i) => doc.id === previous[i].id)) continue;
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

    async createChild(doc, title, folder = false) {
        const name = String(title || "").trim();
        if (!doc?.notebookId || !name) throw new Error("请输入文档名称");
        const safeName = name.replaceAll("/", "／");
        const parentHPath = doc.id && typeof this.api.hPath === "function"
            ? await this.api.hPath(doc.id, this.controller.signal)
            : this.hPathFromDocuments(doc);
        const basePath = String(parentHPath || this.hPathFromDocuments(doc) || "/").replace(/\/+$/, "") || "/";
        const createPath = basePath === "/" ? `/${safeName}` : `${basePath}/${safeName}`;
        const id = await this.api.createDoc(doc.notebookId, createPath, "", doc.id, this.controller.signal);
        let folderError;
        if (folder) {
            try { await this.api.markFolder(id, this.controller.signal); }
            catch (error) { folderError = error; }
        }
        const branchKey = documentKey(doc.notebookId, doc.path);
        this.branches.delete(branchKey);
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
        return created || {id, folder, notebookId: doc.notebookId, title: safeName, path: `${doc.path === "/" ? "" : doc.path.replace(/\.sy$/, "")}/${id}.sy`, subFileCount: 0};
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

    setSort(sort) {
        this.sort = sort;
        this.save();
        this.emit({cards: true});
    }

    setCardDensity(density) {
        if (!["standard", "compact"].includes(density) || density === this.cardDensity) return;
        this.cardDensity = density;
        this.save();
        this.emit({settings: true});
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

    setCardLayout(layout, narrow = false) {
        const choices = narrow ? NARROW_CARD_LAYOUTS : WIDE_CARD_LAYOUTS;
        if (!choices.includes(layout)) return;
        const key = narrow ? "narrowCardLayout" : "wideCardLayout";
        if (this[key] === layout) return;
        this[key] = layout;
        this.save();
        this.emit({cardLayout: true});
    }

    setCardGrouping(mode, narrow = false) {
        const key = narrow ? "narrowCardGrouping" : "wideCardGrouping";
        if (!Object.hasOwn(CARD_GROUP_LABELS, mode) || this[key] === mode) return;
        this[key] = mode;
        this.save();
        this.emit({cardLayout: true});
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

    setHoverPreviewEnabled(enabled) {
        this.hoverPreviewEnabled = Boolean(enabled);
        this.save();
    }

    async locateDocument(id, notebookId) {
        if (!id || typeof this.api.blockInfo !== "function") return null;
        const info = await this.api.blockInfo(id, this.controller.signal);
        const targetNotebookId = info?.box || notebookId;
        const path = info?.path;
        const notebook = this.notebooks.find(item => item.id === targetNotebookId);
        if (!notebook || typeof path !== "string" || !path.endsWith(".sy")) return null;

        const targetParentPath = parentPath(path);
        const ancestors = [];
        for (let current = targetParentPath; current !== "/"; current = parentPath(current)) ancestors.unshift(current);

        this.expanded.add(documentKey(targetNotebookId, "/"));
        let branchPath = "/";
        for (const ancestorPath of ancestors) {
            const docs = await this.loadBranch(targetNotebookId, branchPath, "reload");
            const ancestor = docs.find(doc => doc.path === ancestorPath);
            if (!ancestor) return null;
            this.expanded.add(documentKey(targetNotebookId, ancestor.path));
            branchPath = ancestor.path;
        }

        const siblings = await this.loadBranch(targetNotebookId, targetParentPath, "reload");
        const target = siblings.find(doc => doc.id === id);
        if (!target) return null;
        const parent = targetParentPath === "/" ? null : this.documents.get(documentKey(targetNotebookId, targetParentPath));
        this.save();
        await this.select(parent ? this.documentSelection(parent) : this.notebookSelection(notebook));
        return target;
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
        this.branchRequests.clear();
        this.documents.clear();
        this.previews.clear();
        this.previewRequests.clear();
        this.previewQueue = [];
        this.error = "";
        this.loading = true;
        this.emit(this.selection ? {context: true} : {});
        const sections = Promise.all([this.loadPinnedDocs(), this.loadRecentDocs()]);
        try {
            // Check access before trying to resolve the previous document or its siblings.
            const items = await this.api.notebooks(signal);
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
        this.listeners.clear();
    }
}
