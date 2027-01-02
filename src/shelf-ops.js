import {parentPath} from "./content.js";
import {normalizeShelfItems} from "./store.js";

// SiYuan's create event can still be selecting the duplicate in the native
// file tree after duplicateDoc returns. Moving it too early breaks that lookup.
async function waitForNativeDuplicateSelection(id, signal) {
    const tree = globalThis.document?.querySelector(".file-tree__items");
    if (!tree) return;
    const timeoutAt = Date.now() + 1200;
    while (Date.now() < timeoutAt) {
        signal?.throwIfAborted();
        if (tree.querySelector(`li.file-tree__row[data-node-id="${id}"]`)) {
            await new Promise(resolve => setTimeout(resolve, 60));
            return;
        }
        await new Promise(resolve => setTimeout(resolve, 40));
    }
}

async function placeDocument(api, source, target, operation, includeChildren, signal) {
    const copying = operation === "copy";
    const copy = copying ? await api.duplicateDoc(source.id, includeChildren, signal) : null;
    const id = copying ? copy?.id : source.id;
    if (!id || copying && id === source.id) throw new Error("未取得有效的文档副本 ID，请检查来源目录");
    if (copying && parentPath(source.info.path) === target.info.path) return id;

    try {
        if (copying) await waitForNativeDuplicateSelection(id, signal);
        signal?.throwIfAborted();
        // The new ID may not be indexed yet. Prefer the path returned by SiYuan.
        const path = copying ? copy.path : source.info.path;
        if (path && api.moveDocs) await api.moveDocs([path], target.info.box, target.info.path, signal);
        else await api.moveDocsByID(id, target.id, signal);
    } catch (error) {
        if (copying) throw new Error("副本已创建，放入目标失败，请检查原目录（" + id + "）。" + error.message);
        throw error;
    }
    return id;
}

async function insertReference(api, id, targetId, position, signal) {
    // SiYuan supplies the escaped anchor text for the dynamic reference.
    const text = await api.refText(id, signal);
    signal?.throwIfAborted();
    const data = "((" + id + " '" + text + "'))";
    if (position) return api.insertBlock(data, position, signal);
    return api.appendBlock(data, targetId, signal);
}

// The stored kind is a display hint. A write always checks the current kernel record.
export async function resolveShelfItems(api, items, signal, notebooks) {
    const result = [];
    const entries = normalizeShelfItems(items);
    for (let start = 0; start < entries.length; start += 12) {
        signal?.throwIfAborted();
        const batch = await Promise.all(entries.slice(start, start + 12).map(async item => {
            const info = await api.blockInfo(item.id, signal).catch(() => null);
            const readable = Boolean(info?.rootID && info.box && info.path?.endsWith(".sy") &&
                (!notebooks || notebooks.some(book => book.id === info.box)));
            if (!readable) return {...item, unavailable: true};
            return {id: item.id, kind: info.rootID === item.id ? "doc" : "block",
                title: info.rootTitle || "未命名文档", info};
        }));
        signal?.throwIfAborted();
        result.push(...batch);
    }
    return result;
}

function validate(sources, target, operation, notebooks) {
    if (!sources.length) throw new Error("没有可处理的内容");
    if (!target || target.unavailable || target.kind !== "doc") throw new Error("请选择可读取的目标文档");
    const selectedDocs = new Set(sources.filter(item => item.kind === "doc").map(item => item.id));
    const books = new Map(notebooks?.map(book => [book.id, book]));
    const destination = books.get(target.info.box);
    if (destination?.readonly) throw new Error("目标笔记本为只读");
    for (const source of sources) {
        if (source.unavailable) throw new Error("暂存项已失效或笔记本未解锁，请检查后重试");
        const {id, kind, info} = source;
        const book = books.get(info.box);
        if (book?.readonly && (operation === "move" || operation === "copy" && kind === "doc")) {
            throw new Error("来源笔记本为只读");
        }
        if (info.box !== target.info.box && (book?.encrypted || destination?.encrypted)) {
            throw new Error("不能跨加密笔记本处理内容");
        }
        if (id === target.id) throw new Error("不能将文档放入自身");
        if (operation === "ref") continue;
        if (kind === "doc" && target.info.path.startsWith(info.path.slice(0, -3) + "/")) {
            throw new Error("不能放入自己的子文档");
        }
        if (operation === "move" && (kind === "doc" ? parentPath(info.path) === target.info.path : info.rootID === target.id)) {
            throw new Error("已有内容在目标文档中，请调整选择");
        }
        if (info.path.slice(0, -3).split("/").some(part => part && part !== id && selectedDocs.has(part))) {
            throw new Error("请勿同时选择父文档和它的子文档或正文块");
        }
    }
}

