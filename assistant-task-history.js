// assistant-task-history.js — PURE: what the last weeks of tasks show, so Liv can help
// make the weekly list work (NIGHTLY_CHECKIN_DESIGN.md decision 6; the owner, 2026-12-22).
//
// Nothing new is recorded: the app keeps every past week in doPlans, so done, left
// undone, skipped and "done on another day than usual" are all read from there. What it
// can't know: a task done but never ticked, and a repeating task in a week nobody opened
// (no instance was made). So a pattern is a question for the person, never a verdict.

import { addDaysKey } from "./assistant-queries.js";

export const HISTORY_WEEKS = 12;
export const MISSED_WEEKS = 3;       // weeks running before it's worth raising
export const RAISE_AGAIN_DAYS = 14;  // the same pattern isn't raised again before this
export const BACKLOG_OLD_DAYS = 60;
export const BACKLOG_OLD_MIN = 5;

const DAY_ORDER = ["saturday", "sunday", "monday", "tuesday", "wednesday", "thursday", "friday"];
const DAY_WORD = Object.fromEntries(DAY_ORDER.map((d) => [d, d[0].toUpperCase() + d.slice(1)]));
const norm = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ").trim();
const short = (s) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > 80 ? `${t.slice(0, 79)}…` : t; };
const dayList = (ids) => ids.map((d) => DAY_WORD[d] || d).join(", ");

// → [{ key, title, recurring, usualDays, weeks: [{ week, status, days }] }], newest week
// first, finished weeks only. status: done | open | skipped.
export function taskHistory({ doPlans = {}, recurringTasks = [] } = {}, { currentWeek, weeks = HISTORY_WEEKS } = {}) {
  const rules = new Map((Array.isArray(recurringTasks) ? recurringTasks : []).filter((r) => r?.id && r.title).map((r) => [r.id, r]));
  const from = currentWeek ? addDaysKey(currentWeek, -7 * weeks) : "";
  const keys = Object.keys(doPlans || {}).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k) && (!currentWeek || (k < currentWeek && k >= from))).sort().reverse();
  const items = new Map();
  const at = (key, title, rule) => {
    if (!items.has(key)) items.set(key, { key, title: short(title), recurring: Boolean(rule), usualDays: rule?.dayIds || [], weeks: [] });
    return items.get(key);
  };
  for (const week of keys) {
    const days = doPlans[week] || {};
    const seen = new Map(); // item key → { done, open, days }
    for (const day of DAY_ORDER) {
      for (const t of Array.isArray(days[day]) ? days[day] : []) {
        const title = String(t?.title || "").trim();
        if (!title) continue;
        const rule = t.recurringTaskId ? rules.get(t.recurringTaskId) : null;
        const key = rule ? `r:${rule.id}` : `t:${norm(title)}`;
        at(key, rule?.title || title, rule);
        const s = seen.get(key) || { done: 0, open: 0, days: [] };
        if (t.done) s.done += 1; else s.open += 1;
        s.days.push(day);
        seen.set(key, s);
      }
    }
    for (const [key, s] of seen) items.get(key).weeks.push({ week, status: s.done && !s.open ? "done" : s.done ? "part" : "open", days: s.days });
    // A repeating task the person skipped that week (removed from the day).
    for (const [day, ids] of Object.entries(days.__skippedRecurring || {})) {
      for (const id of Array.isArray(ids) ? ids : []) {
        const rule = rules.get(id);
        if (!rule || seen.has(`r:${id}`)) continue;
        seen.set(`r:${id}`, { done: 0, open: 0, days: [day] });
        at(`r:${id}`, rule.title, rule).weeks.push({ week, status: "skipped", days: [day] });
      }
    }
  }
  return [...items.values()];
}

// How many of the newest weeks in a row match, with no week missing in between.
function streak(weeks, test) {
  let n = 0;
  for (let i = 0; i < weeks.length; i++) {
    if (!test(weeks[i]) || (i && weeks[i].week !== addDaysKey(weeks[i - 1].week, -7))) break;
    n += 1;
  }
  return n;
}

