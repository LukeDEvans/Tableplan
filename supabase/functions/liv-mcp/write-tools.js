// liv-mcp WRITE tools (DUET_CONNECTOR_DESIGN.md §7) — the owner, 2026-11-17: "my app is
// intended to be used with an AI with full access"; first set = calendar, tasks,
// shopping list, meal plan, Watch, trips. Finance, Mail, Documents, Photos and
// Messages stay out.
//
// How a write stays safe with the app's sync (ARCHITECTURE.md §5):
//   • It changes one section row the same way a phone would: read the row, change
//     the list in JS, write it back only if nobody wrote in between (updated_at
//     match, db.update retries), and stamp stateUpdatedAt so the app's merge counts
//     this copy as the newer one.
//   • Adds use new ids, and the app's merge unions these lists by id, so an add
//     survives any device. Deletes also record a tombstone in the household config
//     row (same key and owner the app uses — state-sync.js addTombstone), so a
//     device that still holds the item can't bring it back. Shopping-list items get
//     the add/remove stamps the app makes (grocery-list-stamps.js).
//   • Known limit (same as two phones today): an EDIT to an existing item can lose
//     to a device that saves its older copy of that item within the same minute.
//   • Every change is logged (db.log) with how to undo it; undo_change re-adds a
//     deleted item under a new id (a tombstoned id can't come back).
//
// Pure apart from the injected `db` and `newId`: no fetch, no clock reads.

import { migrateMealPlans, migrateDayPlans, migrateTaskList, migrateDayIdList, migratePublishedWeeks, weekKeyForDateKey, dayIdForDateKey } from "../../../week-shape.js";
import { normalizePlanEvents } from "../../../calendar/model.js";
import { normalizeJob, nextRunAt, scheduleText, JOB_LIMITS, JOB_STATUS_WORDS } from "../../../assistant-jobs.js";
import { scopeForView, rowIdForScope, VIEW_LABELS, VIEW_TOGGLE_SECTIONS, availableViews } from "../../../views.js";
import { addTombstone, tombstoneIdsFor } from "../../../state-sync.js";
import { stampGroceryAdd, stampGroceryRemove, groceryKey } from "../../../grocery-list-stamps.js";
import { resetBoughtMarks } from "../../../grocery-bought.js";
import { addDaysKey, weekdayLabel } from "../../../assistant-queries.js";
import { normalizeCategories, normalizeFamilyMembers } from "../../../daily-dozen.js";
import { mealPeople } from "../../../assistant-meals.js";
import { closestByName } from "../../../assistant-soundalike.js";
import * as Review from "../../../recipe-review-queue.js";
import { addCookFeedback, VERDICTS } from "../../../recipe-cook-feedback.js";
import { normalizeSiriEntry, siriEvent, siriTask, taskTarget } from "../../../siri-link.js";

// Sections whose rows differ per view; their deletes are recorded per owner.
const TOGGLE_SECTIONS = new Set(VIEW_TOGGLE_SECTIONS);
const MAX_TOMBSTONES_PER_KEY = 200; // app.js MAX_TOMBSTONES_PER_KEY

// The planner week runs Saturday–Friday (week-shape.js; app.js prepDays), keyed by its Saturday.
const PREP_DAYS = [
  ["saturday", 0], ["sunday", 1], ["monday", 2], ["tuesday", 3],
  ["wednesday", 4], ["thursday", 5], ["friday", 6],
];
const MEAL_MEMBERS = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner" };
// What people call each other → how the planner names them ("the partner" is the partner).

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const clean = (v, max = 300) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const norm = (v) => clean(v).toLowerCase();

function weekdayOf(key) { const [y, m, d] = key.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); }
// The meal-plan / task week (tools.js prepWeekKey): the Saturday on or before.
function prepWeekKey(dateKey) { return weekKeyForDateKey(dateKey); }
function dayIdFor(dateKey) {
  return { week: weekKeyForDateKey(dateKey), dayId: dayIdForDateKey(dateKey) || null };
}
function mealDayFor(dateKey) {
  return dayIdFor(dateKey);
}

// Rows saved before the Saturday–Friday week (2026-12-11): move their old Friday
// weeks first, as the app does on load (app.js migrateLegacyWeeks), so a write here
// lands in the same week the app shows. Only fills gaps; old weeks are dropped.
export function migrateStateWeeks(state, owner = null) {
  if (!state || typeof state !== "object") return state;
  if (state.plans && typeof state.plans === "object") state.plans = migrateMealPlans(state.plans).plans;
  if (state.publishedWeeks && typeof state.publishedWeeks === "object" && !Array.isArray(state.publishedWeeks)) state.publishedWeeks = migratePublishedWeeks(state.publishedWeeks);
  if (state.doPlans && typeof state.doPlans === "object") state.doPlans = migrateDayPlans(state.doPlans, { tombstoned: tombstoneIdsFor(state.tombstones, "doPlanTasks", owner) }).plans;
  if (state.playPlans && typeof state.playPlans === "object") state.playPlans = migrateDayPlans(state.playPlans, { tombstoned: tombstoneIdsFor(state.tombstones, "playPlanTasks", owner) }).plans;
  for (const key of ["doBacklog", "playBacklog"]) if (Array.isArray(state[key])) state[key] = migrateTaskList(state[key]);
  for (const key of ["recurringTasks", "autoGenerateRules", "playAutoRules"]) {
    if (Array.isArray(state[key])) state[key] = state[key].map((r) => (r && Array.isArray(r.dayIds) ? { ...r, dayIds: migrateDayIdList(r.dayIds) } : r));
  }
  return state;
}

// A db whose writes move old weeks first.
function weekSafeDb(db) {
  if (!db || typeof db.update !== "function" || db.__weekSafe) return db;
  return Object.assign(Object.create(db), {
    __weekSafe: true,
    update: (id, mutate) => db.update(id, (state) => mutate(migrateStateWeeks(state, String(id).slice(0, String(id).lastIndexOf(":")) || null))),
  });
}

function viewsFor(ctx) { return availableViews({ isAdmin: ctx.role === "admin" }).filter((v) => v !== "business" || ctx.spaceId); }
function checkView(ctx, view, allowed) {
  if (!allowed.includes(view)) return `View must be one of: ${allowed.join(", ")}.`;
  if (!viewsFor(ctx).includes(view)) return `View "${view}" isn't available to this account.`;
  return null;
}
function rowRef(ctx, view, section) {
  const scope = scopeForView(view, section, { hasBusiness: Boolean(ctx.spaceId) });
  const id = rowIdForScope({ stateId: ctx.groupId, userId: ctx.userId, businessId: ctx.spaceId }, section, scope);
  const owner = !TOGGLE_SECTIONS.has(section) ? null
    : scope === "personal" ? `u-${ctx.userId}` : scope === "business" ? ctx.spaceId : "household";
  return { id, owner, scope };
}
const configRow = (ctx) => `${ctx.groupId}:config`;

async function tombstone(db, ctx, key, ids, owner) {
  if (!ids.length) return;
  await db.update(configRow(ctx), (state) => {
    if (!state.tombstones || typeof state.tombstones !== "object") state.tombstones = {};
    for (const id of ids) addTombstone(state.tombstones, key, id, owner, MAX_TOMBSTONES_PER_KEY);
    return { changed: true };
  });
}

// One match by title (case-insensitive; exact beats contains), optionally narrowed.
function findOne(list, title, extra = () => true, label = "item") {
  const q = norm(title);
  if (!q) return { error: `No ${label} title given.` };
  const pool = list.filter((x) => x && extra(x));
  const exact = pool.filter((x) => norm(x.title || x.name) === q);
  const hits = exact.length ? exact : pool.filter((x) => norm(x.title || x.name).includes(q));
  if (!hits.length) {
    // A misheard name (voice) finds what it sounds like — as a question, never acted
    // on: Liv calls again with the real name, so any Approve card shows it too.
    const near = closestByName(title, pool, (x) => x.title || x.name);
    const ask = near.length ? ` Did you mean ${near.map((x) => `"${clean(x.item.title || x.item.name, 60)}"`).join(" or ")}? (It sounds alike — call again with that name.)` : "";
    return { error: `No ${label} matching "${clean(title)}".${ask}` };
  }
  if (hits.length > 1) return { error: `${hits.length} ${label}s match "${clean(title)}": ${hits.slice(0, 6).map((x) => `"${clean(x.title || x.name, 60)}"${x.date ? ` (${x.date})` : ""}`).join(", ")}. Be more specific${label === "event" ? " or give the date" : ""}.` };
  return { item: hits[0] };
}

// ── Calendar ────────────────────────────────────────────────────────────────
function eventFields(args, base = {}) {
  const out = { ...base };
  if (args.title != null || args.new_title != null) out.title = clean(args.new_title ?? args.title, 200);
  const date = args.new_date ?? (base.id ? undefined : args.date);
  if (date != null) { if (!DATE_RE.test(date)) return { error: "Dates are YYYY-MM-DD." }; out.date = date; }
  if (args.end_date != null) { if (args.end_date && !DATE_RE.test(args.end_date)) return { error: "end_date is YYYY-MM-DD." }; out.endDate = args.end_date || null; }
  for (const [k, f] of [["start_time", "startTime"], ["end_time", "endTime"]]) {
    if (args[k] == null) continue;
    if (args[k] && !TIME_RE.test(args[k])) return { error: `${k} is HH:MM, 24-hour.` };
    out[f] = args[k] || null;
  }
  if (args.all_day === true) { out.allDay = true; out.startTime = null; out.endTime = null; }
  else if (out.startTime) out.allDay = false;
  if (args.notes != null) out.notes = clean(args.notes, 2000);
  if (args.location != null) out.location = clean(args.location) ? { name: clean(args.location) } : null;
  return { event: out };
}

async function addEvent(db, ctx, args, { newId, now }) {
  const view = args.view || "personal";
  const bad = checkView(ctx, view, ["personal", "household", "business"]); if (bad) return { text: bad };
  if (!clean(args.title)) return { text: "An event needs a title." };
  if (!DATE_RE.test(args.date || "")) return { text: "An event needs a date (YYYY-MM-DD)." };
  const f = eventFields(args); if (f.error) return { text: f.error };
  const [event] = normalizePlanEvents([{ ...f.event, id: newId("plan-evt"), allDay: !f.event.startTime, createdAt: now.toISOString() }]);
  const ref = rowRef(ctx, view, "plan");
  await db.update(ref.id, (state) => { state.planEvents = [...(Array.isArray(state.planEvents) ? state.planEvents : []), event]; return { changed: true }; });
  return {
    text: `Added to the ${VIEW_LABELS[view]} calendar: "${event.title}" on ${weekdayLabel(event.date)}${event.startTime ? ` at ${event.startTime}` : ""}.`,
    undo: { kind: "remove", row: ref.id, key: "planEvents", id: event.id, owner: ref.owner },
  };
}

async function updateEvent(db, ctx, args) {
  const view = args.view || "personal";
  const bad = checkView(ctx, view, ["personal", "household", "business"]); if (bad) return { text: bad };
  const ref = rowRef(ctx, view, "plan");
  let text = ""; let undo = null;
  await db.update(ref.id, (state) => {
    const list = Array.isArray(state.planEvents) ? state.planEvents : [];
    const m = findOne(list, args.title, (e) => !args.date || e.date === args.date || (e.endDate && e.date <= args.date && args.date <= e.endDate), "event");
    if (m.error) { text = m.error; return { changed: false }; }
    const f = eventFields({ ...args, title: undefined }, m.item);
    if (f.error) { text = f.error; return { changed: false }; }
    const [next] = normalizePlanEvents([f.event]);
    state.planEvents = list.map((e) => (e === m.item ? next : e));
    undo = { kind: "replace", row: ref.id, key: "planEvents", id: m.item.id, before: m.item };
    text = `Updated "${next.title}" (${weekdayLabel(next.date)}${next.startTime ? ` ${next.startTime}` : ""})${m.item.recurrence ? " — it repeats, so the whole series changed" : ""}.`;
    return { changed: true };
  });
  return { text, undo };
}

async function deleteFrom(db, ctx, { view, section, key, title, extra, label, describe }) {
  const ref = rowRef(ctx, view, section);
  let text = ""; let removed = null;
  await db.update(ref.id, (state) => {
    const list = Array.isArray(state[key]) ? state[key] : [];
    const m = findOne(list, title, extra, label);
    if (m.error) { text = m.error; return { changed: false }; }
    removed = m.item;
    state[key] = list.filter((x) => x !== m.item);
    text = describe(m.item);
    return { changed: true };
  });
  if (!removed) return { text };
  await tombstone(db, ctx, key, [removed.id], ref.owner);
  return { text, undo: { kind: "restore", row: ref.id, key, item: removed } };
}

// ── Tasks ───────────────────────────────────────────────────────────────────
// Liv's mark on a task she added or changed (app.js livTaskMark): when, what, and — on
// the household's shared list — who asked for it. The Tasks page shows it with Undo.
export const TASK_MARK_MAX = 80;
async function askedBy(db, ctx, view) {
  if (view !== "household") return "";
  const me = ((await db.householdMembers?.(ctx.groupId).catch(() => null)) || []).find((m) => m.user_id === ctx.userId);
  return clean(String(me?.display_name || "").split(/\s+/)[0], 40);
}
const markTask = (task, did, by, at) => { task.liv = { at, did: clean(did, TASK_MARK_MAX), ...(by ? { by } : {}) }; };

