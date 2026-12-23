// home-assistant.js — Liv's link to Home Assistant (HOME_DESIGN.md).
//
// Liv never talks to a light or a lock itself: Home Assistant (on its own small box
// at home, the owner 2026-12-09) talks to the devices, and Liv talks to Home Assistant
// over its WebSocket API — one connection, opened only while the Home sheet is open
// or Liv is running a home tool, closed again afterwards. Nothing here touches
// Supabase or Netlify: the phone goes straight to the box (at home, or through the
// tunnel when away), so home control costs no egress and no deploys.
//
// Three parts:
//   1. Pure model — Home Assistant's states + registries → rooms of device tiles,
//      what a tap does, what needs a confirm, and how Liv's words find a device.
//   2. The WebSocket client (createHaConnection) — auth, registries, live updates,
//      call_service; reconnects a bounded number of times.
//   3. The demo home (createDemoConnection) — the same interface over made-up
//      devices, so the Home sheet and Liv's tools work before the box arrives.

// ── 1. Model ──────────────────────────────────────────────────────────────────

// Domains Liv shows as tiles you can tap, and read-only ones shown as status chips.
export const CONTROL_DOMAINS = Object.freeze(["light", "switch", "input_boolean", "fan", "cover", "lock", "climate", "media_player", "scene", "script", "alarm_control_panel"]);
const READING_CLASSES = new Set(["temperature", "humidity"]);
const STATUS_CLASSES = new Set(["door", "window", "garage_door", "opening", "motion", "occupancy", "presence", "moisture", "smoke", "carbon_monoxide"]);
// Covers whose opening lets someone in: opening one asks first, like unlocking.
const ENTRY_COVER_CLASSES = new Set(["garage", "gate", "door"]);

export const OTHER_ROOM = Object.freeze({ id: "_other", name: "Other" });

// "homeassistant.local:8123", "192.168.1.20:8123", "https://home.example.ts.net" →
// { base: "http(s)://host[:port]", ws: "ws(s)://host[:port]/api/websocket" } or null.
export function normalizeHaUrl(input) {
  let s = String(input || "").trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `http://${s}`;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol === "ws:") u.protocol = "http:";
  if (u.protocol === "wss:") u.protocol = "https:";
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (!u.hostname || u.username || u.password) return null;
  const base = `${u.protocol}//${u.host}`;
  return { base, ws: `${u.protocol === "https:" ? "wss:" : "ws:"}//${u.host}/api/websocket`, secure: u.protocol === "https:" };
}

