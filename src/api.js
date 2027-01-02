import {documentIdFromPath} from "./bookmark-input.js";
import {childDocumentPath} from "./content.js";

const FOLDER_ATTRIBUTE = "custom-nn-folder";
const DIARY_API_MISSING = "日记接口不可用，请确认思源已升级到 3.8.7 或更高版本";

function documentTime(value) {
    const stamp = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(value);
    if (!stamp) return undefined;
    const [year, month, day, hour, minute, second] = stamp.slice(1).map(Number);
    return new Date(year, month - 1, day, hour, minute, second).getTime() / 1000;
}

function documentTimes(doc) {
    return {
        mtime: documentTime(doc?.ial?.updated),
        ctime: documentTime(doc?.ial?.created),
    };
}

export class KernelAPI {
    // Other plugins may install or remove request handlers after we load.
    constructor(fetcher = (...args) => globalThis.fetch(...args)) {
        this.fetcher = fetcher;
    }

    async post(endpoint, body, signal, {timeoutMs = 20000, notFoundMessage} = {}) {
        const controller = new AbortController();
        const abort = () => controller.abort(signal.reason);
        if (signal?.aborted) abort();
        else signal?.addEventListener("abort", abort, {once: true});
        const timeout = timeoutMs > 0
            ? setTimeout(() => controller.abort(new Error("请求超时，请重试")), timeoutMs)
            : undefined;
        try {
            const response = await this.fetcher(endpoint, {
                method: "POST",
                credentials: "same-origin",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify(body),
                signal: controller.signal,
            });
            if (response.status === 404 && notFoundMessage) throw new Error(notFoundMessage);
            if (!response.ok) throw new Error(`请求失败（HTTP ${response.status}）`);
            const result = await response.json();
            if (result.code !== 0) throw new Error(result.msg || "文档暂不可读取，请刷新或检查笔记本是否已解锁");
            return result.data;
        } catch (error) {
            if (controller.signal.aborted && !signal?.aborted) throw new Error("请求超时，请重试");
            throw error;
        } finally {
            clearTimeout(timeout);
            signal?.removeEventListener("abort", abort);
        }
    }

    async notebooks(signal) {
        const data = await this.post("/api/notebook/lsNotebooks", {}, signal);
        return (data?.notebooks || []).filter(Boolean);
    }

    async openNotebook(id, signal) {
        await this.post("/api/notebook/openNotebook", {notebook: id}, signal);
    }

    async createNotebook(name, signal) {
        return this.post("/api/notebook/createNotebook", {name}, signal);
    }

    async encryptedNotebookStatus(signal) {
        return this.post("/api/notebook/getEncryptedNotebookStatus", {}, signal);
    }

    async createEncryptedNotebook(name, password, signal) {
        return this.post("/api/notebook/createEncryptedNotebook", {name, password}, signal);
    }

    async rebuildDataIndex(signal) {
        return this.post("/api/system/rebuildDataIndex", {}, signal, {timeoutMs: 0});
    }

    async recentDocs(signal, sortBy = "viewedAt") {
        const docs = await this.post("/api/storage/getRecentDocs", {
            sortBy: sortBy === "updated" ? "updated" : "viewedAt",
        }, signal);
        return (docs || []).filter(doc => doc?.rootID);
    }

    async pinnedDocs(signal) {
        const docs = await this.post("/api/filetree/getPinnedDocs", {}, signal);
        return (docs || []).map(doc => ({
            ...doc, notebookId: doc.notebook, title: doc.name || doc.id,
        }));
    }

    async updatePinnedDoc(id, pinned, signal, position = {}) {
        const body = {ids: [id], action: pinned ? "pin" : "unpin"};
        if (pinned && position.targetID) {
            body.targetID = position.targetID;
            body.after = position.after === true;
        }
        await this.post("/api/filetree/updatePinnedDocs", body, signal);
    }

    async children(notebook, path, signal, reuse) {
        return (await this.childrenWithMetadata(notebook, path, signal, reuse)).docs;
    }

