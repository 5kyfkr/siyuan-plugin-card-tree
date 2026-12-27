import "../../src/index.css";
import {CardTreeStore} from "../../src/store.js";
import {CardTreeView} from "../../src/view.js";

function doc(id, title, path, subFileCount = 0, content = "", icon = "") {
    return {id, title, path, subFileCount, notebookId: "knowledge", mtime: Date.UTC(2026, 10, 12, 6, 35) / 1000, content, ...(icon ? {icon} : {})};
}

const projects = doc("projects", "工作记录", "/projects.sy", 3);
const reading = doc("reading", "阅读清单", "/reading.sy", 6);
const design = doc("design", "设计草稿", "/projects/design.sy", 2,
    "<p>先梳理页面之间的关系，再调整导航与信息层级。</p><p>左侧保留文档树，右侧用卡片浏览摘要。浏览到需要细看的笔记时，再打开正文。</p>");
const branches = {
    "/": [
        doc("inbox", "收集箱", "/inbox.sy"), projects, reading,
        doc("ideas", "灵感记录", "/ideas.sy"),
    ],
    "/projects.sy": [
        doc("research", "研究资料", "/projects/research.sy", 0,
            "<p>把零散的资料整理成可复用的笔记。</p><p>记录案例的来源、适用场景和判断依据，再按主题归类。暂时无法验证的线索留到下一轮研究。</p>"),
        design,
        doc("review", "阶段总结", "/projects/review.sy", 0,
            "<p>整理这周已完成的工作，标记仍待确认的问题。</p><p>下周先核对需求和实际使用场景，再决定是否调整页面结构。</p>"),
    ],
    "/projects/design.sy": [
        doc("layout", "布局与留白", "/projects/design/layout.sy"),
        doc("type", "文字与层级", "/projects/design/type.sy"),
    ],
    "/reading.sy": [
        doc("notes", "阅读摘录", "/reading/notes.sy", 0, "<p>摘下值得回看的段落，记清出处和当时的想法。</p>"),
        doc("method", "方法笔记", "/reading/method.sy", 0, "<p>先看目录，再带着一个问题开始读。</p>"),
        doc("questions", "待解问题", "/reading/questions.sy", 0, "<p>哪些例子可以和手头的项目互相验证？</p>"),
        doc("margins", "页边批注", "/reading/margins.sy", 0, "<p>在引文旁边写下疑问，重读时再补充。</p>"),
        doc("index", "主题索引", "/reading/index.sy", 0, "<p>按主题串起不同书里的观点，回看时也能找到当时的摘录。</p>"),
        doc("reread", "重读清单", "/reading/reread.sy", 0, "<p>记录准备重读的章节，以及想确认的问题。</p>"),
    ],
};
const pinned = [
    doc("pin-project", "项目资料", "/project.sy", 0, "", "1f4c1"),
    doc("pin-meeting", "会议记录", "/meeting.sy", 0, "", "1f4dd"),
    doc("pin-reading", "阅读清单", "/reading-list.sy", 0, "", "1f4da"),
    doc("pin-quick", "快速笔记", "/quick-note.sy", 0, "", "1f4c4"),
];
const api = {
    async notebooks() { return [{id: "knowledge", name: "个人知识库", subFileCount: 4}, {id: "daily", name: "日常记录", subFileCount: 0}]; },
    async children(notebook, path) { return notebook === "knowledge" ? branches[path] || [] : []; },
    async preview(doc) { return {content: doc.content}; },
    async pinnedDocs() { return pinned; },
};

async function mountPreview(id, parent, host, settings) {
    const store = new CardTreeStore(api, {
        ...settings,
        selection: {notebookId: parent.notebookId, path: parent.path, id: parent.id, title: parent.title},
    });
    new CardTreeView(document.getElementById(id), store, {open() {}, workspace() {}}, host);
    for (const note of branches[parent.path]) {
        store.previews.set(store.previewKey(note), store.parse(note.content));
    }
    await store.start();
}

await Promise.all([
    mountPreview("desktop-workspace", projects, "tab", {
        cardHeight: 130,
        expanded: ["knowledge:/", "knowledge:/projects.sy"],
        treeSections: {pinned: true, recent: false, bookmarks: false, notebooks: true},
        pinnedLayout: "tiles",
    }),
    mountPreview("mobile-workspace", reading, "mobile", {mobileLayout: "masonry"}),
]);
document.documentElement.dataset.ready = "true";
