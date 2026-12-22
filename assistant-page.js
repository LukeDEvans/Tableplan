// assistant-page.js — Liv on the pages (AI_ASSISTANT_DESIGN.md "Third round"; the owner,
// 2026-12-22):
//   suggested actions   one or two on the open item (a recipe, trip, charge, email,
//                       article, Watch title). A tap opens her chat with the request sent;
//                       nothing runs, and no model is called, until then.
//   the page strip      "Liv changed 3 things here" on the page where they are, with Undo.
//                       Tasks aren't in it: each changed task carries its own mark.
// Pure rules on top, a small renderer below. Everything app-specific is injected.

import { openItemAllowed } from "./assistant-open-item.js";
import { LIV_SPARK } from "./assistant-home-ui.js";

const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);

// → at most two { id, label, prompt }. item: detectOpenItem()'s; facts: what the app
// knows about it (packed, start, watched…). The prompt is the person's own request: it
// points at "this", which goes along as the open item.
export function pageActions(item, { access = {}, today = "", prepDay = "Friday", weekday = "", packed = null, start = "", watched = false } = {}) {
  if (!openItemAllowed(item, access)) return [];
  switch (item.type) {
    case "recipe": return [
      { id: "prep", label: weekday === prepDay ? "What to prep today" : `Prep this ${prepDay}`, prompt: `What in this recipe can I make or prep ahead on ${weekday === prepDay ? "prep day, today" : `prep day (${prepDay})`}? Give me the short list, then add those steps to ${prepDay}'s tasks if I say yes.` },
      { id: "plan", label: "Find a night for it", prompt: "Which open dinner this week suits this recipe best, given what's on the calendar? Suggest one and put it on the meal plan if I approve." },
    ];
    case "trip": {
      const d = start && today ? daysBetween(today, start) : null;
      const out = [];
      if (packed === 0 && (d === null || d >= 0)) out.push({ id: "pack", label: "Draft a packing list", prompt: "Draft a packing list for this trip from its place and dates, and add it to the trip." });
      if (d !== null && d >= 0 && d <= 10) out.push({ id: "rundown", label: "Trip rundown", prompt: "Give me a short rundown for this trip: the weather there, anything on the calendar that clashes, and what's still open." });
      else if (d === null) out.push({ id: "when", label: "When could we go?", prompt: "Looking at our calendar, when could we take this trip? Suggest two or three stretches." });
      return out.slice(0, 2);
    }
    case "transaction": return access.mail === true ? [{ id: "receipt", label: "Find the receipt", prompt: "Find the receipt for this charge in my email and tell me what it was for." }] : [];
    case "email": return [
      { id: "todo", label: "What do I need to do?", prompt: "What does this email need from me, if anything? Add a task for it if there's something to do." },
      { id: "calendar", label: "Add to calendar", prompt: "If this email has a date in it, add it to my calendar." },
    ];
    case "article": return [{ id: "sum", label: "Sum it up", prompt: "Sum this article up in a few sentences: what's new, and why it matters." }];
    case "watch": return [watched
      ? { id: "more", label: "More like this", prompt: "We liked this. Suggest three similar things to watch, and say where each is streaming." }
      : { id: "where", label: "Is it right for tonight?", prompt: "Would this suit tonight? Tell me how long it is, what it's like and where it's streaming." }];
    default: return [];
  }
}

// Which page a change shows on (activeAppArea). Task tools are left out on purpose.
const TOOL_AREA = Object.freeze({
  add_event: "plan", update_event: "plan", delete_event: "plan",
  set_meal: "eat", clear_meal: "eat", save_recipe: "eat", log_cook_feedback: "eat",
  add_shopping_items: "shop", remove_shopping_items: "shop",
  add_watch_item: "watch", set_watch_status: "watch", remove_watch_item: "watch",
  add_trip: "explore", add_travel_idea: "explore", add_trip_itinerary_day: "explore", add_trip_expense: "explore", generate_packing_list: "explore",
  add_book: "media", update_book_status: "media",
  log_workout: "sweat", add_workout: "sweat", log_meal: "sweat", log_checklist_entry: "sweat",
  add_piano_song: "recreate",
});
export const STRIP_DAYS = 3;
export function changesOnPage(rows, area, { seenAt = 0, now = Date.now() } = {}) {
  const from = Math.max(now - STRIP_DAYS * 864e5, Number(seenAt) || 0);
  return (Array.isArray(rows) ? rows : []).filter((r) => r && !r.undone_at && TOOL_AREA[r.tool] === area && Date.parse(r.created_at) > from);
}
export function stripWords(rows) {
  const who = new Set(rows.map((r) => r.source || "Liv"));
  const name = who.size === 1 ? [...who][0] : who.size === 2 ? [...who].join(" and ") : "Your assistants";
  return `${name} changed ${rows.length === 1 ? "1 thing" : `${rows.length} things`} here`;
}