async function addTask(db, ctx, args, { newId, now, today }) {
  const view = args.view || (viewsFor(ctx).includes("personal") ? "personal" : "household");
  const bad = checkView(ctx, view, ["personal", "household"]); if (bad) return { text: bad };
  const title = clean(args.title, 200); if (!title) return { text: "A task needs a title." };
  const ref = rowRef(ctx, view, "do");
  const task = { id: newId("task"), title, done: false, createdAt: now.toISOString() };
  markTask(task, "added", await askedBy(db, ctx, view), now.toISOString());
  if (args.date && args.date !== "backlog") {
    if (!DATE_RE.test(args.date)) return { text: "date is YYYY-MM-DD, or \"backlog\"." };
    const { week: wk, dayId: day } = dayIdFor(args.date);
    await db.update(ref.id, (state) => {
      if (!state.doPlans || typeof state.doPlans !== "object") state.doPlans = {};
      const w = state.doPlans[wk] && typeof state.doPlans[wk] === "object" ? state.doPlans[wk] : (state.doPlans[wk] = {});
      w[day] = [...(Array.isArray(w[day]) ? w[day] : []), task];
      return { changed: true };
    });
    return { text: `Task added for ${weekdayLabel(args.date)} (${VIEW_LABELS[view]}): "${title}".`, undo: { kind: "removeTask", row: ref.id, id: task.id, owner: ref.owner } };
  }
  task.weekKey = prepWeekKey(today);
  await db.update(ref.id, (state) => { state.doBacklog = [...(Array.isArray(state.doBacklog) ? state.doBacklog : []), task]; return { changed: true }; });
  return { text: `Task added to the ${VIEW_LABELS[view]} backlog: "${title}".`, undo: { kind: "remove", row: ref.id, key: "doBacklog", id: task.id, owner: ref.owner } };
}

// Every task in a do row with where it lives: { task, where: "backlog" | [week, day] }.
function allTasks(state) {
  const out = (Array.isArray(state.doBacklog) ? state.doBacklog : []).map((task) => ({ task, where: "backlog" }));
  for (const [wk, days] of Object.entries(state.doPlans || {})) {
    for (const [day, list] of Object.entries(days || {})) for (const task of Array.isArray(list) ? list : []) out.push({ task, where: [wk, day] });
  }
  return out;
}

async function setTaskDone(db, ctx, args, { now = new Date() } = {}) {
  const view = args.view || (viewsFor(ctx).includes("personal") ? "personal" : "household");
  const bad = checkView(ctx, view, ["personal", "household"]); if (bad) return { text: bad };
  const ref = rowRef(ctx, view, "do");
  const done = args.done !== false;
  const by = await askedBy(db, ctx, view);
  let text = ""; let undo = null;
  await db.update(ref.id, (state) => {
    const entries = allTasks(state).filter((e) => Boolean(e.task?.done) !== done);
    const m = findOne(entries.map((e) => e.task), args.title, () => true, "task");
    if (m.error) { text = m.error; return { changed: false }; }
    m.item.done = done;
    if (done) m.item.completedAt = new Date().toISOString(); else delete m.item.completedAt;
    markTask(m.item, done ? "ticked off" : "marked not done", by, now.toISOString());
    undo = { kind: "taskDone", row: ref.id, id: m.item.id, done: !done };
    text = `${done ? "Marked done" : "Marked not done"}: "${m.item.title}".`;
    return { changed: true };
  });
  return { text, undo };
}

async function deleteTask(db, ctx, args) {
  const view = args.view || (viewsFor(ctx).includes("personal") ? "personal" : "household");
  const bad = checkView(ctx, view, ["personal", "household"]); if (bad) return { text: bad };
  const ref = rowRef(ctx, view, "do");
  let text = ""; let removed = null;
  await db.update(ref.id, (state) => {
    const entries = allTasks(state);
    const m = findOne(entries.map((e) => e.task), args.title, () => true, "task");
    if (m.error) { text = m.error; return { changed: false }; }
    const entry = entries.find((e) => e.task === m.item);
    if (entry.where === "backlog") state.doBacklog = state.doBacklog.filter((t) => t !== m.item);
    else {
      const [wk, day] = entry.where;
      state.doPlans[wk][day] = state.doPlans[wk][day].filter((t) => t !== m.item);
      // One week's copy of a repeating task: skip it that day, as the app does, or the
      // app would put it straight back.
      if (m.item.recurringTaskId) {
        const w = state.doPlans[wk];
        if (!w.__skippedRecurring || typeof w.__skippedRecurring !== "object") w.__skippedRecurring = {};
        w.__skippedRecurring[day] = [...new Set([...(Array.isArray(w.__skippedRecurring[day]) ? w.__skippedRecurring[day] : []), m.item.recurringTaskId])];
      }
    }
    removed = entry;
    text = `Deleted task "${m.item.title}"${m.item.recurringTaskId ? " for this week — it still repeats (delete_recurring_task stops it)" : ""}.`;
    return { changed: true };
  });
  if (!removed) return { text };
  await tombstone(db, ctx, removed.where === "backlog" ? "doBacklog" : "doPlanTasks", [removed.task.id], ref.owner);
  return { text, undo: { kind: "restoreTask", row: ref.id, task: removed.task, where: removed.where } };
}

// ── Shopping list (the household's hand-added list) ─────────────────────────
async function shopping(db, ctx, args, { now }, add) {
  if (!viewsFor(ctx).includes("household")) return { text: "Shop is a Household page, and Household isn't available." };
  const items = (Array.isArray(args.items) ? args.items : [args.items]).map((i) => clean(i, 120)).filter(Boolean).slice(0, 50);
  if (!items.length) return { text: "No items given." };
  const ref = rowRef(ctx, "household", "grocery");
  const iso = now.toISOString();
  let changedItems = [];
  await db.update(ref.id, (state) => {
    const list = Array.isArray(state.persistentManualGroceries) ? [...state.persistentManualGroceries] : [];
    const stamps = state.persistentManualGroceryStamps && typeof state.persistentManualGroceryStamps === "object" ? state.persistentManualGroceryStamps : {};
    changedItems = [];
    for (const item of items) {
      const has = list.some((e) => groceryKey(e) === groceryKey(item));
      if (add) {
        stampGroceryAdd(stamps, item, iso);
        if (!has) { list.push(item); changedItems.push(item); }
        // Needed now, even if it was ticked off before: drop its bought marks. The
        // app keys rows by the catalog's canonical name; the plain lower-case name
        // matches it for ordinary items (best effort — no catalog on the server).
        if (state.checkedGroceries && state.groceryCleared) resetBoughtMarks(state.checkedGroceries, state.groceryCleared, groceryKey(item));
      } else if (has) {
        stampGroceryRemove(stamps, item, iso);
        const keyOf = groceryKey(item);
        for (let i = list.length - 1; i >= 0; i--) if (groceryKey(list[i]) === keyOf) list.splice(i, 1);
        changedItems.push(item);
      }
    }
    if (!changedItems.length && !add) return { changed: false };
    list.sort((a, b) => groceryKey(a).localeCompare(groceryKey(b)));
    state.persistentManualGroceries = list;
    state.persistentManualGroceryStamps = stamps;
    return { changed: true };
  });
  if (add) {
    const already = items.filter((i) => !changedItems.includes(i));
    return {
      text: `Added to the shopping list: ${changedItems.join(", ") || "nothing new"}${already.length ? ` (already there: ${already.join(", ")})` : ""}.`,
      undo: changedItems.length ? { kind: "shopping", add: false, items: changedItems } : null,
    };
  }
  const missing = items.filter((i) => !changedItems.includes(i));
  return {
    text: changedItems.length ? `Removed from the shopping list: ${changedItems.join(", ")}${missing.length ? ` (not on it: ${missing.join(", ")})` : ""}.` : `None of those were on the shopping list.`,
    undo: changedItems.length ? { kind: "shopping", add: true, items: changedItems } : null,
  };
}

// ── Meal plan ───────────────────────────────────────────────────────────────
// The planner's people for a week: read from the slot keys (assistant-meals.js),
// never a fixed list; the household's own members when the week is still empty.
function weekPeople(week, config) {
  const seen = [];
  for (const day of Object.values(week?.slots || {})) for (const p of mealPeople(day)) if (!seen.includes(p)) seen.push(p);
  return seen.length ? seen : (config?.members || []).map((m) => clean(m?.label, 80)).filter(Boolean);
}
function pickPerson(people, who) {
  const w = norm(who);
  if (!w) return null;
  const exact = people.find((p) => norm(p) === w) || people.find((p) => norm(p).startsWith(w) || w.startsWith(norm(p)));
  if (exact) return exact;
  // Initials ("mk" for Mary Kate or Marykate): same first letter, letters in order,
  // and only when exactly one person fits.
  if (w.length > 3) return null;
  const fits = people.filter((p) => { let i = 0; for (const ch of norm(p)) if (ch === w[i]) i += 1; return norm(p)[0] === w[0] && i === w.length; });
  return fits.length === 1 ? fits[0] : null;
}
// A meal several people share is one "Combined <Meal>" slot plus the week's
// combinedMealSections[day]["Combined <Meal>"] list of whose it is (the planner's
// setCombinedMealSection: two or more, else false). "who: all" sets the shared
// meal for everyone; one person gets their own slot and leaves the shared one.
async function setMeal(db, ctx, args, _env, clear = false) {
  if (!viewsFor(ctx).includes("household")) return { text: "The meal plan is a Household page, and Household isn't available." };
  if (!DATE_RE.test(args.date || "")) return { text: "date is YYYY-MM-DD." };
  const meal = MEAL_MEMBERS[norm(args.meal)];
  if (!meal) return { text: "meal is breakfast, lunch or dinner." };
  const everyone = ["all", "everyone", ""].includes(norm(args.who || "all"));
  let value = "";
  let label = "";
  if (!clear) {
    const special = norm(args.special);
    if (special === "out" || special === "leftovers") {
      value = `special-meal::${encodeURIComponent(special)}::${encodeURIComponent(clean(args.note, 200))}`;
      label = special === "out" ? "Out" : "Leftovers";
    } else if (clean(args.recipe)) {
      const recipes = await db.recipes(null);
      const m = findOne((recipes || []).map((r) => ({ ...r, title: r.name })), args.recipe, () => true, "recipe");
      if (m.error) return { text: `${m.error} (Use "text" for something that isn't in the recipe box.)` };
      value = String(m.item.id); label = m.item.name;
    } else if (clean(args.text)) {
      value = `grocery-item::${encodeURIComponent(clean(args.text, 120))}::1`; label = clean(args.text, 120);
    } else return { text: "Give a recipe (name from the recipe box), text, or special: out / leftovers." };
  }
  const { week, dayId } = mealDayFor(args.date);
  const ref = { id: `${ctx.groupId}:eat` };
  const ckey = `Combined ${meal}`;
  let before = {}; let beforeCombined; let whoText = ""; let err = "";
  await db.update(ref.id, (state) => {
    if (!state.plans || typeof state.plans !== "object") state.plans = {};
    const w = state.plans[week] && typeof state.plans[week] === "object"
      ? state.plans[week]
      : (state.plans[week] = { notes: "", manualGroceries: [], mealPlanView: "edit", publishedSlots: null, combinedMealSections: {}, publishedCombinedMealSections: {}, mealNotes: {}, slots: {} });
    if (!w.slots || typeof w.slots !== "object") w.slots = {};
    if (!w.combinedMealSections || typeof w.combinedMealSections !== "object") w.combinedMealSections = {};
    const day = w.slots[dayId] && typeof w.slots[dayId] === "object" ? w.slots[dayId] : (w.slots[dayId] = {});
    const combined = w.combinedMealSections[dayId] && typeof w.combinedMealSections[dayId] === "object" ? w.combinedMealSections[dayId] : (w.combinedMealSections[dayId] = {});
    const people = weekPeople(w, state.mealPlanConfig);
    const keys = [ckey, ...people.map((p) => `${p} ${meal}`)];
    before = Object.fromEntries(keys.map((k) => [k, day[k] ?? ""]));
    beforeCombined = combined[ckey] ?? false;
    if (everyone) {
      // Everyone shares it: one combined slot, everyone listed; their own slots cleared
      // so nothing stale shows if the meal is split up later.
      day[ckey] = value;
      for (const p of people) day[`${p} ${meal}`] = "";
      combined[ckey] = clear ? false : people.map((p) => `${p} ${meal}`);
      whoText = "everyone";
      return { changed: true };
    }
    const person = pickPerson(people, args.who);
    if (!person) { err = `who is all or one of ${people.join(", ")}.`; return { changed: false }; }
    const mine = `${person} ${meal}`;
    const shared = Array.isArray(combined[ckey]) ? combined[ckey] : [];
    if (shared.includes(mine)) {
      // Leaving a shared meal: whoever's left keeps it; one left gets it as their own.
      const rest = shared.filter((k) => k !== mine);
      if (rest.length >= 2) combined[ckey] = rest;
      else { for (const k of rest) day[k] = day[ckey]; combined[ckey] = false; }
    }
    day[mine] = value;
    whoText = person;
    return { changed: true };
  });
  if (err) return { text: err };
  const text = clear
    ? `Cleared ${norm(args.meal)} on ${weekdayLabel(args.date)} for ${whoText}. (A phone that still shows the old meal can put it back; clearing is safest in the app.)`
    : `${meal} on ${weekdayLabel(args.date)} for ${whoText}: ${label}.`;
  return { text, undo: { kind: "slots", row: ref.id, week, dayId, before, combinedKey: ckey, beforeCombined } };
}

