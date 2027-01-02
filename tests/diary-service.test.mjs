import test from "node:test";
import assert from "node:assert/strict";
import {DiaryService} from "../src/diary-service.js";

test("diary selection respects explicit settings, then SiYuan's preference, then the only notebook", () => {
    const notebooks = [{id: "work", name: "记录"}, {id: "daily", name: "日记"}];
    const service = new DiaryService({});
    assert.equal(service.notebookId(notebooks, {configured: "work", lastUsed: "daily"}), "work");
    assert.equal(service.notebookId(notebooks, {configured: "missing", lastUsed: "daily"}), "");
    assert.equal(service.notebookId(notebooks, {lastUsed: "daily"}), "daily");
    assert.equal(service.notebookId(notebooks, {lastUsed: "missing"}), "");
    assert.equal(service.notebookId(notebooks.slice(0, 1), {lastUsed: "missing"}), "work");
    assert.equal(service.notebookId([]), "");
});

test("creating a diary stops if the chosen notebook becomes unreadable during lookup", async () => {
    const lookup = Promise.withResolvers();
    let current = [{id: "first", name: "第一本"}];
    const api = {
        dailyNoteInfo: async () => lookup.promise,
        createDailyNote: async () => {
            throw new Error("不应写入");
        },
    };
    const service = new DiaryService(api, () => ({notebookId: "first"}), () => current);
    const pending = service.createDiary(new Date("2026-11-03T12:00:00"));
    await new Promise(setImmediate);
    current = [{id: "second", name: "第二本"}];
    lookup.resolve({existed: false});
    await assert.rejects(pending, /日记笔记本已更改/);
});

test("changing an explicit diary selection during lookup never redirects a write", async () => {
    const settings = {notebookId: "a"};
    const notebooks = [{id: "a"}, {id: "b"}];
    const service = new DiaryService({
        dailyNoteInfo: async id => {
            assert.equal(id, "a");
            settings.notebookId = "b";
            return {existed: false};
        },
        createDailyNote: () => assert.fail("must not write to either notebook"),
    }, () => settings, () => notebooks);
    await assert.rejects(service.createDiary(new Date()), /日记笔记本已更改/);
});

test("a missing saved notebook never falls back to another notebook for creation", async () => {
    let creates = 0;
    const service = new DiaryService({
        dailyNoteInfo: async () => ({existed: false}),
        createDailyNote: async () => { creates++; return {id: "new"}; },
    }, () => ({notebookId: "missing"}), () => [{id: "available", name: "工作"}]);

    await assert.rejects(service.createDiary(new Date("2026-11-03T12:00:00")), /不可用.*重新选择/);
    assert.equal(creates, 0);
});

test("an ambiguous diary selection prompts the user before any lookup or write", async () => {
    const service = new DiaryService({}, () => ({}), () => [{id: "a", name: "记录"}, {id: "b"}]);
    await assert.rejects(service.createDiary(new Date()), /设置中选择日记笔记本/);
});

test("activity mode keeps working without calling the native diary endpoint", async () => {
    let diaryLookups = 0;
    const service = new DiaryService({
        dailyNoteInfo: async () => { diaryLookups++; return {existed: false}; },
        sqlQuery: async () => [{id: "doc", box: "available", path: "/doc.sy", updated: "20261103090000"}],
    }, () => ({notebookId: ""}), () => [{id: "available", name: "工作"}]);

    const day = new Date(2026, 10, 3);
    const result = await service.loadRange(day, day, {mode: "activity"});
    assert.equal(result.activity.get("2026-11-03"), 1);
    assert.equal(diaryLookups, 0);
    assert.equal(result.documents.size, 0);
});