const domainOf = (entityId) => String(entityId || "").split(".")[0];
const lower = (s) => String(s || "").toLowerCase();
const words = (s) => lower(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// The name on a tile: Home Assistant's friendly name with the room's name taken off
// the front ("Living Room Lamp" in Living Room → "Lamp").
export function tileName(friendlyName, roomName = "") {
  const name = String(friendlyName || "").trim();
  const room = String(roomName || "").trim();
  if (room && name.toLowerCase().startsWith(`${room.toLowerCase()} `)) {
    const rest = name.slice(room.length).trim();
    if (rest) return rest[0].toUpperCase() + rest.slice(1);
  }
  return name;
}

// What kind of tile an entity is (null → not shown).
export function tileKind(stateObj) {
  const domain = domainOf(stateObj?.entity_id);
  const dc = stateObj?.attributes?.device_class || "";
  if (domain === "sensor") return READING_CLASSES.has(dc) ? "reading" : null;
  if (domain === "binary_sensor") return STATUS_CLASSES.has(dc) ? "status" : null;
  if (domain === "cover") return ENTRY_COVER_CLASSES.has(dc) ? "garage" : "cover";
  if (domain === "input_boolean") return "switch";
  if (domain === "media_player") return "media";
  if (domain === "alarm_control_panel") return "alarm";
  return CONTROL_DOMAINS.includes(domain) ? domain : null;
}

const UNAVAILABLE = new Set(["unavailable", "unknown"]);

export function isOn(stateObj) {
  const s = stateObj?.state;
  const domain = domainOf(stateObj?.entity_id);
  if (domain === "lock") return s === "unlocked" || s === "open" || s === "opening";
  if (domain === "cover") return s === "open" || s === "opening";
  if (domain === "climate") return s && s !== "off";
  if (domain === "media_player") return s === "playing";
  if (domain === "alarm_control_panel") return Boolean(s) && s.startsWith("armed");
  return s === "on";
}

const roundNum = (n) => (Number.isFinite(Number(n)) ? Math.round(Number(n)) : null);

// The short line under a tile's name.
export function tileDetail(stateObj) {
  const s = stateObj?.state;
  const a = stateObj?.attributes || {};
  if (UNAVAILABLE.has(s)) return "Unavailable";
  const kind = tileKind(stateObj);
  switch (kind) {
    case "light": {
      if (s !== "on") return "Off";
      const pct = brightnessPct(stateObj);
      return pct === null ? "On" : `${pct}%`;
    }
    case "lock": return { locked: "Locked", unlocked: "Unlocked", locking: "Locking…", unlocking: "Unlocking…", jammed: "Jammed", open: "Open", opening: "Opening…" }[s] || cap(s);
    case "cover": case "garage": {
      const pos = a.current_position;
      if (s === "open" && Number.isFinite(pos) && pos > 0 && pos < 100) return `${pos}% open`;
      return { open: "Open", closed: "Closed", opening: "Opening…", closing: "Closing…" }[s] || cap(s);
    }
    case "climate": {
      const cur = roundNum(a.current_temperature);
      const target = roundNum(a.temperature);
      if (s === "off") return cur === null ? "Off" : `${cur}° · Off`;
      if (cur !== null && target !== null) return `${cur}° → ${target}°`;
      return cap(s);
    }
    case "media": return { playing: "Playing", paused: "Paused", idle: "Idle", off: "Off", on: "On", standby: "Off" }[s] || cap(s);
    case "scene": case "script": return s === "on" ? "Running" : "Tap to run";
    case "alarm": return { disarmed: "Disarmed", armed_home: "Armed home", armed_away: "Armed away", armed_night: "Armed night", arming: "Arming…", pending: "Pending", triggered: "Triggered!" }[s] || cap(s.replace(/_/g, " "));
    case "reading": {
      const v = Number(s);
      if (!Number.isFinite(v)) return cap(s);
      const unit = a.unit_of_measurement || "";
      return a.device_class === "temperature" ? `${Math.round(v)}°` : `${Math.round(v)}${unit === "%" ? "%" : ` ${unit}`.trimEnd()}`;
    }
    case "status": {
      const dc = a.device_class;
      if (["motion", "occupancy", "presence"].includes(dc)) return s === "on" ? "Motion" : "Clear";
      if (["moisture"].includes(dc)) return s === "on" ? "Wet" : "Dry";
      if (["smoke", "carbon_monoxide"].includes(dc)) return s === "on" ? "Alert" : "Clear";
      return s === "on" ? "Open" : "Closed";
    }
    default: return s === "on" ? "On" : s === "off" ? "Off" : cap(s);
  }
}

function cap(s) { const x = String(s || ""); return x ? x[0].toUpperCase() + x.slice(1) : x; }

export function brightnessPct(stateObj) {
  const b = stateObj?.attributes?.brightness;
  return Number.isFinite(b) ? Math.max(1, Math.round((b / 255) * 100)) : null;
}

// Can this light dim? (Home Assistant lists the colour modes a light supports.)
export function canDim(stateObj) {
  const modes = stateObj?.attributes?.supported_color_modes;
  if (Array.isArray(modes)) return modes.some((m) => m !== "onoff");
  return Number.isFinite(stateObj?.attributes?.brightness);
}

// One tile for the Home sheet and for Liv.
export function toTile(stateObj, room = OTHER_ROOM) {
  const kind = tileKind(stateObj);
  if (!kind) return null;
  const a = stateObj.attributes || {};
  return {
    entityId: stateObj.entity_id,
    domain: domainOf(stateObj.entity_id),
    kind,
    name: tileName(a.friendly_name || stateObj.entity_id, room.name),
    fullName: a.friendly_name || stateObj.entity_id,
    roomId: room.id,
    roomName: room.name,
    state: stateObj.state,
    on: isOn(stateObj),
    unavailable: UNAVAILABLE.has(stateObj.state),
    detail: tileDetail(stateObj),
    tappable: !["reading", "status"].includes(kind),
    hasControls: (kind === "light" && canDim(stateObj)) || kind === "climate" || ((kind === "cover" || kind === "garage") && Number.isFinite(a.current_position)),
    deviceClass: a.device_class || "",
    attributes: a,
  };
}

// States + registries → { rooms: [{ id, name, tiles, readings, statuses }], byId }.
// A device's room: the entity's own area, else its device's area, else Other.
// Hidden, disabled, and config/diagnostic entities are left out.
export function buildHome({ states = [], areas = [], entities = [], devices = [] } = {}) {
  const entityReg = new Map(entities.map((e) => [e.entity_id, e]));
  const deviceArea = new Map(devices.map((d) => [d.id, d.area_id || null]));
  const roomList = areas.map((a) => ({ id: a.area_id, name: a.name || a.area_id }));
  const roomById = new Map(roomList.map((r) => [r.id, r]));
  const buckets = new Map([...roomList, OTHER_ROOM].map((r) => [r.id, { ...r, tiles: [], readings: [], statuses: [] }]));
  const byId = new Map();
  for (const st of states) {
    const reg = entityReg.get(st.entity_id);
    if (reg && (reg.hidden_by || reg.disabled_by || reg.entity_category)) continue;
    const areaId = reg?.area_id || (reg?.device_id ? deviceArea.get(reg.device_id) : null);
    const room = (areaId && roomById.get(areaId)) || OTHER_ROOM;
    const tile = toTile(st, room);
    if (!tile) continue;
    byId.set(tile.entityId, tile);
    const b = buckets.get(room.id);
    (tile.kind === "reading" ? b.readings : tile.kind === "status" ? b.statuses : b.tiles).push(tile);
  }
  const byName = (x, y) => x.name.localeCompare(y.name);
  const rooms = [...buckets.values()]
    .filter((r) => r.tiles.length || r.readings.length || r.statuses.length)
    .map((r) => ({ ...r, tiles: r.tiles.sort(byName), readings: r.readings.sort(byName), statuses: r.statuses.sort(byName) }));
  return { rooms, byId };
}

// Rebuild one tile after a state_changed event (keeps its room).
export function updateTile(home, newState) {
  const old = home?.byId?.get(newState?.entity_id);
  if (!old) return null;
  const tile = toTile(newState, { id: old.roomId, name: old.roomName });
  if (!tile) return null;
  home.byId.set(tile.entityId, tile);
  for (const room of home.rooms) {
    for (const list of [room.tiles, room.readings, room.statuses]) {
      const i = list.findIndex((t) => t.entityId === tile.entityId);
      if (i >= 0) list[i] = tile;
    }
  }
  return tile;
}

// ── Actions ───────────────────────────────────────────────────────────────────

export const HOME_ACTIONS = Object.freeze(["turn_on", "turn_off", "toggle", "set_brightness", "set_temperature", "open", "close", "stop", "lock", "unlock", "activate", "arm", "disarm"]);

// A Liv action (or a tap) on a tile → { domain, service, data } | { error }.
export function serviceFor(tile, action, value) {
  if (!tile) return { error: "No such device." };
  if (!tile.tappable) return { error: `${tile.fullName} is a sensor — it can only be read.` };
  const d = tile.domain;
  const kind = tile.kind;
  const num = Number(value);
  const err = (what) => ({ error: `${tile.fullName} can't ${what}.` });
  if (action === "toggle") {
    if (kind === "lock") return serviceFor(tile, tile.on ? "lock" : "unlock");
    if (kind === "cover" || kind === "garage") return serviceFor(tile, tile.on ? "close" : "open");
    if (kind === "scene" || kind === "script") return serviceFor(tile, "activate");
    if (kind === "media") return { domain: d, service: "media_play_pause", data: {} };
    if (kind === "alarm") return serviceFor(tile, tile.on ? "disarm" : "arm");
    if (kind === "climate") return serviceFor(tile, tile.on ? "turn_off" : "turn_on");
    return { domain: d, service: "toggle", data: {} };
  }
  switch (action) {
    case "turn_on": case "turn_off":
      if (["lock", "cover", "garage", "alarm"].includes(kind)) return err(action === "turn_on" ? "be turned on — try open, unlock or arm" : "be turned off — try close, lock or disarm");
      if (kind === "scene" || kind === "script") return action === "turn_on" ? serviceFor(tile, "activate") : err("be turned off");
      return { domain: d, service: action, data: {} };
    case "set_brightness":
      if (kind !== "light") return err("be dimmed");
      if (!Number.isFinite(num)) return { error: "Give a brightness from 0 to 100." };
      if (num <= 0) return { domain: d, service: "turn_off", data: {} };
      return { domain: d, service: "turn_on", data: { brightness_pct: Math.min(100, Math.round(num)) } };
    case "set_temperature": {
      if (kind !== "climate") return err("take a temperature");
      if (!Number.isFinite(num)) return { error: "Give a temperature." };
      const a = tile.attributes || {};
      const lo = Number.isFinite(a.min_temp) ? a.min_temp : 40, hi = Number.isFinite(a.max_temp) ? a.max_temp : 95;
      if (num < lo || num > hi) return { error: `${tile.fullName} takes ${lo}° to ${hi}°.` };
      return { domain: d, service: "set_temperature", data: { temperature: num } };
    }
    case "open": case "close": case "stop":
      if (kind === "lock" && action === "open") return { domain: d, service: "open", data: {} };
      if (kind !== "cover" && kind !== "garage") return err(action);
      return { domain: d, service: `${action}_cover`, data: {} };
    case "lock": case "unlock":
      if (kind !== "lock") return err(action === "lock" ? "be locked" : "be unlocked");
      return { domain: d, service: action, data: {} };
    case "activate":
      if (kind !== "scene" && kind !== "script") return err("be run");
      return { domain: d, service: "turn_on", data: {} };
    case "arm":
      if (kind !== "alarm") return err("be armed");
      return { domain: d, service: "alarm_arm_away", data: {} };
    case "disarm":
      if (kind !== "alarm") return err("be disarmed");
      return { domain: d, service: "alarm_disarm", data: {} };
    default:
      return { error: `Unknown action "${action}".` };
  }
}

// Anything that lets someone into the house asks first — from a tap or from Liv:
// unlocking or opening a lock, opening a garage door or gate, disarming the alarm.
export function needsConfirm(tile, call) {
  if (!tile || !call || call.error) return false;
  if (tile.kind === "lock") return call.service === "unlock" || call.service === "open";
  if (tile.kind === "garage") return call.service === "open_cover";
  if (tile.kind === "alarm") return call.service === "alarm_disarm";
  return false;
}

export function confirmQuestion(tile, call) {
  const verb = { unlock: "Unlock", open: "Open", open_cover: "Open", alarm_disarm: "Disarm" }[call?.service] || "Change";
  return `${verb} ${tile?.fullName || "this"}?`;
}

// What happened, in a line (Liv's reply after a home tool runs).
export function doneLine(tile, call) {
  const n = tile.fullName;
  switch (call.service) {
    case "turn_on": return call.data?.brightness_pct ? `Set ${n} to ${call.data.brightness_pct}%.` : tile.kind === "scene" || tile.kind === "script" ? `Ran ${n}.` : `Turned on ${n}.`;
    case "turn_off": return `Turned off ${n}.`;
    case "toggle": return `Switched ${n} ${tile.on ? "off" : "on"}.`;
    case "set_temperature": return `Set ${n} to ${call.data.temperature}°.`;
    case "open_cover": return `Opening ${n}.`;
    case "close_cover": return `Closing ${n}.`;
    case "stop_cover": return `Stopped ${n}.`;
    case "lock": return `Locking ${n}.`;
    case "unlock": return `Unlocking ${n}.`;
    case "open": return `Opening ${n}.`;
    case "media_play_pause": return `${tile.state === "playing" ? "Paused" : "Playing"} ${n}.`;
    case "alarm_arm_away": return `Arming ${n}.`;
    case "alarm_disarm": return `Disarming ${n}.`;
    default: return `Done: ${n}.`;
  }
}

// ── Finding devices from Liv's words ───────────────────────────────────────────

// "lights" → light; the words people use for each kind of tile.
const KIND_WORDS = Object.freeze({
  light: ["light", "lights", "lamp", "lamps", "bulb", "bulbs"],
  switch: ["switch", "switches", "plug", "plugs", "outlet", "outlets"],
  fan: ["fan", "fans"],
  cover: ["blind", "blinds", "shade", "shades", "curtain", "curtains", "cover", "covers"],
  garage: ["garage", "garage door", "gate"],
  lock: ["lock", "locks", "door lock", "deadbolt"],
  climate: ["thermostat", "heat", "heating", "ac", "air conditioning", "temperature", "climate"],
  media: ["tv", "television", "speaker", "speakers", "music"],
  scene: ["scene", "scenes"],
  script: ["script", "scripts", "routine"],
  alarm: ["alarm", "security"],
  reading: ["temperature", "humidity"],
  status: ["door", "window", "motion", "sensor", "sensors"],
});

export function kindFromWords(text) {
  const q = words(text);
  if (!q) return null;
  for (const [kind, list] of Object.entries(KIND_WORDS)) if (list.includes(q)) return kind;
  return null;
}

function matchRoom(home, roomText) {
  const q = words(roomText);
  if (!q) return null;
  const rooms = home.rooms;
  return rooms.find((r) => words(r.name) === q)
    || rooms.find((r) => words(r.name).replace(/^the /, "") === q.replace(/^the /, ""))
    || rooms.find((r) => words(r.name).includes(q) || q.includes(words(r.name)))
    || null;
}

// Liv's { device?, room?, kind? } → { tiles, room } | { error }.
// "kitchen lights" → device text that is a room + a kind word is read as both.
export function findTiles(home, { device = "", room = "", kind = "" } = {}) {
  if (!home?.rooms?.length) return { error: "No devices found in Home Assistant." };
  let roomHit = room ? matchRoom(home, room) : null;
  if (room && !roomHit) return { error: `There's no room called "${room}". Rooms: ${home.rooms.map((r) => r.name).join(", ")}.` };
  let kindHit = kind ? (kindFromWords(kind) || (CONTROL_DOMAINS.includes(kind) ? kind : null)) : null;
  let dev = words(device);
  if (dev) {
    // "lights" is a kind, but "lamp" is a kind only when no device is called that.
    const asKind = kindFromWords(dev);
    const named = home.rooms.some((r) => [...r.tiles, ...r.readings, ...r.statuses].some((t) => words(t.name) === dev || words(t.fullName) === dev));
    if (asKind && !kindHit && !named) { kindHit = asKind; dev = ""; }
  }
  if (dev && !roomHit) {
    // "living room lamp" → room Living room, device "lamp"; "kitchen lights" → room + kind.
    for (const r of [...home.rooms].sort((x, y) => y.name.length - x.name.length)) {
      const rn = words(r.name);
      if (dev.startsWith(`${rn} `)) {
        const rest = dev.slice(rn.length).trim();
        // A device's own name first ("living room lamp" is the Lamp), then a kind ("lights").
        const inRoom = [...r.tiles, ...r.readings, ...r.statuses].filter((t) => words(t.name) === rest);
        if (inRoom.length) { roomHit = r; dev = rest; break; }
        const restKind = kindFromWords(rest);
        if (restKind) { roomHit = r; kindHit = kindHit || restKind; dev = ""; break; }
        if ([...r.tiles, ...r.readings, ...r.statuses].some((t) => words(t.name).includes(rest))) { roomHit = r; dev = rest; break; }
      }
    }
  }
  const pool = (roomHit ? [roomHit] : home.rooms).flatMap((r) => [...r.tiles, ...r.readings, ...r.statuses]);
  let hits = kindHit ? pool.filter((t) => t.kind === kindHit) : pool;
  if (dev) {
    const exact = hits.filter((t) => words(t.name) === dev || words(t.fullName) === dev);
    const partial = hits.filter((t) => words(t.fullName).includes(dev) || dev.includes(words(t.name)));
    const wordHits = hits.filter((t) => dev.split(" ").every((w) => words(t.fullName).includes(w)));
    hits = exact.length ? exact : partial.length ? partial : wordHits;
  }
  if (!dev && !kindHit && !roomHit) return { error: "Say which device, room or kind of device." };
  // One device named, several rooms have one ("the lamp") → ask, don't switch them all.
  if (dev && hits.length > 1 && new Set(hits.map((t) => t.roomId)).size > 1) {
    return { error: `Which one: ${hits.map((t) => `${t.name} in ${t.roomName}`).join(", ")}?`, ambiguous: hits };
  }
  if (!hits.length) {
    const where = roomHit ? ` in ${roomHit.name}` : "";
    return { error: `Couldn't find ${device || kind || "that"}${where}.` };
  }
  return { tiles: hits, room: roomHit };
}

// A plain-text rundown of the home for Liv (home_status).
export function describeHome(home, { room = null, kind = null, demo = false } = {}) {
  const rooms = room ? [room] : home.rooms;
  const lines = [];
  if (demo) lines.push("(Demo home — Home Assistant isn't connected on this phone yet; these are made-up devices.)");
  for (const r of rooms) {
    const pick = (list) => (kind ? list.filter((t) => t.kind === kind) : list);
    const tiles = pick(r.tiles), readings = pick(r.readings), statuses = pick(r.statuses);
    if (!tiles.length && !readings.length && !statuses.length) continue;
    const parts = [...readings, ...tiles, ...statuses].map((t) => `${t.name}: ${t.detail}`);
    lines.push(`${r.name} — ${parts.join("; ")}`);
  }
  return lines.length > (demo ? 1 : 0) ? lines.join("\n") : "Nothing matches.";
}

// ── 2. The WebSocket client ──────────────────────────────────────────────────────

export const RECONNECT_DELAYS_MS = Object.freeze([2000, 5000, 15000]);
const REQUEST_TIMEOUT_MS = 20000;

// Opens the socket, signs in, and offers the few calls Liv needs. Every call
// returns a promise; a dropped socket rejects what's waiting and tries again
// RECONNECT_DELAYS_MS.length times (then onStatus("offline") until retry()).
export function createHaConnection({ url, token, WebSocketImpl = globalThis.WebSocket, onStatus = () => {}, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const target = normalizeHaUrl(url);
  if (!target) throw new Error("That doesn't look like a Home Assistant address.");
  if (!token) throw new Error("A Home Assistant access token is needed.");
  if (!WebSocketImpl) throw new Error("This device can't open a WebSocket.");
  let ws = null;
  let nextId = 1;
  let closedByUs = false;
  let attempt = 0;
  let reconnectTimer = null;
  const pending = new Map();
  let ready = null; // promise of the signed-in socket
  let version = "";

  const failAll = (err) => {
    for (const p of pending.values()) { clearTimer(p.timer); p.reject(err); }
    pending.clear();
  };

  function open(isReconnect = false) {
    ready = new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };
      onStatus("connecting");
      try { ws = new WebSocketImpl(target.ws); } catch (e) { done(reject, new Error(`Couldn't reach Home Assistant: ${e?.message || e}`)); return; }
      const sock = ws;
      sock.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data)); } catch { return; }
        for (const m of Array.isArray(msg) ? msg : [msg]) handle(m, sock, resolve, reject, done);
      };
      sock.onerror = () => { /* onclose follows with the reason */ };
      sock.onclose = () => {
        if (sock !== ws) return;
        const err = new Error("The connection to Home Assistant closed.");
        failAll(err);
        for (const entry of wanted) entry.id = null;
        if (!settled) {
          done(reject, new Error("Couldn't reach Home Assistant — check the address and that you're at home or on the tunnel."));
          if (isReconnect && !closedByUs) scheduleReconnect(); else onStatus("offline");
          return;
        }
        if (closedByUs) return;
        scheduleReconnect();
      };
    });
    ready.catch(() => {});
    return ready;
  }

  function handle(m, sock, resolve, reject, done) {
    if (m.type === "auth_required") { version = m.ha_version || ""; sock.send(JSON.stringify({ type: "auth", access_token: token })); return; }
    if (m.type === "auth_ok") { attempt = 0; version = m.ha_version || version; onStatus("online"); done(resolve, sock); resubscribe(); return; }
    if (m.type === "auth_invalid") { closedByUs = true; onStatus("auth"); done(reject, new Error("Home Assistant turned down the access token — make a new one in your Home Assistant profile.")); try { sock.close(); } catch { /* ignore */ } return; }
    if (m.type === "pong") { const p = pending.get(m.id); if (p) { pending.delete(m.id); clearTimer(p.timer); p.resolve(true); } return; }
    if (m.type === "result") {
      const p = pending.get(m.id);
      if (!p) return;
      if (!p.subscription) pending.delete(m.id);
      clearTimer(p.timer);
      if (m.success) p.resolve(m.result); else p.reject(new Error(m.error?.message || "Home Assistant refused that."));
      return;
    }
    if (m.type === "event") {
      for (const l of wanted) if (l.id === m.id) { try { l.fn(m.event); } catch { /* a listener's own error */ } }
    }
  }

  function scheduleReconnect() {
    if (attempt >= RECONNECT_DELAYS_MS.length) { onStatus("offline"); return; }
    const delay = RECONNECT_DELAYS_MS[attempt++];
    onStatus("reconnecting");
    clearTimer(reconnectTimer);
    reconnectTimer = setTimer(() => { open(true).catch(() => {}); }, delay);
  }

  async function send(payload, { subscription = false } = {}) {
    const sock = await (ready || open());
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimer(() => { pending.delete(id); reject(new Error("Home Assistant didn't answer in time.")); }, REQUEST_TIMEOUT_MS);
      pending.set(id, { resolve: (v) => resolve(subscription ? { id, result: v } : v), reject, timer, subscription });
      try { sock.send(JSON.stringify({ id, ...payload })); } catch (e) { pending.delete(id); clearTimer(timer); reject(e); }
    });
  }

  // state_changed subscriptions, made again after a reconnect (id → null on close).
  const wanted = new Set();
  async function subscribeOne(entry) {
    if (entry.inflight || entry.id != null) return;
    entry.inflight = true;
    try {
      const { id } = await send({ type: "subscribe_events", event_type: "state_changed" }, { subscription: true });
      if (wanted.has(entry)) entry.id = id;
    } finally { entry.inflight = false; }
  }
  function resubscribe() {
    for (const entry of wanted) subscribeOne(entry).catch(() => {});
  }

  return {
    get version() { return version; },
    async start() { closedByUs = false; await (ready || open()); return true; },
    async snapshot() {
      const [states, areas, entities, devices] = await Promise.all([
        send({ type: "get_states" }),
        send({ type: "config/area_registry/list" }).catch(() => []),
        send({ type: "config/entity_registry/list" }).catch(() => []),
        send({ type: "config/device_registry/list" }).catch(() => []),
      ]);
      return { states, areas, entities, devices };
    },
    // fn(entityId, newState). Returns an unsubscribe function.
    onStateChange(fn) {
      const entry = { id: null, inflight: false, fn: (ev) => { const d = ev?.data; if (d?.entity_id) fn(d.entity_id, d.new_state || null); } };
      wanted.add(entry);
      subscribeOne(entry).catch(() => {});
      return () => {
        wanted.delete(entry);
        if (entry.id != null) send({ type: "unsubscribe_events", subscription: entry.id }).catch(() => {});
      };
    },
    call(domain, service, data = {}, entityIds = []) {
      return send({ type: "call_service", domain, service, service_data: data, target: { entity_id: entityIds } });
    },
    ping() { return send({ type: "ping" }); },
    retry() { attempt = 0; closedByUs = false; clearTimer(reconnectTimer); for (const e of wanted) e.id = null; const old = ws; ws = null; try { old?.close(); } catch { /* ignore */ } return open(); },
    close() {
      closedByUs = true;
      clearTimer(reconnectTimer);
      failAll(new Error("Closed."));
      wanted.clear();
      try { ws?.close(); } catch { /* ignore */ }
      ws = null; ready = null;
      onStatus("closed");
    },
  };
}

