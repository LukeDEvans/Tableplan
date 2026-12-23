// week-shape.js — PURE: Liv's planning week (owner, 2026-12-11).
//
// The week runs Saturday–Friday, seven full days (breakfast, lunch and dinner every
// day) for the Meal Plan, Tasks and Exercise alike. A week's key is its Saturday's
// date ("YYYY-MM-DD"); each day's id is its weekday name.
//
// Until 2026-12-11 the week ran Friday dinner → the next Friday's lunch: keyed by the
// first Friday, with eight days — "friday-start" (dinner only; Tasks used it as the
// whole Friday), saturday … thursday, and "friday-finish" (breakfast and lunch).
// Everything stored that way is moved here, date by date, into the Saturday weeks:
// the old "friday-start" lands on the *previous* week's Friday, "friday-finish" on the
// same week's Friday. Moving only fills what's empty (it never overwrites), so it can
// run on every load and after every sync: a stale copy from a device that hasn't
// caught up just fills gaps, and the old Friday-keyed records are then dropped.

export const WEEK_DAYS = Object.freeze([
  { id: "saturday", name: "Saturday", offset: 0 },
  { id: "sunday", name: "Sunday", offset: 1 },
  { id: "monday", name: "Monday", offset: 2 },
  { id: "tuesday", name: "Tuesday", offset: 3 },
  { id: "wednesday", name: "Wednesday", offset: 4 },
  { id: "thursday", name: "Thursday", offset: 5 },
  { id: "friday", name: "Friday", offset: 6 },
].map(Object.freeze));

const DAY_ID_BY_WEEKDAY = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

// The old week's days → how many days after the old key (a Friday) each one is.
const LEGACY_OFFSETS = Object.freeze({
  "friday-start": 0, saturday: 1, sunday: 2, monday: 3, tuesday: 4, wednesday: 5, thursday: 6, "friday-finish": 7,
});

// ── Dates (local calendar dates, as "YYYY-MM-DD"; arithmetic in UTC so no DST) ──
const KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
function keyToUtc(key) {
  const m = KEY_RE.exec(String(key || ""));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : NaN;
}
function utcToKey(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}
export function addDaysKey(key, n) {
  const ms = keyToUtc(key);
  return Number.isNaN(ms) ? "" : utcToKey(ms + n * 86400000);
}
export function weekdayOfKey(key) {
  const ms = keyToUtc(key);
  return Number.isNaN(ms) ? -1 : new Date(ms).getUTCDay();
}

// The Saturday on or before a local Date.
export function weekStartFor(date) {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  copy.setDate(copy.getDate() - ((copy.getDay() + 1) % 7));
  return copy;
}

// The week key ("YYYY-MM-DD" of its Saturday) and day id for a date key.
export function weekKeyForDateKey(dateKey) {
  const wd = weekdayOfKey(dateKey);
  return wd < 0 ? "" : addDaysKey(dateKey, -((wd + 1) % 7));
}
export function dayIdForDateKey(dateKey) {
  const wd = weekdayOfKey(dateKey);
  return wd < 0 ? "" : DAY_ID_BY_WEEKDAY[wd];
}

// An old-shape week key is a Friday.
export function isLegacyWeekKey(key) {
  return weekdayOfKey(key) === 5;
}

// Where an old (week, day) lives now: { weekKey, dayId }, or null if the day isn't one.
export function legacyDayToNew(legacyWeekKey, dayId) {
  const off = LEGACY_OFFSETS[dayId];
  if (off === undefined || !isLegacyWeekKey(legacyWeekKey)) return null;
  const dateKey = addDaysKey(legacyWeekKey, off);
  return { weekKey: weekKeyForDateKey(dateKey), dayId: dayIdForDateKey(dateKey) };
}

// A list of day ids (recurring tasks, auto-fill rules): the old Friday ids become "friday".
export function migrateDayIdList(ids) {
  if (!Array.isArray(ids)) return ids;
  return [...new Set(ids.map((id) => (id === "friday-start" || id === "friday-finish" ? "friday" : id)))];
}

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const hasValue = (v) => v != null && v !== "" && v !== false && !(Array.isArray(v) && !v.length) && !(isObj(v) && !Object.keys(v).length);

