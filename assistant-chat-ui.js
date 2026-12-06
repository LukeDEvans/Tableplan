// assistant-chat-ui.js — the chat pieces for Liv's step 6a (AI_ASSISTANT_DESIGN.md):
// app cards in replies (#32), the Approve / Edit card (#32), 👍/👎 (#37), the owner's
// Details on a reply and the Admin tools › Liv traces list (#38). DOM only; the pure
// parts are in assistant-chat-cards.js and app.js injects everything app-specific.

import { splitCards, editableFields, applyEdits, feedbackRow, traceLines } from "./assistant-chat-cards.js";

const CARD_ICONS = { recipe: "🍲", event: "📅", trip: "🧭", watch: "🎬", transaction: "💳", task: "✅", article: "📰" };

// #32: a reply with [[type:id]] markers → markdown blocks with cards between them.
// resolveCard(type, id) → { title, subtitle } | null (not found → the marker is dropped);
// openCard(type, id) opens it.
export function renderAssistantReply(el, text, { renderMarkdown, resolveCard, openCard }) {
  el.innerHTML = "";
  for (const part of splitCards(text)) {
    if (part.kind === "text") {
      const block = document.createElement("div");
      block.className = "ai-reply-text";
      block.innerHTML = renderMarkdown(part.text);
      el.appendChild(block);
      continue;
    }
    const info = resolveCard(part.type, part.id);
    if (!info) continue;
    const card = document.createElement("button");
    card.type = "button";
    card.className = `ai-app-card is-${part.type}`;
    const icon = document.createElement("span");
    icon.className = "ai-app-card-icon";
    icon.textContent = CARD_ICONS[part.type] || "•";
    const body = document.createElement("span");
    body.className = "ai-app-card-body";
    const t = document.createElement("span");
    t.className = "ai-app-card-title";
    t.textContent = info.title;
    body.appendChild(t);
    if (info.subtitle) {
      const s = document.createElement("span");
      s.className = "ai-app-card-sub";
      s.textContent = info.subtitle;
      body.appendChild(s);
    }
    card.append(icon, body);
    card.addEventListener("click", () => openCard(part.type, part.id));
    el.appendChild(card);
  }
}

// #32: Approve / Edit / Cancel. Resolves { ok, input } (input edited when they used
// Edit). setPending(fn | null) lets the chat box answer it with "yes" / "no".
export function confirmCard({ message, input = null, appendBubble, setPending, escapeHtml }) {
  return new Promise((resolve) => {
    const el = appendBubble("confirm", message);
    if (!el) { resolve({ ok: false, input }); return; }
    el.textContent = message;
    const fields = input ? editableFields(input) : [];
    const row = document.createElement("div");
    row.className = "ai-chat-confirm-actions";
    const mk = (cls, label) => { const b = document.createElement("button"); b.type = "button"; b.className = cls; b.textContent = label; return b; };
    const yes = mk("ai-chat-confirm-yes", "Approve");
    const edit = fields.length ? mk("ai-chat-confirm-edit", "Edit") : null;
    const no = mk("ai-chat-confirm-no", "Cancel");
    let current = input;
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      setPending(null);
      row.remove();
      el.querySelector(".ai-chat-confirm-form")?.remove();
      el.classList.add(ok ? "is-confirmed" : "is-cancelled");
      el.append(document.createTextNode(ok ? " — approved" : " — cancelled"));
      resolve({ ok, input: current });
    };
    yes.addEventListener("click", () => done(true));
    no.addEventListener("click", () => done(false));
    edit?.addEventListener("click", () => {
      edit.remove();
      const form = document.createElement("div");
      form.className = "ai-chat-confirm-form";
      form.innerHTML = fields.map((f) => `
        <label class="ai-chat-confirm-field"><span>${escapeHtml(f.label)}</span>
          ${f.kind === "long"
            ? `<textarea data-key="${escapeHtml(f.key)}" rows="3">${escapeHtml(f.value)}</textarea>`
            : `<input data-key="${escapeHtml(f.key)}" type="${f.kind === "date" ? "date" : f.kind === "time" ? "time" : f.kind === "number" ? "number" : "text"}" value="${escapeHtml(f.value)}" />`}
        </label>`).join("");
      form.addEventListener("input", () => {
        const values = {};
        form.querySelectorAll("[data-key]").forEach((x) => { values[x.dataset.key] = x.value; });
        current = applyEdits(input, values);
      });
      el.insertBefore(form, row);
      form.querySelector("[data-key]")?.focus();
    });
    row.append(...[yes, edit, no].filter(Boolean));
    el.appendChild(row);
    setPending((answer) => done(answer === "yes"));
    el.parentElement && (el.parentElement.scrollTop = el.parentElement.scrollHeight);
    yes.focus();
  });
}