    async childrenWithMetadata(notebook, path, signal, reuse) {
        const data = await this.post("/api/filetree/listDocsByPath", {
            notebook, path, maxListCount: 0, ignoreMaxListHint: true,
        }, signal);
        const effectiveSortMode = Number.isInteger(data?.effectiveSortMode) ? data.effectiveSortMode : null;
        const files = (data?.files || []).filter(Boolean);
        if (!files.length) return {docs: [], effectiveSortMode};
        // A pure reorder does not need another batch lookup of every folder attribute.
        if (reuse?.length === files.length) {
            const previous = new Map(reuse.map(doc => [doc.id, doc]));
            const ordered = files.map(file => previous.get(file.id));
            if (ordered.every(Boolean)) return {docs: ordered, effectiveSortMode};
        }
        const ids = files.map(file => file.id);
        // Keep ordinary branches usable on hosts where folder attributes cannot be read.
        const attributes = await this.post("/api/attr/batchGetBlockAttrs", {ids}, signal).catch(error => {
            if (signal?.aborted) throw error;
            return {};
        });
        return {
            docs: files.map(file => ({
                ...file,
                notebookId: notebook,
                title: file.name || "未命名文档",
                folder: attributes?.[file.id]?.[FOLDER_ATTRIBUTE] === "1",
                subFileCount: Number(file.subFileCount) || 0,
            })),
            effectiveSortMode,
        };
    }

    async setDocumentSortMode(id, sortMode, signal) {
        return this.post("/api/filetree/setDocSortMode", {id, sortMode}, signal);
    }

    async setNotebookSortMode(notebook, sortMode, signal) {
        return this.post("/api/notebook/setNotebookConf", {notebook, conf: {sortMode}}, signal);
    }

    async setGlobalTreeSortMode(sortMode, signal) {
        return this.post("/api/setting/patch", {fileTree: {sort: sortMode}}, signal);
    }

    async reorderDocuments(sourceID, targetID, after, signal) {
        const request = {
            sourceIDs: [sourceID], targetID,
            position: after ? "after" : "before", respectSort: true,
        };
        const preview = await this.post("/api/filetree/reorderDocs", {...request, preview: true}, signal);
        if (preview?.conflict) throw new Error("当前文档排序规则已变化，请重新加载后再拖动");
        if (!preview?.changed) return preview;
        const result = await this.post("/api/filetree/reorderDocs", request, signal);
        if (result?.conflict) throw new Error("当前文档排序规则已变化，请重新加载后再拖动");
        return result;
    }

    async searchDocuments(query, signal) {
        const results = await this.post("/api/filetree/searchDocs", {k: query}, signal);
        return (results || []).flatMap(result => {
            const id = documentIdFromPath(result?.path);
            return id ? [{id, title: result.title || "未命名文档", path: result.hPath}] : [];
        });
    }

    async preview(doc, signal) {
        if (doc.bookmarkBlock) {
            const data = await this.post("/api/block/getBlockDOM", {id: doc.id, notebook: doc.notebookId}, signal);
            if (!data?.dom) throw new Error("块暂不可读取");
            return {content: data.dom};
        }
        return this.post("/api/filetree/getDoc", {
            id: doc.id, notebook: doc.notebookId,
            mode: 0, size: 12, includeDocInfo: false, highlight: false,
        }, signal);
    }

    async blockInfo(id, signal, notebook) {
        return this.post("/api/block/getBlockInfo", notebook ? {id, notebook} : {id}, signal);
    }

    async refText(id, signal) {
        const text = await this.post("/api/block/getRefText", {id}, signal);
        if (typeof text !== "string" || !text) throw new Error("无法读取引用锚文本，请刷新后重试");
        return text;
    }

    async docInfo(id, notebook, signal) {
        const doc = await this.post("/api/block/getDocInfo", {id, notebook}, signal);
        if (!doc) return null;
        return {subFileCount: Number(doc.subFileCount) || 0, ...documentTimes(doc)};
    }

