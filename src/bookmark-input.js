const blockId = /^\d{14}-[a-z0-9]{7}$/;
const gutterType = "application/siyuan-gutter";
const fileType = "application/siyuan-file";
const tabType = "application/siyuan-tab";
const documentsType = "application/siyuan-documents";
const documentTabType = "application/siyuan-document-tab";

export function documentIdFromPath(path) {
    const id = typeof path === "string" && path.endsWith(".sy") ? path.split("/").at(-1).slice(0, -3) : "";
    return blockId.test(id) ? id : undefined;
}

export function clipboardBookmarkId(text) {
    const value = text.trim();
    if (blockId.test(value)) return value;
    const reference = value.match(/^\(\((\d{14}-[a-z0-9]{7})(?:\s+[^\r\n]*?)?\)\)$/);
    const link = value.match(/^siyuan:\/\/blocks\/(\d{14}-[a-z0-9]{7})(?:[?#][^\s<>]*)?$/)
        || value.match(/^\[[^\r\n]*?\]\(siyuan:\/\/blocks\/(\d{14}-[a-z0-9]{7})(?:[?#][^\s<>]*)?\)$/);
    return reference?.[1] || link?.[1];
}

export function canDropBookmark(transfer) {
    const types = Array.from(transfer?.types || []);
    return types.some(type => [documentsType, documentTabType, fileType, tabType].includes(type) || type.startsWith(gutterType));
}

export function draggedBookmarks(transfer, workspaceDir) {
    const types = Array.from(transfer.types);
    const gutter = types.find(type => type.startsWith(gutterType));
    let ids;
    if (gutter) {
        const [, subtype, blockIds, workspace] = gutter.slice(gutterType.length).split("\u200b");
        // Database columns and views also use the gutter prefix but are not blocks.
        if (/^(col|viewtab|group|galleryitem)$/i.test(subtype)) return [];
        if (workspace && workspaceDir && workspace.toLowerCase() !== workspaceDir.toLowerCase()) return [];
        ids = blockIds?.split(",");
    } else {
        try {
            if (types.includes(documentsType)) ids = JSON.parse(transfer.getData(documentsType))?.ids;
            else if (types.includes(fileType)) ids = transfer.getData(fileType).split(",");
            else if (types.includes(documentTabType)) ids = [JSON.parse(transfer.getData(documentTabType))?.rootId];
            else if (types.includes(tabType)) {
                const editor = JSON.parse(transfer.getData(tabType))?.children;
                if (editor?.instance === "Editor") ids = [editor.rootId];
            }
        } catch {
            return [];
        }
    }
    return Array.isArray(ids) ? [...new Set(ids.filter(id => typeof id === "string" && blockId.test(id)))] : [];
}