// Use an inert template. Refresh block identities only, leaving inline references and code intact.
async function prepareBlocks(api, blocks, operation, signal) {
    const copies = new Map();
    if (!blocks.length || operation === "ref") return copies;
    const ids = new Set(blocks.map(item => item.id));
    const markup = await api.blockDOMs([...ids], signal);
    const template = document.createElement("template");
    for (const id of ids) {
        template.innerHTML = markup?.[id] || "";
        const root = template.content.firstElementChild;
        if (!root || root.dataset.nodeId !== id || root.nextElementSibling) throw new Error("无法读取原块，请刷新后重试");
        if (["NodeListItem", "NodeTabItem", "NodeMindmapItem"].includes(root.dataset.type)) {
            throw new Error("请选择完整的列表或容器块，或插入块引用");
        }
        if (root.dataset.type === "NodeHeading" && root.getAttribute("fold") === "1") {
            throw new Error("请先展开折叠标题，再选择要处理的块");
        }
        for (const node of template.content.querySelectorAll("[data-node-id]")) {
            if (node !== root && ids.has(node.dataset.nodeId)) throw new Error("请勿同时选择容器块及其内部块");
            if (operation !== "copy") continue;
            if (["NodeAttributeView", "NodeTabs", "NodeMindmap"].includes(node.dataset.type)) {
                throw new Error("此类容器请使用插入块引用");
            }
            const next = globalThis.Lute?.NewNodeID?.();
            if (!next) throw new Error("无法生成思源块 ID");
            node.dataset.nodeId = next;
            node.setAttribute("updated", next.split("-")[0]);
            // Bindings and refcounts refer to the original block, not its copy.
            for (const attr of node.getAttributeNames()) {
                if (["parent-heading", "refcount", "custom-avs", "av-names", "custom-riff-decks"].includes(attr) ||
                    attr.startsWith("custom-sy-av-s-text")) node.removeAttribute(attr);
            }
        }
        if (operation === "copy") {
            root.querySelectorAll(".protyle-attr--av, .protyle-attr--refcount").forEach(node => node.remove());
            copies.set(id, root.outerHTML);
        }
    }
    return copies;
}

export async function executeShelfOperation({api, items, targetId, operation, signal, notebooks, includeChildren = false, position}) {
    if (!targetId) throw new Error("请选择目标文档");
    if (!["copy", "move", "ref"].includes(operation)) throw new Error("未知的暂存架操作");
    const [target] = await resolveShelfItems(api, [targetId], signal, notebooks);
    const sources = await resolveShelfItems(api, items, signal, notebooks);
    validate(sources, target, operation, notebooks);
    if (position && (position.editorId !== targetId || !position.parentID ||
        operation === "move" && sources.some(source => source.id === position.anchorID))) {
        throw new Error("正文插入位置已变化，请重新拖动或放置");
    }
    const blocks = sources.filter(item => item.kind === "block");
    const copies = await prepareBlocks(api, blocks, operation, signal);
    let previousID = position?.previousID;
    if (!position && operation === "move" && blocks.length) {
        // Without a sibling anchor moveBlock prepends. Chain each move after the last one.
        previousID = await api.tailBlock(targetId, signal);
    }

    const completed = new Set();
    // Inserting after a fixed anchor reverses successive inserts. Moves instead
    // advance previousID through both moved blocks and inserted references.
    const ordered = position && !position.before && operation !== "move" ? [...sources].reverse() : sources;
    try {
        for (const source of ordered) {
            signal?.throwIfAborted();
            if (operation === "ref") {
                await insertReference(api, source.id, targetId, position, signal);
            } else if (source.kind === "doc") {
                const id = await placeDocument(api, source, target, operation, includeChildren, signal);
                // The child document already exists even if the following write fails.
                completed.add(source.id);
                if (!position) continue;
                const point = operation === "move" ? {...position, previousID} : position;
                let result;
                try {
                    result = await insertReference(api, id, targetId, point, signal);
                } catch (error) {
                    const status = operation === "copy" ? "子文档已创建" : "子文档已移动";
                    throw new Error(status + "，但插入引用失败。" + error.message);
                }
                if (operation === "move" && source !== ordered.at(-1)) {
                    previousID = result?.[0]?.doOperations?.[0]?.id;
                    if (!previousID) throw new Error("已插入子文档引用，无法确定下一项的插入位置");
                }
                continue;
            } else if (operation === "copy") {
                if (position) await api.insertBlock(copies.get(source.id), position, signal, "dom");
                else await api.appendBlock(copies.get(source.id), targetId, signal, "dom");
            } else {
                await api.moveBlock(source.id, position?.parentID || targetId, signal, previousID);
                previousID = source.id;
            }
            completed.add(source.id);
        }
    } catch (error) {
        error.completed = sources.filter(source => completed.has(source.id)).map(source => source.id);
        throw error;
    }
    return sources.filter(source => completed.has(source.id)).map(source => source.id);
}