// ── 3. The demo home ──────────────────────────────────────────────────────────────

// Made-up devices in Home Assistant's own shapes, so the sheet and Liv's tools run
// on exactly the code paths a real home uses.
export function demoHomeData() {
  const st = (entity_id, state, attributes = {}) => ({ entity_id, state, attributes });
  return {
    areas: [
      { area_id: "living_room", name: "Living room" },
      { area_id: "kitchen", name: "Kitchen" },
      { area_id: "bedroom", name: "Bedroom" },
      { area_id: "nursery", name: "Nursery" },
      { area_id: "entry", name: "Entry" },
    ],
    devices: [],
    entities: [
      ["light.living_room_lamp", "living_room"], ["light.living_room_ceiling", "living_room"], ["media_player.living_room_tv", "living_room"],
      ["cover.living_room_blinds", "living_room"], ["sensor.living_room_temperature", "living_room"], ["sensor.living_room_humidity", "living_room"],
      ["climate.thermostat", "living_room"], ["scene.movie_night", "living_room"],
      ["light.kitchen_pendants", "kitchen"], ["switch.kitchen_coffee_maker", "kitchen"], ["binary_sensor.kitchen_leak", "kitchen"],
      ["light.bedroom_lamp", "bedroom"], ["fan.bedroom_fan", "bedroom"], ["scene.goodnight", "bedroom"],
      ["light.nursery_nightlight", "nursery"], ["sensor.nursery_temperature", "nursery"],
      ["lock.front_door", "entry"], ["binary_sensor.front_door", "entry"], ["light.entry_light", "entry"], ["alarm_control_panel.home_alarm", "entry"],
    ].map(([entity_id, area_id]) => ({ entity_id, area_id, device_id: null })),
    states: [
      st("light.living_room_lamp", "on", { friendly_name: "Living room Lamp", brightness: 160, supported_color_modes: ["brightness"] }),
      st("light.living_room_ceiling", "off", { friendly_name: "Living room Ceiling", supported_color_modes: ["color_temp"] }),
      st("media_player.living_room_tv", "off", { friendly_name: "Living room TV" }),
      st("cover.living_room_blinds", "open", { friendly_name: "Living room Blinds", current_position: 100, device_class: "blind" }),
      st("sensor.living_room_temperature", "70.4", { friendly_name: "Living room Temperature", device_class: "temperature", unit_of_measurement: "°F" }),
      st("sensor.living_room_humidity", "38", { friendly_name: "Living room Humidity", device_class: "humidity", unit_of_measurement: "%" }),
      st("climate.thermostat", "heat", { friendly_name: "Thermostat", current_temperature: 70, temperature: 69, hvac_modes: ["off", "heat", "cool", "heat_cool"], min_temp: 50, max_temp: 90 }),
      st("scene.movie_night", "2026-12-01T20:00:00Z", { friendly_name: "Movie night" }),
      st("light.kitchen_pendants", "off", { friendly_name: "Kitchen Pendants", supported_color_modes: ["brightness"] }),
      st("switch.kitchen_coffee_maker", "off", { friendly_name: "Kitchen Coffee maker" }),
      st("binary_sensor.kitchen_leak", "off", { friendly_name: "Kitchen Leak", device_class: "moisture" }),
      st("light.bedroom_lamp", "off", { friendly_name: "Bedroom Lamp", supported_color_modes: ["brightness"] }),
      st("fan.bedroom_fan", "off", { friendly_name: "Bedroom Fan" }),
      st("scene.goodnight", "2026-12-08T22:30:00Z", { friendly_name: "Goodnight" }),
      st("light.nursery_nightlight", "on", { friendly_name: "Nursery Nightlight", brightness: 25, supported_color_modes: ["brightness"] }),
      st("sensor.nursery_temperature", "68.9", { friendly_name: "Nursery Temperature", device_class: "temperature", unit_of_measurement: "°F" }),
      st("lock.front_door", "locked", { friendly_name: "Front door" }),
      st("binary_sensor.front_door", "off", { friendly_name: "Front door sensor", device_class: "door" }),
      st("light.entry_light", "off", { friendly_name: "Entry Light", supported_color_modes: ["onoff"] }),
      st("alarm_control_panel.home_alarm", "disarmed", { friendly_name: "Home alarm" }),
    ],
  };
}