    async docsInfo(ids, signal) {
        const docs = await this.post("/api/block/getDocsInfo", {ids, refCount: false, av: false}, signal);
        return new Map((docs || []).map(doc => {
            const times = documentTimes(doc);
            const metadata = {subFileCount: Number(doc.subFileCount) || 0, mtime: times.mtime};
            if (times.ctime !== undefined) metadata.ctime = times.ctime;
            return [doc.id, metadata];
        }));
    }

    async sqlQuery(stmt, signal) {
        const rows = await this.post("/api/query/sql", {stmt}, signal);
        return Array.isArray(rows) ? rows : [];
    }

    async createDailyNote(notebook, date, app = "", signal) {
        const body = {notebook, date};
        if (app) body.app = app;
        return this.post("/api/filetree/createDailyNote", body, signal, {notFoundMessage: DIARY_API_MISSING});
    }

    async dailyNoteInfo(notebook, date, signal) {
        const info = await this.post("/api/filetree/getDailyNoteInfo", {notebook, date}, signal, {notFoundMessage: DIARY_API_MISSING});
        if (typeof info?.existed !== "boolean" || (info.existed && !info.id)) throw new Error("日记查询结果异常，请重试");
        return info;
    }

    async blockFold(id, signal) {
        return this.post("/api/block/checkBlockFold", {id}, signal);
    }

    async createDoc(notebook, parentPath, title = "", signal) {
        const id = globalThis.Lute?.NewNodeID?.();
        if (!id) throw new Error("无法生成思源文档 ID");
        // SiYuan marks an empty title as untitled when creating by storage path.
        const path = childDocumentPath(parentPath, id);
        const data = await this.post("/api/filetree/createDoc", {notebook, path, title, md: ""}, signal);
        return data.id;
    }

    async markFolder(id, signal) {
        await this.post("/api/attr/setBlockAttrs", {id, attrs: {[FOLDER_ATTRIBUTE]: "1"}}, signal);
    }

    async renameDoc(notebook, path, title, signal) {
        return this.post("/api/filetree/renameDoc", {notebook, path, title}, signal);
    }

    async removeDoc(notebook, path, signal) {
        // A deletion guard can pause the request while the user chooses what to keep.
        return this.post("/api/filetree/removeDoc", {notebook, path}, signal, {timeoutMs: 0});
    }

    async moveDocsByID(id, toID, signal) {
        return this.post("/api/filetree/moveDocsByID", {fromIDs: [id], toID}, signal, {timeoutMs: 0});
    }

    async moveDocs(fromPaths, toNotebook, toPath, signal) {
        return this.post("/api/filetree/moveDocs", {fromPaths, toNotebook, toPath}, signal, {timeoutMs: 0});
    }

    async duplicateDoc(id, includeChildren, signal) {
        return this.post(includeChildren ? "/api/filetree/duplicateDocTree" : "/api/filetree/duplicateDoc", {id}, signal, {
            timeoutMs: 0, notFoundMessage: "此版本的思源不支持复制文档树，请升级后重试",
        });
    }

    async blockDOMs(ids, signal) {
        return this.post("/api/block/getBlockDOMs", {ids}, signal);
    }

    async tailBlock(id, signal) {
        const tail = await this.post("/api/block/getTailChildBlocks", {id, n: 1}, signal);
        if (!Array.isArray(tail) || tail.length && !tail[0]?.id) throw new Error("无法定位目标文档末尾");
        return tail[0]?.id;
    }

    async appendBlock(data, parentID, signal, dataType = "markdown") {
        return this.post("/api/block/appendBlock", {dataType, data, parentID}, signal);
    }

    async insertBlock(data, position, signal, dataType = "markdown") {
        const {parentID, previousID, nextID} = position || {};
        return this.post("/api/block/insertBlock", {dataType, data, parentID, previousID, nextID}, signal);
    }

    async moveBlock(id, parentID, signal, previousID) {
        return this.post("/api/block/moveBlock", {id, parentID, previousID}, signal);
    }
}
