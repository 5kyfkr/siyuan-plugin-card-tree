import {documentIdFromPath} from "./bookmark-input.js";

const FOLDER_ATTRIBUTE = "custom-nn-folder";

export class KernelAPI {
    // Other plugins may install or remove request handlers after we load.
    constructor(fetcher = (...args) => globalThis.fetch(...args)) {
        this.fetcher = fetcher;
    }

    async post(endpoint, body, signal, {timeoutMs = 20000} = {}) {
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
        const data = await this.post("/api/filetree/listDocsByPath", {
            notebook, path, maxListCount: 0, ignoreMaxListHint: true,
        }, signal);
        const files = (data?.files || []).filter(Boolean);
        if (!files.length) return [];
        // A pure reorder does not need another batch lookup of every folder attribute.
        if (reuse?.length === files.length) {
            const previous = new Map(reuse.map(doc => [doc.id, doc]));
            const ordered = files.map(file => previous.get(file.id));
            if (ordered.every(Boolean)) return ordered;
        }
        const ids = files.map(file => file.id);
        // Keep ordinary branches usable on hosts where folder attributes cannot be read.
        const attributes = await this.post("/api/attr/batchGetBlockAttrs", {ids}, signal).catch(error => {
            if (signal?.aborted) throw error;
            return {};
        });
        return files.map(file => ({
            ...file,
            notebookId: notebook,
            title: file.name || "未命名文档",
            folder: attributes?.[file.id]?.[FOLDER_ATTRIBUTE] === "1",
            subFileCount: Number(file.subFileCount) || 0,
        }));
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

    async hPath(id, signal) {
        return this.post("/api/filetree/getHPathByID", {id}, signal);
    }

    async blockInfo(id, signal) {
        return this.post("/api/block/getBlockInfo", {id}, signal);
    }

    async docsInfo(ids, signal) {
        const docs = await this.post("/api/block/getDocsInfo", {ids, refCount: false, av: false}, signal);
        return new Map((docs || []).map(doc => {
            const stamp = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(doc.ial?.updated);
            let mtime;
            if (stamp) {
                const [year, month, day, hour, minute, second] = stamp.slice(1).map(Number);
                mtime = new Date(year, month - 1, day, hour, minute, second).getTime() / 1000;
            }
            return [doc.id, {subFileCount: Number(doc.subFileCount) || 0, mtime}];
        }));
    }

    async blockFold(id, signal) {
        return this.post("/api/block/checkBlockFold", {id}, signal);
    }

    async createDoc(notebook, path, markdown = "", parentID = "", signal) {
        const body = {notebook, path, markdown};
        if (parentID) body.parentID = parentID;
        return this.post("/api/filetree/createDocWithMd", body, signal);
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
}
