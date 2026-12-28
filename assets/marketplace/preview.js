import "../../src/index.css";
import {CardTreeStore} from "../../src/store.js";
import {CardTreeView} from "../../src/view.js";
import {PLUGIN_ICON_SYMBOL} from "../../src/plugin-icon.js";

document.querySelector("body > svg defs").insertAdjacentHTML("beforeend", PLUGIN_ICON_SYMBOL);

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
    doc("pin-tree", "卡片文档树", "/card-tree.sy", 0, "", "1f5c2"),
];
const previewToday = new Date();
function previewDateKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function previewDateOffset(days) {
    return new Date(previewToday.getFullYear(), previewToday.getMonth(), previewToday.getDate() + days, 12);
}
const projectCards = branches["/projects.sy"];
const activityDocuments = new Map([
    [previewDateKey(previewToday), projectCards],
    [previewDateKey(previewDateOffset(-1)), [branches["/"][0], branches["/"][3]]],
    [previewDateKey(previewDateOffset(2)), branches["/reading.sy"].slice(0, 1)],
    [previewDateKey(previewDateOffset(3)), branches["/reading.sy"].slice(2, 4)],
]);
const activity = new Map([...activityDocuments].map(([key, docs]) => [key, docs.length]));
const diaryDocuments = new Map([
    [previewDateKey(previewToday), {id: "diary-today", notebookId: "daily", path: "", title: "今日日记", name: "今日日记", subFileCount: 0}],
    [previewDateKey(previewDateOffset(-1)), {id: "diary-yesterday", notebookId: "daily", path: "", title: "昨日日记", name: "昨日日记", subFileCount: 0}],
    [previewDateKey(previewDateOffset(-4)), {id: "diary-week", notebookId: "daily", path: "", title: "本周日记", name: "本周日记", subFileCount: 0}],
]);
const calendarData = {
    existing: new Set(diaryDocuments.keys()),
    documents: diaryDocuments,
    activity,
    activityDocuments,
};
const bookmarkGroups = [
    {id: "personal", parentId: null, name: "个人", icon: "1f4dd", docs: ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"]},
    {id: "work", parentId: null, name: "工作", icon: "1f4bc", docs: ["w1", "w2", "w3", "w4"]},
    {id: "study", parentId: null, name: "学习", icon: "1f4d6", docs: ["s1", "s2", "s3", "s4", "s5", "s6", "s7"]},
];
const api = {
    async notebooks() { return [{id: "knowledge", name: "个人知识库", subFileCount: 4}, {id: "daily", name: "日常记录", subFileCount: 0}]; },
    async children(notebook, path) { return notebook === "knowledge" ? branches[path] || [] : []; },
    async preview(doc) { return {content: doc.content}; },
    async pinnedDocs() { return pinned; },
};

async function mountPreview(id, parent, host, settings, withCalendar = false) {
    const store = new CardTreeStore(api, {
        ...settings,
        selection: {notebookId: parent.notebookId, path: parent.path, id: parent.id, title: parent.title},
    });
    const actions = {open() {}, workspace() {}};
    if (withCalendar) {
        actions.calendarPrototype = {
            notebook: "日常记录",
            mode: "activity",
            week: true,
            onLoad: async () => calendarData,
            onActivitySelect(key, notebook, {docs = []} = {}) {
                store.setCalendarActivity(docs.length ? docs : calendarData.activityDocuments.get(key) || [], key);
            },
            onCreate() {},
            onOpen() {},
        };
    }
    const view = new CardTreeView(document.getElementById(id), store, actions, host);
    for (const note of branches[parent.path]) {
        store.previews.set(store.previewKey(note), store.parse(note.content));
    }
    await store.start();
    if (withCalendar) {
        await view.calendarPrototype.refresh({force: true});
        await view.calendarPrototype.select(previewToday);
    }
}

await Promise.all([
    mountPreview("desktop-workspace", projects, "tab", {
        cardHeight: 130,
        expanded: [],
        treeRowSpacing: -4,
        calendar: {enabled: true, visible: true, lastMode: "activity", week: true},
        treeSections: {pinned: true, recent: false, bookmarks: true, notebooks: true},
        treeSectionVisibility: {pinned: true, recent: false, bookmarks: true, notebooks: true},
        bookmarkGroups,
        documentColors: {
            "pin-project": "blue",
            "pin-meeting": "green",
            "pin-reading": "red",
            "pin-quick": "orange",
            "pin-tree": "purple",
        },
        pinnedLayout: "tiles",
    }, true),
    mountPreview("mobile-workspace", reading, "mobile", {mobileLayout: "masonry"}),
]);
document.documentElement.dataset.ready = "true";