// ── Meal plans: state.plans { [weekKey]: week } ──
// Fields kept per day ({ [dayId]: { [meal]: value } }).
const MEAL_DAY_FIELDS = ["slots", "publishedSlots", "mealNotes", "combinedMealSections", "publishedCombinedMealSections"];

function fillDayMap(target, field, dayId, source) {
  if (!isObj(source)) return 0;
  if (field === "publishedSlots" || field === "publishedCombinedMealSections") {
    if (!isObj(target[field])) target[field] = {};
  } else if (!isObj(target[field])) target[field] = {};
  if (!isObj(target[field][dayId])) target[field][dayId] = {};
  const day = target[field][dayId];
  let moved = 0;
  for (const [meal, value] of Object.entries(source)) {
    if (!hasValue(value)) { if (!(meal in day)) day[meal] = value; continue; }
    if (hasValue(day[meal])) continue;
    day[meal] = value;
    moved += 1;
  }
  return moved;
}

// Returns { plans, moved } — a new object with every old Friday week moved into the
// Saturday weeks (the input isn't changed). `moved` counts filled slots/notes/flags.
export function migrateMealPlans(plans) {
  if (!isObj(plans)) return { plans, moved: 0 };
  const legacyKeys = Object.keys(plans).filter(isLegacyWeekKey).sort();
  if (!legacyKeys.length) return { plans, moved: 0 };
  const out = {};
  for (const [k, v] of Object.entries(plans)) if (!isLegacyWeekKey(k)) out[k] = structuredClone(v);
  let moved = 0;
  for (const oldKey of legacyKeys) {
    const old = plans[oldKey];
    if (!isObj(old)) continue;
    const mainKey = addDaysKey(oldKey, 1); // the Saturday week that holds most of it
    const ensure = (key) => (out[key] ||= {});
    for (const field of MEAL_DAY_FIELDS) {
      if (!isObj(old[field])) continue;
      for (const [dayId, dayMap] of Object.entries(old[field])) {
        const to = legacyDayToNew(oldKey, dayId);
        if (!to) continue;
        moved += fillDayMap(ensure(to.weekKey), field, to.dayId, dayMap);
      }
    }
    // Week-wide fields go with the Saturday week that holds most of the old week.
    const main = ensure(mainKey);
    if (!main.notes && old.notes) main.notes = old.notes;
    for (const list of ["manualGroceries", "skippedGroceryKeys"]) {
      if (Array.isArray(old[list]) && old[list].length) main[list] = [...new Set([...(Array.isArray(main[list]) ? main[list] : []), ...old[list]])];
    }
    if (old.defaultMealEntriesApplied) main.defaultMealEntriesApplied = true;
    if (main.mealPlanView === undefined && old.mealPlanView) main.mealPlanView = old.mealPlanView;
  }
  return { plans: out, moved };
}

// ── Task and exercise plans: state.doPlans / playPlans { [weekKey]: { [dayId]: [task], __skippedRecurring: { [dayId]: [id] }, __active } } ──
// Tasks keep their ids; a task already in the target week (any day) isn't added again,
// and a tombstoned id isn't brought back. A make-ahead task's weekKey/sourceMealDay
// (pointing at its meal) moves with the meal.
export function migrateTaskForWeek(task) {
  if (!isObj(task) || !task.weekKey || !isLegacyWeekKey(task.weekKey)) return task;
  const next = { ...task };
  if (task.sourceMealDay) {
    const to = legacyDayToNew(task.weekKey, task.sourceMealDay);
    if (to) { next.weekKey = to.weekKey; next.sourceMealDay = to.dayId; return next; }
  }
  next.weekKey = addDaysKey(task.weekKey, 1);
  return next;
}

