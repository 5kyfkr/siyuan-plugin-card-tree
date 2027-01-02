function escapeSql(value) {
    return String(value ?? "").replaceAll("'", "''");
}

function pad(value) {
    return String(value).padStart(2, "0");
}

function dateKey(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function monthKey(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
}

function monthRange(date) {
    const year = date.getFullYear();
    const month = date.getMonth();
    return {
        start: `${year}${pad(month + 1)}01000000`,
        end: month === 11 ? `${year + 1}0101000000` : `${year}${pad(month + 2)}01000000`,
    };
}

function documentTime(value) {
    const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(value || "");
    if (!match) return undefined;
    const [, year, month, day, hour, minute, second] = match.map(Number);
    return new Date(year, month - 1, day, hour, minute, second).getTime() / 1000;
}

function documentFromRow(row) {
    if (!row?.id || !row.box || !row.path) return null;
    return {
        id: row.id,
        notebookId: row.box,
        path: row.path,
        title: row.content || row.name || "未命名文档",
        name: row.content || row.name || "未命名文档",
        hPath: row.hpath,
        mtime: documentTime(row.updated),
        ctime: documentTime(row.created),
        subFileCount: 0,
    };
}

export class DiaryService {
    constructor(api, getSettings = () => ({}), getNotebooks = () => [], getAppId = () => "") {
        this.api = api;
        this.getSettings = getSettings;
        this.getNotebooks = getNotebooks;
        this.getAppId = getAppId;
        this.cache = new Map();
    }

    notebookPreference() {
        return {
            configured: this.getSettings().notebookId,
            lastUsed: globalThis.window?.siyuan?.storage?.["local-dailynoteid"],
        };
    }

    notebookId(notebooks, {configured, lastUsed} = this.notebookPreference()) {
        if (configured) return notebooks.some(item => item.id === configured) ? configured : "";
        if (lastUsed && notebooks.some(item => item.id === lastUsed)) return lastUsed;
        return notebooks.length === 1 ? notebooks[0].id : "";
    }

    async queryDocuments(sql, signal) {
        if (typeof this.api.sqlQuery !== "function") return [];
        const rows = await this.api.sqlQuery(sql, signal);
        return rows.map(documentFromRow).filter(Boolean);
    }

    dailyNoteDocument(info, notebook) {
        if (!info?.existed || !info.id) return null;
        return {
            id: info.id,
            notebookId: notebook,
            path: "",
            hPath: info.hPath,
            title: info.title || "未命名文档",
            name: info.title || "未命名文档",
            subFileCount: 0,
        };
    }

    async loadMonth(date, {signal, force, notebook, activityNotebooks}) {
        const current = date instanceof Date ? date : new Date(date);
        const key = `${notebook}|${activityNotebooks.join(",")}|${monthKey(current)}`;
        if (!force && this.cache.has(key)) return this.cache.get(key);
        if (!activityNotebooks.length) {
            return {existing: new Set(), documents: new Map(), activity: new Map(), activityDocuments: new Map()};
        }
        const documents = new Map();
        if (notebook) {
            const days = [];
            const cursor = new Date(current.getFullYear(), current.getMonth(), 1);
            while (cursor.getMonth() === current.getMonth()) {
                days.push(new Date(cursor));
                cursor.setDate(cursor.getDate() + 1);
            }
            const infos = await Promise.all(days.map(day => this.api.dailyNoteInfo(notebook, dateKey(day), signal)));
            infos.forEach((info, index) => {
                const doc = this.dailyNoteDocument(info, notebook);
                if (doc) documents.set(dateKey(days[index]), doc);
            });
        }
        const activity = await this.activityDocumentsForDateRange(current, activityNotebooks, signal);
        const result = {
            existing: new Set(documents.keys()),
            documents,
            activity: new Map(),
            activityDocuments: new Map(),
        };
        for (const doc of activity) {
            const keys = new Set([dateKeyFromTimestamp(doc.mtime), dateKeyFromTimestamp(doc.ctime)].filter(Boolean));
            for (const keyForDoc of keys) {
                result.activity.set(keyForDoc, (result.activity.get(keyForDoc) || 0) + 1);
                if (!result.activityDocuments.has(keyForDoc)) result.activityDocuments.set(keyForDoc, []);
                result.activityDocuments.get(keyForDoc).push(doc);
            }
        }
        this.cache.set(key, result);
        return result;
    }

    async loadRange(start, end, {signal, force = false, mode = "diary"} = {}) {
        const notebooks = await this.getNotebooks();
        const notebook = mode === "activity" ? "" : this.notebookId(notebooks);
        const activityNotebooks = notebooks.map(item => item.id).sort();
        const first = start instanceof Date ? start : new Date(start);
        const last = end instanceof Date ? end : new Date(end);
        const months = [];
        const cursor = new Date(first.getFullYear(), first.getMonth(), 1);
        const endMonth = new Date(last.getFullYear(), last.getMonth(), 1);
        while (cursor <= endMonth) {
            months.push(new Date(cursor));
            cursor.setMonth(cursor.getMonth() + 1);
        }
        const results = await Promise.all(months.map(month => this.loadMonth(month, {signal, force, notebook, activityNotebooks})));
        const existing = new Set();
        const documents = new Map();
        const activity = new Map();
        const activityDocuments = new Map();
        const seenActivity = new Map();
        for (const result of results) {
            result.existing.forEach(key => existing.add(key));
            result.documents.forEach((doc, key) => documents.set(key, doc));
            for (const [key, docs] of result.activityDocuments) {
                if (!seenActivity.has(key)) seenActivity.set(key, new Set());
                const seen = seenActivity.get(key);
                for (const doc of docs) {
                    if (seen.has(doc.id)) continue;
                    seen.add(doc.id);
                    if (!activityDocuments.has(key)) activityDocuments.set(key, []);
                    activityDocuments.get(key).push(doc);
                    activity.set(key, (activity.get(key) || 0) + 1);
                }
            }
        }
        return {existing, documents, activity, activityDocuments};
    }

    async activityDocumentsForDateRange(date, notebooks, signal) {
        if (!notebooks.length) return [];
        const {start, end} = monthRange(date);
        const boxes = notebooks.map(id => `'${escapeSql(id)}'`).join(",");
        return this.queryDocuments(`SELECT id, box, path, hpath, content, name, created, updated FROM blocks WHERE type='d' AND box IN (${boxes}) AND ((created >= '${start}' AND created < '${end}') OR (updated >= '${start}' AND updated < '${end}')) ORDER BY updated DESC`, signal);
    }

    async activityDocuments(date, signal) {
        const current = date instanceof Date ? date : new Date(date);
        const notebooks = await this.getNotebooks();
        const all = await this.activityDocumentsForDateRange(current, notebooks.map(item => item.id), signal);
        const key = dateKey(current);
        return all.filter(doc => dateKeyFromTimestamp(doc.mtime) === key || dateKeyFromTimestamp(doc.ctime) === key);
    }

    async createDiary(date, signal) {
        const current = date instanceof Date ? date : new Date(date);
        const key = dateKey(current);
        const preference = this.notebookPreference();
        const notebooks = await this.getNotebooks();
        const notebook = this.notebookId(notebooks, preference);
        if (!notebook) {
            if (preference.configured) throw new Error("已选日记笔记本不可用，请打开、解锁或在插件设置中重新选择");
            if (!notebooks.length) throw new Error("请先打开或解锁笔记本");
            throw new Error("请先在卡片文档树设置中选择日记笔记本");
        }
        const info = await this.api.dailyNoteInfo(notebook, key, signal);
        const existing = this.dailyNoteDocument(info, notebook);
        // Only a new entry needs a fresh access check after the asynchronous lookup.
        const available = existing ? notebooks : await this.getNotebooks();
        signal?.throwIfAborted();
        if (this.notebookId(available) !== notebook) throw new Error("日记笔记本已更改，请重试");
        if (existing) return existing;
        const created = await this.api.createDailyNote(notebook, key, this.getAppId?.() || "", signal);
        const id = typeof created === "string" ? created : created?.id || "";
        this.invalidate();
        const createdInfo = await this.api.dailyNoteInfo(notebook, key, signal);
        const document = this.dailyNoteDocument(createdInfo, notebook) || (id ? {
            id, notebookId: notebook, path: "", title: key, name: key, subFileCount: 0,
        } : null);
        if (!document) throw new Error("日记已创建，但暂时无法定位文档");
        return document;
    }

    invalidate() {
        this.cache.clear();
    }
}

function dateKeyFromTimestamp(timestamp) {
    if (!Number.isFinite(timestamp)) return "";
    return dateKey(new Date(timestamp * 1000));
}

export {dateKey, dateKeyFromTimestamp};