// ── Rendering ───────────────────────────────────────────────────────────────
// Where the actions sit for each kind of open item: [selector, position].
const HOSTS = Object.freeze({
  recipe: ["#recipeViewContent", "afterbegin"],
  trip: ["#exploreTripPanel", "beforebegin"],
  transaction: [".fin-txn-card[data-fin-txn-id]", "beforeend"],
  email: [".mail-thread-subject-bar", "afterend"],
  article: ["#articleReaderBody", "beforebegin"],
  watch: ["[data-watch-detail]", "beforeend"],
});

// deps: { openItem() → item | null, facts(item) → pageActions' second argument, ask(prompt),
//   area(), loadChanges() → rows, undo(id) → { text, isError }, afterUndo(), seen(area) → ms,
//   setSeen(area, ms), now() }
export function createLivPage(deps) {
  const now = deps.now || (() => Date.now());
  let rows = [];
  let loadedAt = 0;
  let stripOpen = false;
  let stripArea = "";

  function paintActions() {
    let item = null;
    try { item = deps.openItem(); } catch { /* nothing open */ }
    const key = item ? `${item.type}:${item.id}` : "";
    const row = document.querySelector(".liv-page-actions");
    if (row?.dataset.key === key && row.isConnected) return;
    document.querySelectorAll(".liv-page-actions").forEach((el) => el.remove());
    const place = item && HOSTS[item.type];
    if (!place) return;
    const host = [...document.querySelectorAll(place[0])].find((el) => el.offsetParent !== null || el.closest("dialog[open]"));
    const actions = host ? pageActions(item, deps.facts(item)) : [];
    if (!actions.length) return;
    const el = document.createElement("div");
    el.className = "liv-page-actions";
    el.dataset.key = key;
    el.setAttribute("aria-label", "Ask Liv");
    for (const a of actions) {
      const b = document.createElement("button");
      b.type = "button";
      b.innerHTML = LIV_SPARK;
      b.append(document.createTextNode(a.label));
      // The card under it may be a swipe deck: the tap stays here.
      for (const t of ["pointerdown", "touchstart"]) b.addEventListener(t, (e) => e.stopPropagation(), { passive: true });
      b.addEventListener("click", (e) => { e.stopPropagation(); deps.ask(a.prompt); });
      el.append(b);
    }
    host.insertAdjacentElement(place[1], el);
  }

  function paintStrip() {
    const host = document.querySelector("main.workspace");
    if (!host) return;
    const area = deps.area();
    if (area !== stripArea) { stripArea = area; stripOpen = false; }
    let strip = document.getElementById("livPageStrip");
    const list = changesOnPage(rows, area, { seenAt: deps.seen(area), now: now() });
    if (!list.length) { strip?.remove(); return; }
    if (!strip) { strip = document.createElement("div"); strip.id = "livPageStrip"; strip.className = "liv-page-strip"; }
    if (host.firstElementChild !== strip) host.prepend(strip);
    strip.textContent = "";
    const head = document.createElement("div");
    head.className = "liv-page-strip-head";
    const open = document.createElement("button");
    open.type = "button";
    open.setAttribute("aria-expanded", String(stripOpen));
    open.innerHTML = LIV_SPARK;
    open.append(document.createTextNode(stripWords(list)));
    open.addEventListener("click", () => { stripOpen = !stripOpen; paintStrip(); });
    const close = document.createElement("button");
    close.type = "button";
    close.className = "liv-page-strip-close";
    close.setAttribute("aria-label", "Got it, hide this");
    close.textContent = "✕";
    close.addEventListener("click", () => { deps.setSeen(area, Date.parse(list[0].created_at)); paintStrip(); });
    head.append(open, close);
    strip.append(head);
    if (!stripOpen) return;
    for (const r of list.slice(0, 12)) {
      const line = document.createElement("div");
      line.className = "liv-page-strip-row";
      const text = document.createElement("span");
      text.textContent = String(r.summary || "").split("\n")[0];
      line.append(text);
      if (r.can_undo) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "liv-page-strip-undo";
        b.textContent = "Undo";
        b.addEventListener("click", async () => {
          b.disabled = true;
          const out = await deps.undo(r.id);
          if (out.isError) { b.disabled = false; b.textContent = "Couldn't undo"; return; }
          rows = rows.map((x) => (x.id === r.id ? { ...x, undone_at: new Date(now()).toISOString() } : x));
          paintStrip();
          deps.afterUndo();
        });
        line.append(b);
      }
      strip.append(line);
    }
  }

  async function refresh({ force = false } = {}) {
    if (force || now() - loadedAt >= 5 * 60 * 1000) {
      loadedAt = now();
      try { const got = await deps.loadChanges(); if (Array.isArray(got)) rows = got; } catch (e) { console.error("[liv page]", e); }
    }
    paintStrip();
  }
  return { paintActions, paintStrip, refresh, setRows(list) { rows = list; loadedAt = now(); paintStrip(); } };
}
