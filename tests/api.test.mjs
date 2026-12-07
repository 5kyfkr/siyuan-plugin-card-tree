import test from "node:test";
import assert from "node:assert/strict";
import {KernelAPI} from "../src/api.js";

test("document actions and location use the matching kernel endpoints", async () => {
    const requests = [];
    const api = new KernelAPI(async (endpoint, options) => {
        requests.push({endpoint, body: JSON.parse(options.body)});
        return {ok: true, async json() { return {code: 0, data: {box: "box", path: "/note.sy"}}; }};
    });

    await api.blockInfo("doc-id");
    await api.renameDoc("box", "/note.sy", "Renamed");
    await api.removeDoc("box", "/note.sy");
    await api.updatePinnedDoc("doc-id", true);
    await api.updatePinnedDoc("doc-id", false);

    assert.deepEqual(requests, [
        {endpoint: "/api/block/getBlockInfo", body: {id: "doc-id"}},
        {endpoint: "/api/filetree/renameDoc", body: {notebook: "box", path: "/note.sy", title: "Renamed"}},
        {endpoint: "/api/filetree/removeDoc", body: {notebook: "box", path: "/note.sy"}},
        {endpoint: "/api/filetree/updatePinnedDocs", body: {ids: ["doc-id"], action: "pin"}},
        {endpoint: "/api/filetree/updatePinnedDocs", body: {ids: ["doc-id"], action: "unpin"}},
    ]);
});
