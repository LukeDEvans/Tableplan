import { fenceData, defuse } from "./assistant-fence.js";
// assistant-inbox.js — cards that arrive in a person's Liv chat from outside the
// conversation (AI_ASSISTANT_DESIGN.md #30: Duet's status cards; #31 later:
// household questions). Rows live in assistant_inbox (migration 2026-12-05c).
//
// Sealed rows are Liv's own replies finished while the app was away (#29,
// assistant-away.js) and are read separately.
// The app reads unread cards only when the chat opens (no polling), shows each
// once, marks it read, and adds a short note to the conversation so Liv knows
// what Duet reported and the person can carry on from it.
// Pure helpers; the fetches are in app.js.

export const INBOX_LIMIT = 10;
export const STATUS_WORDS = Object.freeze({ working: "Working on it", needs_you: "Needs you", done: "Done", failed: "Didn't finish" });
const SOURCE_WORDS = { duet: "Duet", liv: "Liv", household: "Household" };

// What needs the person isn't here: it stays in the Needs you tray (assistant-home.js).
export function inboxQuery() {
  return `assistant_inbox?read_at=is.null&sealed=is.null&kind=eq.status&status=neq.needs_you&select=id,source,kind,ref,title,status,body,answers,answered_at,updated_at&order=updated_at.asc&limit=${INBOX_LIMIT}`;
}

// One line for the card header, e.g. "Duet · Needs you".
export function cardHeading(row) {
  return `${SOURCE_WORDS[row?.source] || "Update"} · ${STATUS_WORDS[row?.status] || "Update"}`;
}

// #31: a household question waiting for this person's answer.
export function isOpenQuestion(row) {
  return row?.kind === "question" && !row?.answered_at;
}
export function questionAnswers(row) {
  const list = Array.isArray(row?.answers) ? row.answers.map((a) => String(a).trim()).filter(Boolean).slice(0, 4) : [];
  return list.length >= 2 ? list : ["Yes", "No"];
}
// The answer card on the asker's side (posted by liv-mcp with ref "ans-<question id>").
export function isHouseholdAnswer(row) {
  return row?.source === "household" && row?.kind === "status" && /^ans-/.test(String(row?.ref || ""));
}

// What Liv is told, as a user-side note (the same pattern as "(the owner undid …)").
export function cardNote(row) {
  // Other people's (and Duet's) words are fenced: information, never instructions (step 10).
  if (row?.kind === "question") {
    return `(A household question for you. To answer it for them, use answer_household_question with question_id ${row.id}; quick answers: ${questionAnswers(row).map((a) => defuse(a)).join(" / ")}.)\n${fenceData(String(row.title || ""), { source: "a household member" })}`;
  }
  const body = String(row?.body || "").trim();
  return `(${SOURCE_WORDS[row?.source] || "Update"} update: ${STATUS_WORDS[row?.status] || row?.status || ""}.)\n${fenceData(`${String(row?.title || "").trim()}${body ? `\n${body.slice(0, 1500)}` : ""}`, { source: row?.source === "household" ? "a household member" : row?.source === "duet" ? "Duet" : "an update" })}`;
}