// Patterns worth asking about, the strongest first. `raised`: { key: "YYYY-MM-DD" } of
// what earlier check-ins brought up.
export function taskPatterns(data = {}, { currentWeek, today, raised = {} } = {}) {
  const out = [];
  const history = taskHistory(data, { currentWeek });
  for (const item of history) {
    // Only what was still going on last week: an old run that ended isn't news.
    if (currentWeek && item.weeks[0]?.week !== addDaysKey(currentWeek, -7)) continue;
    const missed = streak(item.weeks, (w) => w.status === "open");
    const skipped = streak(item.weeks, (w) => w.status === "skipped");
    if (missed >= MISSED_WEEKS) out.push({ key: `missed:${item.key}`, weight: missed, text: `"${item.title}"${item.recurring ? ` (repeats: ${dayList(item.usualDays)})` : ""} hasn't been ticked off for ${missed} weeks running.` });
    else if (skipped >= MISSED_WEEKS) out.push({ key: `skipped:${item.key}`, weight: skipped, text: `"${item.title}" (repeats: ${dayList(item.usualDays)}) has been skipped ${skipped} weeks running.` });
    else if (item.recurring && item.usualDays.length === 1) {
      const last = item.weeks.filter((w) => w.status !== "skipped").slice(0, 4);
      const other = last[0]?.days[0];
      if (last.length >= 3 && other && other !== item.usualDays[0] && last.filter((w) => w.days[0] === other).length >= 3) {
        out.push({ key: `moved:${item.key}:${other}`, weight: 2, text: `"${item.title}" is set for ${dayList(item.usualDays)} but keeps ending up on ${DAY_WORD[other]}.` });
      }
    }
  }
  if (today) {
    const cut = addDaysKey(today, -BACKLOG_OLD_DAYS);
    const old = (Array.isArray(data.doBacklog) ? data.doBacklog : [])
      .filter((t) => t && !t.done && String(t.title || "").trim() && /^\d{4}-\d{2}-\d{2}/.test(String(t.createdAt || "")) && String(t.createdAt).slice(0, 10) <= cut)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    if (old.length >= BACKLOG_OLD_MIN) out.push({ key: "backlog", weight: 1, text: `${old.length} backlog tasks have waited more than two months, the oldest: ${old.slice(0, 3).map((t) => `"${short(t.title)}"`).join(", ")}.` });
  }
  const cutoff = today ? addDaysKey(today, -RAISE_AGAIN_DAYS) : "";
  return out.filter((p) => !(raised?.[p.key] && raised[p.key] > cutoff)).sort((a, b) => b.weight - a.weight);
}

export function formatTaskHistory(data, { currentWeek, today, weeks = HISTORY_WEEKS } = {}) {
  const items = taskHistory(data, { currentWeek, weeks });
  const lines = [`TASK HISTORY — the last ${weeks} finished weeks (read from the task list; a task done but never ticked shows as not done)`];
  const count = (i, s) => i.weeks.filter((w) => w.status === s).length;
  const line = (i) => `  - ${i.title}${i.recurring ? ` [repeats: ${dayList(i.usualDays)}]` : ""}: done ${count(i, "done")} of ${i.weeks.length} week${i.weeks.length === 1 ? "" : "s"}${count(i, "part") ? `, partly ${count(i, "part")}` : ""}${count(i, "skipped") ? `, skipped ${count(i, "skipped")}` : ""}`;
  const rec = items.filter((i) => i.recurring);
  const rest = items.filter((i) => !i.recurring).sort((a, b) => b.weeks.length - a.weeks.length).slice(0, 25);
  lines.push(rec.length ? `REPEATING:\n${rec.map(line).join("\n")}` : "REPEATING: none.");
  if (rest.length) lines.push(`OTHERS:\n${rest.map(line).join("\n")}`);
  const pats = taskPatterns(data, { currentWeek, today });
  lines.push(pats.length ? `PATTERNS:\n${pats.map((p) => `  - ${p.text}`).join("\n")}` : "PATTERNS: nothing stands out.");
  return lines.join("\n\n");
}

// What a check-in run raised, kept on its job so the same thing isn't asked nightly.
export function nextRaised(raised, keys, today) {
  const cutoff = addDaysKey(today, -RAISE_AGAIN_DAYS);
  const kept = Object.entries(raised && typeof raised === "object" ? raised : {}).filter(([, d]) => typeof d === "string" && d > cutoff);
  return Object.fromEntries([...kept, ...keys.map((k) => [String(k).slice(0, 200), today])].slice(-50));
}