// ── Watch ───────────────────────────────────────────────────────────────────
async function addWatch(db, ctx, args, { newId, now }) {
  const view = args.view || "household";
  const bad = checkView(ctx, view, ["personal", "household"]); if (bad) return { text: bad };
  const title = clean(args.title, 200); if (!title) return { text: "A title is needed." };
  const type = args.type === "tv" ? "tv" : "movie";
  const year = Number.isInteger(args.year) ? args.year : null;
  const ref = rowRef(ctx, view, "watch");
  const item = {
    id: newId("watch"), type, title, status: "want",
    tmdbId: null, posterPath: null, year, overview: null,
    streamingProviders: null, providersUpdatedAt: null,
    totalSeasons: null, totalEpisodes: null, runtime: null, avgEpisodeRuntime: null,
    watchedDate: null, rating: null, watchNotes: null, seasonProgress: {}, categories: [],
    createdAt: now.toISOString(),
  };
  let dup = null;
  await db.update(ref.id, (state) => {
    const list = Array.isArray(state.watchItems) ? state.watchItems : [];
    dup = list.find((w) => norm(w.title) === norm(title) && (!year || !w.year || w.year === year)) || null;
    if (dup) return { changed: false };
    state.watchItems = [...list, item];
    return { changed: true };
  });
  if (dup) return { text: `"${dup.title}" is already on the ${VIEW_LABELS[view]} list.` };
  return { text: `Added to the ${VIEW_LABELS[view]} Watch list: "${title}" (${type === "tv" ? "show" : "movie"}). Poster and where-to-watch fill in when the app next opens it.`, undo: { kind: "remove", row: ref.id, key: "watchItems", id: item.id, owner: ref.owner } };
}

async function setWatchStatus(db, ctx, args, { today }) {
  const view = args.view || "household";
  const bad = checkView(ctx, view, ["personal", "household"]); if (bad) return { text: bad };
  const status = args.status === "want" ? "want" : "watched";
  const ref = rowRef(ctx, view, "watch");
  let text = ""; let undo = null;
  await db.update(ref.id, (state) => {
    const list = Array.isArray(state.watchItems) ? state.watchItems : [];
    const m = findOne(list, args.title, () => true, "title");
    if (m.error) { text = m.error; return { changed: false }; }
    undo = { kind: "replace", row: ref.id, key: "watchItems", id: m.item.id, before: { ...m.item } };
    m.item.status = status;
    m.item.watchedDate = status === "watched" ? (m.item.watchedDate || today) : null;
    text = `"${m.item.title}" marked ${status === "watched" ? "watched" : "want to watch"} (${VIEW_LABELS[view]}).`;
    return { changed: true };
  });
  return { text, undo };
}

// ── Trips ───────────────────────────────────────────────────────────────────
async function addTrip(db, ctx, args, { newId, now }) {
  if (!viewsFor(ctx).includes("household")) return { text: "Explore is a Household page, and Household isn't available." };
  const name = clean(args.name, 120); if (!name) return { text: "A trip needs a name." };
  for (const k of ["start_date", "end_date"]) if (args[k] && !DATE_RE.test(args[k])) return { text: `${k} is YYYY-MM-DD.` };
  const status = ["idea", "planning", "booked"].includes(args.status) ? args.status : "planning";
  const ref = rowRef(ctx, "household", "travel");
  const iso = now.toISOString();
  const trip = {
    id: newId("trip"), name, destination: clean(args.destination, 160), status,
    startDate: args.start_date || "", endDate: args.end_date || "", party: await tripParty(db, ctx), currency: "USD",
    itinerary: [], logistics: [], expenses: [], packingList: [], notes: clean(args.notes, 2000), saved: [], refs: [],
    createdAt: iso, updatedAt: iso,
  };
  await db.update(ref.id, (state) => { state.trips = [...(Array.isArray(state.trips) ? state.trips : []), trip]; return { changed: true }; });
  return { text: `Trip added to Explore: "${name}"${trip.destination ? ` — ${trip.destination}` : ""}${trip.startDate ? `, ${trip.startDate}${trip.endDate ? ` to ${trip.endDate}` : ""}` : ""} (${status}).`, undo: { kind: "remove", row: ref.id, key: "trips", id: trip.id, owner: ref.owner } };
}


// ── Moved from the app (AI_ASSISTANT_DESIGN.md step 3) ─────────────────────
// The app's own versions of these ran only while the app was open; here they run
// for standing jobs, the share sheet's server tools and away replies too. Same
// data, same shapes as the app writes (app.js runAssistantTool), so the app's
// normalizers read them as their own. Nested edits (a trip's days, a workout's
// logs) undo by putting the whole item back (undo kind "replace").

const PREP_DAY_IDS = PREP_DAYS.map(([id]) => id);

// Reading list (media section; Personal by default, like the Watch list's view).
async function addBook(db, ctx, args, { newId, now }) {
  const view = args.view || (viewsFor(ctx).includes("personal") ? "personal" : "household");
  const bad = checkView(ctx, view, ["personal", "household"]); if (bad) return { text: bad };
  const title = clean(args.title, 200); if (!title) return { text: "A book needs a title." };
  const authors = (Array.isArray(args.authors) ? args.authors : []).map((a) => clean(a, 120)).filter(Boolean).slice(0, 6);
  const ref = rowRef(ctx, view, "media");
  const book = {
    id: newId("book"), title, authors, status: "want", googleBooksId: null, coverUrl: null, year: null, pageCount: null,
    overview: null, format: null, readDate: null, rating: null, readNotes: null, categories: [], createdAt: now.toISOString(),
  };
  let dup = false;
  await db.update(ref.id, (state) => {
    const list = Array.isArray(state.readingItems) ? state.readingItems : [];
    if (list.some((b) => norm(b?.title) === norm(title))) { dup = true; return { changed: false }; }
    state.readingItems = [...list, book];
    return { changed: true };
  });
  if (dup) return { text: `"${title}" is already on the ${VIEW_LABELS[view]} reading list.` };
  return { text: `Added "${title}" to the ${VIEW_LABELS[view]} reading list.`, undo: { kind: "remove", row: ref.id, key: "readingItems", id: book.id, owner: ref.owner } };
}

async function setBookStatus(db, ctx, args, { today }) {
  const view = args.view || (viewsFor(ctx).includes("personal") ? "personal" : "household");
  const bad = checkView(ctx, view, ["personal", "household"]); if (bad) return { text: bad };
  const status = ["want", "reading", "read"].includes(args.status) ? args.status : null;
  if (!status) return { text: "status is want, reading or read." };
  const ref = rowRef(ctx, view, "media");
  let text = ""; let undo = null;
  await db.update(ref.id, (state) => {
    const list = Array.isArray(state.readingItems) ? state.readingItems : [];
    const m = findOne(list, args.title, () => true, "book");
    if (m.error) { text = m.error; return { changed: false }; }
    undo = { kind: "replace", row: ref.id, key: "readingItems", id: m.item.id, before: structuredClone(m.item) };
    m.item.status = status;
    if (status === "read" && !m.item.readDate) m.item.readDate = today;
    text = `Marked "${m.item.title}" as ${status === "read" ? "finished" : status === "reading" ? "reading now" : "want to read"}.`;
    return { changed: true };
  });
  return { text, undo };
}

// Food log and daily-dozen servings (health section: the household's row, one
// entry per person). `person` is a family member's name; default the person asking.
// A new trip starts with the person who asked for it.
async function tripParty(db, ctx) {
  const me = ((await db.householdMembers(ctx.groupId).catch(() => null)) || []).find((r) => r.user_id === ctx.userId);
  const first = String(me?.display_name || "").trim().split(/\s+/)[0];
  return first ? [first] : [];
}

async function memberFor(db, ctx, state, person) {
  const members = normalizeFamilyMembers(state.familyMembers);
  const want = norm(person);
  if (want) return members.find((m) => norm(m.name) === want) || members.find((m) => norm(m.name).includes(want) || want.includes(norm(m.name))) || null;
  const me = ((await db.householdMembers(ctx.groupId)) || []).find((r) => r.user_id === ctx.userId);
  const first = norm(String(me?.display_name || "").split(" ")[0]);
  return (first && members.find((m) => norm(m.name).startsWith(first) || first.startsWith(norm(m.name)))) || members[0] || { id: ctx.userId, name: String(me?.display_name || "").trim().split(/\s+/)[0] || "Me" };
}

// The nightly check-in's dinner answer (recipe-cook-feedback.js), per person on the
// recipe's cook log (eat_recipes.cook_log). Undo puts the old log back.
async function logCookFeedback(db, ctx, args, { newId, today, now }) {
  const id = clean(args.recipe_id, 80);
  if (!id) return { text: "Say which recipe (recipe_id)." };
  const verdict = args.verdict in VERDICTS ? args.verdict : "";
  const note = clean(args.note, 600);
  if (!verdict && !note) return { text: "Give a verdict (make_again, fine, not_again) or a note." };
  const date = args.date || today;
  if (!DATE_RE.test(date)) return { text: "date is YYYY-MM-DD." };
  const row = ((await db.recipeCookLogs([id])) || [])[0];
  if (!row) return { text: "No recipe with that id." };
  const me = ((await db.householdMembers(ctx.groupId)) || []).find((r) => r.user_id === ctx.userId);
  const person = String(me?.display_name || "").trim().split(/\s+/)[0] || "Someone";
  const before = Array.isArray(row.cook_log) ? row.cook_log : [];
  const { log } = addCookFeedback(before, { date, person, verdict, note, at: (now || new Date()).toISOString(), newId });
  if (!(await db.setRecipeCookLog(id, log))) return { text: "Couldn't save it — the recipe may be gone." };
  const said = [VERDICTS[verdict], note && `"${note}"`].filter(Boolean).join(", ");
  return { text: `Saved on ${row.name}: ${person} — ${said}.`, undo: { kind: "cookLog", recipeId: id, name: row.name, before } };
}

async function logMeal(db, ctx, args, { newId, today }) {
  const name = clean(args.name, 200); if (!name) return { text: "Say what was eaten." };
  const mealType = ["breakfast", "lunch", "dinner", "snack"].includes(args.meal_type) ? args.meal_type : "snack";
  const date = args.date ? args.date : today;
  if (!DATE_RE.test(date)) return { text: "date is YYYY-MM-DD." };
  const ref = rowRef(ctx, "household", "health");
  let text = ""; let undo = null;
  const rows = await db.row(ref.id, ["familyMembers"]).catch(() => null);
  const member = await memberFor(db, ctx, rows || {}, args.person);
  if (!member) return { text: `No family member called "${clean(args.person, 40)}".` };
  const entry = { id: newId("food-log"), familyMemberId: member.id, date, sourceType: "manual", sourceId: "", displayName: name,
    servingMultiplier: 1, mealType, notes: "", leftovers: false, nutritionSnapshot: {}, checklistContributions: [] };
  await db.update(ref.id, (state) => {
    state.foodLogEntries = [...(Array.isArray(state.foodLogEntries) ? state.foodLogEntries : []), entry];
    return { changed: true };
  });
  text = `Logged "${name}" as ${mealType} for ${member.name} on ${weekdayLabel(date)}.`;
  undo = { kind: "remove", row: ref.id, key: "foodLogEntries", id: entry.id, owner: null };
  return { text, undo };
}

async function logChecklistEntry(db, ctx, args, { newId, today }) {
  const date = args.date ? args.date : today;
  if (!DATE_RE.test(date)) return { text: "date is YYYY-MM-DD." };
  const servings = Math.min(20, Math.max(0.5, Number(args.servings) || 1));
  const ref = rowRef(ctx, "household", "health");
  const read = (await db.row(ref.id, ["familyMembers", "dailyDozenCategories"]).catch(() => null)) || {};
  const member = await memberFor(db, ctx, read, args.person);
  if (!member) return { text: `No family member called "${clean(args.person, 40)}".` };
  const cats = normalizeCategories(read.dailyDozenCategories);
  const want = norm(args.category);
  const cat = want && (cats.find((c) => norm(c.name) === want) || cats.find((c) => norm(c.name).includes(want) || want.includes(norm(c.name))));
  if (!cat) return { text: `No daily dozen category matching "${clean(args.category, 40)}". Categories: ${cats.map((c) => c.name).join(", ")}.` };
  const entry = { id: newId("dd-entry"), personId: member.id, checklistItemId: `daily-dozen:${cat.id}`, date, completedAmount: servings, notes: "", sourceType: "manual", sourceId: "" };
  await db.update(ref.id, (state) => {
    state.dailyChecklistEntries = [...(Array.isArray(state.dailyChecklistEntries) ? state.dailyChecklistEntries : []), entry];
    return { changed: true };
  });
  return { text: `Logged ${servings} serving${servings === 1 ? "" : "s"} of ${cat.name} for ${member.name} on ${weekdayLabel(date)}.`, undo: { kind: "remove", row: ref.id, key: "dailyChecklistEntries", id: entry.id, owner: null } };
}

