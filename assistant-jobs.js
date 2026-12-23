import { fenceData } from "./assistant-fence.js";
// assistant-jobs.js — Liv's standing jobs (AI_ASSISTANT_DESIGN.md decision #28:
// "Schedules and triggers. Created by asking Liv; listed under Settings › Liv › Jobs
// to pause, edit or delete … All confirmation rules still apply … Their cost counts
// toward the creator's share").
//
// A timed job runs on chosen days at a time of day in the person's time zone. The
// gateway (liv-assistant) runs it with the server tools only; anything that needs the
// person's OK stops the run and waits in their chat as a "needs your OK" card (the
// same path as a reply finished while the app was away, #29).
//
// Pure: schedules, next run times (time zones and daylight saving via Intl), the
// words shown, and the prompt a run starts from. No network, no DOM.

export const JOB_LIMITS = Object.freeze({ perPerson: 10, title: 80, instruction: 2000 });
export const DEFAULT_TZ = "America/Chicago";
export const DAY_KEYS = Object.freeze(["sun", "mon", "tue", "wed", "thu", "fri", "sat"]);
const DAY_WORDS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_NAMES = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];

const clean = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export function validTimeZone(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: String(tz) }); return Boolean(tz); } catch { return false; }
}

// Days from what a model or a person gives: ["mon","fri"], "weekdays", "every day",
// "weekends", "Friday", [5]. → sorted unique numbers 0–6 (0 = Sunday), or null.
export function parseDays(input) {
  const out = new Set();
  const add = (v) => {
    if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 6) { out.add(v); return; }
    const t = String(v ?? "").toLowerCase().trim();
    if (!t) return;
    if (/^(every ?day|daily|all|each day)$/.test(t)) { for (let i = 0; i < 7; i++) out.add(i); return; }
    if (/^week ?days?$/.test(t)) { for (let i = 1; i <= 5; i++) out.add(i); return; }
    if (/^week ?ends?$/.test(t)) { out.add(0); out.add(6); return; }
    const i = DAY_KEYS.findIndex((k) => t.startsWith(k));
    if (i >= 0) out.add(i);
  };
  if (Array.isArray(input)) input.forEach(add);
  else String(input ?? "").split(/[,/&]|\band\b/).forEach(add);
  return out.size ? [...out].sort((a, b) => a - b) : null;
}

// "18:30", "6:30pm", "noon", "7 am" → "HH:MM", or null.
export function parseTime(input) {
  const t = String(input ?? "").toLowerCase().replace(/\s+/g, "").replace(/\./g, "");
  if (t === "noon") return "12:00";
  if (t === "midnight") return "00:00";
  const m = /^(\d{1,2})(?::(\d{2}))?(am|pm)?$/.exec(t);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (min > 59) return null;
  if (m[3]) { if (h < 1 || h > 12) return null; h = (h % 12) + (m[3] === "pm" ? 12 : 0); }
  if (h > 23) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

// → { days, time } or { error }.
export function normalizeSchedule({ days, time } = {}) {
  const d = parseDays(days);
  if (!d) return { error: "Say which days (e.g. Fridays, weekdays, every day)." };
  const t = parseTime(time);
  if (!t) return { error: "Say what time (e.g. 12:00 or 6:30pm)." };
  return { days: d, time: t };
}

// The job as stored, from what a model or the settings screen gives. → { job } or { error }.
// A job that watches a calendar (input.calendar, or schedule.watch) is an event job.
export function normalizeJob(input = {}) {
  const title = clean(input.title, JOB_LIMITS.title);
  if (title.length < 2) return { error: "Give the job a short name." };
  const instruction = String(input.instruction ?? "").trim().slice(0, JOB_LIMITS.instruction);
  if (instruction.length < 5) return { error: "Say what the job should do." };
  const watchName = clean(input.calendar ?? (input.schedule?.watch === "calendar" ? input.schedule.calendar : ""), 80);
  if (watchName) {
    const view = ["personal", "household", "business"].includes(input.view ?? input.schedule?.view) ? (input.view ?? input.schedule.view) : "household";
    const tz = validTimeZone(input.tz) ? String(input.tz) : DEFAULT_TZ;
    return { job: { title, instruction, kind: "event", schedule: { watch: "calendar", calendar: watchName, view }, tz } };
  }
  const schedule = normalizeSchedule(input.schedule || input);
  if (schedule.error) return { error: schedule.error };
  const tz = validTimeZone(input.tz) ? String(input.tz) : DEFAULT_TZ;
  // A nightly check-in (assistant-checkin.js) keeps its settings through every edit.
  const checkin = input.checkin ?? input.schedule?.checkin;
  const keep = checkin && typeof checkin === "object" ? { checkin } : {};
  return { job: { title, instruction, kind: "time", schedule: { days: schedule.days, time: schedule.time, ...keep }, tz } };
}

// The local wall-clock parts of an instant in a time zone.
function partsIn(tz, ms) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short" });
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute), s: Number(p.second), wd: DAY_WORDS.indexOf(p.weekday) };
}
// The instant a local wall-clock time happens in a time zone (DST-aware; a time that
// doesn't exist in the spring-forward gap lands just after it).
export function zonedTime(tz, y, mo, d, h, mi) {
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const p = partsIn(tz, guess);
    const seen = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi);
    const diff = want - seen;
    if (!diff) break;
    guess += diff;
  }
  return guess;
}

