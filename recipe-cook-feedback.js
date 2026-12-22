// recipe-cook-feedback.js — how a dinner went, per person, kept on the recipe's cook
// log (NIGHTLY_CHECKIN_DESIGN.md; the owner, 2026-12-20: "both of us, each with our own"
// check-in, and each person's answer kept separately on the recipe).
//
// A cook-log entry (recipes-ui.js normalizeCookLog) gains `feedback`:
//   [{ person: "the owner", verdict: "make_again" | "fine" | "not_again", note, at }]
// One entry per cooked date; a second person's answer joins the same entry, and a
// person answering again replaces their own line.
//
// Pure: shared by the app (recipes-ui.js) and liv-mcp's log_cook_feedback.

export const VERDICTS = Object.freeze({ make_again: "Make again", fine: "It was fine", not_again: "Not again" });
const LIMITS = { person: 40, note: 600, people: 8 };
const clean = (v, max) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export function normalizeFeedback(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const f of list) {
    const person = clean(f?.person, LIMITS.person);
    const verdict = f?.verdict in VERDICTS ? f.verdict : "";
    const note = clean(f?.note, LIMITS.note);
    if (!person || (!verdict && !note)) continue;
    const key = person.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ person, verdict, note, at: typeof f?.at === "string" ? f.at : "" });
    if (out.length >= LIMITS.people) break;
  }
  return out;
}

// The date (YYYY-MM-DD) a cook-log entry is for. An entry made by a check-in keeps
// `date`; one from the Cook screen has only `cookedAt` (an ISO time).
export function entryDate(entry, timeZone = "America/Chicago") {
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(entry?.date || ""))) return entry.date;
  const t = Date.parse(entry?.cookedAt || "");
  if (!Number.isFinite(t)) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
}

// The cook log with this person's answer for `date` added (or replaced).
// → { log, entryId }
export function addCookFeedback(cookLog, { date, person, verdict, note = "", at, newId }) {
  const log = Array.isArray(cookLog) ? cookLog.map((e) => ({ ...e })) : [];
  const line = normalizeFeedback([{ person, verdict, note, at }])[0];
  if (!line) return { log, entryId: null };
  let entry = log.find((e) => entryDate(e) === date);
  if (!entry) {
    // 18:00 UTC is noon in Central time: the same local day across the US.
    entry = { id: newId("log"), date, cookedAt: `${date}T18:00:00.000Z`, notes: "", servings: 1, durationSeconds: 0, photoUrl: "", feedback: [] };
    log.unshift(entry);
  }
  const others = normalizeFeedback(entry.feedback).filter((f) => f.person.toLowerCase() !== line.person.toLowerCase());
  entry.feedback = [...others, line];
  if (!entry.date) entry.date = date;
  return { log, entryId: entry.id };
}

// This person's answer for `date`, or null.
export function feedbackFor(cookLog, date, person) {
  const want = clean(person, LIMITS.person).toLowerCase();
  for (const e of Array.isArray(cookLog) ? cookLog : []) {
    if (entryDate(e) !== date) continue;
    const f = normalizeFeedback(e.feedback).find((x) => x.person.toLowerCase() === want);
    if (f) return f;
  }
  return null;
}

// "The owner: Make again — needed more salt" for one feedback line.
export function feedbackText(f) {
  const verdict = VERDICTS[f?.verdict] || "";
  return `${clean(f?.person, LIMITS.person)}: ${[verdict, clean(f?.note, LIMITS.note)].filter(Boolean).join(" — ")}`;
}

// Each person's latest verdict across the log (newest entry first). → [{ person, verdict, date }]
export function latestVerdicts(cookLog) {
  const entries = (Array.isArray(cookLog) ? cookLog : []).slice().sort((a, b) => Date.parse(b?.cookedAt || 0) - Date.parse(a?.cookedAt || 0));
  const out = new Map();
  for (const e of entries) {
    for (const f of normalizeFeedback(e.feedback)) {
      const k = f.person.toLowerCase();
      if (!out.has(k) && f.verdict) out.set(k, { person: f.person, verdict: f.verdict, date: entryDate(e) });
    }
  }
  return [...out.values()];
}
