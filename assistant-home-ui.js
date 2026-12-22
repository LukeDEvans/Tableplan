// assistant-home-ui.js — the Liv line, the Needs you tray and the count on the Liv
// button (rules in assistant-home.js). Everything app-specific is injected.
//
// Refreshed from the server at most every NEEDS_GAP_MS: at boot, when the app comes
// back, on the landing page and when the chat opens. Never on a timer.

import { needsYouItems, livLine, countWords } from "./assistant-home.js";

// Liv's sparkle, for things she added or changed.
export const LIV_SPARK = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2Q13.4 10.6 22 12Q13.4 13.4 12 22Q10.6 13.4 2 12Q10.6 10.6 12 2Z"/></svg>`;

export const NEEDS_GAP_MS = 5 * 60 * 1000;

const button = (cls, label, onClick) => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  b.textContent = label;
  b.addEventListener("click", onClick);
  return b;
};

// deps: { loadRows() → rows | null, snapshot() → { nowMinutes, events, openTasks, dinner,
//   suggestion }, checkin() → {title, at} | null, clearCheckin(), openChat(), markRead(id),
//   questionActions(row, onDone) → element, openAway(), showConfirm(), answerConfirm(ok),
//   renderMarkdown(text), now() }
export function createLivHome(deps) {
  const now = deps.now || (() => Date.now());
  let rows = [];
  let confirm = null;
  let loadedAt = 0;
  let loading = null;
  let open = true; // the tray shows its items; the heading folds it

  const items = () => needsYouItems({ rows, confirm, checkin: deps.checkin() });

  function paint() {
    paintBadge();
    paintLine();
    paintTray();
  }

  function paintBadge() {
    const btn = document.getElementById("livBtn");
    if (!btn) return;
    const n = items().length;
    let badge = btn.querySelector(".liv-badge");
    if (!n) badge?.remove();
    else {
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "liv-badge";
        badge.setAttribute("aria-hidden", "true");
        btn.appendChild(badge);
      }
      badge.textContent = n > 9 ? "9+" : String(n);
    }
    btn.setAttribute("aria-label", n ? `Chat with Liv, ${countWords(n)} — hold to talk` : "Chat with Liv — hold to talk");
  }

  function paintLine() {
    const line = document.getElementById("homeLivLine");
    if (!line) return;
    if (!line.dataset.wired) { line.dataset.wired = "1"; line.addEventListener("click", () => deps.openChat()); }
    let text = "";
    try { text = livLine({ items: items(), ...deps.snapshot() }); } catch (e) { console.error("[liv line]", e); }
    line.hidden = !text;
    line.querySelector("span").textContent = text;
  }

  function drop(id) {
    rows = rows.filter((r) => r.id !== id);
    paint();
  }

  function card(item) {
    const el = document.createElement("div");
    el.className = `liv-need is-${item.kind}`;
    const title = document.createElement("div");
    title.className = "liv-need-title";
    title.textContent = item.title;
    el.append(title);
    const actions = document.createElement("div");
    actions.className = "ai-inbox-actions";
    if (item.kind === "confirm") {
      actions.append(
        button("ai-inbox-answer", "Approve", () => deps.answerConfirm(true)),
        button("ai-inbox-answer", "Cancel", () => deps.answerConfirm(false)),
        button("ai-inbox-answer", "Show", () => deps.showConfirm()),
      );
    } else if (item.kind === "checkin") {
      actions.append(button("ai-inbox-answer", "Skip tonight", () => { deps.clearCheckin(); paint(); }));
    } else if (item.kind === "away") {
      actions.append(button("ai-inbox-answer", "Open", () => deps.openAway()));
    } else {
      if (item.row.body) {
        const body = document.createElement("div");
        body.className = "ai-inbox-body liv-need-body";
        if (item.kind === "question") body.textContent = item.row.body;
        else body.innerHTML = deps.renderMarkdown(String(item.row.body));
        el.append(body);
      }
      if (item.kind === "question") { el.append(deps.questionActions(item.row, () => drop(item.id))); return el; }
      actions.append(button("ai-inbox-answer", "Done", () => { deps.markRead(item.id); drop(item.id); }));
    }
    el.append(actions);
    return el;
  }

  function paintTray() {
    const host = document.getElementById("aiChatNeeds");
    if (!host) return;
    // A reply being typed in a question card isn't thrown away by a redraw.
    const typing = host.querySelector("input:focus");
    if (typing && typing.value) return;
    const list = items();
    host.hidden = !list.length;
    host.textContent = "";
    if (!list.length) return;
    const head = button("liv-needs-head", `Needs you · ${list.length}`, () => { open = !open; paintTray(); });
    head.setAttribute("aria-expanded", String(open));
    host.append(head);
    if (!open) return;
    const box = document.createElement("div");
    box.className = "liv-needs-list";
    box.append(...list.map(card));
    host.append(box);
  }

  async function refresh({ force = false } = {}) {
    if (loading) return loading;
    if (!force && now() - loadedAt < NEEDS_GAP_MS) { paint(); return rows; }
    loadedAt = now();
    loading = (async () => {
      try {
        const got = await deps.loadRows();
        if (Array.isArray(got)) rows = got;
      } catch (e) { console.error("[liv needs]", e); }
      loading = null;
      paint();
      return rows;
    })();
    return loading;
  }

  return {
    refresh,
    paint,
    drop,
    get rows() { return rows; },
    get count() { return items().length; },
    setConfirm(message) { confirm = message ? { message } : null; paint(); },
    // Another account signed in: nothing of the last person's stays.
    reset() { rows = []; confirm = null; loadedAt = 0; paint(); },
  };
}
