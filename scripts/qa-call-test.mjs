// QA for Call Test (messaging/call-test.js, CALLS_DESIGN.md §3): three headless Chrome
// pages with fake cameras/mics join one room over a stand-in channel (BroadcastChannel
// with presence), and the script checks every pair connects and audio flows both ways,
// then that a hang-up closes the others' connection. No Supabase, no iPhone — the
// locked-phone questions are what the real test on the phone answers.
//
//   node scripts/qa-call-test.mjs

import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const PAGE = `<!doctype html><meta charset="utf-8"><body><div id="root"></div>
<script type="module">
import { mountCallTest } from "/messaging/call-test.js";
// Stand-in for openLiveDocChannel: broadcast + presence over BroadcastChannel.
function openChannel(topic, h) {
  const bc = new BroadcastChannel(topic);
  const metas = new Map(); let mine = null; const me = Math.random().toString(36).slice(2);
  const emit = () => h.presence([...metas.values()]);
  bc.onmessage = ({ data }) => {
    if (data.k === "m") h.message(data.p);
    if (data.k === "join") { metas.set(data.who, data.meta); emit(); if (mine) bc.postMessage({ k: "here", who: me, meta: mine }); }
    if (data.k === "here") { metas.set(data.who, data.meta); emit(); }
    if (data.k === "leave") { metas.delete(data.who); emit(); }
  };
  setTimeout(() => h.status("SUBSCRIBED"), 0);
  return {
    send: (p) => bc.postMessage({ k: "m", p }),
    track: (meta) => { mine = meta; metas.set(me, meta); emit(); bc.postMessage({ k: "join", who: me, meta }); },
    close: () => { bc.postMessage({ k: "leave", who: me }); bc.close(); },
  };
}
const q = new URLSearchParams(location.search);
// Stand-in for push-device.js (?push=1): records what the panel asks for.
window.pushCalls = [];
const push = q.get("push") ? {
  sync: async (o = {}) => { window.pushCalls.push(["sync", o]); return { uploaded: 0, alertStatus: o.ask ? "authorized" : "notDetermined", hasVoip: true }; },
  test: async () => { window.pushCalls.push(["test"]); return { sent: 1, results: [{ device: "d", status: 200, reason: "" }] }; },
  ring: async (o) => { window.pushCalls.push(["ring", o]); return { sent: 0, results: [{ device: "d", status: 403, reason: "InvalidProviderToken" }] }; },
} : null;
window.ct = mountCallTest(document.getElementById("root"), {
  openChannel, scope: "qa", native: null, push, deviceLabel: q.get("n"),
  escapeHtml: (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])),
});
</script>`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/") { res.setHeader("content-type", "text/html"); res.end(PAGE); return; }
  try {
    const body = await readFile(join(root, url.pathname));
    res.setHeader("content-type", "text/javascript"); res.end(body);
  } catch { res.statusCode = 404; res.end(); }
}).listen(0);
const base = `http://localhost:${server.address().port}/`;

const browser = await chromium.launch({
  channel: "chrome",
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
});
const ctx = await browser.newContext({ permissions: ["camera", "microphone"] });
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "✓" : "✗"} ${what}`); if (!ok) failed++; };
const errors = [];

try {
  const names = ["A", "B", "C"];
  const pages = [];
  for (const n of names) {
    const p = await ctx.newPage();
    p.on("pageerror", (e) => errors.push(`${n}: ${e.message}`));
    await p.goto(`${base}?n=${n}`);
    await p.waitForFunction(() => window.ct);
    pages.push(p);
  }
  for (const p of pages) { await p.click("[data-ct-join]"); await p.waitForTimeout(400); }

  const peerStates = (p) => p.evaluate(() => [...window.ct._state.peers.values()].map((x) => x.pc.connectionState));
  const deadline = Date.now() + 20000;
  let states = [];
  while (Date.now() < deadline) {
    states = await Promise.all(pages.map(peerStates));
    if (states.every((s) => s.length === 2 && s.every((x) => x === "connected"))) break;
    await pages[0].waitForTimeout(500);
  }
  check(states.every((s) => s.length === 2 && s.every((x) => x === "connected")), `three devices all connected to each other (${JSON.stringify(states)})`);

  await pages[0].waitForTimeout(7000); // two stats samples
  const flowing = await Promise.all(pages.map((p) => p.evaluate(() => [...window.ct._state.peers.values()].map((x) => x.flowing))));
  check(flowing.every((f) => f.length === 2 && f.every(Boolean)), `audio flowing both ways on every link (${JSON.stringify(flowing)})`);
  const videoIn = await pages[0].evaluate(() => [...window.ct._state.peers.values()].map((x) => x.rates?.vin || 0));
  check(videoIn.every((v) => v > 20), `video arriving (${videoIn.join(", ")} kbps)`);
  const tiles = await pages[0].locator("[data-ct-remote]").count();
  check(tiles === 2, `two remote tiles on screen (${tiles})`);

  await pages[2].click("[data-ct-leave]");
  await pages[0].waitForTimeout(1500);
  const after = await Promise.all(pages.slice(0, 2).map((p) => p.evaluate(() => window.ct._state.peers.size)));
  check(after.every((n) => n === 1), `hang-up closes the others' link to it (${after.join(", ")})`);

  await pages[0].click('[data-ct-case="basic"][data-ct-v="yes"]');
  const saved = await pages[0].evaluate(() => JSON.parse(localStorage.getItem("live-call-test-v1")).results.basic);
  check(saved === "yes", "a result is kept on the device");

  // Push buttons (iPhone only in the app; a stand-in here).
  const pp = await ctx.newPage();
  pp.on("pageerror", (e) => errors.push(`push: ${e.message}`));
  await pp.goto(`${base}?n=P&push=1`);
  await pp.waitForFunction(() => window.ct);
  await pp.waitForSelector('[data-ct-push="allow"]');
  check((await pp.textContent(".settings-panel-note:nth-of-type(2)"))?.includes("calls ready") || (await pp.content()).includes("calls ready"), "push status shows calls ready");
  await pp.click('[data-ct-push="allow"]');
  await pp.waitForFunction(() => document.body.textContent.includes("notifications allowed"));
  await pp.click('[data-ct-push="test"]');
  await pp.waitForFunction(() => document.body.textContent.includes("test: sent to 1 device"));
  await pp.click('[data-ct-push="ring-later"]');
  await pp.waitForFunction(() => document.body.textContent.includes("InvalidProviderToken"));
  const pc = await pp.evaluate(() => window.pushCalls);
  check(JSON.stringify(pc.find((c) => c[0] === "ring")?.[1]) === JSON.stringify({ delaySecs: 10, video: true }), `ring asks for a 10 s push ring (${JSON.stringify(pc)})`);
  check(pc.some((c) => c[0] === "sync" && c[1]?.ask === true), "Allow asks iOS for permission");
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