// The next run strictly after `fromMs`. → ms, or null for a schedule with no days.
export function nextRunAt(schedule, tz = DEFAULT_TZ, fromMs = Date.now()) {
  const days = parseDays(schedule?.days);
  const time = parseTime(schedule?.time);
  if (!days || !time) return null;
  const zone = validTimeZone(tz) ? tz : DEFAULT_TZ;
  const [h, mi] = time.split(":").map(Number);
  const today = partsIn(zone, fromMs);
  for (let i = 0; i < 8; i++) {
    // Calendar arithmetic on the local date (noon UTC keeps it clear of DST edges).
    const day = new Date(Date.UTC(today.y, today.mo - 1, today.d + i, 12));
    if (!days.includes(day.getUTCDay())) continue;
    const at = zonedTime(zone, day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, mi);
    if (at > fromMs) return at;
  }
  return null;
}

// "Fridays at 12:00 PM", "Weekdays at 7:30 AM", "Every day at 6:00 PM",
// "When Partner Work changes".
export function scheduleText(schedule) {
  if (schedule?.watch === "calendar") return `When ${schedule.calendar || "a calendar"} changes`;
  const days = parseDays(schedule?.days) || [];
  const time = parseTime(schedule?.time);
  const key = days.join(",");
  const when = key === "0,1,2,3,4,5,6" ? "Every day" : key === "1,2,3,4,5" ? "Weekdays" : key === "0,6" ? "Weekends"
    : days.length === 1 ? DAY_NAMES[days[0]] : days.map((d) => DAY_WORDS[d]).join(", ");
  if (!time) return when;
  const [h, m] = time.split(":").map(Number);
  return `${when} at ${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

// What a run starts from: a user turn the model reads. The instruction is the
// person's own words (they set the job up); the rules keep the run inside #18.
export function jobPrompt(job, nowMs = Date.now()) {
  const tz = validTimeZone(job?.tz) ? job.tz : DEFAULT_TZ;
  const when = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(nowMs));
  return [
    `STANDING JOB "${clean(job?.title, JOB_LIMITS.title)}" — set up by the person to run ${job?.schedule?.watch === "calendar" ? scheduleText(job.schedule).replace(/^When/, "when") : `${scheduleText(job?.schedule)} (${tz})`}. It's ${when} now; they may not be looking at the app.`,
    "",
    "Do this:",
    String(job?.instruction || "").slice(0, JOB_LIMITS.instruction),
    "",
    "How a standing job runs: use your tools to look things up and do the work. You can't ask the person questions mid-run — if something needs their OK (spending, deleting, Finance, shared Household changes), call the tool anyway: it will wait for them as an Approve card. Never check out or pay for anything. End with a short summary of what you did and anything they should look at.",
  ].join("\n");
}

