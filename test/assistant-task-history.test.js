import { describe, it, expect } from "vitest";
import { taskHistory, taskPatterns, formatTaskHistory, nextRaised } from "../assistant-task-history.js";
import { serverNeedsConfirm, classifyTool, confirmQuestion, clientNeedsConfirm, TASK_WRITES } from "../assistant-tool-layer.js";
import { changeForTask } from "../assistant-home.js";
import { checkinShouldRun } from "../assistant-checkin.js";
import { handleRpc } from "../supabase/functions/liv-mcp/tools.js";

const WEEK = "2026-12-19"; // a Saturday
const back = (n) => { const d = new Date(`${WEEK}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 7 * n); return d.toISOString().slice(0, 10); };
const rule = { id: "rv", title: "Vacuum", dayIds: ["wednesday"] };
const inst = (done, extra = {}) => ({ id: `i${Math.random()}`, title: "Vacuum", recurringTaskId: "rv", done, ...extra });

describe("task history from past weeks", () => {
  it("counts done, open and skipped weeks, finished weeks only", () => {
    const doPlans = {
      [WEEK]: { wednesday: [inst(false)] },
      [back(1)]: { wednesday: [inst(true)] },
      [back(2)]: { wednesday: [inst(false)] },
      [back(3)]: { __skippedRecurring: { wednesday: ["rv"] } },
      [back(40)]: { wednesday: [inst(true)] },
    };
    const [v] = taskHistory({ doPlans, recurringTasks: [rule] }, { currentWeek: WEEK });
    expect(v.weeks.map((w) => w.status)).toEqual(["done", "open", "skipped"]);
    expect(formatTaskHistory({ doPlans, recurringTasks: [rule] }, { currentWeek: WEEK, today: "2026-12-22" })).toMatch(/Vacuum \[repeats: Wednesday\]: done 1 of 3 weeks, skipped 1/);
  });
  it("raises a repeating task left undone three weeks running, not two, and not an old run that ended", () => {
    const plans = (weeks) => Object.fromEntries(weeks.map((n) => [back(n), { wednesday: [inst(false)] }]));
    const p = (weeks) => taskPatterns({ doPlans: plans(weeks), recurringTasks: [rule] }, { currentWeek: WEEK, today: "2026-12-22" });
    expect(p([1, 2, 3])[0].text).toMatch(/"Vacuum" \(repeats: Wednesday\) hasn't been ticked off for 3 weeks running/);
    expect(p([1, 2])).toEqual([]);
    expect(p([1, 2, 4])).toEqual([]);
    expect(p([5, 6, 7, 8])).toEqual([]);
  });
  it("notices a task that keeps ending up on another day", () => {
    const doPlans = Object.fromEntries([1, 2, 3].map((n) => [back(n), { friday: [inst(true)] }]));
    expect(taskPatterns({ doPlans, recurringTasks: [rule] }, { currentWeek: WEEK, today: "2026-12-22" })[0].text).toMatch(/set for Wednesday but keeps ending up on Friday/);
  });
  it("mentions a long-waiting backlog, and doesn't repeat what was raised lately", () => {
    const doBacklog = Array.from({ length: 6 }, (_, i) => ({ id: `b${i}`, title: `Old ${i}`, done: false, createdAt: "2026-07-01T00:00:00Z" }));
    const at = { currentWeek: WEEK, today: "2026-12-22" };
    expect(taskPatterns({ doBacklog }, at)[0].key).toBe("backlog");
    expect(taskPatterns({ doBacklog }, { ...at, raised: { backlog: "2026-12-20" } })).toEqual([]);
    expect(taskPatterns({ doBacklog }, { ...at, raised: { backlog: "2026-12-01" } })).toHaveLength(1);
    expect(nextRaised({ old: "2026-11-01", backlog: "2026-12-15" }, ["x"], "2026-12-22")).toEqual({ backlog: "2026-12-15", x: "2026-12-22" });
  });
});

describe("task changes without asking (Alex, 2026-12-22)", () => {
  it("free: any change runs, deleting still asks", () => {
    for (const n of TASK_WRITES) expect(classifyTool(n, { view: "household" }, { tasks: "free" }), n).toBe("server");
    expect(classifyTool("delete_task", {}, { tasks: "free" })).toBe("confirm");
    expect(classifyTool("delete_recurring_task", {}, { tasks: "free" })).toBe("confirm");
    expect(classifyTool("add_event", { view: "household" }, { tasks: "free" })).toBe("confirm");
    expect(classifyTool("add_shopping_items", { items: ["milk"] }, { tasks: "free" })).toBe("confirm");
  });
  it("ask: Liv's own ideas in the check-in all wait as cards", () => {
    for (const n of TASK_WRITES) expect(classifyTool(n, {}, { tasks: "ask" }), n).toBe("confirm");
  });
  it("everyone else keeps the shared-list rule, a batch included", () => {
    expect(serverNeedsConfirm("add_task", {})).toBe(false);
    expect(serverNeedsConfirm("add_task", { view: "household" })).toBe(true);
    expect(serverNeedsConfirm("change_tasks", { changes: [{ op: "add", title: "a" }, { op: "add", title: "b", view: "household" }] })).toBe(true);
    expect(clientNeedsConfirm("add_task", { title: "x" }, { view: "household" })).toBe(true);
  });
  it("the card says what will change", () => {
    expect(confirmQuestion("change_tasks", { changes: [{ op: "complete", title: "Vacuum" }, { op: "add", title: "Dust" }] })).toBe('Make these 2 task changes: tick off "Vacuum", add "Dust"?');
    expect(confirmQuestion("update_recurring_task", { title: "Vacuum", days: ["friday"] })).toBe('Change the repeating task "Vacuum" to every friday?');
  });
});

const ALEX = "11111111-1111-4111-8111-111111111111";
const G = "77777777-4c11-4b20-a1b4-777777777777";
function fakeDb(rows) {
  const changes = [];
  const pick = (st, keys) => (st ? Object.fromEntries(keys.map((k) => [k, k.split(".").reduce((v, p) => (v == null ? undefined : v[p]), st) ?? null])) : null);
  return {
    rows, log_: changes,
    row: async (id, keys) => pick(rows[id], keys),
    update: async (id, mutate) => { const st = structuredClone(rows[id] || {}); const r = mutate(st); if (r?.changed) rows[id] = st; return r; },
    recipes: async () => [], recipeCookLogs: async () => [],
    householdMembers: async () => [{ user_id: ALEX, display_name: "Alex Rivera" }],
    log: async (row) => { changes.push(row); return { id: `c${changes.length}` }; },
    change: async (id) => { const c = changes[Number(id.slice(1)) - 1]; return c ? { ...c, id } : null; },
    changes: async () => changes.map((c, i) => ({ ...c, id: `c${i + 1}`, created_at: "2026-12-22T02:00:00Z" })).reverse(),
    markUndone: async () => true,
  };
}
const ctx = { userId: ALEX, groupId: G, role: "admin", spaceId: "", scopes: ["read", "write"], liv: true };
let n = 0;
const call = async (db, name, args) => (await handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, { db, ctx, now: new Date("2026-12-22T18:00:00Z"), newId: (p) => `${p}-${++n}` })).body.result.content[0].text;
const DO = `u-${ALEX}:do`;
const HDO = `${G}:do`;
const base = () => ({
  [`${G}:config`]: {},
  [HDO]: { doPlans: {}, doBacklog: [], recurringTasks: [] },
  [DO]: { recurringTasks: [rule], doBacklog: [{ id: "b1", title: "Call the vet", done: false }],
    doPlans: { [WEEK]: { wednesday: [{ id: "v1", title: "Vacuum", recurringTaskId: "rv", done: false }], tuesday: [{ id: "l1", title: "Library books", done: false }] }, ...Object.fromEntries([1, 2, 3].map((k) => [back(k), { wednesday: [{ id: `o${k}`, title: "Vacuum", recurringTaskId: "rv", done: false }] }])) } },
});

describe("the task tools", () => {
  it("several changes at once, one Undo for all of them", async () => {
    const db = fakeDb(base());
    const before = structuredClone(db.rows[DO]);
    const text = await call(db, "change_tasks", { changes: [
      { op: "complete", title: "Library books" }, { op: "add", title: "Dust", date: "2026-12-25" },
      { op: "update", title: "Call the vet", date: "2026-12-23" }, { op: "update_recurring", title: "Vacuum", days: ["friday"] }, { op: "complete", title: "Nothing like this" },
    ] });
    expect(text).toMatch(/^Changed 4 tasks\./);
    expect(text).toMatch(/Not done:\n {2}- No task matching/);
    const st = db.rows[DO];
    expect(st.doPlans[WEEK].tuesday[0].done).toBe(true);
    expect(st.doPlans[WEEK].friday[0]).toMatchObject({ title: "Dust", liv: { did: "added" } });
    expect(st.doPlans[WEEK].wednesday.map((t) => t.title)).toContain("Call the vet");
    expect(st.recurringTasks[0].dayIds).toEqual(["friday"]);
    expect(db.log_).toHaveLength(1);
    // The mark's Undo finds the batch, and counts the changes.
    const moved = st.doPlans[WEEK].wednesday.find((t) => t.title === "Call the vet");
    expect(changeForTask([{ id: "c1", undo: db.log_[0].undo }], moved.id)).toEqual({ id: "c1", count: 4 });

    await call(db, "undo_change", { change_id: "c1" });
    const after = db.rows[DO];
    expect(after.recurringTasks[0].dayIds).toEqual(before.recurringTasks[0].dayIds);
    expect(after.doPlans[WEEK].tuesday[0]).toEqual(before.doPlans[WEEK].tuesday[0].done ? null : expect.objectContaining({ title: "Library books", done: false }));
    expect(after.doPlans[WEEK].friday).toEqual([]);
    expect(after.doBacklog.map((t) => t.title)).toEqual(["Call the vet"]);
  });
  it("won't delete by the back door: no blank names, no empty days, no delete in a batch", async () => {
    const db = fakeDb(base());
    expect(await call(db, "update_task", { title: "Library books", new_title: "  " })).toMatch(/use delete_task/);
    expect(await call(db, "update_recurring_task", { title: "Vacuum", days: [] })).toMatch(/delete_recurring_task/);
    expect(await call(db, "change_tasks", { changes: [{ op: "delete", title: "Library books" }] })).toMatch(/Nothing changed/);
    expect(await call(db, "change_tasks", { changes: [{ op: "constructor", title: "x" }] })).toMatch(/Nothing changed/);
    expect(db.rows[DO]).toEqual(base()[DO]);
  });
  it("deleting one week's copy of a repeating task skips it, so it doesn't come straight back", async () => {
    const db = fakeDb(base());
    // Only this week's copy exists, so the title is unambiguous.
    for (const k of [1, 2, 3]) delete db.rows[DO].doPlans[back(k)];
    expect(await call(db, "delete_task", { title: "Vacuum" })).toMatch(/still repeats/);
    expect(db.rows[DO].doPlans[WEEK].__skippedRecurring.wednesday).toEqual(["rv"]);
  });
  it("names who asked on the household's list", async () => {
    const db = fakeDb(base());
    await call(db, "add_task", { title: "Furnace filter", view: "household" });
    expect(db.rows[HDO].doBacklog[0].liv).toMatchObject({ did: "added", by: "Alex" });
  });
  it("adds and stops a repeating task", async () => {
    const db = fakeDb(base());
    expect(await call(db, "add_recurring_task", { title: "Water plants", days: ["friday", "monday"] })).toMatch(/now repeats every Monday, Friday/);
    expect(await call(db, "add_recurring_task", { title: "vacuum", days: ["friday"] })).toMatch(/already repeats/);
    expect(await call(db, "delete_recurring_task", { title: "Water plants" })).toMatch(/no longer repeats/);
    expect(db.rows[DO].recurringTasks).toHaveLength(1);
  });
  it("the check-in brings a pattern up once, then leaves it for two weeks", async () => {
    const db = fakeDb(base());
    const text = await call(db, "checkin_context", { date: "2026-12-21" });
    expect(text).toMatch(/hasn't been ticked off for 3 weeks running\. \[pattern missed:r:rv\]/);
    expect(checkinShouldRun(text, {}, "2026-12-21").run).toBe(true);
    const later = await call(db, "checkin_context", { date: "2026-12-21", raised: { "missed:r:rv": "2026-12-20" } });
    expect(later).not.toMatch(/TASK PATTERNS/);
  });
});
