import "../src/index.css";
import {childDocumentPath} from "../src/content.js";
import {CardTreeStore} from "../src/store.js";
import {CardTreeView} from "../src/view.js";
import {PLUGIN_ICON_SYMBOL} from "../src/plugin-icon.js";

document.querySelector("body > svg defs").insertAdjacentHTML("beforeend", PLUGIN_ICON_SYMBOL);

const entries = [
    {id: "p-1", title: "年度计划", path: "/p-1.sy", notebookId: "b1", mtime: 1710000000, subFileCount: 3, excerpt: "把长期目标分成可执行的季度计划。"},
    {id: "p-2", title: "阅读札记", path: "/p-2.sy", notebookId: "b1", mtime: 1711000000, subFileCount: 2, excerpt: "书、文章和问题之间的连接。"},
    {id: "p-3", title: "灵感收集", path: "/p-3.sy", notebookId: "b1", mtime: 1712000000, subFileCount: 0, excerpt: "还没有子笔记，正文里有几段值得回看的想法。"},
];
const branches = {
    "/": entries,
    "/p-1.sy": [
        {id: "plan-1", title: "第一步", path: "/p-1/plan-1.sy", notebookId: "b1", mtime: 1713000000, subFileCount: 0},
        {id: "plan-2", title: "季度计划", path: "/p-1/plan-2.sy", notebookId: "b1", mtime: 1713000000, subFileCount: 1},
        {id: "plan-3", title: "回顾", path: "/p-1/plan-3.sy", notebookId: "b1", mtime: 1713000000, subFileCount: 0},
    ],
    "/p-1/plan-2.sy": [
        {id: "quarter-1", title: "本月任务", path: "/p-1/plan-2/quarter-1.sy", notebookId: "b1", mtime: 1713000000, subFileCount: 0},
    ],
    "/p-2.sy": [
        {id: "reading-1", title: "书摘", path: "/p-2/reading-1.sy", notebookId: "b1", mtime: 1713000000, subFileCount: 0},
        {id: "reading-2", title: "感想", path: "/p-2/reading-2.sy", notebookId: "b1", mtime: 1713000000, subFileCount: 0},
    ],
};
let nextDocumentId = 1;
const api = {
    async notebooks() { return [{id: "b1", name: "个人知识库", subFileCount: entries.length}]; },
    async children(notebook, path) { return branches[path] || []; },
    async createDoc(notebook, parentPath, title) {
        const id = `mock-${nextDocumentId++}`;
        const path = childDocumentPath(parentPath, id);
        const item = {id, title: title || "未命名文档", path, notebookId: notebook, subFileCount: 0, mtime: Date.now() / 1000};
        (branches[parentPath] ||= []).push(item);
        return id;
    },
    async blockInfo(id) {
        const doc = entries.find(entry => entry.id === id) || (id === "paragraph-1" && entries[0]);
        return doc ? {box: doc.notebookId, path: doc.path, rootID: doc.id, rootTitle: doc.title} : null;
    },
    async preview(doc) {
        if (doc.bookmarkBlock) return {content: "<p>每个季度末复盘一次，记录已完成的目标和下一步行动。</p>"};
        const sample = entries.find(entry => entry.id === doc.id);
        return {content: `<p>${sample?.excerpt || "这篇笔记正在形成中。"}</p><p>这是正文摘要的第二行，卡片会按需请求真实文档内容。</p>`};
    },
};
const root = document.querySelector("#app");
const store = new CardTreeStore(api, {bookmarkGroups: [{id: "reading-list", name: "示例书签", parentId: null, docs: ["p-2", "paragraph-1"]}]});
const mode = new URLSearchParams(location.search).get("host");
const host = mode === "dock" || mode === "mobile-dock" ? "dock" : mode === "mobile" ? "mobile" : "tab";
const mobile = mode === "mobile" || mode === "mobile-dock";
new CardTreeView(root, store, {
    open(id) { document.title = `已选择：${id}`; },
    openBlock(id) { document.title = `已定位块：${id}`; },
    calendarPrototype: {
        notebook: "知识库",
        onCreate(date, notebook) {
            document.title = `模拟创建日记：${date} · ${notebook}`;
        },
        onOpen(date, notebook, {created} = {}) {
            document.title = `${created ? "模拟打开新建日记" : "模拟打开日记"}：${date} · ${notebook}`;
        },
    },
    workspace() { location.search = mobile ? "?host=mobile" : ""; },
}, host, mobile);
store.start();
