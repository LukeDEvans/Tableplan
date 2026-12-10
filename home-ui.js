// home-ui.js — the Home sheet in the tools panel, and Liv's home tools
// (HOME_DESIGN.md; the model and the Home Assistant client are in home-assistant.js).
//
// The sheet: room tabs along the top ("All" first), each room's readings and sensors
// as small chips, then its devices as tiles three to a row. Tap a tile for its main
// action (on/off, lock, open/close, run a scene); press and hold a light, thermostat
// or blind for its controls. Unlocking, opening a garage or gate and disarming the
// alarm always ask first. Changes show when Home Assistant reports them back, so a
// light switched by hand updates here too.
//
// Until a Home Assistant address and token are saved on this device, the sheet runs
// the demo home (made-up devices) with a banner saying so. The address and token
// stay on this device, encrypted (app.js keeps them in the "liv-home" store).

import { openUtilitySheet } from "./utilities-ui.js";
import {
  buildHome, updateTile, serviceFor, needsConfirm, confirmQuestion, doneLine,
  findTiles, describeHome, brightnessPct, normalizeHaUrl,
  createHaConnection, createDemoConnection,
} from "./home-assistant.js";

export const HOLD_MS = 450;
const TAB_KEY = "liv-home-room-v1";
const BUSY_MS = 5000;
const CONNECT_TIMEOUT_MS = 12000;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const svg = (body, size = 26) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

// Liv's own line drawings, one per kind of tile.
const KIND_ICONS = {
  light: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3Z"/>',
  switch: '<path d="M12 3v8"/><path d="M7.5 6.2a7 7 0 1 0 9 0"/>',
  fan: '<circle cx="12" cy="12" r="1.6"/><path d="M12 10.4c-.6-3 .4-6.4 3-6.4 2.4 0 2.4 3.4-1.6 6.6M13.6 12c3-.6 6.4.4 6.4 3 0 2.4-3.4 2.4-6.6-1.6M12 13.6c.6 3-.4 6.4-3 6.4-2.4 0-2.4-3.4 1.6-6.6M10.4 12c-3 .6-6.4-.4-6.4-3 0-2.4 3.4-2.4 6.6 1.6"/>',
  cover: '<path d="M4 4h16M5 4v12M19 4v12M5 8h14M5 12h14M5 16h14M12 16v4"/>',
  garage: '<path d="M3 10 12 4l9 6v10H3z"/><path d="M7 20v-7h10v7M7 16h10"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3M12 14.5v2.5"/>',
  lockOpen: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 7.7-1.5M12 14.5v2.5"/>',
  climate: '<path d="M10 14.5V5a2 2 0 1 1 4 0v9.5a4 4 0 1 1-4 0Z"/><path d="M12 9v7"/>',
  media: '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/>',
  scene: '<path d="M12 3l1.8 4.6L18.5 9l-4.7 1.4L12 15l-1.8-4.6L5.5 9l4.7-1.4z"/><path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>',
  script: '<path d="M8 5.5v13l10.5-6.5z"/>',
  alarm: '<path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6z"/>',
  reading: '<path d="M10 14.5V5a2 2 0 1 1 4 0v9.5a4 4 0 1 1-4 0Z"/>',
  status: '<circle cx="12" cy="12" r="3"/>',
};
const ICON_GEAR = svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>', 20);

export function kindIcon(tile, size = 26) {
  const key = tile.kind === "lock" && tile.on ? "lockOpen" : tile.kind;
  return svg(KIND_ICONS[key] || KIND_ICONS.status, size);
}

// ── Sessions: one connection, shared by the sheet and Liv's tools ─────────────────

let active = null; // { conn, home, demo, listeners:Set, refs, release }
let opening = null; // the session being opened (so two callers share one connection)

// deps: { loadConfig() → { url, token } | null, WebSocketImpl? }
async function openSession(deps, { onStatus = null } = {}) {
  if (!active && opening) { try { await opening; } catch { /* the next try opens afresh */ } }
  if (active) { active.refs++; if (onStatus) active.statusFns.add(onStatus); return active; }
  opening = createSession(deps, onStatus);
  try { return await opening; } finally { opening = null; }
}