export function migrateDayPlans(plans, { tombstoned = null } = {}) {
  if (!isObj(plans)) return { plans, moved: 0 };
  const legacyKeys = Object.keys(plans).filter(isLegacyWeekKey).sort();
  if (!legacyKeys.length) return { plans, moved: 0 };
  const dead = tombstoned ? new Set([...tombstoned].map(String)) : null;
  const out = {};
  for (const [k, v] of Object.entries(plans)) {
    if (isLegacyWeekKey(k)) continue;
    out[k] = structuredClone(v);
  }
  let moved = 0;
  for (const oldKey of legacyKeys) {
    const old = plans[oldKey];
    if (!isObj(old)) continue;
    for (const [dayId, tasks] of Object.entries(old)) {
      if (!Array.isArray(tasks)) continue;
      const to = legacyDayToNew(oldKey, dayId);
      if (!to) continue;
      const week = (out[to.weekKey] ||= {});
      const present = new Set(Object.values(week).filter(Array.isArray).flat().map((t) => String(t?.id)));
      const list = Array.isArray(week[to.dayId]) ? week[to.dayId] : (week[to.dayId] = []);
      for (const task of tasks) {
        if (!task || task.id == null) continue;
        const id = String(task.id);
        if (present.has(id) || (dead && dead.has(id))) continue;
        list.push(migrateTaskForWeek(task));
        present.add(id);
        moved += 1;
      }
    }
    if (isObj(old.__skippedRecurring)) {
      for (const [dayId, ids] of Object.entries(old.__skippedRecurring)) {
        const to = legacyDayToNew(oldKey, dayId);
        if (!to || !Array.isArray(ids) || !ids.length) continue;
        const week = (out[to.weekKey] ||= {});
        week.__skippedRecurring = isObj(week.__skippedRecurring) ? week.__skippedRecurring : {};
        week.__skippedRecurring[to.dayId] = [...new Set([...(week.__skippedRecurring[to.dayId] || []), ...ids])];
      }
    }
    if (old.__active) (out[addDaysKey(oldKey, 1)] ||= {}).__active = true;
  }
  // Make-ahead tasks in the Saturday weeks may still point at an old week.
  for (const week of Object.values(out)) {
    if (!isObj(week)) continue;
    for (const [dayId, tasks] of Object.entries(week)) {
      if (Array.isArray(tasks)) week[dayId] = tasks.map(migrateTaskForWeek);
    }
  }
  return { plans: out, moved };
}

// A flat task list (the backlog): fix make-ahead tasks' week/day pointers.
export function migrateTaskList(tasks) {
  return Array.isArray(tasks) ? tasks.map(migrateTaskForWeek) : tasks;
}

// ── The published-week archive: { [weekKey]: { weekKey, startDate, endDate, slots, combinedMealSections, … } } ──
// A snapshot of an old week stays one snapshot, moved to the Saturday week that holds
// most of it (its Friday dinner, the old "friday-start", is dropped from the copy —
// it belongs to the week before). Only re-keyed when that Saturday has no snapshot.
export function migratePublishedWeeks(archive) {
  if (!isObj(archive)) return archive;
  const keys = Object.keys(archive);
  if (!keys.some(isLegacyWeekKey)) return archive;
  const out = {};
  for (const k of keys) if (!isLegacyWeekKey(k)) out[k] = archive[k];
  for (const k of keys.filter(isLegacyWeekKey).sort()) {
    const snap = archive[k];
    const newKey = addDaysKey(k, 1);
    if (out[newKey] || !isObj(snap)) continue;
    const remap = (dayMaps) => {
      const res = {};
      for (const [dayId, v] of Object.entries(isObj(dayMaps) ? dayMaps : {})) {
        const to = legacyDayToNew(k, dayId);
        if (!to || to.weekKey !== newKey) continue;
        res[to.dayId] = { ...(res[to.dayId] || {}), ...v };
      }
      return res;
    };
    out[newKey] = {
      ...snap,
      weekKey: newKey,
      startDate: newKey,
      endDate: addDaysKey(newKey, 6),
      slots: remap(snap.slots),
      combinedMealSections: remap(snap.combinedMealSections),
    };
    delete out[newKey].rangeLabel; // recomputed from the new dates
  }
  return out;
}
