import test from "node:test";
import assert from "node:assert/strict";
import {documentTabTarget, documentTabTargets} from "../src/tab-bookmarks.js";

const tab = ({id, notebookId, title = id, saved, model = true}) => ({
    id,
    title,
    headElement: {dataset: saved ? {initdata: JSON.stringify(saved)} : {}},
    model: model ? {editor: {protyle: {block: {rootID: id}, notebookId}}} : null,
});

test("extracts loaded and saved document editor tabs", () => {
    assert.deepEqual(documentTabTarget(tab({id: "doc-a", notebookId: "book-a"})), {
        id: "doc-a", notebookId: "book-a", title: "doc-a",
    });
    assert.deepEqual(documentTabTarget(tab({
        id: "lazy", notebookId: "book-b", model: false,
        saved: {instance: "Editor", rootId: "doc-b", notebookId: "book-b"},
    })), {id: "doc-b", notebookId: "book-b", title: "lazy"});
});

test("filters non-editor tabs and deduplicates documents across split tabs", () => {
    const targets = documentTabTargets([
        tab({id: "same", notebookId: "book-a"}),
        tab({id: "same", notebookId: "book-a", title: "duplicate"}),
        tab({id: "other", notebookId: "book-a", saved: {instance: "Asset", path: "/asset"}}),
        tab({id: "invalid", notebookId: "", saved: {instance: "Editor", blockId: "invalid"}}),
        tab({id: "third", notebookId: "book-b"}),
    ]);
    assert.deepEqual(targets.map(item => [item.id, item.notebookId]), [
        ["same", "book-a"], ["third", "book-b"],
    ]);
});
