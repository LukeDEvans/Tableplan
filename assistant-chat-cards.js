// assistant-chat-cards.js — Liv's chat experience, part a (AI_ASSISTANT_DESIGN.md step 6):
//   #32 app cards in replies and Approve / Edit confirmation cards (typing "yes" works)
//   #37 👍/👎 feedback on every reply
//   #38 the owner's trace view (model, tools, cost, time per reply)
// Pure: parsing and shaping only. app.js renders and wires them.

// ── #32 App cards ──────────────────────────────────────────────────────────────
// Liv shows an item as a tappable card by putting [[type:id]] on its own line
// (assistant-gateway.js SYSTEM_PROMPT), with an id from a tool result or the context.
export const CARD_TYPES = Object.freeze(["recipe", "event", "trip", "watch", "transaction", "task", "article"]);
const CARD_RE = /\[\[(recipe|event|trip|watch|transaction|task|article):([A-Za-z0-9_.:@-]{1,120})\]\]/g;

// → [{ kind: "text", text } | { kind: "card", type, id }] in order. At most 6 cards
// per reply; repeats of the same item are dropped.
export function splitCards(text, max = 6) {
  const out = [];
  const seen = new Set();
  let last = 0;
  const src = String(text || "");
  for (const m of src.matchAll(CARD_RE)) {
    const before = src.slice(last, m.index);
    if (before.trim()) out.push({ kind: "text", text: before });
    const key = `${m[1]}:${m[2]}`;
    if (!seen.has(key) && seen.size < max) { seen.add(key); out.push({ kind: "card", type: m[1], id: m[2] }); }
    last = m.index + m[0].length;
  }
  const rest = src.slice(last);
  if (rest.trim() || !out.length) out.push({ kind: "text", text: rest });
  return out;
}

// For places that show plain text (speech, the memory pass, notifications).
export function stripCards(text) {
  return String(text || "").replace(CARD_RE, "").replace(/\n{3,}/g, "\n\n").trim();
}

// ── #32 Approve / Edit ─────────────────────────────────────────────────────────
// The fields of a proposed tool call a person can change before approving. Ids,
// views and flags stay as Liv set them; text, dates, times, numbers and lists of
// words are editable.
const HIDDEN = new Set(["id", "view", "change_id", "event_id", "task_id", "trip_id", "item_id", "recipe_id", "occurrence", "calendar_id"]);
const LABELS = { title: "Title", date: "Date", start_time: "Start", end_time: "End", items: "Items", text: "Text", recipe: "Recipe", meal: "Meal", notes: "Notes", location: "Where", status: "Status", name: "Name", destination: "Destination", start_date: "Starts", end_date: "Ends", minutes: "Minutes", special: "Note" };

export function editableFields(input = {}) {
  const fields = [];
  for (const [key, value] of Object.entries(input || {})) {
    if (HIDDEN.has(key) || key.endsWith("_id")) continue;
    const label = LABELS[key] || key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
    if (typeof value === "string") {
      const kind = /^\d{4}-\d{2}-\d{2}$/.test(value) ? "date" : /^\d{1,2}:\d{2}$/.test(value) ? "time" : value.length > 80 ? "long" : "text";
      fields.push({ key, label, kind, value });
    } else if (typeof value === "number" && Number.isFinite(value)) {
      fields.push({ key, label, kind: "number", value: String(value) });
    } else if (Array.isArray(value) && value.length <= 20 && value.every((v) => typeof v === "string")) {
      fields.push({ key, label, kind: "list", value: value.join(", ") });
    }
  }
  return fields;
}

// The edited values back onto the call (same types as before; empty text keeps the old value).
export function applyEdits(input = {}, values = {}) {
  const out = { ...input };
  for (const f of editableFields(input)) {
    if (!(f.key in values)) continue;
    const raw = String(values[f.key] ?? "").trim();
    if (f.kind === "list") out[f.key] = raw.split(/\s*,\s*/).filter(Boolean).slice(0, 20);
    else if (f.kind === "number") { const n = Number(raw); if (Number.isFinite(n)) out[f.key] = n; }
    else if (raw) out[f.key] = raw.slice(0, 2000);
  }
  return out;
}

