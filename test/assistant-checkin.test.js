// The nightly check-in (assistant-checkin.js, NIGHTLY_CHECKIN_DESIGN.md): which parts
// run on which night, whether a quiet night is skipped, the prompt, and liv-mcp's
// checkin_context / log_cook_feedback tools against an in-memory database.
import { describe, it, expect } from "vitest";
import { checkinSettings, checkinParts, checkinWorth, checkinShouldRun, checkinPrompt, isCheckinJob, newCheckinJob, CHECKIN_DEFAULTS } from "../assistant-checkin.js";
import { normalizeJob } from "../assistant-jobs.js";
import { addCookFeedback, feedbackFor, latestVerdicts, feedbackText, entryDate, normalizeFeedback } from "../recipe-cook-feedback.js";
import { dinnerRecipeIds } from "../assistant-meals.js";
import { handleRpc } from "../supabase/functions/liv-mcp/tools.js";
import { normalizeCookLog } from "../recipes-ui.js";

const job = newCheckinJob();

describe("check-in settings and nights", () => {
  it("defaults: 8:30 pm every day, plan Tuesday, thaw Thursday, prep Friday", () => {
    expect(job.schedule.time).toBe("20:30");
    expect(job.schedule.days).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(checkinSettings(job.schedule)).toEqual({ planDay: 2, thawDay: 4, prepDay: 5 });
    expect(isCheckinJob(job)).toBe(true);
    expect(isCheckinJob({ schedule: { days: [1], time: "12:00" } })).toBe(false);
    expect(CHECKIN_DEFAULTS.prepDay).toBe(5);
  });
  it("a check-in keeps its settings through an edit (normalizeJob)", () => {
    const { job: edited } = normalizeJob({ title: "Nightly check-in", instruction: job.instruction, days: [1, 2], time: "21:00", checkin: job.schedule.checkin });
    expect(edited.schedule).toEqual({ days: [1, 2], time: "21:00", checkin: job.schedule.checkin });
    const { job: plain } = normalizeJob({ title: "Shop list", instruction: "Build the list", days: [5], time: "12:00" });
    expect(plain.schedule.checkin).toBeUndefined();
  });
  it("Tuesday plans next week (the Saturday after Friday's prep)", () => {
    const p = checkinParts(job.schedule, "2026-12-22"); // Tue
    expect(p).toMatchObject({ weekday: "Tuesday", planning: true, thaw: false, prepDay: false, nextWeekStart: "2026-12-26" });
  });
  it("Thursday is thaw night and prep is tomorrow; Friday is prep day", () => {
    expect(checkinParts(job.schedule, "2026-12-24")).toMatchObject({ thaw: true, prepTomorrow: true, nextWeekStart: "2026-12-26" });
    expect(checkinParts(job.schedule, "2026-12-25")).toMatchObject({ prepDay: true, nextWeekStart: "2026-12-26" });
    // Saturday: the next prep day is next Friday, so next week starts the Saturday after.
    expect(checkinParts(job.schedule, "2026-12-26")).toMatchObject({ planning: false, nextWeekStart: "2027-01-02" });
  });
});

describe("quiet nights", () => {
  const quiet = "CHECK-IN CONTEXT\n\nWorth a check-in: no — nothing to ask about tonight";
  const busy = "CHECK-IN CONTEXT\n\nWorth a check-in: yes — how Tacos went";
  it("reads the context's verdict", () => {
    expect(checkinWorth(quiet)).toEqual({ worth: false, reason: "nothing to ask about tonight" });
    expect(checkinWorth(busy).worth).toBe(true);
    expect(checkinWorth("no verdict line").worth).toBe(true); // unknown → run
  });
  it("a quiet Monday is skipped; a quiet Tuesday, Thursday or Friday still runs", () => {
    expect(checkinShouldRun(quiet, job.schedule, "2026-12-21").run).toBe(false); // Mon
    expect(checkinShouldRun(quiet, job.schedule, "2026-12-22").run).toBe(true); // Tue
    expect(checkinShouldRun(quiet, job.schedule, "2026-12-24").run).toBe(true); // Thu
    expect(checkinShouldRun(quiet, job.schedule, "2026-12-25").run).toBe(true); // Fri
    expect(checkinShouldRun(busy, job.schedule, "2026-12-21").run).toBe(true);
  });
});