// Exercise (play section: always the person's own row).
async function logWorkout(db, ctx, args, { newId, now, today }) {
  const q = norm(args.workout_name); if (!q) return { text: "Say which workout." };
  const date = args.date ? args.date : today;
  if (!DATE_RE.test(date)) return { text: "date is YYYY-MM-DD." };
  const ref = rowRef(ctx, "personal", "play");
  let text = ""; let undo = null;
  await db.update(ref.id, (state) => {
    const list = Array.isArray(state.workouts) ? state.workouts : [];
    const w = list.find((x) => norm(x?.title || x?.name) === q) || list.find((x) => norm(x?.title || x?.name).includes(q));
    if (!w) { text = `No workout matching "${clean(args.workout_name, 60)}". The library: ${list.slice(0, 10).map((x) => x?.title || x?.name).filter(Boolean).join(", ") || "empty"}.`; return { changed: false }; }
    undo = { kind: "replace", row: ref.id, key: "workouts", id: w.id, before: structuredClone(w) };
    const log = { id: newId("workout-log"), date, createdAt: now.toISOString(), gameNotes: clean(args.notes, 1000), distanceUnit: args.distance_unit === "mi" ? "mi" : "km" };
    const mins = Math.round(Number(args.duration_minutes) || 0);
    if (mins > 0) { log.timedHours = String(Math.floor(mins / 60) || ""); log.timedMinutes = String(mins % 60 || ""); log.timedSeconds = ""; }
    const dist = Number(args.distance) || 0;
    if (dist > 0) { const [whole, dec] = dist.toFixed(2).split("."); log.distanceWhole = whole; log.distanceDecimal = dec || ""; }
    w.logs = [...(Array.isArray(w.logs) ? w.logs : []), log];
    text = [`Logged "${w.title || w.name}" on ${weekdayLabel(date)}`, mins > 0 ? `${mins} min` : "", dist > 0 ? `${dist} ${log.distanceUnit}` : ""].filter(Boolean).join(" · ") + ".";
    return { changed: true };
  });
  return { text, undo };
}

async function addWorkout(db, ctx, args, { newId, now }) {
  const title = clean(args.title, 120); if (!title) return { text: "A workout needs a name." };
  const ref = rowRef(ctx, "personal", "play");
  const w = { id: newId("workout"), title, type: "timed",
    exerciseDetails: { type: "timed", timed: { hours: "0", minutes: "30", seconds: "00", distanceWhole: "16", distanceDecimal: "00", distanceUnit: "km" }, reps: [], gameNotes: "" },
    notes: "", logs: [], createdAt: now.toISOString() };
  let dup = false;
  await db.update(ref.id, (state) => {
    const list = Array.isArray(state.workouts) ? state.workouts : [];
    if (list.some((x) => norm(x?.title || x?.name) === norm(title))) { dup = true; return { changed: false }; }
    state.workouts = [...list, w];
    return { changed: true };
  });
  if (dup) return { text: `"${title}" is already in the exercise library.` };
  return { text: `Added "${title}" to the exercise library.`, undo: { kind: "remove", row: ref.id, key: "workouts", id: w.id, owner: null } };
}

async function addPianoSong(db, ctx, args, { newId }) {
  const title = clean(args.title, 160); if (!title) return { text: "A song needs a title." };
  const ref = rowRef(ctx, "personal", "recreate");
  const song = { id: newId("piano"), title, learned: false, sheetMusicUrl: "" };
  await db.update(ref.id, (state) => { state.pianoSongs = [...(Array.isArray(state.pianoSongs) ? state.pianoSongs : []), song]; return { changed: true }; });
  return { text: `Added "${title}" to the piano practice list.`, undo: { kind: "remove", row: ref.id, key: "pianoSongs", id: song.id, owner: null } };
}

// Rename a task, move it to another day or the backlog, or mark it not done.
// A move re-ids the task and tombstones the old id (app.js update_task), or a
// device's sync would bring it back where it was.
async function updateTask(db, ctx, args, { newId, today, now = new Date() }) {
  const view = args.view || (viewsFor(ctx).includes("personal") ? "personal" : "household");
  const bad = checkView(ctx, view, ["personal", "household"]); if (bad) return { text: bad };
  let target = null;
  if (args.date) {
    if (!DATE_RE.test(args.date)) return { text: "date is YYYY-MM-DD." };
    const { week, dayId } = dayIdFor(args.date);
    target = [week, dayId];
  } else if (args.day_id) {
    if (args.day_id === "backlog") target = "backlog";
    else if (PREP_DAY_IDS.includes(migrateDayIdList([args.day_id])[0])) target = [prepWeekKey(today), migrateDayIdList([args.day_id])[0]];
    else return { text: `day_id is one of ${PREP_DAY_IDS.join(", ")} or backlog.` };
  }
  const ref = rowRef(ctx, view, "do");
  const by = await askedBy(db, ctx, view);
  let text = ""; let undo = null; let movedFrom = null;
  await db.update(ref.id, (state) => {
    const entries = allTasks(state);
    const m = findOne(entries.map((e) => e.task), args.title, () => true, "task");
    if (m.error) { text = m.error; return { changed: false }; }
    const entry = entries.find((e) => e.task === m.item);
    const before = structuredClone(m.item);
    const changes = [];
    if (args.new_title != null && !clean(args.new_title, 200)) { text = "A task needs a title — to remove it, use delete_task."; return { changed: false }; }
    if (args.new_title != null && m.item.recurringTaskId) { text = `"${m.item.title}" repeats, so its name comes from the repeating task — use update_recurring_task.`; return { changed: false }; }
    if (args.new_title != null) { m.item.title = clean(args.new_title, 200); changes.push("renamed"); }
    if (typeof args.done === "boolean" && Boolean(m.item.done) !== args.done) {
      m.item.done = args.done; if (args.done) m.item.completedAt = new Date().toISOString(); else delete m.item.completedAt;
      changes.push(args.done ? "marked done" : "marked not done");
    }
    const same = target === "backlog" ? entry.where === "backlog" : (target && entry.where !== "backlog" && entry.where[0] === target[0] && entry.where[1] === target[1]);
    if (target && !same) {
      if (entry.where === "backlog") state.doBacklog = state.doBacklog.filter((t) => t !== m.item);
      else { const [wk, day] = entry.where; state.doPlans[wk][day] = state.doPlans[wk][day].filter((t) => t !== m.item); }
      const moved = { ...m.item, id: newId("task") };
      if (target === "backlog") { moved.weekKey = prepWeekKey(today); state.doBacklog = [...(Array.isArray(state.doBacklog) ? state.doBacklog : []), moved]; }
      else {
        if (!state.doPlans || typeof state.doPlans !== "object") state.doPlans = {};
        const w = state.doPlans[target[0]] && typeof state.doPlans[target[0]] === "object" ? state.doPlans[target[0]] : (state.doPlans[target[0]] = {});
        w[target[1]] = [...(Array.isArray(w[target[1]]) ? w[target[1]] : []), moved];
      }
      movedFrom = entry;
      changes.push(target === "backlog" ? "moved to the backlog" : `moved to ${weekdayLabel(addDaysKey(target[0], PREP_DAYS.find(([id]) => id === target[1])[1]))}`);
      markTask(moved, changes.join(", "), by, now.toISOString());
      undo = { kind: "multi", steps: [
        target === "backlog" ? { kind: "remove", row: ref.id, key: "doBacklog", id: moved.id, owner: ref.owner } : { kind: "removeTask", row: ref.id, id: moved.id, owner: ref.owner },
        { kind: "restoreTask", row: ref.id, task: before, where: entry.where },
      ] };
    } else if (changes.length) {
      markTask(m.item, changes.join(", "), by, now.toISOString());
      undo = { kind: "taskReplace", row: ref.id, id: m.item.id, before };
    }
    if (!changes.length) { text = `Nothing to change on "${m.item.title}".`; return { changed: false }; }
    text = `Task "${m.item.title}": ${changes.join(", ")}.`;
    return { changed: true };
  });
  if (movedFrom) await tombstone(db, ctx, movedFrom.where === "backlog" ? "doBacklog" : "doPlanTasks", [movedFrom.task.id], ref.owner);
  return { text, undo };
}

// ── Repeating tasks (state.recurringTasks: { id, title, notes, time, dayIds }) ──
const DAYS_P = { type: "array", minItems: 1, maxItems: 7, items: { type: "string", enum: PREP_DAYS.map(([id]) => id) } };
function cleanDays(days) {
  const ids = [...new Set((Array.isArray(days) ? days : []).map((d) => norm(d)))].filter((d) => PREP_DAY_IDS.includes(d));
  return PREP_DAY_IDS.filter((d) => ids.includes(d));
}
const daysText = (ids) => ids.map((d) => d[0].toUpperCase() + d.slice(1)).join(", ");

async function addRecurringTask(db, ctx, args, { newId, now }) {
  const view = args.view || (viewsFor(ctx).includes("personal") ? "personal" : "household");
  const bad = checkView(ctx, view, ["personal", "household"]); if (bad) return { text: bad };
  const title = clean(args.title, 200); if (!title) return { text: "A task needs a title." };
  const dayIds = cleanDays(args.days); if (!dayIds.length) return { text: `Give the days it repeats on (${PREP_DAY_IDS.join(", ")}).` };
  if (args.time && !TIME_RE.test(args.time)) return { text: "time is HH:MM, 24-hour." };
  const ref = rowRef(ctx, view, "do");
  let dup = null;
  const rule = { id: newId("recurring-task"), title, notes: clean(args.notes, 500), time: args.time || "", log: [], dayIds, createdAt: now.toISOString() };
  await db.update(ref.id, (state) => {
    const list = Array.isArray(state.recurringTasks) ? state.recurringTasks : [];
    dup = list.find((r) => norm(r?.title) === norm(title));
    if (dup) return { changed: false };
    state.recurringTasks = [...list, rule];
    return { changed: true };
  });
  if (dup) return { text: `"${dup.title}" already repeats (${daysText(dup.dayIds || [])}) — use update_recurring_task to change it.` };
  return { text: `"${title}" now repeats every ${daysText(dayIds)} (${VIEW_LABELS[view]} tasks).`, undo: { kind: "remove", row: ref.id, key: "recurringTasks", id: rule.id, owner: ref.owner } };
}

async function updateRecurringTask(db, ctx, args) {
  const view = args.view || (viewsFor(ctx).includes("personal") ? "personal" : "household");
  const bad = checkView(ctx, view, ["personal", "household"]); if (bad) return { text: bad };
  if (args.time && !TIME_RE.test(args.time)) return { text: "time is HH:MM, 24-hour." };
  const ref = rowRef(ctx, view, "do");
  let text = ""; let undo = null;
  await db.update(ref.id, (state) => {
    const list = Array.isArray(state.recurringTasks) ? state.recurringTasks : [];
    const m = findOne(list, args.title, () => true, "repeating task");
    if (m.error) { text = m.error; return { changed: false }; }
    const next = { ...m.item };
    const changes = [];
    if (args.new_title != null) {
      if (!clean(args.new_title, 200)) { text = "A task needs a title — to stop it repeating, use delete_recurring_task."; return { changed: false }; }
      next.title = clean(args.new_title, 200); changes.push(`renamed "${next.title}"`);
    }
    if (args.days != null) {
      const dayIds = cleanDays(args.days);
      if (!dayIds.length) { text = "It needs at least one day — to stop it repeating, use delete_recurring_task."; return { changed: false }; }
      next.dayIds = dayIds; changes.push(`now every ${daysText(dayIds)}`);
    }
    if (args.time != null) { next.time = args.time; changes.push(args.time ? `at ${args.time}` : "no set time"); }
    if (args.notes != null) { next.notes = clean(args.notes, 500); changes.push("notes changed"); }
    if (!changes.length) { text = "Say what to change: new_title, days, time or notes."; return { changed: false }; }
    state.recurringTasks = list.map((r) => (r === m.item ? next : r));
    undo = { kind: "replace", row: ref.id, key: "recurringTasks", id: m.item.id, before: m.item };
    text = `Repeating task "${m.item.title}": ${changes.join(", ")}.`;
    return { changed: true };
  });
  return { text, undo };
}

const deleteRecurringTask = (db, ctx, args) => {
  const view = args.view || (viewsFor(ctx).includes("personal") ? "personal" : "household");
  const bad = checkView(ctx, view, ["personal", "household"]); if (bad) return { text: bad };
  return deleteFrom(db, ctx, { view, section: "do", key: "recurringTasks", title: args.title, label: "repeating task", describe: (r) => `"${r.title}" no longer repeats. Copies already on the list stay.` });
};

// Several task changes at once, one Undo for all of them. Deleting isn't here: it asks.
const BATCH_OPS = Object.freeze({ add: addTask, complete: setTaskDone, update: updateTask, update_recurring: updateRecurringTask });
export const TASK_BATCH_MAX = 20;
async function changeTasks(db, ctx, args, env) {
  const list = Array.isArray(args.changes) ? args.changes.slice(0, TASK_BATCH_MAX) : [];
  if (!list.length) return { text: "Give the changes to make." };
  const done = []; const failed = []; const steps = [];
  for (const c of list) {
    const run = Object.hasOwn(BATCH_OPS, String(c?.op)) ? BATCH_OPS[c.op] : null;
    if (!run) { failed.push(`Unknown change "${clean(c?.op, 20)}".`); continue; }
    const { op: _op, ...rest } = c;
    const r = await run(db, ctx, { ...rest, view: rest.view || args.view }, env);
    if (!r.undo) { failed.push(r.text); continue; }
    done.push(r.text);
    // The last change is undone first.
    steps.unshift(...(r.undo.kind === "multi" ? r.undo.steps : [r.undo]));
  }
  const text = [done.length ? `Changed ${done.length} task${done.length === 1 ? "" : "s"}.` : "Nothing changed.", ...done.map((t) => `  - ${t}`), ...(failed.length ? ["Not done:", ...failed.map((t) => `  - ${t}`)] : [])].join("\n");
  return { text, undo: steps.length ? { kind: "multi", steps } : null };
}

