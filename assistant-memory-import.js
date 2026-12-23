// assistant-memory-import.js — PURE: a file of memories from Claude (or typed notes) →
// facts to review before Liv keeps them (owner, 2026-12-22; reverses decision #16).
//
// Two shapes: the JSON Claude writes for Liv ({ "liv_memory": 1, "items": [{ text,
// about, topic, core, area }] }), and plain notes — a heading is a topic, each bullet or
// line a fact, "Household" anywhere in a heading marks its facts as shared. Nothing is
// saved here: the Memory screen shows every item first.

import { BLOCKED, INSTRUCTION_LIKE } from "./assistant-memory-pass.js";

export const IMPORT_MAX_ITEMS = 400;
export const IMPORT_MAX_CHARS = 400_000;
const TEXT_MAX = 500;
const AREAS = new Set(["finance", "mail", "health"]);
const tidy = (s) => String(s || "").replace(/[\p{Cc}]/gu, " ").replace(/\s+/g, " ").trim();
const topicOf = (s) => tidy(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 40).trim();
const same = (s) => tidy(s).toLowerCase().replace(/[^\p{L}\p{N} ]/gu, "");

// → { items: [{ text, about, topic, core, area }], left: [{ text, why }] }
export function parseImport(raw, { known = [] } = {}) {
  const text = String(raw || "").slice(0, IMPORT_MAX_CHARS).trim();
  if (!text) return { items: [], left: [] };
  const list = fromJson(text) || fromNotes(text);
  const seen = new Set(known.map(same));
  const items = []; const left = [];
  for (const x of list) {
    const t = tidy(x.text);
    if (t.length < 4) continue;
    if (t.length > TEXT_MAX) { left.push({ text: `${t.slice(0, 120)}…`, why: "too long for one fact" }); continue; }
    if (BLOCKED.test(t)) { left.push({ text: t.slice(0, 60), why: "looks like a password or a number Liv never keeps" }); continue; }
    if (INSTRUCTION_LIKE.test(t)) { left.push({ text: t.slice(0, 120), why: "an instruction, not a fact" }); continue; }
    const key = same(t);
    if (seen.has(key)) { left.push({ text: t.slice(0, 120), why: "Liv already has it" }); continue; }
    if (items.length >= IMPORT_MAX_ITEMS) { left.push({ text: t.slice(0, 120), why: `over ${IMPORT_MAX_ITEMS} at once` }); continue; }
    seen.add(key);
    const area = AREAS.has(x.area) ? x.area : null;
    // Money, mail and health facts are only ever the person's own.
    items.push({ text: t, about: x.about === "household" && !area ? "household" : "me", topic: topicOf(x.topic), core: x.core === true, area });
  }
  return { items, left };
}

function fromJson(text) {
  if (!/^[[{]/.test(text)) return null;
  let body;
  try { body = JSON.parse(text); } catch { return null; }
  const list = Array.isArray(body) ? body : Array.isArray(body?.items) ? body.items : null;
  return list ? list.map((x) => (typeof x === "string" ? { text: x } : x || {})) : null;
}

function fromNotes(text) {
  const out = [];
  let topic = ""; let about = "me"; let front = false;
  const lines = text.split(/\r?\n/);
  lines.forEach((rawLine, i) => {
    const l = rawLine.trim();
    if (l === "---") { front = !front && (i === 0 || front); return; }
    if (front || !l || l.startsWith("```")) return;
    const h = /^#{1,6}\s+(.+)$/.exec(l);
    if (h) { topic = topicOf(h[1].replace(/\b(household|shared|personal|private)\b/gi, "")); about = /\b(household|shared)\b/i.test(h[1]) ? "household" : "me"; return; }
    const fact = l.replace(/^(?:[-*•]|\d+[.)])\s+/, "").replace(/^\[(?:stated|observed|inferred)\]\s*/i, "").replace(/\*\*/g, "").replace(/\[\[([^\]]+)\]\]/g, "$1");
    out.push({ text: fact, topic, about });
  });
  return out;
}