// #37: 👍 / 👎 under a reply; 👎 offers an optional "what went wrong?".
export function addFeedbackRow(el, { request, reply, model, isOwner, save }) {
  const row = document.createElement("div");
  row.className = "ai-feedback";
  row.innerHTML = `<button type="button" class="ai-feedback-btn" data-rate="up" aria-label="Good reply">👍</button><button type="button" class="ai-feedback-btn" data-rate="down" aria-label="Bad reply">👎</button>`;
  const send = async (rating, note = "") => {
    row.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    try { await save(feedbackRow({ rating, note, request, reply, model, isOwner })); row.classList.add("is-sent"); row.dataset.sent = rating; }
    catch { row.querySelectorAll("button").forEach((b) => { b.disabled = false; }); }
  };
  row.querySelector('[data-rate="up"]').addEventListener("click", () => send("up"), { once: true });
  row.querySelector('[data-rate="down"]').addEventListener("click", () => {
    row.querySelector('[data-rate="up"]').remove();
    const box = document.createElement("span");
    box.className = "ai-feedback-note";
    box.innerHTML = `<input type="text" maxlength="300" placeholder="What went wrong? (optional)" aria-label="What went wrong" /><button type="button" class="ai-feedback-send">Send</button>`;
    row.appendChild(box);
    const go = () => { const note = box.querySelector("input").value; box.remove(); send("down", note); };
    box.querySelector("button").addEventListener("click", go, { once: true });
    box.querySelector("input").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(); } });
    box.querySelector("input").focus();
  }, { once: true });
  el.appendChild(row);
  return row;
}

// #38: the owner's Details on a reply.
export function addTraceButton(el, trace) {
  const row = el.querySelector(".ai-feedback") || el;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ai-trace-btn";
  btn.textContent = "Details";
  btn.addEventListener("click", () => {
    const open = el.querySelector(".ai-trace");
    if (open) { open.remove(); return; }
    const box = document.createElement("div");
    box.className = "ai-trace";
    box.textContent = traceLines(trace).join("\n");
    el.appendChild(box);
  });
  row.appendChild(btn);
}

// #38: Admin tools › Liv traces — recent turns across everyone (no content) and the
// 👍/👎 tally by month.
export async function renderLivTraces(host, { rpc, escapeHtml }) {
  host.innerHTML = `<p class="muted-label">Loading…</p>`;
  let turns = [];
  let tally = [];
  try { [turns, tally] = await Promise.all([rpc("assistant_recent_turns", { p_limit: 100 }), rpc("assistant_feedback_tally", {})]); }
  catch { host.innerHTML = `<p class="muted-label">Couldn't load Liv's traces.</p>`; return; }
  const when = (t) => new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  host.innerHTML = `
    <div class="ai-settings-section">
      <h4>Recent turns</h4>
      ${turns.length ? `<div class="liv-trace-list">${turns.map((r) => `
        <div class="liv-trace-row">
          <span class="liv-trace-when">${escapeHtml(when(r.created_at))}</span>
          <span class="liv-trace-who">${escapeHtml(r.display_name || "Someone")}</span>
          <span class="liv-trace-model">${escapeHtml(r.model)}${r.reason ? ` · ${escapeHtml(r.reason)}` : ""}</span>
          <span class="liv-trace-cost">$${Number(r.cost_usd || 0).toFixed(4)} · ${Number(r.input_tokens || 0)}/${Number(r.output_tokens || 0)}</span>
        </div>`).join("")}</div>` : `<p class="muted-label">No turns yet.</p>`}
    </div>
    <div class="ai-settings-section">
      <h4>Feedback</h4>
      ${tally.length ? tally.map((r) => `<div class="liv-trace-row"><span class="liv-trace-when">${escapeHtml(r.month)}</span><span class="liv-trace-who">${escapeHtml(r.display_name || "Someone")}</span><span class="liv-trace-cost">👍 ${Number(r.up)} · 👎 ${Number(r.down)}</span></div>`).join("") : `<p class="muted-label">No feedback yet.</p>`}
    </div>`;
}