async function removeFromList(db, ctx, args) {
  const view = args.view || (args.list === "watchlist" ? "household" : (viewsFor(ctx).includes("personal") ? "personal" : "household"));
  const bad = checkView(ctx, view, ["personal", "household"]); if (bad) return { text: bad };
  if (args.list === "watchlist") return deleteFrom(db, ctx, { view, section: "watch", key: "watchItems", title: args.title, label: "title", describe: (w) => `Removed "${w.title}" from the ${VIEW_LABELS[view]} Watch list.` });
  if (args.list === "reading") return deleteFrom(db, ctx, { view, section: "media", key: "readingItems", title: args.title, label: "book", describe: (b) => `Removed "${b.title}" from the ${VIEW_LABELS[view]} reading list.` });
  return { text: 'list is "watchlist" or "reading".' };
}

// Explore extras (the household's travel row).
async function addTravelIdea(db, ctx, args, { newId, now }) {
  if (!viewsFor(ctx).includes("household")) return { text: "Explore is a Household page, and Household isn't available." };
  const destination = clean(args.destination, 160); if (!destination) return { text: "Give a destination." };
  const ref = rowRef(ctx, "household", "travel");
  const idea = { id: newId("tidea"), destination, description: clean(args.description, 2000), tags: [], createdAt: now.toISOString() };
  await db.update(ref.id, (state) => { state.travelIdeas = [...(Array.isArray(state.travelIdeas) ? state.travelIdeas : []), idea]; return { changed: true }; });
  return { text: `Added the travel idea "${destination}".`, undo: { kind: "remove", row: ref.id, key: "travelIdeas", id: idea.id, owner: ref.owner } };
}

// Change one trip in place; `edit(trip)` returns the text, or { error }.
async function editTrip(db, ctx, tripName, edit, now) {
  if (!viewsFor(ctx).includes("household")) return { text: "Explore is a Household page, and Household isn't available." };
  const ref = rowRef(ctx, "household", "travel");
  let text = ""; let undo = null;
  await db.update(ref.id, (state) => {
    const list = Array.isArray(state.trips) ? state.trips : [];
    const m = findOne(list.map((t) => ({ ...t, title: t.name })), tripName, () => true, "trip");
    if (m.error) { text = m.error; return { changed: false }; }
    const trip = list.find((t) => t.id === m.item.id);
    const before = structuredClone(trip);
    const out = edit(trip);
    if (out?.error) { text = out.error; return { changed: false }; }
    trip.updatedAt = now.toISOString();
    undo = { kind: "replace", row: ref.id, key: "trips", id: trip.id, before };
    text = out;
    return { changed: true };
  });
  return { text, undo };
}

const addItineraryDay = (db, ctx, args, { newId, now }) => {
  if (!DATE_RE.test(args.date || "")) return { text: "date is YYYY-MM-DD." };
  const activities = (Array.isArray(args.activities) ? args.activities : []).slice(0, 20).map((a) => ({
    id: newId("tact"), time: clean(a?.time, 20), title: clean(a?.title, 160),
    type: ["activity", "meal", "accommodation", "transport", "rest"].includes(a?.type) ? a.type : "activity", notes: clean(a?.notes, 1000), estimatedCost: 0,
  })).filter((a) => a.title);
  return editTrip(db, ctx, args.trip_name, (trip) => {
    trip.itinerary = [...(Array.isArray(trip.itinerary) ? trip.itinerary : []), { date: args.date, location: clean(args.location, 160), activities }]
      .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
    return `Added ${weekdayLabel(args.date)}${clean(args.location) ? ` in ${clean(args.location, 80)}` : ""} to "${trip.name}" (${activities.length} plan${activities.length === 1 ? "" : "s"}).`;
  }, now);
};

const addTripExpense = (db, ctx, args, { newId, now, today }) => {
  const amount = Math.round((Number(args.amount) || 0) * 100) / 100;
  if (!(amount > 0)) return { text: "Give an amount above zero." };
  const date = args.date || today;
  if (!DATE_RE.test(date)) return { text: "date is YYYY-MM-DD." };
  const category = ["flights", "accommodation", "food", "activities", "transport", "other"].includes(args.category) ? args.category : "other";
  const description = clean(args.description, 200);
  return editTrip(db, ctx, args.trip_name, (trip) => {
    trip.expenses = [...(Array.isArray(trip.expenses) ? trip.expenses : []), { id: newId("texp"), date, description, amount, category }];
    return `Logged $${amount.toFixed(2)}${description ? ` for ${description}` : ""} on "${trip.name}".`;
  }, now);
};

const PACK_CATS = ["documents", "clothing", "electronics", "health", "toiletries", "other"];
const addPackingItems = (db, ctx, args, { newId, now }) => editTrip(db, ctx, args.trip_name, (trip) => {
  const list = Array.isArray(trip.packingList) ? trip.packingList : [];
  const added = [];
  for (const raw of (Array.isArray(args.items) ? args.items : []).slice(0, 80)) {
    const item = clean(raw?.item ?? raw, 120);
    if (!item || list.some((p) => norm(p?.item) === norm(item)) || added.some((p) => norm(p.item) === norm(item))) continue;
    added.push({ id: newId("tpack"), item, category: PACK_CATS.includes(raw?.category) ? raw.category : "other", packed: false });
  }
  if (!added.length) return { error: `Nothing new to add to "${trip.name}"'s packing list.` };
  trip.packingList = [...list, ...added];
  return `Added ${added.length} item${added.length === 1 ? "" : "s"} to "${trip.name}"'s packing list.`;
}, now);

// ── Undo ────────────────────────────────────────────────────────────────────
// A recipe into the person's own Recipe Box review queue (the bell in the Recipe
// Box) — never straight into the book: it gets there when they open it and save,
// as with every recipe that wasn't typed in by hand (owner, 2026-12-06). Same row
// and rules as netlify/functions/recipe-review.js (both use recipe-review-queue.js).
async function saveRecipe(db, ctx, args, { newId, now }) {
  const lines = (v, max) => (Array.isArray(v) ? v : String(v ?? "").split(/\n+/)).map((x) => String(x ?? "").replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, max);
  const recipe = {
    name: clean(args.name, 300),
    ingredients: lines(args.ingredients, 200).map((x) => x.slice(0, 300)),
    steps: lines(args.steps, 100).map((x) => x.slice(0, 4000)),
    servings: Number(args.servings) || 0,
    prepTime: clean(args.prep_time, 60), cookTime: clean(args.cook_time, 60),
    sourceUrl: /^https?:\/\//i.test(String(args.source_url || "")) ? clean(args.source_url, 2000) : "",
    photoUrl: /^https:\/\//i.test(String(args.photo_url || "")) ? clean(args.photo_url, 2000) : "",
    tags: lines(args.tags, 20).map((x) => x.slice(0, 60)),
  };
  if (!recipe.name) return { text: "A recipe needs a name." };
  if (!recipe.ingredients.length && !recipe.steps.length) return { text: `I don't have the ingredients or steps for "${recipe.name}" — read the recipe first (read_web_page for a link).` };
  const item = Review.normalizeQueueItem({ recipe, source: "liv" }, { now: now.toISOString(), createId: () => newId("review") });
  const row = Review.reviewRowId(ctx.userId);
  let ok = false;
  await db.update(row, (state) => {
    const next = Review.addToQueue(state, item);
    if (!next) return { changed: false };
    ok = true;
    state.items = next.items;
    return { changed: true };
  });
  if (!ok) return { text: "Couldn't put that recipe in the review queue." };
  const n = recipe.ingredients.length;
  return {
    text: `Put "${recipe.name}" (${n} ingredient${n === 1 ? "" : "s"}, ${recipe.steps.length} step${recipe.steps.length === 1 ? "" : "s"}) in the Recipe Box's review queue — it reaches the recipe book once it's opened and saved.`,
    undo: { kind: "removeQueued", row, id: item.id },
  };
}

export async function applyUndo(db, ctx, undo, { newId }) {
  switch (undo?.kind) {
    case "removeQueued": {
      // The Recipe Box review queue: no tombstone (it isn't synced state).
      let found = false;
      await db.update(undo.row, (state) => {
        const next = Review.removeFromQueue(state, [undo.id]);
        if (!next) return { changed: false };
        found = true;
        state.items = next.items;
        return { changed: true };
      });
      return found ? "Took the recipe out of the review queue." : "It was already out of the review queue.";
    }
    case "remove": {
      let found = false;
      await db.update(undo.row, (state) => {
        const list = Array.isArray(state[undo.key]) ? state[undo.key] : [];
        found = list.some((x) => x?.id === undo.id);
        if (!found) return { changed: false };
        state[undo.key] = list.filter((x) => x?.id !== undo.id);
        return { changed: true };
      });
      if (found) await tombstone(db, ctx, undo.key, [undo.id], undo.owner);
      return found ? "Removed it again." : "It was already gone.";
    }
    case "removeTask": {
      let found = false;
      await db.update(undo.row, (state) => {
        for (const days of Object.values(state.doPlans || {})) for (const [day, list] of Object.entries(days || {})) {
          if (Array.isArray(list) && list.some((t) => t?.id === undo.id)) { days[day] = list.filter((t) => t?.id !== undo.id); found = true; }
        }
        return { changed: found };
      });
      if (found) await tombstone(db, ctx, "doPlanTasks", [undo.id], undo.owner);
      return found ? "Removed the task again." : "The task was already gone.";
    }
    case "restore": {
      const item = { ...undo.item, id: newId(String(undo.item?.id || "item").split("-")[0] || "item") };
      await db.update(undo.row, (state) => { state[undo.key] = [...(Array.isArray(state[undo.key]) ? state[undo.key] : []), item]; return { changed: true }; });
      return `Put "${clean(item.title || item.name, 80)}" back.`;
    }
    case "restoreTask": {
      const task = { ...undo.task, id: newId("task") };
      await db.update(undo.row, (state) => {
        if (undo.where === "backlog") state.doBacklog = [...(Array.isArray(state.doBacklog) ? state.doBacklog : []), task];
        else {
          const [wk, day] = undo.where;
          if (!state.doPlans || typeof state.doPlans !== "object") state.doPlans = {};
          const w = state.doPlans[wk] || (state.doPlans[wk] = {});
          w[day] = [...(Array.isArray(w[day]) ? w[day] : []), task];
        }
        return { changed: true };
      });
      return `Put the task "${clean(task.title, 80)}" back.`;
    }
    case "replace": {
      let found = false;
      await db.update(undo.row, (state) => {
        const list = Array.isArray(state[undo.key]) ? state[undo.key] : [];
        found = list.some((x) => x?.id === undo.id);
        if (!found) return { changed: false };
        state[undo.key] = list.map((x) => (x?.id === undo.id ? undo.before : x));
        return { changed: true };
      });
      return found ? "Changed it back." : "That item is gone now, so there was nothing to change back.";
    }
    case "taskDone": {
      let found = false;
      await db.update(undo.row, (state) => {
        const e = allTasks(state).find((x) => x.task?.id === undo.id);
        if (!e) return { changed: false };
        found = true; e.task.done = undo.done; if (!undo.done) delete e.task.completedAt; delete e.task.liv;
        return { changed: true };
      });
      return found ? "Changed the task back." : "The task is gone now.";
    }
    case "shopping": {
      const r = await shopping(db, ctx, { items: undo.items }, { now: new Date() }, undo.add);
      return r.text;
    }
    case "cookLog": {
      // Puts the recipe's cook log back as it was before the check-in answer.
      const ok = await db.setRecipeCookLog(undo.recipeId, Array.isArray(undo.before) ? undo.before : []);
      return ok ? `Took back the cooking note on "${undo.name}".` : "That recipe is gone.";
    }
    case "slots": {
      await db.update(undo.row, (state) => {
        const w = state.plans?.[undo.week];
        const day = w?.slots?.[undo.dayId];
        if (!day) return { changed: false };
        Object.assign(day, undo.before);
        if (undo.combinedKey) {
          if (!w.combinedMealSections || typeof w.combinedMealSections !== "object") w.combinedMealSections = {};
          if (!w.combinedMealSections[undo.dayId] || typeof w.combinedMealSections[undo.dayId] !== "object") w.combinedMealSections[undo.dayId] = {};
          w.combinedMealSections[undo.dayId][undo.combinedKey] = undo.beforeCombined ?? false;
        }
        return { changed: true };
      });
      return "Put the meal plan back as it was.";
    }
    case "taskReplace": {
      let found = false;
      await db.update(undo.row, (state) => {
        const e = allTasks(state).find((x) => x.task?.id === undo.id);
        if (!e) return { changed: false };
        found = true;
        for (const k of Object.keys(e.task)) delete e.task[k];
        Object.assign(e.task, undo.before);
        return { changed: true };
      });
      return found ? "Changed the task back." : "The task is gone now.";
    }
    case "multi": {
      const out = [];
      for (const step of Array.isArray(undo.steps) ? undo.steps.slice(0, TASK_BATCH_MAX * 2) : []) if (step?.kind !== "multi") out.push(await applyUndo(db, ctx, step, { newId }));
      return out.join(" ") || "Nothing to undo.";
    }
    default: return "That change can't be undone.";
  }
}

