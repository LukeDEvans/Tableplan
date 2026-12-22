// Combined calendars (CALENDAR_COMBINE_DESIGN.md, the owner 2026-12-02): one calendar
// fed by several outside links (e.g. every AMiON schedule the partner gets). Pure:
// parsed feeds in, one merged event list out.
//
// Rules (the owner's decisions):
//   • A shift that appears in more than one link shows once (same date, start,
//     end and title, ignoring case and spacing).
//   • When links disagree about the same shift — same day and title, times that
//     overlap but differ — BOTH are kept and marked as a conflict, each naming
//     the link it came from.
//   • A link that has failed for 3 days, or has nothing from today on, is
//     "Ended": its past events stay, and the calendar's Links list offers to
//     remove it.

import { shortTimeRange } from "./time-label.js";

const DAY_MS = 86400000;
export const ENDED_FAILING_DAYS = 3;

const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
const minutes = (t) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

// The key two copies of the same event share.
export function eventSameKey(e) {
  return [e.date, e.allDay ? "all" : `${e.startTime || ""}-${e.endTime || ""}`, norm(e.title),
    e.recurrence ? JSON.stringify(e.recurrence) : ""].join("|");
}

function overlaps(a, b) {
  if (a.allDay || b.allDay || a.recurrence || b.recurrence) return false;
  const as = minutes(a.startTime), bs = minutes(b.startTime);
  if (as === null || bs === null) return false;
  const ae = minutes(a.endTime) ?? as + 1, be = minutes(b.endTime) ?? bs + 1;
  const aEnd = ae <= as ? ae + 1440 : ae, bEnd = be <= bs ? be + 1440 : be; // overnight
  return as < bEnd && bs < aEnd;
}

// feeds: [{ linkId, label, events: [parsed ICS events] }], in the calendar's
// link order. Returns events with each uid made unique to its link, a
// `linkLabel`, and `conflict` + `conflictWith` on disagreeing copies.
export function combineFeedEvents(feeds) {
  const out = [];
  const byKey = new Set();
  for (const feed of Array.isArray(feeds) ? feeds : []) {
    for (const raw of Array.isArray(feed?.events) ? feed.events : []) {
      const key = eventSameKey(raw);
      if (byKey.has(key)) continue; // a repeat from another link
      byKey.add(key);
      out.push({ ...raw, uid: `${feed.linkId}~${raw.uid}`, linkId: feed.linkId, linkLabel: feed.label || "" });
    }
  }
  // Disagreements: same day + title from different links, overlapping times.
  const groups = new Map();
  for (const e of out) {
    const k = `${e.date}|${norm(e.title)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (a.linkId === b.linkId || !overlaps(a, b)) continue;
      for (const [x, y] of [[a, b], [b, a]]) {
        x.conflict = true;
        x.conflictWith = [...new Set([...(x.conflictWith || []), `${shortTimeRange(y.startTime, y.endTime)} (${y.linkLabel})`])];
      }
    }
  }
  for (const e of out) {
    if (!e.conflict) continue;
    const note = `${CONFLICT_NOTE}this copy is from ${e.linkLabel}; also ${e.conflictWith.join(", ")}.`;
    e.notes = e.notes ? `${note}\n\n${e.notes}` : note;
    e.title = CONFLICT_MARK + e.title; // seen on the grid, the day list and the Meal Plan
  }
  return out;
}

export const CONFLICT_MARK = "⚠ ";
const CONFLICT_NOTE = "Differs between links: ";

// A combined event back to the link's own copy (for re-combining from the cache
// when a link fails to answer this time).
export function uncombineEvent(e) {
  const { conflict, conflictWith, linkId, linkLabel, ...rest } = e || {};
  const prefix = `${linkId}~`;
  const uid = String(rest.uid || "");
  let notes = String(rest.notes || "");
  if (notes.startsWith(CONFLICT_NOTE)) notes = notes.replace(/^[^\n]*(\n\n)?/, "");
  const title = String(rest.title || "");
  return { ...rest, uid: uid.startsWith(prefix) ? uid.slice(prefix.length) : uid, title: conflict && title.startsWith(CONFLICT_MARK) ? title.slice(CONFLICT_MARK.length) : title, notes };
}

// Does this link still have anything today or later? `today` is "YYYY-MM-DD".
export function hasFutureEvents(events, today) {
  return (Array.isArray(events) ? events : []).some((e) => e.recurrence || String(e.endDate || e.date || "") >= today);
}

// A link's state from what this device has seen of it:
//   status: { okAt, failingSince, lastEvents } (times in ms)
// → "ok" | "failing" | "ended".
export function linkState(status, { now = Date.now(), today } = {}) {
  if (!status) return "ok";
  if (status.failingSince && now - status.failingSince >= ENDED_FAILING_DAYS * DAY_MS) return "ended";
  if (status.okAt && Array.isArray(status.lastEvents) && today && !hasFutureEvents(status.lastEvents, today)) return "ended";
  return status.failingSince ? "failing" : "ok";
}

// A readable default name for a link: AMiON links get "AMiON 7.1500"-style
// labels (their Vcal id), anything else its host.
export function defaultLinkLabel(url, index = 0) {
  try {
    const u = new URL(url);
    if (/amion\.com$/i.test(u.hostname)) {
      const v = u.searchParams.get("Vcal") || u.searchParams.get("vcal");
      return v ? `AMiON ${v}` : "AMiON";
    }
    return u.hostname.replace(/^www\./, "");
  } catch { return `Link ${index + 1}`; }
}