// ── Event jobs: "when Partner Work changes" ───────────────────────────────────────
// The runner looks every EVENT_CHECK_MS: it fetches the calendar's links, takes the
// events in the next WATCH_DAYS days, and compares them with the last look. The
// model runs only when something changed; the first look just remembers.
export const EVENT_CHECK_MS = 2 * 3600 * 1000;
export const WATCH_DAYS = 21;
const WATCH_MAX = 300;

// Today's date (YYYY-MM-DD) in a time zone.
export function dateIn(tz, ms = Date.now()) {
  const p = partsIn(validTimeZone(tz) ? tz : DEFAULT_TZ, ms);
  return `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}
const addDays = (key, n) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const clock = (t) => {
  if (!/^\d{2}:\d{2}$/.test(String(t || ""))) return "";
  const [h, m] = t.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const dayText = (key) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
};

// Events (calendar/ics.mjs parsePlanIcs shape) → { key: line } for the window.
// One-off events only by date; a repeating one by its first date and rule.
export function calendarSnapshot(events = [], { from, days = WATCH_DAYS } = {}) {
  const to = addDays(from, days);
  const out = {};
  for (const e of Array.isArray(events) ? events : []) {
    if (!e?.date || !e.title) continue;
    const last = e.endDate || e.date;
    if (!e.recurrence && (last < from || e.date > to)) continue;
    if (e.recurrence && e.recurrence.until && e.recurrence.until < from) continue;
    const time = e.allDay || !e.startTime ? "all day" : `${clock(e.startTime)}${e.endTime ? `–${clock(e.endTime)}` : ""}`;
    const span = e.endDate && e.endDate !== e.date ? ` to ${dayText(e.endDate)}` : "";
    const line = `${dayText(e.date)}${span} · ${time} · ${clean(e.title, 120)}${e.recurrence ? " (repeats)" : ""}`;
    out[`${e.uid || e.title}|${e.recurrence ? "r" : e.date}`] = line;
    if (Object.keys(out).length >= WATCH_MAX) break;
  }
  return out;
}

// → { added: [line], removed: [line], changed: [[before, after]] }
export function diffSnapshots(prev = {}, next = {}) {
  const added = [];
  const removed = [];
  const changed = [];
  for (const [k, v] of Object.entries(next)) {
    if (!(k in prev)) added.push(v);
    else if (prev[k] !== v) changed.push([prev[k], v]);
  }
  for (const [k, v] of Object.entries(prev)) if (!(k in next)) removed.push(v);
  return { added, removed, changed };
}
export function diffEmpty(d) { return !d.added.length && !d.removed.length && !d.changed.length; }

export function diffText(d, calendarName = "The calendar") {
  const lines = [`${calendarName} changed (next ${WATCH_DAYS} days):`];
  for (const v of d.added.slice(0, 30)) lines.push(`+ Added: ${v}`);
  for (const v of d.removed.slice(0, 30)) lines.push(`- Removed: ${v}`);
  for (const [a, b] of d.changed.slice(0, 30)) lines.push(`~ Changed: ${a} → ${b}`);
  return lines.join("\n");
}

// What an event job's run starts from.
export function eventJobPrompt(job, changeText, nowMs = Date.now()) {
  return `${jobPrompt(job, nowMs)}\n\nWhat set it off:\n${fenceData(changeText, { source: "the calendar feed", max: 6000 })}`;
}

// Status words for the Jobs list.
export const JOB_STATUS_WORDS = Object.freeze({ done: "Done", needs_you: "Waiting for your OK", failed: "Didn't finish", skipped: "Skipped" });
