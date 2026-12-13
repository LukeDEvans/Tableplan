// scripts/qa-home.mjs — a look at the Home sheet (HOME_DESIGN.md) in a real browser,
// on a phone-sized screen: the demo home, tapping, holding, the unlock confirm, then
// connecting to a stand-in Home Assistant (a small WebSocket server here speaking
// Home Assistant's protocol) through the connection form.
//
//   node scripts/qa-home.mjs [url] [shots-dir]
//   url defaults to http://localhost:4174/ (npm run dev:local first).
// Exit code 0 = pass. Screenshots go to shots-dir (default /tmp/qa-home).

import { chromium } from "playwright";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { demoHomeData, applyService } from "../home-assistant.js";

const URL = process.argv[2] || "http://localhost:4174/";
const SHOTS = process.argv[3] || "/tmp/qa-home";
mkdirSync(SHOTS, { recursive: true });
const TOKEN = "qa-token";

// ── A stand-in Home Assistant (RFC 6455 text frames, just enough) ──────────────────
function startFakeHa() {
  const data = demoHomeData();
  // A different house from the demo, so the test can tell which one is showing.
  data.areas = [{ area_id: "den", name: "Den" }, { area_id: "porch", name: "Porch" }];
  data.entities = [
    { entity_id: "light.den_reading_lamp", area_id: "den" },
    { entity_id: "switch.den_heater", area_id: "den" },
    { entity_id: "lock.porch_door", area_id: "porch" },
  ];
  data.states = [
    { entity_id: "light.den_reading_lamp", state: "off", attributes: { friendly_name: "Den Reading lamp", supported_color_modes: ["brightness"] } },
    { entity_id: "switch.den_heater", state: "off", attributes: { friendly_name: "Den Heater" } },
    { entity_id: "lock.porch_door", state: "locked", attributes: { friendly_name: "Porch door" } },
  ];
  const states = new Map(data.states.map((s) => [s.entity_id, s]));
  const calls = [];
  const server = createServer((_, res) => { res.writeHead(404); res.end(); });
  server.on("upgrade", (req, socket) => {
    if (req.url !== "/api/websocket") { socket.destroy(); return; }
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const send = (obj) => {
      const body = Buffer.from(JSON.stringify(obj));
      const head = body.length < 126 ? Buffer.from([0x81, body.length])
        : body.length < 65536 ? Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
          : (() => { const b = Buffer.alloc(10); b[0] = 0x81; b[1] = 127; b.writeBigUInt64BE(BigInt(body.length), 2); return b; })();
      socket.write(Buffer.concat([head, body]));
    };
    const subs = new Set();
    let buf = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (buf.length < 2) return;
        const op = buf[0] & 15;
        let len = buf[1] & 127, off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
        const masked = buf[1] & 128;
        const need = off + (masked ? 4 : 0) + len;
        if (buf.length < need) return;
        const mask = masked ? buf.subarray(off, off + 4) : null;
        const payload = Buffer.from(buf.subarray(off + (masked ? 4 : 0), need));
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        buf = buf.subarray(need);
        if (op === 8) { socket.end(); return; }
        if (op !== 1) continue;
        handle(JSON.parse(payload.toString("utf8")));
      }
    });
    socket.on("error", () => {});
    function handle(m) {
      const ok = (result) => send({ id: m.id, type: "result", success: true, result });
      if (m.type === "auth") { send(m.access_token === TOKEN ? { type: "auth_ok", ha_version: "2026.12.0" } : { type: "auth_invalid", message: "Invalid access token" }); return; }
      if (m.type === "get_states") return ok([...states.values()]);
      if (m.type === "config/area_registry/list") return ok(data.areas);
      if (m.type === "config/entity_registry/list") return ok(data.entities);
      if (m.type === "config/device_registry/list") return ok([]);
      if (m.type === "subscribe_events") { subs.add(m.id); return ok(null); }
      if (m.type === "unsubscribe_events") { subs.delete(m.subscription); return ok(null); }
      if (m.type === "call_service") {
        calls.push(m);
        for (const id of m.target.entity_id) {
          const next = applyService(states.get(id), m.domain, m.service, m.service_data);
          states.set(id, next);
          setTimeout(() => { for (const sub of subs) send({ id: sub, type: "event", event: { event_type: "state_changed", data: { entity_id: id, new_state: next } } }); }, 80);
        }
        return ok({ context: { id: "qa" } });
      }
      send({ id: m.id, type: "result", success: false, error: { message: "unknown" } });
    }
    send({ type: "auth_required", ha_version: "2026.12.0" });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port, calls })));
}