async function createSession(deps, onStatus) {
  const config = await deps.loadConfig?.().catch(() => null);
  const statusFns = new Set(onStatus ? [onStatus] : []);
  const status = (s) => { for (const fn of statusFns) { try { fn(s); } catch { /* ignore */ } } };
  const conn = config?.url && config?.token
    ? createHaConnection({ url: config.url, token: config.token, WebSocketImpl: deps.WebSocketImpl || globalThis.WebSocket, onStatus: status })
    : createDemoConnection({ onStatus: status });
  let home;
  try {
    await withTimeout(conn.start(), CONNECT_TIMEOUT_MS, "Home Assistant didn't answer — check that you're at home or on the tunnel.");
    home = buildHome(await conn.snapshot());
  } catch (e) { conn.close(); throw e; }
  const listeners = new Set();
  const session = {
    conn, home, demo: Boolean(conn.demo), listeners, refs: 1, statusFns,
    unsubscribe: null,
    release(fn) {
      if (fn) statusFns.delete(fn);
      if (--session.refs > 0) return;
      session.unsubscribe?.();
      conn.close();
      if (active === session) active = null;
    },
  };
  session.unsubscribe = conn.onStateChange((entityId, newState) => {
    if (!newState) return;
    const tile = updateTile(session.home, newState);
    if (tile) for (const fn of listeners) { try { fn(tile); } catch { /* ignore */ } }
  });
  active = session;
  return session;
}

function withTimeout(promise, ms, message) {
  let t;
  return Promise.race([promise, new Promise((_, reject) => { t = setTimeout(() => reject(new Error(message)), ms); })]).finally(() => clearTimeout(t));
}

// ── Liv's tools (home_status, home_control) ─────────────────────────────────────────
// deps: { loadConfig, confirm(question) → Promise<boolean>, WebSocketImpl? }
export async function runHomeTool(name, input = {}, deps = {}) {
  let session;
  try { session = await openSession(deps); } catch (e) { return `Couldn't reach Home Assistant: ${e?.message || e}`; }
  try {
    const demo = session.demo;
    const tag = demo ? " (demo home — Home Assistant isn't connected yet)" : "";
    if (name === "home_status") {
      const found = input.room || input.device || input.kind ? findTiles(session.home, input) : null;
      if (found?.error) return found.error;
      if (found && input.device) return `${found.tiles.map((t) => `${t.fullName}: ${t.detail}`).join("; ")}${tag}`;
      return describeHome(session.home, { room: found?.room || null, kind: found ? (found.tiles[0]?.kind || null) : null, demo });
    }
    if (name !== "home_control") return `Unknown home tool "${name}".`;
    const found = findTiles(session.home, input);
    if (found.error) return found.error;
    const tiles = found.tiles.filter((t) => t.tappable);
    if (!tiles.length) return `${found.tiles[0].fullName} is a sensor — it can only be read.`;
    if (tiles.length > 12) return `That's ${tiles.length} devices — say a room or a kind of device.`;
    const lines = [];
    for (const tile of tiles) {
      if (tile.unavailable) { lines.push(`${tile.fullName} is unavailable.`); continue; }
      const call = serviceFor(tile, input.action, input.value);
      if (call.error) { lines.push(call.error); continue; }
      if (needsConfirm(tile, call)) {
        const ok = await (deps.confirm ? deps.confirm(confirmQuestion(tile, call)) : Promise.resolve(false));
        if (!ok) { lines.push(`Left ${tile.fullName} as it was — they said no.`); continue; }
      }
      try {
        await session.conn.call(call.domain, call.service, call.data, [tile.entityId]);
        lines.push(doneLine(tile, call));
      } catch (e) { lines.push(`${tile.fullName}: ${e?.message || "Home Assistant refused that."}`); }
    }
    return `${lines.join(" ")}${tag}`;
  } finally {
    session.release();
  }
}

// A quick command ("turn off the kitchen lights") runs straight away only when it
// names exactly what's in the house; otherwise the message goes to Liv as usual.
export async function homeCommandMatches(input = {}, deps = {}) {
  let session;
  try { session = await openSession(deps); } catch { return false; }
  try {
    const found = findTiles(session.home, input);
    return !found.error && found.tiles.some((t) => t.tappable);
  } finally { session.release(); }
}

