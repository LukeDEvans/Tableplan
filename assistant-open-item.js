import { fenceData } from "./assistant-fence.js";
// assistant-open-item.js — Liv sees the open page (AI_ASSISTANT_DESIGN.md decision #24)
// and the context engine's housekeeping (step 5). Pure.
//
// #24: no button — any chat started while a page is open gets that page's current
// item (recipe, transaction, article, email, event, trip, Watch title) as context.
// The chat shows a small chip naming it, removable with ✕. Page context follows the
// same switches and view rules as everything else: no Finance or Mail content unless
// that switch is on, and never the Safe.
//
// The app finds the item (app.js detectOpenItem) and hands this module a plain
// { type, id, title, lines } object; this module decides whether Liv may see it and
// how it's worded, and keeps old context snapshots from piling up in long chats.

export const OPEN_ITEM_TYPES = Object.freeze({
  recipe: { label: "Recipe", area: null },
  event: { label: "Event", area: null },
  trip: { label: "Trip", area: null },
  watch: { label: "Watch", area: null },
  article: { label: "Article", area: null },
  transaction: { label: "Transaction", area: "finance" },
  email: { label: "Email", area: "mail" },
  // A page in Liv's browser, read only when the person asks about it (BROWSER_DESIGN §12).
  webpage: { label: "Web page", area: null },
});
const MAX_LINES = 40;
const MAX_CHARS = 4000;

export function openItemKey(item) {
  return item && OPEN_ITEM_TYPES[item.type] ? `${item.type}:${item.id}` : "";
}

// May Liv see it? (Finance / Mail behind their switches; anything unknown — the Safe,
// passwords, documents — never.)
export function openItemAllowed(item, access = {}) {
  const spec = item && OPEN_ITEM_TYPES[item.type];
  if (!spec || !item.id || !String(item.title || "").trim()) return false;
  return !spec.area || access[spec.area] === true;
}

export function chipLabel(item) {
  const spec = OPEN_ITEM_TYPES[item?.type];
  if (!spec) return "";
  const t = String(item.title || "").trim();
  return `${spec.label}: ${t.length > 40 ? `${t.slice(0, 39)}…` : t}`;
}

// The block added in front of the person's message.
export function openItemBlock(item, access = {}) {
  if (!openItemAllowed(item, access)) return "";
  const spec = OPEN_ITEM_TYPES[item.type];
  const lines = (Array.isArray(item.lines) ? item.lines : [])
    .map((l) => String(l ?? "").replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, MAX_LINES);
  // A web page the person asked about gets more room (their question is about it).
  const maxChars = item.type === "webpage" ? 12000 : MAX_CHARS;
  let body = lines.join("\n");
  if (body.length > maxChars) body = `${body.slice(0, maxChars)}…`;
  // What's on screen can come from anywhere (an imported recipe, an email): fenced (step 10).
  return `OPEN ON SCREEN (${spec.label.toLowerCase()}, id ${item.id}) — "this", "it" or "here" likely means this:\n${fenceData(`${String(item.title).trim()}${body ? `\n${body}` : ""}`, { source: `the ${spec.label.toLowerCase()} on screen`, max: maxChars + 200 })}`;
}

// Two kinds of context in front of a message: a FULL snapshot ("CURRENT CONTEXT:" —
// overview, memory, the open page's detail) and a small UPDATE ("CONTEXT UPDATE:" —
// just what's on screen now). The app shows only the person's own text.
export const CONTEXT_SPLIT = "\n\n---\n\n";
const FULL = "CURRENT CONTEXT:";
const UPDATE = "CONTEXT UPDATE:";
export function withContext(text, blocks = [], { full = true } = {}) {
  const head = blocks.filter(Boolean);
  if (!head.length) return text;
  return `${full ? FULL : UPDATE}\n${head.join("\n\n")}${CONTEXT_SPLIT}${text}`;
}

// A user turn's text: the string, or the first text block of a turn with photos (#25).
const textOf = (m) => (typeof m?.content === "string" ? m.content
  : Array.isArray(m?.content) ? (m.content.find((x) => x?.type === "text")?.text ?? "") : "");
const kindOf = (m) => {
  if (m?.role !== "user") return null;
  const t = textOf(m);
  return t.startsWith(FULL) ? "full" : t.startsWith(UPDATE) ? "update" : null;
};
const withoutContext = (m) => (typeof m.content === "string" ? { ...m, content: visibleText(m.content) }
  : { ...m, content: m.content.map((x) => (x?.type === "text" ? { ...x, text: visibleText(x.text) } : x)) });

// The person's own words from a stored user turn (without any context in front).
export function visibleText(content) {
  if (typeof content !== "string") return content;
  return content.startsWith(FULL) || content.startsWith(UPDATE) ? (content.split(CONTEXT_SPLIT)[1] ?? content) : content;
}

// Step 5: only the newest snapshot travels with a request — the last full one, plus
// the last update if it came after it. Older turns keep the person's words; their
// out-of-date context is dropped, so a long chat neither pays for nor reasons from
// every snapshot it ever had.
export function pruneContextBlocks(messages = []) {
  let lastFull = -1;
  let lastUpdate = -1;
  messages.forEach((m, i) => { const k = kindOf(m); if (k === "full") lastFull = i; if (k === "update") lastUpdate = i; });
  const keep = new Set([lastFull, lastUpdate > lastFull ? lastUpdate : -1]);
  return messages.map((m, i) => (kindOf(m) && !keep.has(i)) ? withoutContext(m) : m);
}