const failures = [];
const check = (cond, label) => { console.log(`  ${cond ? "✓" : "✖"} ${label}`); if (!cond) failures.push(label); };

async function launch() {
  const args = { headless: true, args: ["--no-proxy-server", "--proxy-bypass-list=*"] };
  try { return await chromium.launch({ ...args, channel: "chrome" }); } catch { /* not here */ }
  try { return await chromium.launch(args); } catch { /* not here */ }
  const p = `${process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers"}/chromium`;
  if (existsSync(p)) return chromium.launch({ ...args, executablePath: p });
  throw new Error("No Chromium found.");
}

const ha = await startFakeHa();
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: false });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error" && /home/i.test(m.text())) errors.push(m.text()); });

try {
  await page.goto(URL);
  await page.waitForFunction(() => document.body.classList.contains("app-authed") || !document.getElementById("lockDevSignInBtn")?.hidden, null, { timeout: 30000 });
  if (!(await page.evaluate(() => document.body.classList.contains("app-authed")))) await page.click("#lockDevSignInBtn");
  await page.waitForFunction(() => document.body.classList.contains("app-authed"), null, { timeout: 30000 });
  await page.evaluate(() => { localStorage.removeItem("liv-home-room-v1"); });

  console.log("▸ Tools panel");
  await page.click("#utilitiesBtn");
  await page.waitForSelector('#utilitiesGrid [data-util="home"]');
  const first = await page.$eval("#utilitiesGrid .utility-tile", (el) => el.dataset.util);
  check(first === "home", "Home is the first tile");
  await page.screenshot({ path: `${SHOTS}/1-tools.png` });

  console.log("▸ Demo home");
  await page.click('#utilitiesGrid [data-util="home"]');
  await page.waitForSelector(".home-sheet .home-tile");
  check(await page.isVisible(".home-banner"), "demo banner shows");
  const rooms = await page.$$eval(".home-room-tab", (els) => els.map((e) => e.textContent.trim()));
  check(rooms.join(",") === "All,Living room,Kitchen,Bedroom,Nursery,Entry", `room tabs: ${rooms.join(", ")}`);
  const wide = await page.evaluate(() => document.querySelector(".home-sheet .utility-sheet-body").scrollWidth <= document.querySelector(".home-sheet .utility-sheet-body").clientWidth + 1);
  check(wide, "no sideways scroll at 390px");
  await page.screenshot({ path: `${SHOTS}/2-demo-all.png` });

  const pend = '[data-entity="light.kitchen_pendants"]';
  await page.click(pend);
  await page.waitForFunction((s) => document.querySelector(s)?.classList.contains("is-on"), pend, { timeout: 3000 });
  check(true, "tapping Kitchen Pendants turns it on (state comes back from the home)");

  console.log("▸ Hold for controls");
  const lamp = await page.$('[data-entity="light.living_room_lamp"]');
  const box = await lamp.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(650);
  await page.mouse.up();
  await page.waitForSelector(".home-panel .home-slider", { timeout: 2000 });
  check(true, "holding the lamp opens its brightness controls");
  check(await page.$eval('[data-entity="light.living_room_lamp"]', (e) => e.classList.contains("is-on")), "…and the hold didn't also toggle it");
  await page.screenshot({ path: `${SHOTS}/3-lamp-controls.png` });
  await page.$eval(".home-panel .home-slider", (el) => { el.value = "25"; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.waitForFunction(() => /25%/.test(document.querySelector('[data-entity="light.living_room_lamp"] .home-tile-detail')?.textContent || ""), null, { timeout: 3000 });
  check(true, "the brightness slider sets 25%");
  await page.click("[data-panel-close]");

  console.log("▸ Unlock asks first");
  await page.click('[data-room="entry"]');
  await page.click('[data-entity="lock.front_door"]');
  await page.waitForSelector(".home-confirm");
  check((await page.textContent(".home-confirm p")) === "Unlock Front door?", "confirm reads “Unlock Front door?”");
  await page.screenshot({ path: `${SHOTS}/4-unlock-confirm.png` });
  await page.click(".home-confirm-no");
  await page.waitForTimeout(400);
  check(await page.$eval('[data-entity="lock.front_door"] .home-tile-detail', (e) => e.textContent) === "Locked", "Cancel leaves it locked");
  await page.screenshot({ path: `${SHOTS}/5-entry.png` });

  console.log("▸ Connect to Home Assistant");
  await page.click(".home-gear");
  await page.waitForSelector(".home-setup");
  await page.fill('.home-setup [name="url"]', `127.0.0.1:${ha.port}`);
  await page.fill('.home-setup [name="token"]', "wrong");
  await page.click('.home-setup [type="submit"]');
  await page.waitForSelector(".home-setup-error:not([hidden])", { timeout: 8000 });
  check(/turned down the access token/.test(await page.textContent(".home-setup-error")), "a wrong token is turned down, plainly");
  await page.screenshot({ path: `${SHOTS}/6-setup-error.png` });
  await page.fill('.home-setup [name="token"]', TOKEN);
  await page.click('.home-setup [type="submit"]');
  await page.waitForSelector('[data-entity="light.den_reading_lamp"]', { timeout: 8000 });
  check(!(await page.isVisible(".home-banner")), "the real home replaces the demo (no banner)");
  const realRooms = await page.$$eval(".home-room-tab", (els) => els.map((e) => e.textContent.trim()));
  check(realRooms.join(",") === "All,Den,Porch", `rooms from Home Assistant: ${realRooms.join(", ")}`);
  await page.click('[data-room="all"]');
  await page.click('[data-entity="switch.den_heater"]');
  await page.waitForFunction(() => document.querySelector('[data-entity="switch.den_heater"]')?.classList.contains("is-on"), null, { timeout: 3000 });
  check(ha.calls.some((c) => c.domain === "switch" && c.service === "toggle" && c.target.entity_id[0] === "switch.den_heater"), "the tap reached Home Assistant as switch.toggle");
  await page.screenshot({ path: `${SHOTS}/7-connected.png` });

  console.log("▸ Saved on this device");
  await page.click(".utility-sheet-close");
  await page.click("#utilitiesBtn");
  await page.click('#utilitiesGrid [data-util="home"]');
  await page.waitForSelector('[data-entity="switch.den_heater"].is-on', { timeout: 8000 });
  check(true, "reopening Home connects straight to the saved Home Assistant");
  const plain = await page.evaluate(async () => {
    const dbs = await indexedDB.databases?.();
    return JSON.stringify(dbs || []);
  });
  check(plain.includes("liv-home"), "the connection lives in the liv-home store");
  check(!(await page.evaluate((t) => JSON.stringify(localStorage).includes(t), TOKEN)), "the token isn't in localStorage");
} catch (e) {
  failures.push(`threw: ${e.message}`);
  console.error(e);
  await page.screenshot({ path: `${SHOTS}/error.png` }).catch(() => {});
} finally {
  await browser.close();
  ha.server.close();
}
if (errors.length) { console.error("Page errors:\n  " + errors.join("\n  ")); failures.push("page errors"); }
console.log(failures.length ? `\n✖ ${failures.length} failed` : `\n✔ Home QA passed — screenshots in ${SHOTS}`);
process.exit(failures.length ? 1 : 0);
