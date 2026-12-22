// Calendar sidebar helpers (owner, 2026-12-08). Pure: no DOM, no state access.
//
// - An event's colour follows its calendar. The colour saved on the event when
//   it was made is only a fallback, so recolouring a calendar recolours all its
//   events (before this, old events kept the colour they were saved with).
// - Events whose calendar is gone (or that have none) are grouped into one
//   "No calendar" sidebar row, so every colour on the grid has a row.
// - "Show only this calendar" turns one row on and every other row off.

export const NO_CALENDAR_KEY = "nocal";
// The app-data rows (Meal Plan, Exercise, Tasks, Birthdays, Bills) plus the
// "No calendar" row, all switched through state.planHiddenSources.
export const OVERLAY_KEYS = ["eat", "play", "do", "birthday", "finance", NO_CALENDAR_KEY];

export function eventDisplayColor(event, calendar, fallback) {
  return (calendar && calendar.color) || (event && event.color) || fallback;
}

// Events with no calendar, or whose calendar no longer exists.
export function eventsWithoutCalendar(planEvents, calendarSources) {
  const known = new Set((calendarSources || []).map((c) => c && c.id).filter(Boolean));
  return (Array.isArray(planEvents) ? planEvents : []).filter((e) => e && !(e.calendarId && known.has(e.calendarId)));
}

// The "No calendar" row: how many events, and the colour most of them carry.
export function noCalendarSummary(planEvents, calendarSources, fallback) {
  const list = eventsWithoutCalendar(planEvents, calendarSources);
  if (!list.length) return null;
  const counts = new Map();
  for (const e of list) {
    const c = String(e.color || fallback || "").toLowerCase();
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  let color = fallback, best = 0;
  for (const [c, n] of counts) if (c && n > best) { color = c; best = n; }
  return { count: list.length, color, missing: list.filter((e) => e.calendarId).length };
}

// Move every calendar-less event into a calendar (its colour follows from then on).
export function moveEventsWithoutCalendar(planEvents, calendarSources, target) {
  const without = new Set(eventsWithoutCalendar(planEvents, calendarSources).map((e) => e.id));
  return (planEvents || []).map((e) => (e && without.has(e.id)) ? { ...e, calendarId: target.id, color: target.color || e.color || null } : e);
}

// Show only one row. `keep` is { kind: "calendar" | "overlay" | "layer", id }.
// Returns the new lists; layers are returned as the keys to switch off/on so the
// caller can use its own layer setter (layers live in per-person state).
export function showOnlyPatch({ calendars = [], planCalendars = [], layers = [] }, keep) {
  const isCal = keep.kind === "calendar";
  const planHiddenSources = {};
  for (const k of OVERLAY_KEYS) planHiddenSources[k] = !(keep.kind === "overlay" && keep.id === k);
  return {
    calendars: calendars.map((c) => ({ ...c, enabled: isCal && c.id === keep.id })),
    planCalendars: planCalendars.map((c) => ({ ...c, enabled: isCal && c.id === keep.id })),
    planHiddenSources,
    layersOn: keep.kind === "layer" ? [keep.id] : [],
    layersOff: layers.filter((k) => !(keep.kind === "layer" && keep.id === k)),
  };
}

// Everything back on (layers are left as they are — they're opt-in per person).
export function showAllPatch({ calendars = [], planCalendars = [] }) {
  const planHiddenSources = {};
  for (const k of OVERLAY_KEYS) planHiddenSources[k] = false;
  return {
    calendars: calendars.map((c) => ({ ...c, enabled: true })),
    planCalendars: planCalendars.map((c) => ({ ...c, enabled: true })),
    planHiddenSources,
  };
}

export function anyRowOff({ calendars = [], planCalendars = [], planHiddenSources = {} }) {
  return [...calendars, ...planCalendars].some((c) => c && c.enabled === false)
    || OVERLAY_KEYS.some((k) => planHiddenSources && planHiddenSources[k]);
}
