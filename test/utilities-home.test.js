// Home (HOME_DESIGN.md): the Home Assistant model, the WebSocket client against a
// stand-in Home Assistant, the demo home, Liv's home tools and quick commands.
import { describe, it, expect, beforeEach } from "vitest";
import {
  normalizeHaUrl, tileName, tileKind, buildHome, updateTile, serviceFor, needsConfirm, confirmQuestion,
  findTiles, describeHome, HOME_ACTIONS, demoHomeData, applyService, createHaConnection, createDemoConnection,
  RECONNECT_DELAYS_MS,
} from "../home-assistant.js";
import { HOME_TOOL_ACTIONS, DEVICE_TOOLS, parseQuickCommand } from "../assistant-device-tools.js";
import { assistantTool } from "../assistant-tools.js";
import { runHomeTool, homeCommandMatches, _resetHomeSession } from "../home-ui.js";

// ── A stand-in Home Assistant speaking the real WebSocket protocol ────────────────
function fakeHa({ token = "good", data = demoHomeData(), refuseConnect = false } = {}) {
  const ctl = { refuse: refuseConnect };
  const sockets = [];
  const states = new Map(data.states.map((s) => [s.entity_id, s]));
  const calls = [];
  class FakeWS {
    constructor(url) {
      this.url = url; this.sent = []; this.subs = new Set(); this.closed = false;
      sockets.push(this);
      queueMicrotask(() => {
        if (ctl.refuse) { this.close(); return; }
        this.emit({ type: "auth_required", ha_version: "2026.12.0" });
      });
    }
    emit(m) { if (!this.closed) this.onmessage?.({ data: JSON.stringify(m) }); }
    send(raw) {
      const m = JSON.parse(raw);
      this.sent.push(m);
      queueMicrotask(() => this.reply(m));
    }
    reply(m) {
      if (m.type === "auth") { this.emit(m.access_token === token ? { type: "auth_ok", ha_version: "2026.12.0" } : { type: "auth_invalid", message: "Invalid access token" }); return; }
      const ok = (result) => this.emit({ id: m.id, type: "result", success: true, result });
      switch (m.type) {
        case "get_states": ok([...states.values()]); break;
        case "config/area_registry/list": ok(data.areas); break;
        case "config/entity_registry/list": ok(data.entities); break;
        case "config/device_registry/list": ok(data.devices); break;
        case "subscribe_events": this.subs.add(m.id); ok(null); break;
        case "unsubscribe_events": this.subs.delete(m.subscription); ok(null); break;
        case "ping": this.emit({ id: m.id, type: "pong" }); break;
        case "call_service": {
          calls.push(m);
          try {
            for (const id of m.target.entity_id) {
              const next = applyService(states.get(id), m.domain, m.service, m.service_data);
              states.set(id, next);
              for (const sub of this.subs) this.emit({ id: sub, type: "event", event: { event_type: "state_changed", data: { entity_id: id, new_state: next } } });
            }
            ok({ context: { id: "c" } });
          } catch (e) { this.emit({ id: m.id, type: "result", success: false, error: { code: "not_found", message: e.message } }); }
          break;
        }
        default: this.emit({ id: m.id, type: "result", success: false, error: { message: "unknown command" } });
      }
    }
    close() { if (this.closed) return; this.closed = true; queueMicrotask(() => this.onclose?.({})); }
    drop() { this.closed = true; this.onclose?.({}); } // the network goes away
  }
  return { FakeWS, sockets, states, calls, ctl };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("home model", () => {
  const home = buildHome(demoHomeData());

  it("reads addresses people type", () => {
    expect(normalizeHaUrl("homeassistant.local:8123")).toEqual({ base: "http://homeassistant.local:8123", ws: "ws://homeassistant.local:8123/api/websocket", secure: false });
    expect(normalizeHaUrl("https://home.tail1234.ts.net/")).toMatchObject({ base: "https://home.tail1234.ts.net", ws: "wss://home.tail1234.ts.net/api/websocket" });
    expect(normalizeHaUrl("192.168.1.20:8123").ws).toBe("ws://192.168.1.20:8123/api/websocket");
    expect(normalizeHaUrl("wss://x.example")?.base).toBe("https://x.example");
    expect(normalizeHaUrl("")).toBeNull();
    expect(normalizeHaUrl("ftp://x")).toBeNull();
    expect(normalizeHaUrl("http://user:pw@x")).toBeNull();
  });

  it("puts devices in their rooms, sensors as chips, and drops what isn't for people", () => {
    expect(home.rooms.map((r) => r.name)).toEqual(["Living room", "Kitchen", "Bedroom", "Nursery", "Entry"]);
    const living = home.rooms[0];
    expect(living.tiles.map((t) => t.name)).toContain("Lamp");
    expect(living.readings.map((t) => t.detail)).toEqual(["38%", "70°"]);
    const hidden = buildHome({ ...demoHomeData(), entities: demoHomeData().entities.map((e) => (e.entity_id === "light.living_room_lamp" ? { ...e, hidden_by: "user" } : e)) });
    expect(hidden.byId.has("light.living_room_lamp")).toBe(false);
    const diag = buildHome({ states: [{ entity_id: "switch.reboot", state: "off", attributes: {} }], entities: [{ entity_id: "switch.reboot", entity_category: "config" }] });
    expect(diag.rooms).toEqual([]);
  });

  it("finds a device's room through its device when the entity has none, else Other", () => {
    const h = buildHome({
      states: [{ entity_id: "light.a", state: "on", attributes: { friendly_name: "Den Lamp" } }, { entity_id: "light.b", state: "off", attributes: { friendly_name: "Spare" } }],
      areas: [{ area_id: "den", name: "Den" }],
      entities: [{ entity_id: "light.a", device_id: "d1", area_id: null }],
      devices: [{ id: "d1", area_id: "den" }],
    });
    expect(h.rooms.map((r) => [r.name, r.tiles.map((t) => t.name)])).toEqual([["Den", ["Lamp"]], ["Other", ["Spare"]]]);
  });

  it("names tiles without the room in front", () => {
    expect(tileName("Kitchen Pendants", "Kitchen")).toBe("Pendants");
    expect(tileName("Kitchen", "Kitchen")).toBe("Kitchen");
    expect(tileName("Thermostat", "Living room")).toBe("Thermostat");
  });

  it("knows what a tap does, and what asks first", () => {
    const lock = home.byId.get("lock.front_door");
    const unlock = serviceFor(lock, "toggle");
    expect(unlock).toMatchObject({ domain: "lock", service: "unlock" });
    expect(needsConfirm(lock, unlock)).toBe(true);
    expect(confirmQuestion(lock, unlock)).toBe("Unlock Front door?");
    expect(needsConfirm(lock, serviceFor(lock, "lock"))).toBe(false);
    const blinds = home.byId.get("cover.living_room_blinds");
    expect(serviceFor(blinds, "toggle")).toMatchObject({ service: "close_cover" });
    expect(needsConfirm(blinds, serviceFor(blinds, "open"))).toBe(false);
    const garage = { ...blinds, kind: "garage" };
    expect(needsConfirm(garage, serviceFor(garage, "open"))).toBe(true);
    const alarm = home.byId.get("alarm_control_panel.home_alarm");
    expect(needsConfirm(alarm, serviceFor(alarm, "arm"))).toBe(false);
    expect(needsConfirm({ ...alarm, on: true }, serviceFor({ ...alarm, on: true }, "toggle"))).toBe(true);
    const lamp = home.byId.get("light.living_room_lamp");
    expect(serviceFor(lamp, "set_brightness", 30)).toEqual({ domain: "light", service: "turn_on", data: { brightness_pct: 30 } });
    expect(serviceFor(lamp, "set_brightness", 0)).toMatchObject({ service: "turn_off" });
    expect(serviceFor(lamp, "unlock").error).toMatch(/can't be unlocked/);
    expect(serviceFor(home.byId.get("climate.thermostat"), "set_temperature", 120).error).toMatch(/50° to 90°/);
    expect(serviceFor(home.byId.get("sensor.nursery_temperature"), "toggle").error).toMatch(/sensor/);
    expect(serviceFor(home.byId.get("scene.goodnight"), "turn_on")).toMatchObject({ domain: "scene", service: "turn_on" });
  });

  it("finds devices from Liv's words", () => {
    const ids = (q) => { const r = findTiles(home, q); return r.error || r.tiles.map((t) => t.entityId); };
    expect(ids({ device: "living room lamp" })).toEqual(["light.living_room_lamp"]);
    expect(ids({ device: "kitchen lights" })).toEqual(["light.kitchen_pendants"]);
    expect(ids({ room: "bedroom", kind: "lights" })).toEqual(["light.bedroom_lamp"]);
    expect(ids({ device: "front door" })).toEqual(["lock.front_door"]);
    expect(ids({ kind: "thermostat" })).toEqual(["climate.thermostat"]);
    expect(ids({ device: "lamp" })).toMatch(/^Which one: Lamp in Living room, Lamp in Bedroom\?/);
    expect(ids({ room: "garage" })).toMatch(/no room called "garage"/);
    expect(ids({ device: "jacuzzi" })).toMatch(/Couldn't find jacuzzi/);
  });

  it("describes the house for Liv, saying when it's the demo", () => {
    const text = describeHome(home, { demo: true });
    expect(text.split("\n")[0]).toMatch(/Demo home/);
    expect(text).toContain("Entry — Front door: Locked; Home alarm: Disarmed; Light: Off; Front door sensor: Closed");
  });

  it("updates one tile from a state_changed event", () => {
    const h = buildHome(demoHomeData());
    const t = updateTile(h, { entity_id: "light.kitchen_pendants", state: "on", attributes: { friendly_name: "Kitchen Pendants", brightness: 128, supported_color_modes: ["brightness"] } });
    expect(t).toMatchObject({ on: true, detail: "50%", name: "Pendants", roomName: "Kitchen" });
    expect(h.rooms.find((r) => r.name === "Kitchen").tiles.find((x) => x.entityId === "light.kitchen_pendants").on).toBe(true);
  });

  it("keeps Liv's tool actions in step with the model", () => {
    expect([...HOME_TOOL_ACTIONS]).toEqual([...HOME_ACTIONS]);
    const spec = DEVICE_TOOLS.find((t) => t.name === "home_control");
    expect(spec.input_schema.properties.action.enum).toEqual([...HOME_ACTIONS]);
    expect(assistantTool("home_status").access).toBe("read");
    expect(assistantTool("home_control").access).toBe("control");
  });
});

describe("Home Assistant WebSocket client", () => {
  it("signs in, loads the house, hears changes and calls services", async () => {
    const ha = fakeHa();
    const statuses = [];
    const conn = createHaConnection({ url: "homeassistant.local:8123", token: "good", WebSocketImpl: ha.FakeWS, onStatus: (s) => statuses.push(s) });
    await conn.start();
    expect(ha.sockets[0].url).toBe("ws://homeassistant.local:8123/api/websocket");
    expect(conn.version).toBe("2026.12.0");
    const home = buildHome(await conn.snapshot());
    expect(home.byId.size).toBe(demoHomeData().states.length);
    const seen = [];
    conn.onStateChange((id, st) => seen.push([id, st.state]));
    await flush();
    await conn.call("light", "turn_on", { brightness_pct: 40 }, ["light.kitchen_pendants"]);
    await flush();
    expect(seen).toEqual([["light.kitchen_pendants", "on"]]);
    expect(ha.calls[0]).toMatchObject({ type: "call_service", domain: "light", service: "turn_on", service_data: { brightness_pct: 40 }, target: { entity_id: ["light.kitchen_pendants"] } });
    expect(ha.states.get("light.kitchen_pendants").attributes.brightness).toBe(102);
    await expect(conn.call("light", "explode", {}, ["light.kitchen_pendants"])).rejects.toThrow(/can't do light.explode/);
    expect(statuses).toContain("online");
    conn.close();
  });

  it("says plainly when the token is refused", async () => {
    const ha = fakeHa();
    const statuses = [];
    const conn = createHaConnection({ url: "h:8123", token: "bad", WebSocketImpl: ha.FakeWS, onStatus: (s) => statuses.push(s) });
    await expect(conn.start()).rejects.toThrow(/turned down the access token/);
    expect(statuses).toContain("auth");
  });

  it("says plainly when Home Assistant can't be reached", async () => {
    const ha = fakeHa({ refuseConnect: true });
    const conn = createHaConnection({ url: "h:8123", token: "good", WebSocketImpl: ha.FakeWS });
    await expect(conn.start()).rejects.toThrow(/Couldn't reach Home Assistant/);
  });

  it("reconnects a bounded number of times, re-subscribing, then stops", async () => {
    const ha = fakeHa();
    const timers = [];
    const statuses = [];
    const conn = createHaConnection({ url: "h:8123", token: "good", WebSocketImpl: ha.FakeWS, onStatus: (s) => statuses.push(s), setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} });
    await conn.start();
    const seen = [];
    conn.onStateChange((id) => seen.push(id));
    await flush();
    ha.sockets[0].drop();
    const reconnects = () => timers.filter((t) => RECONNECT_DELAYS_MS.includes(t.ms));
    expect(reconnects().map((t) => t.ms)).toEqual([RECONNECT_DELAYS_MS[0]]);
    reconnects()[0].fn();
    await flush(); await flush();
    expect(ha.sockets.length).toBe(2);
    expect(ha.sockets[1].sent.filter((m) => m.type === "subscribe_events").length).toBe(1);
    await conn.call("switch", "turn_on", {}, ["switch.kitchen_coffee_maker"]);
    await flush();
    expect(seen).toEqual(["switch.kitchen_coffee_maker"]);
    // A success starts the count again; now the box stays down: three tries in all, then offline.
    ha.ctl.refuse = true;
    ha.sockets.at(-1).drop();
    for (let i = 1; i <= RECONNECT_DELAYS_MS.length + 1; i++) {
      const t = reconnects()[i];
      if (t) { t.fn(); await flush(); await flush(); }
    }
    expect(reconnects().length).toBe(1 + RECONNECT_DELAYS_MS.length);
    expect(statuses.at(-1)).toBe("offline");
    conn.close();
  });
});

describe("demo home and Liv's home tools", () => {
  beforeEach(() => _resetHomeSession());
  const demoDeps = (confirm = async () => true) => ({ loadConfig: async () => null, confirm });

  it("the demo answers like Home Assistant does", async () => {
    const c = createDemoConnection({ delayMs: 0 });
    await c.start();
    const seen = [];
    c.onStateChange((id, st) => seen.push(`${id}=${st.state}`));
    await c.call("lock", "unlock", {}, ["lock.front_door"]);
    await flush();
    expect(seen).toEqual(["lock.front_door=unlocked"]);
  });

  it("controls the house and reports back, tagged as the demo", async () => {
    const out = await runHomeTool("home_control", { action: "turn_off", device: "living room lamp" }, demoDeps());
    expect(out).toMatch(/^Turned off Living room Lamp\. \(demo home/);
    const status = await runHomeTool("home_status", { device: "living room lamp" }, demoDeps());
    expect(status).toMatch(/Living room Lamp: (Off|63%)/);
  });

  it("asks before unlocking, and leaves it locked on a no", async () => {
    const asked = [];
    const no = await runHomeTool("home_control", { action: "unlock", device: "front door" }, demoDeps(async (q) => { asked.push(q); return false; }));
    expect(asked).toEqual(["Unlock Front door?"]);
    expect(no).toMatch(/Left Front door as it was/);
    const yes = await runHomeTool("home_control", { action: "unlock", device: "front door" }, demoDeps(async () => true));
    expect(yes).toMatch(/^Unlocking Front door\./);
  });

  it("acts on a room's lights together, and refuses a sensor", async () => {
    const out = await runHomeTool("home_control", { action: "turn_on", room: "living room", kind: "lights" }, demoDeps());
    expect(out).toMatch(/Turned on Living room Ceiling\. Turned on Living room Lamp\./);
    expect(await runHomeTool("home_control", { action: "turn_on", device: "nursery temperature" }, demoDeps())).toMatch(/sensor/);
  });

  it("quick commands run only when they name something in the house", async () => {
    expect(parseQuickCommand("turn off the kitchen lights")).toEqual({ tool: "home_control", input: { action: "turn_off", device: "kitchen lights" } });
    expect(parseQuickCommand("lock the front door")).toEqual({ tool: "home_control", input: { action: "lock", device: "front door" } });
    expect(parseQuickCommand("dim the living room lamp to 30%")).toEqual({ tool: "home_control", input: { action: "set_brightness", device: "living room lamp", value: 30 } });
    expect(parseQuickCommand("set the thermostat to 68")).toEqual({ tool: "home_control", input: { action: "set_temperature", kind: "thermostat", value: 68 } });
    expect(parseQuickCommand("open calendar")).toEqual({ tool: "open_page", input: { page: "calendar" } });
    expect(await homeCommandMatches({ action: "turn_off", device: "kitchen lights" }, demoDeps())).toBe(true);
    expect(await homeCommandMatches({ action: "turn_on", device: "dark mode" }, demoDeps())).toBe(false);
    expect(await homeCommandMatches({ action: "turn_on", device: "lamp" }, demoDeps())).toBe(false); // which lamp? → Liv asks
  });

  it("uses the saved Home Assistant over the demo, and says when it's unreachable", async () => {
    const ha = fakeHa();
    const deps = { loadConfig: async () => ({ url: "h:8123", token: "good" }), WebSocketImpl: ha.FakeWS, confirm: async () => true };
    const out = await runHomeTool("home_control", { action: "turn_on", device: "coffee maker" }, deps);
    expect(out).toBe("Turned on Kitchen Coffee maker.");
    expect(ha.calls.length).toBe(1);
    expect(ha.sockets.every((s) => s.closed)).toBe(true); // closed again afterwards
    _resetHomeSession();
    const down = fakeHa({ refuseConnect: true });
    expect(await runHomeTool("home_status", {}, { ...deps, WebSocketImpl: down.FakeWS })).toMatch(/^Couldn't reach Home Assistant/);
  });
});
