// The iPhone calendar widget's data (owner, 2026-12-03). The app writes one small
// snapshot per view (Personal, Household, Business) into the keychain group it
// shares with the widget extension (LivWidget plugin → WidgetSnapshotStore.swift);
// the widget only ever reads it. No network, no Supabase reads from the widget.
//
// Pure: the calendar's own merged events for a range come in through
// `eventsForRange(startKey, endKey)` (app.js getPlanEventsForRange — the same
// list the Calendar draws), the clock through `now`.

import { shortTimeRange } from "./time-label.js";

export const WIDGET_SNAPSHOT_VERSION = 1;
export const WIDGET_DAYS = 14; // today + 13
export const WIDGET_MAX_PER_DAY = 12;

// What a glance at the calendar is for: events and open tasks. Meals, logged
// workouts and bills are app data the Calendar can overlay, but they'd crowd a
// widget (a meal on every day), so they stay off it.
const SKIP_SOURCES = new Set(["eat", "play", "finance", "watch"]);

function pad(n) { return String(n).padStart(2, "0"); }

export function localDayKey(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function addDays(d, n) {
  const out = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  out.setDate(out.getDate() + n);
  return out;
}

const TIME = /^\d{2}:\d{2}$/;

// One event → the widget's row, or null to leave it off.
export function widgetItem(ev) {
  if (!ev || typeof ev !== "object") return null;
  if (SKIP_SOURCES.has(ev.source)) return null;
  if (ev.isTask && ev.done) return null;
  const title = String(ev.title || "").trim();
  if (!title) return null;
  const start = TIME.test(ev.startTime || "") ? ev.startTime : null;
  const timed = !ev.allDay && Boolean(start);
  const end = timed && TIME.test(ev.endTime || "") ? ev.endTime : null;
  const item = {
    id: String(ev.occurrenceOf || ev.id || title).slice(0, 200),
    t: title.slice(0, 120),
    a: !timed,
    s: timed ? start : null,
    e: end,
    r: timed ? shortTimeRange(start, end) : "",
    c: /^#[0-9a-f]{6}$/i.test(ev.color || "") ? ev.color.toLowerCase() : null,
    k: String(ev.calendarName || "").slice(0, 60),
  };
  if (ev.isTask) item.task = true;
  // Only an event the Calendar can open in its own editor gets tapped through to it.
  if (ev.source === "personal" || ev.source === "layer") item.open = true;
  return item;
}

function rowOrder(a, b) {
  if (a.a !== b.a) return a.a ? -1 : 1; // all-day first, as in the Calendar
  if (!a.a && a.s !== b.s) return a.s < b.s ? -1 : 1;
  return a.t.localeCompare(b.t);
}

// → { v, view, label, at, days: [{ d, items: [...] }] }
export function buildWidgetSnapshot({ view, label, now = new Date(), eventsForRange, days = WIDGET_DAYS }) {
  const first = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startKey = localDayKey(first);
  const endKey = localDayKey(addDays(first, days - 1));
  let events = [];
  try { events = eventsForRange(startKey, endKey) || []; } catch { events = []; }
  const byDay = new Map();
  for (let i = 0; i < days; i++) byDay.set(localDayKey(addDays(first, i)), []);
  const seen = new Set();
  for (const ev of events) {
    const day = byDay.get(ev?.date);
    if (!day) continue;
    const item = widgetItem(ev);
    if (!item) continue;
    const key = `${ev.date}|${item.id}|${item.s || ""}|${item.t}`;
    if (seen.has(key)) continue;
    seen.add(key);
    day.push(item);
  }
  return {
    v: WIDGET_SNAPSHOT_VERSION,
    view: String(view || ""),
    label: String(label || ""),
    at: now.toISOString(),
    days: [...byDay.entries()].map(([d, items]) => ({ d, items: items.sort(rowOrder).slice(0, WIDGET_MAX_PER_DAY) })),
  };
}

// The same snapshot apart from when it was made — so the app only rewrites the
// keychain item (and asks iOS to redraw the widget) when something changed.
export function snapshotFingerprint(snap) {
  return JSON.stringify({ ...snap, at: undefined });
}

// liv-widget://open?view=household&date=2026-12-03[&event=<id>] → { view, date, event }
export function parseWidgetUrl(url) {
  try {
    const u = new URL(String(url || ""));
    if (u.protocol !== "liv-widget:") return null;
    // The Lock Screen sailboat (owner, 2026-12-04): liv-widget://home → the landing page.
    if (u.hostname === "home") return { home: true, view: "", date: "", event: "" };
    // The Lock Screen weather (2026-12-05): liv-widget://weather → the Weather page.
    if (u.hostname === "weather") return { weather: true, view: "", date: "", event: "" };
    // Siri: "Write an email with Liv" (SIRI_DESIGN.md): liv-widget://compose → a new message.
    if (u.hostname === "compose") return { compose: true, view: "", date: "", event: "" };
    // A timer's Live Activity (2026-12-13): liv-widget://clock → Clock's Timers.
    if (u.hostname === "clock") return { clock: true, view: "", date: "", event: "" };
    // Talk to / Chat with Liv (AI_ASSISTANT_DESIGN.md #27): the Control Center and
    // Lock Screen buttons, the Action Button / Siri shortcut and the Home Screen
    // widget open liv-widget://liv (chat) or liv-widget://liv?mode=talk (listening).
    if (u.hostname === "liv") return { liv: u.searchParams.get("mode") === "talk" ? "talk" : "chat", view: "", date: "", event: "" };
    const date = u.searchParams.get("date") || "";
    return {
      view: u.searchParams.get("view") || "",
      date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : "",
      event: u.searchParams.get("event") || "",
    };
  } catch { return null; }
}
