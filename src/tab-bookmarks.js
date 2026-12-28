function savedTabData(tab) {
    const raw = tab?.headElement?.dataset?.initdata;
    if (!raw) return null;
    try { return JSON.parse(raw); }
    catch { return null; }
}

export function documentTabTarget(tab) {
    const saved = savedTabData(tab);
    if (saved?.instance && saved.instance !== "Editor") return null;
    const protyle = tab?.model?.editor?.protyle;
    const id = protyle ? protyle.block?.rootID : saved?.rootId || saved?.blockId;
    const notebookId = protyle ? protyle.notebookId : saved?.notebookId;
    if (!id || !notebookId) return null;
    return {id, notebookId, title: protyle?.title?.content || tab?.title || "未命名文档"};
}

export function documentTabTargets(tabs) {
    const seen = new Set();
    const targets = [];
    for (const tab of tabs || []) {
        const target = documentTabTarget(tab);
        if (!target || seen.has(target.id)) continue;
        seen.add(target.id);
        targets.push(target);
    }
    return targets;
}