describe("the prompt", () => {
  const at = (iso) => Date.parse(iso);
  it("always has dinner, tasks, improvements (only what Liv can change) and tomorrow", () => {
    const text = checkinPrompt(job, "Worth a check-in: yes", at("2026-12-22T02:30:00Z")); // Mon 8:30 pm Central
    expect(text).toMatch(/NIGHTLY CHECK-IN — Monday 2026-12-21/);
    expect(text).toMatch(/log_cook_feedback/);
    expect(text).toMatch(/ONLY about things you can change/);
    expect(text).toMatch(/Missing ability:/);
    expect(text).toMatch(/can't wait for answers/);
    expect(text).not.toMatch(/PLANNING|PREP DAY/);
  });
  it("Tuesday adds planning for next week; Thursday adds thaw and Friday's checklist", () => {
    const tue = checkinPrompt(job, "", at("2026-12-23T02:30:00Z"));
    expect(tue).toMatch(/PLANNING/);
    expect(tue).toMatch(/get_meal_plan with date 2026-12-26/);
    const thu = checkinPrompt(job, "", at("2026-12-25T02:30:00Z"));
    expect(thu).toMatch(/PREP DAY TOMORROW \(Friday\)/);
    expect(thu).toMatch(/add_task for 2026-12-25/);
  });
});

describe("cook feedback on the recipe", () => {
  let n = 0;
  const newId = (p) => `${p}-${++n}`;
  it("one entry per day, each person's answer kept separately, a second answer replaces", () => {
    let { log } = addCookFeedback([], { date: "2026-12-20", person: "Luke", verdict: "make_again", note: "more garlic", at: "x", newId });
    ({ log } = addCookFeedback(log, { date: "2026-12-20", person: "Marijane", verdict: "fine", note: "too spicy", at: "x", newId }));
    ({ log } = addCookFeedback(log, { date: "2026-12-20", person: "luke", verdict: "make_again", note: "much more garlic", at: "y", newId }));
    expect(log).toHaveLength(1);
    expect(log[0].feedback.map(feedbackText)).toEqual(["Marijane: It was fine — too spicy", "luke: Make again — much more garlic"]);
    expect(feedbackFor(log, "2026-12-20", "Luke").note).toBe("much more garlic");
    expect(feedbackFor(log, "2026-12-21", "Luke")).toBe(null);
    expect(entryDate(log[0])).toBe("2026-12-20");
  });
  it("joins an entry the Cook screen made that day", () => {
    const cooked = [{ id: "log-a", cookedAt: "2026-12-20T23:00:00.000Z", notes: "45 min", servings: 4 }];
    const { log } = addCookFeedback(cooked, { date: "2026-12-20", person: "Luke", verdict: "not_again", newId });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ id: "log-a", notes: "45 min", feedback: [{ person: "Luke", verdict: "not_again" }] });
  });
  it("latest verdict per person", () => {
    const log = [
      { cookedAt: "2026-12-01T18:00:00Z", feedback: [{ person: "Luke", verdict: "not_again" }] },
      { cookedAt: "2026-12-15T18:00:00Z", feedback: [{ person: "Luke", verdict: "make_again" }, { person: "Marijane", verdict: "fine" }] },
    ];
    expect(latestVerdicts(log).map((v) => `${v.person}:${v.verdict}`)).toEqual(["Luke:make_again", "Marijane:fine"]);
  });
  it("the app's normalizeCookLog keeps the answers and the date (so a save can't drop them)", () => {
    const [e] = normalizeCookLog([{ id: "l1", date: "2026-12-20", cookedAt: "2026-12-20T18:00:00.000Z", feedback: [{ person: "Luke", verdict: "make_again" }, { person: "", verdict: "fine" }] }]);
    expect(e.date).toBe("2026-12-20");
    expect(e.feedback).toEqual(normalizeFeedback([{ person: "Luke", verdict: "make_again" }]));
    const [plain] = normalizeCookLog([{ id: "l2", cookedAt: "2026-12-20T18:00:00.000Z" }]);
    expect(plain.feedback).toBeUndefined();
  });
  it("dinner recipe ids from a day's slots (per person and combined)", () => {
    expect(dinnerRecipeIds({ "Luke Dinner": "r1", "Combined Dinner": [{ recipeId: "r2" }, "r1"], "Luke Lunch": "r9", "Marijane Dinner": "special-meal::out" })).toEqual(["r1", "r2"]);
  });
});