// ── The sheet ───────────────────────────────────────────────────────────────────
// deps: { loadConfig, saveConfig({ url, token }), clearConfig(), showToast(text), WebSocketImpl? }
export function openHome(deps = {}) {
  const sheet = openUtilitySheet({
    title: "Home",
    className: "home-sheet",
    headerExtra: `<button type="button" class="icon-btn home-gear" aria-label="Home Assistant connection">${ICON_GEAR}</button>`,
    onClose: () => { closing = true; session?.listeners.delete(onTile); session?.release(onStatus); },
  });
  const body = sheet.body;
  let session = null;
  let closing = false;
  let room = loadTab();
  const busy = new Map(); // entityId → timer

  function onStatus(s) {
    const line = body.querySelector(".home-status");
    if (!line) return;
    line.hidden = s === "online" || s === "closed" || s === "connecting";
    line.innerHTML = s === "reconnecting" ? "Reconnecting to Home Assistant…"
      : s === "offline" ? `Home Assistant is out of reach. <button type="button" class="home-link" data-home-retry>Try again</button>`
        : s === "auth" ? `Home Assistant turned down the token. <button type="button" class="home-link" data-home-setup>Fix connection</button>` : "";
  }
  function onTile(tile) {
    clearTimeout(busy.get(tile.entityId)); busy.delete(tile.entityId);
    const el = body.querySelector(`[data-entity="${CSS.escape(tile.entityId)}"]`);
    if (el) el.outerHTML = tile.kind === "reading" || tile.kind === "status" ? chipHtml(tile) : tileHtml(tile);
    const panel = body.querySelector(".home-panel");
    if (panel && panel.dataset.panelEntity === tile.entityId) fillPanel(panel, tile);
  }

  async function start() {
    body.innerHTML = `<div class="home-loading">Connecting…</div>`;
    try {
      session = await openSession(deps, { onStatus });
      if (closing) { session.release(onStatus); return; }
      session.listeners.add(onTile);
      render();
    } catch (e) {
      if (closing) return;
      renderSetup({ error: e?.message || String(e) });
    }
  }

  function render() {
    const home = session.home;
    if (room !== "all" && !home.rooms.some((r) => r.id === room)) room = "all";
    const rooms = room === "all" ? home.rooms : home.rooms.filter((r) => r.id === room);
    body.innerHTML = `
      ${session.demo ? `<div class="home-banner"><span>Demo home — these devices are made up.</span><button type="button" class="home-link" data-home-setup>Connect Home Assistant</button></div>` : ""}
      <p class="home-status" role="status" hidden></p>
      <div class="home-rooms" role="tablist" aria-label="Rooms">
        ${[{ id: "all", name: "All" }, ...home.rooms].map((r) => `<button type="button" role="tab" class="home-room-tab${r.id === room ? " is-active" : ""}" aria-selected="${r.id === room}" data-room="${esc(r.id)}">${esc(r.name)}</button>`).join("")}
      </div>
      <div class="home-rooms-body">
        ${home.rooms.length ? rooms.map((r) => roomHtml(r, room === "all")).join("") : `<p class="home-empty">Home Assistant has no devices Liv can show yet.</p>`}
      </div>`;
    body.querySelector(".home-room-tab.is-active")?.scrollIntoView?.({ inline: "center", block: "nearest" });
  }

  function roomHtml(r, withHeading) {
    const chips = [...r.readings, ...r.statuses];
    return `<section class="home-room" data-room-id="${esc(r.id)}">
      ${withHeading ? `<h3 class="home-room-name">${esc(r.name)}</h3>` : ""}
      ${chips.length ? `<div class="home-chips">${chips.map(chipHtml).join("")}</div>` : ""}
      ${r.tiles.length ? `<div class="home-grid">${r.tiles.map(tileHtml).join("")}</div>` : ""}
    </section>`;
  }

  function chipHtml(t) {
    const alert = t.kind === "status" && t.state === "on" && ["moisture", "smoke", "carbon_monoxide"].includes(t.deviceClass);
    return `<span class="home-chip${t.kind === "status" && t.state === "on" ? " is-on" : ""}${alert ? " is-alert" : ""}" data-entity="${esc(t.entityId)}" title="${esc(t.fullName)}">${kindIcon(t, 14)}<span>${esc(t.name)}</span><b>${esc(t.detail)}</b></span>`;
  }

  function tileHtml(t) {
    const cls = ["home-tile", `is-${t.kind}`, t.on ? "is-on" : "", t.unavailable ? "is-unavailable" : "", busy.has(t.entityId) ? "is-busy" : "", t.kind === "alarm" && t.state === "triggered" ? "is-alert" : ""].filter(Boolean).join(" ");
    return `<button type="button" class="${cls}" data-entity="${esc(t.entityId)}" aria-pressed="${t.on}"${t.unavailable ? " disabled" : ""}>
      <span class="home-tile-icon">${kindIcon(t)}</span>
      <span class="home-tile-name">${esc(t.name)}</span>
      <span class="home-tile-detail">${esc(t.detail)}</span>
      ${t.hasControls ? `<span class="home-tile-more" aria-hidden="true"></span>` : ""}
    </button>`;
  }

  // ── Actions ──
  async function act(tile, action, value) {
    const call = serviceFor(tile, action, value);
    if (call.error) { deps.showToast?.(call.error); return; }
    if (needsConfirm(tile, call) && !(await askInSheet(confirmQuestion(tile, call), call.service === "alarm_disarm" ? "Disarm" : call.service === "unlock" ? "Unlock" : "Open"))) return;
    markBusy(tile.entityId);
    try {
      await session.conn.call(call.domain, call.service, call.data, [tile.entityId]);
    } catch (e) {
      clearBusy(tile.entityId);
      deps.showToast?.(`${tile.fullName}: ${e?.message || "Home Assistant refused that."}`);
    }
  }
  function markBusy(id) {
    clearTimeout(busy.get(id));
    busy.set(id, setTimeout(() => clearBusy(id), BUSY_MS));
    body.querySelector(`[data-entity="${CSS.escape(id)}"]`)?.classList.add("is-busy");
  }
  function clearBusy(id) {
    clearTimeout(busy.get(id)); busy.delete(id);
    body.querySelector(`[data-entity="${CSS.escape(id)}"]`)?.classList.remove("is-busy");
  }

  // An in-sheet confirm (Approve / Cancel) — never a browser dialog.
  function askInSheet(question, verb = "Confirm") {
    return new Promise((resolve) => {
      body.querySelector(".home-confirm")?.remove();
      const box = document.createElement("div");
      box.className = "home-confirm";
      box.setAttribute("role", "alertdialog");
      box.innerHTML = `<div class="home-confirm-card"><p>${esc(question)}</p><div class="home-confirm-actions"><button type="button" class="home-confirm-no">Cancel</button><button type="button" class="home-confirm-yes">${esc(verb)}</button></div></div>`;
      const finish = (ok) => { box.remove(); resolve(ok); };
      box.querySelector(".home-confirm-no").addEventListener("click", () => finish(false));
      box.querySelector(".home-confirm-yes").addEventListener("click", () => finish(true));
      box.addEventListener("click", (e) => { if (e.target === box) finish(false); });
      body.appendChild(box);
      box.querySelector(".home-confirm-yes").focus();
    });
  }

  // ── Controls panel (press and hold) ──
  function openPanel(tile) {
    body.querySelector(".home-panel")?.remove();
    const panel = document.createElement("div");
    panel.className = "home-panel";
    panel.dataset.panelEntity = tile.entityId;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", tile.fullName);
    body.appendChild(panel);
    fillPanel(panel, tile);
    panel.addEventListener("click", (e) => {
      if (e.target === panel || e.target.closest("[data-panel-close]")) { panel.remove(); return; }
      const cur = session.home.byId.get(panel.dataset.panelEntity);
      const btn = e.target.closest("[data-panel-act]");
      if (!cur || !btn) return;
      const step = Number(btn.dataset.step || 0);
      if (btn.dataset.panelAct === "temp") {
        const target = Number(cur.attributes.temperature);
        if (Number.isFinite(target)) act(cur, "set_temperature", target + step);
      } else if (btn.dataset.panelAct === "mode") {
        session.conn.call("climate", "set_hvac_mode", { hvac_mode: btn.dataset.mode }, [cur.entityId]).catch((err) => deps.showToast?.(err?.message || "Refused."));
      } else act(cur, btn.dataset.panelAct);
    });
    panel.addEventListener("change", (e) => {
      const cur = session.home.byId.get(panel.dataset.panelEntity);
      const range = e.target.closest("input[type=range]");
      if (!cur || !range) return;
      const v = Number(range.value);
      if (cur.kind === "light") act(cur, "set_brightness", v);
      else if (cur.kind === "cover" || cur.kind === "garage") {
        if (cur.kind === "garage" && v > 0) { act(cur, "open"); return; }
        session.conn.call("cover", "set_cover_position", { position: v }, [cur.entityId]).catch((err) => deps.showToast?.(err?.message || "Refused."));
      }
    });
    panel.addEventListener("input", (e) => {
      const range = e.target.closest("input[type=range]");
      const out = panel.querySelector(".home-panel-value");
      if (range && out) out.textContent = `${range.value}%`;
    });
  }

  function fillPanel(panel, tile) {
    // Keep a slider the finger is on.
    if (panel.contains(document.activeElement) && document.activeElement?.type === "range") return;
    const a = tile.attributes || {};
    let controls = "";
    if (tile.kind === "light") {
      const pct = tile.on ? (brightnessPct({ attributes: a }) ?? 100) : 0;
      controls = `<p class="home-panel-value">${pct}%</p>
        <input type="range" class="home-slider" min="0" max="100" step="1" value="${pct}" aria-label="Brightness">
        <div class="home-panel-row"><button type="button" data-panel-act="turn_off">Off</button><button type="button" data-panel-act="turn_on">On</button></div>`;
    } else if (tile.kind === "climate") {
      const target = Number(a.temperature);
      const modes = (a.hvac_modes || []).filter((m) => ["off", "heat", "cool", "heat_cool", "auto"].includes(m));
      const modeName = { off: "Off", heat: "Heat", cool: "Cool", heat_cool: "Heat & cool", auto: "Auto" };
      controls = `<p class="home-panel-value">${Number.isFinite(target) ? `${Math.round(target)}°` : "—"}</p>
        <p class="home-panel-sub">Now ${Number.isFinite(Number(a.current_temperature)) ? `${Math.round(a.current_temperature)}°` : "—"}</p>
        <div class="home-panel-row"><button type="button" data-panel-act="temp" data-step="-1" aria-label="Cooler">−</button><button type="button" data-panel-act="temp" data-step="1" aria-label="Warmer">+</button></div>
        ${modes.length ? `<div class="home-panel-modes">${modes.map((m) => `<button type="button" data-panel-act="mode" data-mode="${m}" class="${tile.state === m ? "is-active" : ""}">${modeName[m]}</button>`).join("")}</div>` : ""}`;
    } else if (tile.kind === "cover" || tile.kind === "garage") {
      const pos = Number.isFinite(a.current_position) ? a.current_position : (tile.on ? 100 : 0);
      controls = `<p class="home-panel-value">${pos}%</p>
        ${tile.kind === "cover" ? `<input type="range" class="home-slider" min="0" max="100" step="1" value="${pos}" aria-label="Position">` : ""}
        <div class="home-panel-row"><button type="button" data-panel-act="close">Close</button><button type="button" data-panel-act="stop">Stop</button><button type="button" data-panel-act="open">Open</button></div>`;
    }
    panel.innerHTML = `<div class="home-panel-card">
      <header><span class="home-tile-icon">${kindIcon(tile, 22)}</span><h3>${esc(tile.fullName)}</h3><button type="button" class="icon-btn" data-panel-close aria-label="Close">✕</button></header>
      <p class="home-panel-state">${esc(tile.detail)}</p>
      ${controls}
    </div>`;
  }

  // ── Connection screen ──
  async function renderSetup({ error = "" } = {}) {
    const cfg = await deps.loadConfig?.().catch(() => null);
    if (closing) return;
    body.innerHTML = `
      <form class="home-setup" autocomplete="off" novalidate>
        <h3 class="info-head">Connect Home Assistant <button type="button" class="settings-info-btn" data-home-info aria-label="How to connect" aria-expanded="false">i</button></h3>
        <div class="settings-info-pop home-info" hidden>
          <p>Liv talks to Home Assistant directly from this device — nothing goes through Liv's servers.</p>
          <p><b>Address:</b> at home, <code>homeassistant.local:8123</code> or the box's IP. To reach it away from home too, use your tunnel's https address (for example Tailscale's <code>…ts.net</code> name).</p>
          <p><b>Token:</b> in Home Assistant, open your profile › Security › Long-lived access tokens › Create token, and paste it here. Each person makes their own, so Home Assistant knows who did what.</p>
          <p>Both stay on this device, encrypted.</p>
        </div>
        <label class="home-field"><span>Address</span><input name="url" type="text" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="homeassistant.local:8123" value="${esc(cfg?.url || "")}" required></label>
        <label class="home-field"><span>Access token</span><input name="token" type="password" placeholder="${cfg?.token ? "Saved — paste a new one to replace it" : "Paste the long-lived token"}" ${cfg?.token ? "" : "required"}></label>
        <p class="home-setup-error" role="alert"${error ? "" : " hidden"}>${esc(error)}</p>
        <div class="home-setup-actions">
          ${cfg ? `<button type="button" class="home-btn-quiet" data-home-forget>Disconnect</button>` : ""}
          <button type="button" class="home-btn-quiet" data-home-back>${cfg ? "Back" : "Demo home"}</button>
          <button type="submit" class="home-btn">Connect</button>
        </div>
      </form>`;
  }

  async function submitSetup(form) {
    const errEl = form.querySelector(".home-setup-error");
    const btn = form.querySelector("[type=submit]");
    const url = form.url.value.trim();
    const old = await deps.loadConfig?.().catch(() => null);
    const token = form.token.value.trim() || old?.token || "";
    const target = normalizeHaUrl(url);
    const fail = (m) => { errEl.textContent = m; errEl.hidden = false; btn.disabled = false; btn.textContent = "Connect"; };
    if (!target) return fail("That doesn't look like an address — for example homeassistant.local:8123.");
    if (!token) return fail("Paste a long-lived access token from Home Assistant.");
    btn.disabled = true; btn.textContent = "Connecting…"; errEl.hidden = true;
    // Try it before saving, so a typo never replaces a working connection.
    let test;
    try {
      test = createHaConnection({ url: target.base, token, WebSocketImpl: deps.WebSocketImpl || globalThis.WebSocket });
      await withTimeout(test.start(), CONNECT_TIMEOUT_MS, "Home Assistant didn't answer at that address.");
      const snap = await test.snapshot();
      test.close();
      await deps.saveConfig?.({ url: target.base, token });
      deps.showToast?.(`Connected — ${buildHome(snap).byId.size} devices.`);
    } catch (e) {
      test?.close();
      return fail(e?.message || String(e));
    }
    await reconnect();
  }

  async function reconnect() {
    if (session) { session.listeners.delete(onTile); session.release(onStatus); session = null; }
    await start();
  }

  // ── Events ──
  let holdTimer = null;
  let held = false;
  body.addEventListener("pointerdown", (e) => {
    const el = e.target.closest(".home-tile");
    if (!el || el.disabled) return;
    held = false;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => {
      const tile = session?.home.byId.get(el.dataset.entity);
      if (tile?.hasControls) { held = true; openPanel(tile); }
    }, HOLD_MS);
  });
  const cancelHold = () => clearTimeout(holdTimer);
  body.addEventListener("pointerup", cancelHold);
  body.addEventListener("pointercancel", cancelHold);
  body.addEventListener("pointerleave", cancelHold);
  body.addEventListener("contextmenu", (e) => {
    const el = e.target.closest(".home-tile");
    if (!el) return;
    e.preventDefault();
    const tile = session?.home.byId.get(el.dataset.entity);
    if (tile?.hasControls) { held = true; openPanel(tile); }
  });

  body.addEventListener("click", async (e) => {
    const t = e.target;
    if (t.closest("[data-home-setup]")) { renderSetup(); return; }
    if (t.closest("[data-home-retry]")) { session?.conn.retry().catch(() => {}); return; }
    if (t.closest("[data-home-back]")) { start(); return; }
    if (t.closest("[data-home-forget]")) {
      if (!(await askInSheet("Disconnect Home Assistant on this device? The address and token are removed.", "Disconnect"))) return;
      await deps.clearConfig?.();
      await reconnect();
      return;
    }
    if (t.closest("[data-home-info]")) {
      const pop = body.querySelector(".home-info");
      const btn = t.closest("[data-home-info]");
      if (pop) { pop.hidden = !pop.hidden; btn.setAttribute("aria-expanded", String(!pop.hidden)); }
      return;
    }
    const tab = t.closest("[data-room]");
    if (tab) { room = tab.dataset.room; saveTab(room); render(); return; }
    const el = t.closest(".home-tile");
    if (el) {
      if (held) { held = false; return; }
      const tile = session?.home.byId.get(el.dataset.entity);
      if (tile) act(tile, "toggle");
    }
  });
  body.addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.target.closest(".home-setup");
    if (form) submitSetup(form);
  });
  sheet.dialog.querySelector(".home-gear")?.addEventListener("click", () => renderSetup());

  start();
  return sheet;
}

function loadTab() { try { return localStorage.getItem(TAB_KEY) || "all"; } catch { return "all"; } }
function saveTab(v) { try { localStorage.setItem(TAB_KEY, v); } catch { /* ignore */ } }

// For tests: drop the shared session.
export function _resetHomeSession() { active = null; opening = null; }