// What a service does to a state (the demo's stand-in for Home Assistant). Pure.
export function applyService(stateObj, domain, service, data = {}) {
  const next = { ...stateObj, attributes: { ...(stateObj.attributes || {}) } };
  const a = next.attributes;
  const on = isOn(stateObj);
  switch (`${domain}.${service}`) {
    case "light.turn_on":
      next.state = "on";
      if (Number.isFinite(data.brightness_pct)) a.brightness = Math.round((data.brightness_pct / 100) * 255);
      else if (!Number.isFinite(a.brightness) && canDim(stateObj)) a.brightness = 255;
      return next;
    case "light.turn_off": next.state = "off"; return next;
    case "light.toggle": case "switch.toggle": case "fan.toggle": case "input_boolean.toggle":
      return applyService(stateObj, domain, on ? "turn_off" : "turn_on", data);
    case "switch.turn_on": case "fan.turn_on": case "input_boolean.turn_on": case "media_player.turn_on": next.state = "on"; return next;
    case "switch.turn_off": case "fan.turn_off": case "input_boolean.turn_off": case "media_player.turn_off": next.state = "off"; return next;
    case "media_player.media_play_pause": next.state = stateObj.state === "playing" ? "paused" : "playing"; return next;
    case "media_player.toggle": next.state = on ? "off" : "on"; return next;
    case "cover.open_cover": next.state = "open"; if ("current_position" in a) a.current_position = 100; return next;
    case "cover.close_cover": next.state = "closed"; if ("current_position" in a) a.current_position = 0; return next;
    case "cover.stop_cover": return next;
    case "cover.set_cover_position": a.current_position = data.position; next.state = data.position > 0 ? "open" : "closed"; return next;
    case "lock.lock": next.state = "locked"; return next;
    case "lock.unlock": case "lock.open": next.state = "unlocked"; return next;
    case "climate.set_temperature": a.temperature = data.temperature; return next;
    case "climate.set_hvac_mode": next.state = data.hvac_mode; return next;
    case "climate.turn_off": next.state = "off"; return next;
    case "climate.turn_on": next.state = (a.hvac_modes || []).find((m) => m !== "off") || "heat"; return next;
    case "scene.turn_on": case "script.turn_on": next.state = new Date().toISOString(); return next;
    case "alarm_control_panel.alarm_arm_away": next.state = "armed_away"; return next;
    case "alarm_control_panel.alarm_disarm": next.state = "disarmed"; return next;
    default: throw new Error(`The demo home can't do ${domain}.${service}.`);
  }
}

// The demo, with the same interface as createHaConnection.
export function createDemoConnection({ onStatus = () => {}, delayMs = 150, setTimer = setTimeout } = {}) {
  const data = demoHomeData();
  const states = new Map(data.states.map((s) => [s.entity_id, s]));
  const subs = new Set();
  return {
    demo: true,
    version: "demo",
    async start() { onStatus("online"); return true; },
    async snapshot() { return { ...data, states: [...states.values()].map((s) => ({ ...s, attributes: { ...s.attributes } })) }; },
    onStateChange(fn) { subs.add(fn); return () => subs.delete(fn); },
    async call(domain, service, payload = {}, entityIds = []) {
      const changed = [];
      for (const id of entityIds) {
        const cur = states.get(id);
        if (!cur) throw new Error(`No entity ${id}.`);
        const next = applyService(cur, domain, service, payload);
        states.set(id, next);
        changed.push(next);
      }
      setTimer(() => { for (const s of changed) for (const fn of subs) fn(s.entity_id, s); }, delayMs);
      return { context: { id: "demo" } };
    },
    async ping() { return true; },
    async retry() { return true; },
    close() { subs.clear(); onStatus("closed"); },
  };
}
