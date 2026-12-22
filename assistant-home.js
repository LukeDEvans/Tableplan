// assistant-home.js — Liv as the app's home base (AI_ASSISTANT_DESIGN.md "Third
// round"; the owner, 2026-12-22). Pure: what needs the person, and the Liv line.
//
//   Needs you   everything waiting on the person, pinned at the top of the chat with a
//               count on the Liv button: a household question, a Duet card that needs
//               them, an Approve card, a check-in or job Liv finished that waits.
//   Liv line    one line on the landing page, only when something needs them or is
//               timely; otherwise nothing (the owner: not a return of Overview).
//
// The DOM is in assistant-home-ui.js; fetches are in app.js. Nothing here polls.

export const NEEDS_LIMIT = 20;

// Unread rows that wait on the person. Never asks for `sealed` (up to 600 KB): a row
// with a key_version is sealed, and the chat opens it (checkLivAway).
export function needsYouQuery() {
  return `assistant_inbox?read_at=is.null&or=(status.eq.needs_you,and(kind.eq.question,answered_at.is.null))&select=id,source,kind,ref,title,status,body,answers,answered_at,key_version,updated_at&order=updated_at.asc&limit=${NEEDS_LIMIT}`;
}

export const isSealedRow = (row) => row?.key_version != null;

// Rows, the Approve card on screen and an unanswered check-in → the tray's items.
//   confirm: { message } | null       checkin: { title, at } | null
export function needsYouItems({ rows = [], confirm = null, checkin = null } = {}) {
  const out = [];
  if (confirm?.message) out.push({ kind: "confirm", id: "confirm", title: String(confirm.message) });
  if (checkin?.title) out.push({ kind: "checkin", id: "checkin", title: String(checkin.title) });
  const seen = new Set();
  for (const row of rows) {
    if (!row?.id || seen.has(row.id)) continue;
    seen.add(row.id);
    if (row.kind === "question") { if (!row.answered_at) out.push({ kind: "question", id: row.id, title: String(row.title || "A question for you"), row }); continue; }
    if (row.status !== "needs_you") continue;
    out.push({ kind: isSealedRow(row) ? "away" : "card", id: row.id, title: String(row.title || "Needs you"), row });
  }
  return out;
}

export function countWords(n) {
  return n === 1 ? "1 thing needs you" : `${n} things need you`;
}

const minutes = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
export function clockWords(hhmm) {
  const t = minutes(hhmm);
  if (t == null) return "";
  const h = Math.floor(t / 60) % 24;
  return `${h % 12 || 12}:${String(t % 60).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}

const EVENT_SOON_MIN = 120;
const DINNER_FROM = 15 * 60;
const DINNER_TO = 19 * 60 + 30;
const THAW_FROM = 12 * 60;
const short = (s, n = 48) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };

// The line's text, or "" for no line.
//   now: { minutes }  (local, since midnight)     items: needsYouItems()
//   events: today's [{ title, startTime, allDay }]   openTasks: today's open titles
//   dinner: tonight's dinner name | ""              suggestion: top suggestion's title | ""
export function livLine({ items = [], nowMinutes = 0, events = [], openTasks = [], dinner = "", suggestion = "" } = {}) {
  const parts = [];
  const timely = timelyLine({ nowMinutes, events, openTasks, dinner });
  if (items.length === 1) parts.push(items[0].kind === "confirm" ? "Liv needs your OK" : short(items[0].title));
  else if (items.length) parts.push(countWords(items.length));
  if (timely) parts.push(timely);
  if (!parts.length && suggestion) parts.push(short(suggestion, 60));
  // Two parts at most, and only when both fit on one phone line.
  return parts.length === 2 && parts.join(" · ").length > 58 ? parts[0] : parts.join(" · ");
}

function timelyLine({ nowMinutes, events, openTasks, dinner }) {
  const next = (events || [])
    .filter((e) => e && !e.allDay && String(e.title || "").trim() && minutes(e.startTime) != null)
    .map((e) => ({ e, gap: minutes(e.startTime) - nowMinutes }))
    .filter(({ gap }) => gap >= 0 && gap <= EVENT_SOON_MIN)
    .sort((a, b) => a.gap - b.gap)[0];
  if (next) return `${short(next.e.title, 36)} at ${clockWords(next.e.startTime)}`;
  const thaw = nowMinutes >= THAW_FROM && (openTasks || []).find((t) => /\b(thaw|defrost)/i.test(String(t)));
  if (thaw) return short(thaw);
  if (dinner && nowMinutes >= DINNER_FROM && nowMinutes <= DINNER_TO) return `Dinner: ${short(dinner, 40)}`;
  return "";
}

// An unanswered check-in stays in the tray until the person writes back or skips it,
// at most until the next evening.
export const CHECKIN_KEEP_MS = 20 * 3600 * 1000;
export function liveCheckin(saved, now = Date.now()) {
  const at = Number(saved?.at) || 0;
  return saved?.title && at > 0 && now - at >= 0 && now - at < CHECKIN_KEEP_MS ? { title: String(saved.title), at } : null;
}

// Approvals answered while replaying a finished job: remembered per call, so if the app
// closes part-way the next replay doesn't ask (or do) the same thing twice.
export const ANSWERED_KEEP = 40;
export function rememberAnswered(map, callId, text) {
  const entries = Object.entries({ ...(map && typeof map === "object" ? map : {}), [callId]: String(text || "").slice(0, 2000) });
  return Object.fromEntries(entries.slice(-ANSWERED_KEEP));
}

// The newest change-log row whose Undo touches this task. count: how many changes that
// Undo takes back (several task changes made at once share one).
export function changeForTask(rows, taskId) {
  for (const row of Array.isArray(rows) ? rows : []) {
    const steps = row?.undo?.kind === "multi" ? row.undo.steps || [] : [row?.undo];
    if (!steps.some((s) => s?.id === taskId)) continue;
    // A move is two steps (take the copy away, put the old one back) but one change.
    return { id: row.id, count: steps.filter((s) => s?.kind !== "restoreTask").length };
  }
  return null;
}