// Typing or saying an answer to a pending card.
export function typedAnswer(text) {
  const t = String(text || "").toLowerCase().replace(/[.!?,]+$/g, "").trim();
  if (/^(yes|yeah|yep|yup|sure|ok|okay|go ahead|do it|approve|approved|confirm|please do|sounds good|ja)$/.test(t)) return "yes";
  if (/^(no|nope|nah|cancel|stop|don't|do not|never mind|nevermind|nee)$/.test(t)) return "no";
  return null;
}

// ── #37 Feedback ───────────────────────────────────────────────────────────────
// What's stored for a 👍/👎. Only the owner's own 👎 keeps the request and reply (they
// become eval cases, #37); everyone else's is a tally with no content (#21).
export function feedbackRow({ rating, note = "", request = "", reply = "", model = "", isOwner = false }) {
  if (rating !== "up" && rating !== "down") throw new Error("rating");
  const keep = isOwner && rating === "down";
  return {
    rating,
    model: String(model || "").slice(0, 80) || null,
    note: keep ? String(note || "").trim().slice(0, 1000) || null : null,
    request: keep ? String(request || "").slice(0, 4000) || null : null,
    reply: keep ? String(reply || "").slice(0, 8000) || null : null,
  };
}

// ── #38 Traces ─────────────────────────────────────────────────────────────────
// One reply's trace, built from the gateway's events: meta (model, tier, reason),
// tool_ran / tool_calls (names), usage (tokens + cost) and the clock.
export function createTrace(startedAt = Date.now()) {
  const t = { startedAt, model: "", tier: "", reason: "", tools: [], cost: 0, input: 0, output: 0, ms: 0, rounds: 0 };
  return {
    push(ev) {
      if (ev?.type === "meta") { t.model ||= ev.model || ""; t.tier ||= ev.tier || ""; t.reason ||= ev.reason || ""; }
      else if (ev?.type === "tool_ran") t.tools.push(ev.name);
      else if (ev?.type === "tool_calls") for (const c of ev.calls || []) t.tools.push(`${c.name}${c.confirm ? " (asked)" : " (device)"}`);
      else if (ev?.type === "usage") { t.rounds += 1; t.cost += Number(ev.cost_usd) || 0; t.input += Number(ev.input_tokens) || 0; t.output += Number(ev.output_tokens) || 0; }
    },
    finish(at = Date.now()) { t.ms = Math.max(0, at - t.startedAt); return { ...t, tools: [...t.tools] }; },
  };
}

export function traceLines(trace) {
  if (!trace) return [];
  return [
    `Model: ${trace.model || "—"}${trace.tier ? ` (${trace.tier}${trace.reason ? `, ${trace.reason}` : ""})` : ""}`,
    `Tools: ${trace.tools?.length ? trace.tools.join(", ") : "none"}`,
    `Cost: $${(trace.cost || 0).toFixed(4)} · ${trace.input || 0} in / ${trace.output || 0} out tokens${trace.rounds > 1 ? ` · ${trace.rounds} model calls` : ""}`,
    `Time: ${((trace.ms || 0) / 1000).toFixed(1)} s`,
  ];
}

// ── #25 Photos in chat: sent once ─────────────────────────────────────────────
// Photos are sent once: in earlier turns they become a short note, so the request
// stays small and history doesn't hold image data.
export function pruneOldImages(messages = []) {
  let lastWithImage = -1;
  messages.forEach((m, i) => { if (m?.role === "user" && Array.isArray(m.content) && m.content.some((b) => b?.type === "image")) lastWithImage = i; });
  return messages.map((m, i) => {
    if (i === lastWithImage || m?.role !== "user" || !Array.isArray(m.content) || !m.content.some((b) => b?.type === "image")) return m;
    return { ...m, content: imagesToNotes(m.content) };
  });
}

export function imagesToNotes(content) {
  if (!Array.isArray(content)) return content;
  const n = content.filter((b) => b?.type === "image").length;
  const text = content.filter((b) => b?.type === "text").map((b) => b.text).join("\n");
  return n ? `${text}\n\n(${n === 1 ? "A photo was" : `${n} photos were`} attached here.)`.trim() : content;
}


// What history keeps of a user turn (#25): photos and attached files become a short
// note — local and synced history never hold image data or a file's text.
export function storableTurn(content) {
  const text = typeof content === "string" ? content : imagesToNotes(content);
  if (typeof text !== "string") return text;
  return text.replace(/<<ATTACHED FILE "([^"]*)"[^\n]*\n[\s\S]*?\n<<END OF FILE>>/g, (_, name) => `(File attached here: ${name})`);
}