// ── liv-mcp tools against an in-memory db ────────────────────────────────────
const LUKE = "11111111-1111-4111-8111-111111111111";
const G = "7aa1feaf-4c11-4b20-a1b4-234082e90c97";
function fakeDb() {
  const rows = {
    [`${G}:eat`]: { plans: { "2026-12-19": { slots: { monday: { "Combined Dinner": "r1" }, tuesday: { "Luke Dinner": "r2" } } } } },
  };
  const recipes = { r1: { id: "r1", name: "Chana masala", cook_log: [] }, r2: { id: "r2", name: "Tacos", cook_log: [] } };
  const changes = [];
  const pick = (st, keys) => {
    if (!st) return null;
    const out = {};
    for (const k of keys) out[k] = k.split(".").reduce((v, p) => (v == null ? undefined : v[p]), st) ?? null;
    return out;
  };
  return {
    recipes_: recipes, changes,
    row: async (id, keys) => pick(rows[id], keys),
    update: async () => ({}),
    recipes: async (ids) => (ids || Object.keys(recipes)).map((i) => recipes[i]).filter(Boolean),
    recipeCookLogs: async (ids) => ids.map((i) => recipes[i]).filter(Boolean),
    setRecipeCookLog: async (id, log) => { if (!recipes[id]) return false; recipes[id].cook_log = log; return true; },
    householdMembers: async () => [{ user_id: LUKE, display_name: "Luke Evans" }],
    log: async (row) => { changes.push(row); return { id: `c${changes.length}` }; },
    change: async (id) => changes.find((c, i) => `c${i + 1}` === id) ? { ...changes[Number(id.slice(1)) - 1], id } : null,
    changes: async () => changes.map((c, i) => ({ ...c, id: `c${i + 1}`, created_at: "2026-12-22T02:00:00Z" })).reverse(),
    markUndone: async () => true,
  };
}
const ctx = { userId: LUKE, groupId: G, role: "admin", spaceId: "", scopes: ["read", "write"], liv: true };
const call = async (db, name, args, now = new Date("2026-12-22T02:30:00Z")) => {
  const r = await handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, { db, ctx, now, newId: () => "log-new" });
  return r.body.result.content[0].text;
};

describe("liv-mcp checkin_context and log_cook_feedback", () => {
  it("names tonight's dinner and says a check-in is worth it until it's answered", async () => {
    const db = fakeDb();
    let text = await call(db, "checkin_context", {});
    expect(text).toMatch(/TONIGHT'S DINNER:\n  - Chana masala \[recipe r1\] — no answer from Luke yet/);
    expect(text).toMatch(/TOMORROW'S MEALS \(Tue[^)]*\): Dinner: Tacos/);
    expect(text).toMatch(/Worth a check-in: yes — how Chana masala went/);

    const saved = await call(db, "log_cook_feedback", { recipe_id: "r1", verdict: "make_again", note: "more ginger" });
    expect(saved).toMatch(/Saved on Chana masala: Luke — Make again, "more ginger"/);
    expect(db.recipes_.r1.cook_log[0]).toMatchObject({ date: "2026-12-21", feedback: [{ person: "Luke", verdict: "make_again", note: "more ginger" }] });

    text = await call(db, "checkin_context", {});
    expect(text).toMatch(/already answered \(make_again\)/);
    expect(text).toMatch(/Worth a check-in: no/);
  });
  it("can be undone", async () => {
    const db = fakeDb();
    await call(db, "log_cook_feedback", { recipe_id: "r1", verdict: "fine" });
    expect(db.recipes_.r1.cook_log).toHaveLength(1);
    const undone = await call(db, "undo_change", {});
    expect(undone).toMatch(/Took back the cooking note on "Chana masala"/);
    expect(db.recipes_.r1.cook_log).toEqual([]);
  });
  it("refuses an unknown recipe or an empty answer", async () => {
    const db = fakeDb();
    expect(await call(db, "log_cook_feedback", { recipe_id: "nope", verdict: "fine" })).toMatch(/No recipe/);
    expect(await call(db, "log_cook_feedback", { recipe_id: "r1" })).toMatch(/Give a verdict/);
  });
  it("is Liv-only for checkin_context (a connector key doesn't see it)", async () => {
    const r = await handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "checkin_context", arguments: {} } }, { db: fakeDb(), ctx: { ...ctx, liv: false }, now: new Date() });
    expect(r.body.error.message).toMatch(/Unknown tool/);
  });
});