// ── Tool list ───────────────────────────────────────────────────────────────
const dateP = (d) => ({ type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: d });
const timeP = (d) => ({ type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", description: d });
const calView = { type: "string", enum: ["personal", "household", "business"], description: "Which calendar. Default personal." };
const taskView = { type: "string", enum: ["personal", "household"], description: "Whose tasks. Default personal." };
const watchView = { type: "string", enum: ["personal", "household"], description: "Household = shared list (default); Personal = the person's own." };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const DESTRUCTIVE = { ...WRITE, destructiveHint: true };

export const WRITE_TOOLS = [
  { name: "add_event", title: "Add calendar event", annotations: WRITE,
    description: "Add an event to a Liv calendar (not Google). Times are America/Chicago, 24-hour HH:MM; leave times out for an all-day event.",
    inputSchema: { type: "object", additionalProperties: false, required: ["title", "date"], properties: {
      title: { type: "string" }, date: dateP("Day, YYYY-MM-DD."), start_time: timeP("Start, HH:MM."), end_time: timeP("End, HH:MM."),
      end_date: dateP("Last day for a multi-day event."), notes: { type: "string" }, location: { type: "string" }, view: calView } } },
  { name: "update_event", title: "Change calendar event", annotations: WRITE,
    description: "Change a Liv calendar event found by title (and date, if several share the title). Only the fields given change. A repeating event changes as a whole series.",
    inputSchema: { type: "object", additionalProperties: false, required: ["title"], properties: {
      title: { type: "string", description: "Current title (exact or part)." }, date: dateP("Its current date, to pick the right one."),
      new_title: { type: "string" }, new_date: dateP("Move it to this day."), start_time: timeP("New start, HH:MM (empty string clears)."), end_time: timeP("New end, HH:MM."),
      all_day: { type: "boolean" }, end_date: dateP("New last day."), notes: { type: "string" }, location: { type: "string" }, view: calView } } },
  { name: "delete_event", title: "Delete calendar event", annotations: DESTRUCTIVE,
    description: "Delete a Liv calendar event found by title (and date). A repeating event is deleted as a whole series. Undo with undo_change.",
    inputSchema: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string" }, date: dateP("Its date, to pick the right one."), view: calView } } },
  { name: "add_task", title: "Add task", annotations: WRITE,
    description: "Add a task for a day (YYYY-MM-DD) or to the backlog.",
    inputSchema: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string" }, date: { type: "string", description: "YYYY-MM-DD, or \"backlog\" (default)." }, view: taskView } } },
  { name: "complete_task", title: "Complete task", annotations: WRITE,
    description: "Mark a task done (or not done with done=false), found by title.",
    inputSchema: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string" }, done: { type: "boolean", description: "Default true." }, view: taskView } } },
  { name: "delete_task", title: "Delete task", annotations: DESTRUCTIVE,
    description: "Delete a task found by title. Undo with undo_change.",
    inputSchema: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string" }, view: taskView } } },
  { name: "change_tasks", title: "Change several tasks", annotations: WRITE,
    description: `Make up to ${TASK_BATCH_MAX} task changes in one go, with one Undo for all of them. Each change is { op, … } with the same fields as the single tool: op "add" (title, date), "complete" (title, done), "update" (title, new_title, date or day_id, done), "update_recurring" (title, new_title, days, time). Use it when the person asks for several task changes at once. Deleting isn't possible here.`,
    inputSchema: { type: "object", additionalProperties: false, required: ["changes"], properties: { view: taskView, changes: { type: "array", minItems: 1, maxItems: TASK_BATCH_MAX, items: { type: "object", additionalProperties: false, required: ["op", "title"], properties: {
      op: { type: "string", enum: Object.keys(BATCH_OPS) }, title: { type: "string" }, new_title: { type: "string" }, date: { type: "string", description: "YYYY-MM-DD (or \"backlog\" for add)." },
      day_id: { type: "string", enum: [...PREP_DAY_IDS, "backlog"] }, done: { type: "boolean" }, days: DAYS_P, time: { type: "string" }, view: taskView } } } } } },
  { name: "add_recurring_task", title: "Add a repeating task", annotations: WRITE,
    description: "Add a task that repeats every week on the given days.",
    inputSchema: { type: "object", additionalProperties: false, required: ["title", "days"], properties: { title: { type: "string" }, days: DAYS_P, time: { type: "string", description: "HH:MM, 24-hour (optional)." }, notes: { type: "string" }, view: taskView } } },
  { name: "update_recurring_task", title: "Change a repeating task", annotations: WRITE,
    description: "Change a weekly repeating task found by title: its days (the full new list), name, time or notes. Undo with undo_change.",
    inputSchema: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string", description: "The task now (partial is fine)." }, new_title: { type: "string" }, days: DAYS_P, time: { type: "string", description: "HH:MM, or empty for none." }, notes: { type: "string" }, view: taskView } } },
  { name: "delete_recurring_task", title: "Stop a repeating task", annotations: DESTRUCTIVE,
    description: "Stop a weekly repeating task for good, found by title. To skip just one week, use delete_task on that day's task.",
    inputSchema: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string" }, view: taskView } } },
  { name: "add_shopping_items", title: "Add to shopping list", annotations: WRITE,
    description: "Add items to the household's hand-added shopping list (Shop).",
    inputSchema: { type: "object", additionalProperties: false, required: ["items"], properties: { items: { type: "array", items: { type: "string" }, maxItems: 50 } } } },
  { name: "remove_shopping_items", title: "Remove from shopping list", annotations: DESTRUCTIVE,
    description: "Remove items from the hand-added shopping list (bought, or not needed).",
    inputSchema: { type: "object", additionalProperties: false, required: ["items"], properties: { items: { type: "array", items: { type: "string" }, maxItems: 50 } } } },
  { name: "set_meal", title: "Plan a meal", annotations: WRITE,
    description: "Put a meal on the household meal plan: a recipe from the recipe box (by name — a misheard name finds the closest-sounding recipe), free text, or out / leftovers. who: all (default — one meal the family shares) or one person by name.",
    inputSchema: { type: "object", additionalProperties: false, required: ["date", "meal"], properties: {
      date: dateP("Day, YYYY-MM-DD."), meal: { type: "string", enum: ["breakfast", "lunch", "dinner"] }, who: { type: "string", description: "all, or one household member by name." },
      recipe: { type: "string", description: "Recipe name (exact or part)." }, text: { type: "string", description: "Something not in the recipe box, e.g. \"Frozen pizza\"." },
      special: { type: "string", enum: ["out", "leftovers"] }, note: { type: "string", description: "With special: where / what." } } } },
  { name: "clear_meal", title: "Clear a meal", annotations: DESTRUCTIVE,
    description: "Empty a meal on the meal plan.",
    inputSchema: { type: "object", additionalProperties: false, required: ["date", "meal"], properties: { date: dateP("Day."), meal: { type: "string", enum: ["breakfast", "lunch", "dinner"] }, who: { type: "string", description: "all, or one household member by name." } } } },
  { name: "add_watch_item", title: "Add to Watch list", annotations: WRITE,
    description: "Add a movie or show to a Watch list.",
    inputSchema: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string" }, type: { type: "string", enum: ["movie", "tv"] }, year: { type: "integer" }, view: watchView } } },
  { name: "set_watch_status", title: "Mark watched", annotations: WRITE,
    description: "Mark a Watch list title watched (or back to want).",
    inputSchema: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string" }, status: { type: "string", enum: ["watched", "want"] }, view: watchView } } },
  { name: "remove_watch_item", title: "Remove from Watch list", annotations: DESTRUCTIVE,
    description: "Remove a title from a Watch list. Undo with undo_change.",
    inputSchema: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string" }, view: watchView } } },
  { name: "add_trip", title: "Add trip", annotations: WRITE,
    description: "Add a trip to Explore (the household's shared trips).",
    inputSchema: { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string" }, destination: { type: "string" }, start_date: dateP("YYYY-MM-DD."), end_date: dateP("YYYY-MM-DD."), status: { type: "string", enum: ["idea", "planning", "booked"] }, notes: { type: "string" } } } },
  { name: "add_travel_idea", title: "Add travel idea", annotations: WRITE,
    description: "Save a destination as a travel idea in Explore (the household's shared list).",
    inputSchema: { type: "object", additionalProperties: false, required: ["destination"], properties: { destination: { type: "string" }, description: { type: "string", description: "Why, when to go, what to do." } } } },
  { name: "add_trip_itinerary_day", title: "Add a day to a trip", annotations: WRITE,
    description: "Add a day (with plans) to a trip's itinerary in Explore. Undo with undo_change.",
    inputSchema: { type: "object", additionalProperties: false, required: ["trip_name", "date"], properties: { trip_name: { type: "string", description: "The trip (partial name is fine)." }, date: dateP("YYYY-MM-DD."), location: { type: "string" },
      activities: { type: "array", items: { type: "object", additionalProperties: false, required: ["title"], properties: { time: { type: "string", description: "e.g. 9:00 AM" }, title: { type: "string" }, type: { type: "string", enum: ["activity", "meal", "accommodation", "transport", "rest"] }, notes: { type: "string" } } } } } } },
  { name: "add_trip_expense", title: "Log a trip expense", annotations: WRITE,
    description: "Log money spent on a trip (its budget in Explore). Not Finance.",
    inputSchema: { type: "object", additionalProperties: false, required: ["trip_name", "amount"], properties: { trip_name: { type: "string" }, description: { type: "string" }, amount: { type: "number" }, category: { type: "string", enum: ["flights", "accommodation", "food", "activities", "transport", "other"] }, date: dateP("YYYY-MM-DD; default today.") } } },
  { name: "generate_packing_list", title: "Add to a packing list", annotations: WRITE,
    description: "Add items to a trip's packing list in Explore (items already there are skipped).",
    inputSchema: { type: "object", additionalProperties: false, required: ["trip_name", "items"], properties: { trip_name: { type: "string" },
      items: { type: "array", items: { type: "object", additionalProperties: false, required: ["item"], properties: { item: { type: "string" }, category: { type: "string", enum: PACK_CATS } } } } } } },
  { name: "update_task", title: "Change a task", annotations: WRITE,
    description: "Rename a task, move it to another day (date, or day_id in this week) or the backlog, or mark it not done. Undo with undo_change.",
    inputSchema: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string", description: "The task now (partial is fine)." }, new_title: { type: "string" }, date: dateP("Move to this day, YYYY-MM-DD."),
      day_id: { type: "string", enum: [...PREP_DAY_IDS, "backlog"], description: "Or move to this day of this week, or the backlog." }, done: { type: "boolean" }, view: taskView } } },
  { name: "save_recipe", title: "Save a recipe for review", annotations: WRITE,
    description: "Put a recipe into the person's Recipe Box review queue (the bell in the Recipe Box); it reaches the recipe book once they open and save it. Fill it from recipe text you have — a shared page, a photo, a pasted recipe — copying ingredients and steps as written; never make them up. With only a link, read it with read_web_page first. Undo with undo_change.",
    inputSchema: { type: "object", additionalProperties: false, required: ["name"], properties: {
      name: { type: "string" },
      ingredients: { type: "array", items: { type: "string" }, description: "One line each, as written, e.g. \"1 (15 oz) can chickpeas, drained\"." },
      steps: { type: "array", items: { type: "string" }, description: "One step each, in order." },
      servings: { type: "number" }, prep_time: { type: "string", description: "e.g. \"15 min\"" }, cook_time: { type: "string" },
      source_url: { type: "string", description: "The page it came from." }, photo_url: { type: "string", description: "The recipe's own photo (https), if the page gave one." },
      tags: { type: "array", items: { type: "string" } } } } },
  { name: "add_book", title: "Add a book", annotations: WRITE,
    description: "Add a book to the reading list (Listen › Books).",
    inputSchema: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string" }, authors: { type: "array", items: { type: "string" } }, view: { type: "string", enum: ["personal", "household"], description: "Default personal." } } } },
  { name: "update_book_status", title: "Change a book's status", annotations: WRITE,
    description: "Mark a book on the reading list as want to read, reading or read.",
    inputSchema: { type: "object", additionalProperties: false, required: ["title", "status"], properties: { title: { type: "string" }, status: { type: "string", enum: ["want", "reading", "read"] }, view: { type: "string", enum: ["personal", "household"] } } } },
  { name: "remove_from_list", title: "Remove a book or title", annotations: DESTRUCTIVE,
    description: "Remove a book from the reading list or a title from the Watch list. Undo with undo_change.",
    inputSchema: { type: "object", additionalProperties: false, required: ["title", "list"], properties: { title: { type: "string" }, list: { type: "string", enum: ["watchlist", "reading"] }, view: { type: "string", enum: ["personal", "household"] } } } },
  { name: "log_meal", title: "Log what someone ate", annotations: WRITE,
    description: "Log a meal or food someone actually ate (the food log, not the meal plan). Default: the person asking, today.",
    inputSchema: { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string" }, meal_type: { type: "string", enum: ["breakfast", "lunch", "dinner", "snack"] }, date: dateP("YYYY-MM-DD; default today."), person: { type: "string", description: "A family member's name; default the person asking." } } } },
  { name: "log_cook_feedback", title: "Say how a recipe went", annotations: WRITE,
    description: "Save how a cooked recipe went for the person you're talking to (the nightly check-in's dinner question): make_again, fine or not_again, plus what they'd change, in their words. Kept per person on the recipe's cook log; answering again replaces their answer for that day.",
    inputSchema: { type: "object", additionalProperties: false, required: ["recipe_id"], properties: {
      recipe_id: { type: "string", description: "The recipe's id (from checkin_context, get_meal_plan or search_recipes)." },
      verdict: { type: "string", enum: ["make_again", "fine", "not_again"] },
      note: { type: "string", description: "What they'd change or noticed, in their words." },
      date: dateP("The day it was cooked, YYYY-MM-DD; default today.") } } },
  { name: "log_checklist_entry", title: "Log a daily dozen serving", annotations: WRITE,
    description: "Log daily dozen servings (Berries, Beans, Greens, Water, Exercise…). Default: the person asking, today, 1 serving.",
    inputSchema: { type: "object", additionalProperties: false, required: ["category"], properties: { category: { type: "string" }, servings: { type: "number" }, date: dateP("YYYY-MM-DD; default today."), person: { type: "string" } } } },
  { name: "log_workout", title: "Log a workout", annotations: WRITE,
    description: "Log a session of a workout in the person's exercise library (matched by name).",
    inputSchema: { type: "object", additionalProperties: false, required: ["workout_name"], properties: { workout_name: { type: "string" }, date: dateP("YYYY-MM-DD; default today."), duration_minutes: { type: "number" }, distance: { type: "number" }, distance_unit: { type: "string", enum: ["km", "mi"] }, notes: { type: "string" } } } },
  { name: "add_workout", title: "Add a workout", annotations: WRITE,
    description: "Add a new workout or exercise to the person's exercise library (to log a session, use log_workout).",
    inputSchema: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string" } } } },
  { name: "add_piano_song", title: "Add a piano song", annotations: WRITE,
    description: "Add a song to the person's piano practice list (Leisure).",
    inputSchema: { type: "object", additionalProperties: false, required: ["title"], properties: { title: { type: "string" } } } },
  { name: "mark_improvement_done", title: "Mark improvement done", annotations: WRITE,
    description: "Close an entry in Liv's improvement log (id from list_improvements) once its fix is merged — or dismiss it if it isn't worth doing. Say what was done in note (e.g. the PR). The app owner only. Entries can't be deleted here.",
    inputSchema: { type: "object", additionalProperties: false, required: ["id", "note"], properties: {
      id: { type: "string" }, note: { type: "string", description: "What was done, e.g. \"Fixed in PR #372\"." },
      status: { type: "string", enum: ["done", "dismissed"], description: "Default done." } } } },
  { name: "log_improvement", title: "Add to improvement log", annotations: WRITE,
    description: "Add an entry to Liv's improvement log — something to fix or build later that you noticed while working with Liv. The app owner only.",
    inputSchema: { type: "object", additionalProperties: false, required: ["kind", "summary"], properties: {
      kind: { type: "string", enum: ["bug", "feature", "instructions", "eval"] }, summary: { type: "string", description: "One line." },
      detail: { type: "string" }, priority: { type: "integer", minimum: 1, maximum: 3, description: "1 high – 3 low; default 2." } } } },
  { name: "post_status", title: "Post a status card to Liv",
    description: "Post or update a status card in the person's Liv chat for a job you're doing for him (decision #30): working, needs_you (you're waiting on him) or done / failed, with a short summary. Use the same job_id for every update of one job so the card updates in place. When done, put the outcome in summary — he can carry on the conversation in Liv.",
    inputSchema: { type: "object", additionalProperties: false, required: ["job_id", "title", "status"], properties: {
      job_id: { type: "string", description: "Your id for this job (letters, digits, - or _), the same on every update." },
      title: { type: "string", description: "What the job is, e.g. \"Next week's meal plan + Shipt cart\"." },
      status: { type: "string", enum: ["working", "needs_you", "done", "failed"] },
      summary: { type: "string", description: "Progress, what you need from him, or the result (a few lines)." } } } },
  { name: "ask_household", title: "Ask someone in the household",
    description: "Ask another member of the household a question (decision #31) — e.g. \"Ask Jamie if Wednesday's dinner swap works\". It appears as a card in their Liv chat with quick answers and a notification; their answer comes back to the person's chat. Household matters only; give quick answers when the question has them (default Yes / No).",
    annotations: WRITE,
    inputSchema: { type: "object", additionalProperties: false, required: ["to", "question"], properties: {
      to: { type: "string", description: "Who to ask: their name as the household knows it." },
      question: { type: "string", description: "The question, written to them, e.g. \"Does swapping Wednesday's dinner to tacos work for you?\"" },
      answers: { type: "array", items: { type: "string" }, maxItems: 4, description: "2–4 quick answers (they can also type a reply). Default Yes / No." } } } },
  { name: "answer_household_question", title: "Answer a household question",
    description: "Answer a question someone in the household asked through Liv (the card in this chat). The answer goes back to them.",
    annotations: WRITE,
    inputSchema: { type: "object", additionalProperties: false, required: ["question_id", "answer"], properties: {
      question_id: { type: "string", description: "The question card's id." },
      answer: { type: "string", description: "The answer, e.g. \"Yes\" or a short reply." } } } },
  { name: "create_job", title: "Set up a standing job",
    description: "Set up a standing job (decision #28): something Liv does on a schedule — e.g. \"Fridays at noon, build the shop list from next week's meal plan\" (days + time) — or whenever a calendar changes — e.g. \"when Jamie Work changes, check planned dinners\" (calendar, instead of days and time; checked every 2 hours, runs only on a change, and is told what changed). It runs on the server while the person may be away; anything that needs their OK waits for them as an Approve card. Write the instruction as the full task in their words. The person approves it first.",
    annotations: WRITE,
    inputSchema: { type: "object", additionalProperties: false, required: ["title", "instruction"], properties: {
      calendar: { type: "string", description: "For a job that runs when a calendar changes: the calendar's name, e.g. \"Jamie Work\"." },
      view: { type: "string", enum: ["household", "personal", "business"], description: "Which view's calendar list it's in (default household)." },
      title: { type: "string", description: "A short name, e.g. \"Friday shop list\"." },
      instruction: { type: "string", description: "What to do each time, in full." },
      days: { type: "array", items: { type: "string", enum: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] }, description: "Days it runs." },
      time: { type: "string", description: "Time of day, 24-hour HH:MM, in the person's time zone." } } } },
  { name: "list_jobs", title: "Standing jobs", annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "The person's standing jobs: name, schedule, next run, paused or not, how the last run went, with ids.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "update_job", title: "Change a standing job", annotations: WRITE,
    description: "Pause, resume, rename, change the instruction or the schedule of one of the person's standing jobs (id from list_jobs).",
    inputSchema: { type: "object", additionalProperties: false, required: ["job_id"], properties: {
      job_id: { type: "string" },
      paused: { type: "boolean" },
      title: { type: "string" },
      instruction: { type: "string" },
      days: { type: "array", items: { type: "string", enum: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] } },
      time: { type: "string", description: "HH:MM" } } } },
  { name: "delete_job", title: "Delete a standing job",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    description: "Delete one of the person's standing jobs (id from list_jobs).",
    inputSchema: { type: "object", additionalProperties: false, required: ["job_id"], properties: { job_id: { type: "string" } } } },
  { name: "list_recent_changes", title: "Recent changes", annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    description: "The last changes made through this connector, newest first, with ids for undo_change.",
    inputSchema: { type: "object", additionalProperties: false, properties: { limit: { type: "integer", minimum: 1, maximum: 30 } } } },
  { name: "undo_change", title: "Undo a change", annotations: WRITE,
    description: "Undo a change made through this connector (id from list_recent_changes; default the most recent).",
    inputSchema: { type: "object", additionalProperties: false, properties: { change_id: { type: "string" } } } },
];

const WRITE_HANDLERS = {
  add_event: addEvent,
  update_event: updateEvent,
  delete_event: (db, ctx, a) => {
    const view = a.view || "personal";
    const bad = checkView(ctx, view, ["personal", "household", "business"]); if (bad) return { text: bad };
    return deleteFrom(db, ctx, { view, section: "plan", key: "planEvents", title: a.title, label: "event",
      extra: (e) => !a.date || e.date === a.date || (e.endDate && e.date <= a.date && a.date <= e.endDate),
      describe: (e) => `Deleted "${e.title}" (${weekdayLabel(e.date)})${e.recurrence ? " — the whole repeating series" : ""} from the ${VIEW_LABELS[view]} calendar.` });
  },
  add_task: addTask,
  complete_task: setTaskDone,
  delete_task: deleteTask,
  change_tasks: changeTasks,
  add_recurring_task: addRecurringTask,
  update_recurring_task: updateRecurringTask,
  delete_recurring_task: deleteRecurringTask,
  add_shopping_items: (db, ctx, a, env) => shopping(db, ctx, a, env, true),
  remove_shopping_items: (db, ctx, a, env) => shopping(db, ctx, a, env, false),
  set_meal: (db, ctx, a, env) => setMeal(db, ctx, a, env, false),
  clear_meal: (db, ctx, a, env) => setMeal(db, ctx, a, env, true),
  add_watch_item: addWatch,
  set_watch_status: setWatchStatus,
  remove_watch_item: (db, ctx, a) => {
    const view = a.view || "household";
    const bad = checkView(ctx, view, ["personal", "household"]); if (bad) return { text: bad };
    return deleteFrom(db, ctx, { view, section: "watch", key: "watchItems", title: a.title, label: "title",
      describe: (w) => `Removed "${w.title}" from the ${VIEW_LABELS[view]} Watch list.` });
  },
  add_trip: addTrip,
  add_travel_idea: addTravelIdea,
  add_trip_itinerary_day: addItineraryDay,
  add_trip_expense: addTripExpense,
  generate_packing_list: addPackingItems,
  update_task: updateTask,
  add_book: addBook,
  save_recipe: saveRecipe,
  update_book_status: setBookStatus,
  remove_from_list: removeFromList,
  log_meal: logMeal,
  log_cook_feedback: logCookFeedback,
  log_checklist_entry: logChecklistEntry,
  log_workout: logWorkout,
  add_workout: addWorkout,
  add_piano_song: addPianoSong,
};

// Runs a write tool: the change, then its log line. Returns the text for Duet.
// ── Household questions (decision #31) ───────────────────────────────────────
// Cards in assistant_inbox: the question on the other person's row (kind
// "question", from_user, answers), the answer back on the asker's (a status card).
// Same household only; a push with fixed words tells each side.
export const HOUSEHOLD_LIMITS = Object.freeze({ open: 10, question: 500, answer: 500, answers: 4, answerWord: 40 });

// The member `to` names: exact display name first, then a unique first-word / prefix
// match, never the person asking. → { member } or { error }.
export function pickMember(members = [], to = "", selfId = "") {
  const want = clean(to, 60).toLowerCase();
  if (!want) return { error: "Say who to ask." };
  const others = members.filter((m) => m.user_id !== selfId && m.display_name);
  const exact = others.filter((m) => m.display_name.toLowerCase() === want);
  if (exact.length === 1) return { member: exact[0] };
  const loose = others.filter((m) => {
    const n = m.display_name.toLowerCase();
    return n.startsWith(want) || n.split(/\s+/)[0] === want.split(/\s+/)[0];
  });
  if (loose.length === 1) return { member: loose[0] };
  const names = others.map((m) => m.display_name).join(", ");
  if (!others.length) return { error: "There's no one else in the household to ask." };
  return { error: loose.length > 1 ? `More than one person matches "${to}": ${names}. Which one?` : `No one in the household is called "${to}". The household: ${names}.` };
}

export function cleanAnswers(list) {
  const out = [];
  for (const a of Array.isArray(list) ? list : []) {
    const t = clean(a, HOUSEHOLD_LIMITS.answerWord);
    if (t && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
    if (out.length >= HOUSEHOLD_LIMITS.answers) break;
  }
  return out.length >= 2 ? out : ["Yes", "No"];
}

async function askHousehold(db, ctx, args) {
  const question = clean(args.question, HOUSEHOLD_LIMITS.question);
  if (question.length < 3) return "Write the question to ask.";
  const members = (await db.householdMembers(ctx.groupId)) || [];
  const { member, error } = pickMember(members, args.to, ctx.userId);
  if (error) return error;
  if ((await db.openQuestionsFrom(ctx.userId)) >= HOUSEHOLD_LIMITS.open) return "You already have 10 questions waiting for answers — wait for some to come back first.";
  const me = members.find((m) => m.user_id === ctx.userId)?.display_name || "Someone";
  const row = await db.insertInbox({
    user_id: member.user_id, source: "household", kind: "question", ref: db.newId(),
    title: clean(`${me}: ${question}`, 120), body: question.length > 100 ? question : null,
    from_user: ctx.userId, answers: cleanAnswers(args.answers), status: "needs_you",
  });
  if (!row) return "Couldn't send the question.";
  await db.notify(member.user_id, "household_question", me);
  return `Asked ${member.display_name}: "${question}" — their answer will show up in this chat.`;
}

async function answerHouseholdQuestion(db, ctx, args) {
  const id = String(args.question_id || "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return "That isn't a question id.";
  const answer = clean(args.answer, HOUSEHOLD_LIMITS.answer);
  if (!answer) return "Give an answer.";
  const q = await db.inboxRow(id);
  if (!q || q.user_id !== ctx.userId || q.kind !== "question") return "No question with that id for you.";
  if (q.answered_at) return `You already answered: "${q.answer}".`;
  if (!(await db.answerQuestion(id, answer))) return `You already answered that.`;
  const members = (await db.householdMembers(ctx.groupId)) || [];
  const me = members.find((m) => m.user_id === ctx.userId)?.display_name || "They";
  // Only back to someone still in the same household.
  if (q.from_user && members.some((m) => m.user_id === q.from_user)) {
    const asked = String(q.title || "").replace(/^[^:]{1,60}:\s*/, "");
    await db.insertInbox({
      user_id: q.from_user, source: "household", kind: "status", ref: `ans-${id}`,
      title: clean(`${me} answered: ${asked}`, 120), body: answer, status: "done", from_user: ctx.userId,
    });
    await db.notify(q.from_user, "household_answer", me);
  }
  return `Answered "${answer}".`;
}

// ── Standing jobs (decision #28; assistant-jobs.js) ──────────────────────────
const JOB_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const whenText = (ms, tz) => (ms ? new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms)) : "not scheduled");

async function createJob(db, ctx, args, env) {
  const { job, error } = normalizeJob({ ...args, tz: ctx.tz });
  if (error) return error;
  if ((await db.countJobs(ctx.userId)) >= JOB_LIMITS.perPerson) return `You already have ${JOB_LIMITS.perPerson} standing jobs — delete or change one first.`;
  if (job.kind === "event") {
    // The calendar has to exist in that view, with an outside link to watch.
    const rowId = rowIdForScope({ stateId: ctx.groupId, userId: ctx.userId, businessId: ctx.spaceId }, "plan", job.schedule.view);
    const cals = rowId ? (await db.row(rowId, ["planCalendars"]))?.planCalendars : null;
    const cal = (Array.isArray(cals) ? cals : []).find((c) => String(c?.name || "").trim().toLowerCase() === job.schedule.calendar.toLowerCase());
    const names = (Array.isArray(cals) ? cals : []).filter((c) => c?.url).map((c) => c.name).join(", ");
    if (!cal) return `There's no calendar called "${job.schedule.calendar}" in ${job.schedule.view}${names ? ` (subscribed calendars there: ${names})` : ""}.`;
    if (!cal.url) return `"${cal.name}" isn't a subscribed calendar, so there's nothing to watch — only calendars with outside links can start a job.`;
    job.schedule.calendar = cal.name;
    const row = await db.insertJob({ ...job, user_id: ctx.userId, next_run_at: env.now.toISOString() });
    if (!row) return "Couldn't set up the job.";
    return `Set up "${job.title}" — runs when ${cal.name} changes (checked every 2 hours; the first look just takes note). It's under Settings › Assistant › Jobs to pause, edit or delete.`;
  }
  const next = nextRunAt(job.schedule, job.tz, env.now.getTime());
  const row = await db.insertJob({ ...job, user_id: ctx.userId, next_run_at: next ? new Date(next).toISOString() : null });
  if (!row) return "Couldn't set up the job.";
  return `Set up "${job.title}" — ${scheduleText(job.schedule)}. First run: ${whenText(next, job.tz)}. It's under Settings › Assistant › Jobs to pause, edit or delete.`;
}

async function listJobs(db, ctx) {
  const rows = (await db.jobsFor(ctx.userId)) || [];
  if (!rows.length) return "No standing jobs.";
  return rows.map((j) => {
    const next = j.paused ? "paused" : j.schedule?.watch === "calendar" ? "watching" : `next ${whenText(Date.parse(j.next_run_at), j.tz)}`;
    const last = j.last_status ? `; last run: ${JOB_STATUS_WORDS[j.last_status] || j.last_status}` : "";
    return `- ${j.title} [${j.id}] — ${scheduleText(j.schedule)} (${next}${last}): ${String(j.instruction).slice(0, 160)}`;
  }).join("\n");
}

async function updateJob(db, ctx, args, env) {
  const id = String(args.job_id || "");
  if (!JOB_ID_RE.test(id)) return "That isn't a job id (see list_jobs).";
  const cur = await db.job(id, ctx.userId);
  if (!cur) return "No job with that id.";
  const schedule = cur.schedule?.watch === "calendar" ? { schedule: cur.schedule } : {
    days: args.days !== undefined ? args.days : cur.schedule?.days,
    time: args.time !== undefined ? args.time : cur.schedule?.time,
    checkin: cur.schedule?.checkin,
  };
  const { job, error } = normalizeJob({ title: args.title ?? cur.title, instruction: args.instruction ?? cur.instruction, ...schedule, tz: cur.tz });
  if (error) return error;
  const paused = typeof args.paused === "boolean" ? args.paused : cur.paused;
  const next = paused ? null : job.kind === "event" ? env.now.getTime() : nextRunAt(job.schedule, job.tz, env.now.getTime());
  const row = await db.patchJob(id, ctx.userId, { title: job.title, instruction: job.instruction, schedule: job.schedule, paused, next_run_at: next ? new Date(next).toISOString() : null, updated_at: env.now.toISOString() });
  if (!row) return "Couldn't change the job.";
  return paused ? `Paused "${job.title}".` : job.kind === "event" ? `"${job.title}" — ${scheduleText(job.schedule)}.` : `"${job.title}" — ${scheduleText(job.schedule)}. Next run: ${whenText(next, job.tz)}.`;
}

async function deleteJob(db, ctx, args) {
  const id = String(args.job_id || "");
  if (!JOB_ID_RE.test(id)) return "That isn't a job id (see list_jobs).";
  const row = await db.deleteJob(id, ctx.userId);
  return row ? `Deleted the job "${row.title}".` : "No job with that id.";
}

// ── Added by voice (SIRI_DESIGN.md §5; the owner, 2026-12-22: sync right away) ───────
// Not a tool: it is in no list, and only liv-assistant can reach it, with the service
// key, for the owner of a phone's Liv share key. Add only — one event, task or grocery
// line. The entry's id comes from the phone, so sending it twice (or the app filing the
// same one) adds it once. The confirmation happened in Siri. → { ok, text }
export const SIRI_ADD = "siri_add";
export const SIRI_ADD_LIMIT = Object.freeze({ count: 25, ms: 10 * 60_000 });
export async function siriAdd(dbIn, ctx, raw, env) {
  const db = weekSafeDb(dbIn);
  const e = normalizeSiriEntry(raw);
  if (!e) return { ok: false, text: "Nothing Liv can add." };
  if (e.uid !== ctx.userId) return { ok: false, text: "That was added under another account." };
  const bad = checkView(ctx, e.view, e.type === "event" ? ["personal", "household", "business"] : ["personal", "household"]);
  if (bad) return { ok: false, text: bad };
  const recent = (await db.changes(30)) || [];
  // Filed before (its answer was lost on the way back) — even if it's been deleted since.
  if (recent.some((c) => c.undo?.siri === e.id)) return { ok: true, text: "Already added." };
  const since = env.now.getTime() - SIRI_ADD_LIMIT.ms;
  if (recent.filter((c) => c.tool === SIRI_ADD && Date.parse(c.created_at) > since).length >= SIRI_ADD_LIMIT.count) return { ok: false, text: "Too many at once — the rest wait on the phone." };
  const iso = env.now.toISOString();
  let done;
  if (e.type === "grocery") {
    done = await shopping(db, ctx, { items: e.items }, env, true);
  } else if (e.type === "event") {
    const [event] = normalizePlanEvents([{ ...siriEvent(e, iso), location: e.location ? { placeId: null, name: e.location, address: "" } : null }]);
    const ref = rowRef(ctx, e.view, "plan");
    await db.update(ref.id, (state) => {
      const list = Array.isArray(state.planEvents) ? state.planEvents : [];
      if (list.some((x) => x?.id === event.id)) return { changed: false };
      state.planEvents = [...list, event];
      return { changed: true };
    });
    done = { text: `Added to the ${VIEW_LABELS[e.view]} calendar: "${event.title}" on ${weekdayLabel(event.date)}.`, undo: { kind: "remove", row: ref.id, key: "planEvents", id: event.id, owner: ref.owner } };
  } else {
    const [y, m, d] = env.today.split("-").map(Number);
    const to = taskTarget(e.date, new Date(y, m - 1, d, 12)); // the household's day, not the server's
    const task = { ...siriTask(e, iso), ...(to.backlog ? { weekKey: to.weekKey } : {}) };
    const ref = rowRef(ctx, e.view, "do");
    await db.update(ref.id, (state) => {
      let home = state, key = "doBacklog";
      if (!to.backlog) {
        if (!state.doPlans || typeof state.doPlans !== "object") state.doPlans = {};
        home = state.doPlans[to.weekKey] && typeof state.doPlans[to.weekKey] === "object" ? state.doPlans[to.weekKey] : (state.doPlans[to.weekKey] = {});
        key = to.dayId;
      }
      const list = Array.isArray(home[key]) ? home[key] : [];
      if (list.some((x) => x?.id === task.id)) return { changed: false };
      home[key] = [...list, task];
      return { changed: true };
    });
    done = { text: `Task added (${VIEW_LABELS[e.view]}): "${task.title}".`, undo: to.backlog ? { kind: "remove", row: ref.id, key: "doBacklog", id: task.id, owner: ref.owner } : { kind: "removeTask", row: ref.id, id: task.id, owner: ref.owner } };
  }
  if (done.undo) await db.log({ tool: SIRI_ADD, summary: `Siri: ${done.text}`.slice(0, 300), undo: { ...done.undo, siri: e.id } });
  return { ok: true, text: done.text };
}

export async function runWriteTool(name, dbIn, ctx, args, env) {
  const db = weekSafeDb(dbIn);
  if (name === "list_recent_changes") {
    const rows = await db.changes(Math.min(30, Math.max(1, Number(args.limit) || 10)));
    if (!rows?.length) return "No changes made through this connector yet.";
    return ["Recent changes (newest first):", ...rows.map((r) => `  - [${r.id}] ${r.created_at.slice(0, 16).replace("T", " ")} UTC · ${r.summary}${r.undone_at ? " (undone)" : r.undo ? "" : " (can't be undone)"}`)].join("\n");
  }
  if (name === "mark_improvement_done" || name === "log_improvement") {
    // The improvement log isn't the person's data: no undo record (AI_ASSISTANT_DESIGN.md).
    if (ctx.role !== "admin") return "The improvement log is for the app owner only.";
    if (name === "log_improvement") {
      const kind = ["bug", "feature", "instructions", "eval"].includes(args.kind) ? args.kind : null;
      const summary = clean(args.summary, 300);
      if (!kind || summary.length < 3) return "Give a kind and a one-line summary.";
      const priority = [1, 2, 3].includes(Number(args.priority)) ? Number(args.priority) : 2;
      const row = await db.addImprovement({ kind, summary, detail: clean(args.detail, 2000) || null, priority, source: "assistant", reporter: ctx.userId });
      return row?.id ? `Added to the improvement log [${row.id}]: ${summary}` : "Couldn't add it.";
    }
    const id = String(args.id || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return "That isn't an improvement id (see list_improvements).";
    const note = clean(args.note, 1000);
    if (!note) return "Say what was done in note.";
    const status = args.status === "dismissed" ? "dismissed" : "done";
    const row = await db.closeImprovement(id, { status, note, at: env.now.toISOString() });
    return row ? `Marked ${status}: ${row.summary}` : "No open entry with that id.";
  }
  if (name === "post_status") {
    // A card in the person's Liv chat (assistant_inbox); not their data, so no undo.
    const jobId = String(args.job_id || "").trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(jobId)) return "job_id must be 1–64 letters, digits, - or _.";
    const status = ["working", "needs_you", "done", "failed"].includes(args.status) ? args.status : null;
    const title = clean(args.title, 120);
    if (!status || title.length < 2) return "Give a title and a status (working, needs_you, done or failed).";
    const row = await db.postInbox({ ref: jobId, title, status, body: clean(args.summary, 4000) || null });
    return row ? `Status card ${status === "done" ? "updated: done" : `posted: ${status.replace("_", " ")}`} — "${title}".` : "Couldn't post the card.";
  }
  if (name === "ask_household") return askHousehold(db, ctx, args);
  if (name === "create_job") return createJob(db, ctx, args, env);
  if (name === "list_jobs") return listJobs(db, ctx, env);
  if (name === "update_job") return updateJob(db, ctx, args, env);
  if (name === "delete_job") return deleteJob(db, ctx, args);
  if (name === "answer_household_question") return answerHouseholdQuestion(db, ctx, args);
  if (name === "undo_change") {
    // No id: the latest change that can still be undone (not an undo itself).
    const row = args.change_id
      ? await db.change(String(args.change_id))
      : ((await db.changes(30)) || []).find((r) => r.undo && !r.undone_at && r.tool !== "undo_change");
    if (!row) return args.change_id ? "No such change." : "Nothing to undo.";
    if (row.undone_at) return "That change was already undone.";
    if (!row.undo) return "That change can't be undone.";
    // Claim it first, so two undos at once can't both apply.
    if (!(await db.markUndone(row.id))) return "That change was already undone.";
    let text;
    try { text = await applyUndo(db, ctx, row.undo, env); }
    catch (e) { await db.unmarkUndone?.(row.id); throw e; }
    await db.log({ tool: "undo_change", summary: `Undid: ${row.summary}`, undo: null });
    return text;
  }
  const handler = WRITE_HANDLERS[name];
  const { text, undo } = await handler(db, ctx, args, env);
  if (undo) {
    const change = await db.log({ tool: name, summary: text.slice(0, 300), undo });
    return change?.id ? `${text} [change ${change.id}]` : text;
  }
  return text;
}

export const WRITE_TOOL_NAMES = new Set(WRITE_TOOLS.map((t) => t.name));
