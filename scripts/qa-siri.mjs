#!/usr/bin/env node
// Headless QA for Siri's web side (SIRI_DESIGN.md): the page writes the snapshot
// Siri answers from, takes over what Siri started without stopping or restarting it,
// and files what was added by voice in the right view. The iPhone's plugins are stood
// in for at Capacitor's own bridge, so the real native-bridge.js path runs; what
// Siri and iOS themselves do can only be checked on a phone.
//
//   node scripts/qa-siri.mjs [url]   (default http://localhost:4174/; needs `npm run dev:local`)
//   Start from a clean local state (delete data/tableplan-state.json first).
import { chromium } from "playwright";
import { existsSync } from "node:fs";

const URL = process.argv[2] || "http://localhost:4174/";
const LAUNCH = { headless: true, args: ["--no-proxy-server", "--proxy-bypass-list=*"] };
const results = [];
const check = (cond, name, detail) => { results.push(!!cond); console.log(cond ? `  ✓ ${name}` : `  ✗ ${name}${detail ? ` — ${detail}` : ""}`); };
async function launch() {
  try { return await chromium.launch({ ...LAUNCH, channel: "chrome" }); } catch { /* none */ }
  try { return await chromium.launch(LAUNCH); } catch { /* none */ }
  const p = `${process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers"}/chromium`;
  if (existsSync(p)) return chromium.launch({ ...LAUNCH, executablePath: p });
  throw new Error("No Chromium available");
}

// The phone: records every call, and plays by LivTtsPlugin's hold rules.
const phone = () => {
  const P = window.__phone = { calls: [], listeners: {}, playing: null, hold: false, wrongStops: 0, restarts: 0, next: null, snapshot: null };
  const fire = (plugin, ev, data) => (P.listeners[`${plugin}:${ev}`] || []).forEach((cb) => cb(data));
  P.fire = fire;
  const api = {
    LivTts: {
      getVoices: () => ({ voices: [] }), setRate() {}, setUpcoming: (o) => ({ count: o.items.length }), pause() {}, resume() {}, next: () => ({ advanced: false }),
      stagedFile: () => ({ url: null }), seekTo() {}, seekBy() {}, sleepAfter: () => ({ endsAt: 0 }), skipSpeech() {}, seekSpeech() {}, stageFile() {},
      stop() { if (P.hold) return; if (P.playing) P.wrongStops++; P.playing = null; },
      play(o) { if (P.hold && P.playing === o.item.id) { P.hold = false; return; } P.hold = false; P.restarts++; P.playing = o.item.id; },
      speak(o) { if (P.hold && P.playing === o.id) { P.hold = false; return; } P.hold = false; P.restarts++; P.playing = o.id; },
    },
    LivSiri: {
      setSnapshot(o) { P.snapshot = JSON.parse(o.json); },
      take() { const n = P.next || { progress: [], entries: [] }; P.next = null; if (n.playback) P.hold = true; return n; },
      adopted() { P.hold = false; }, ack(o) { P.acked = o.ids; }, clear() {},
    },
  };
  window.webkit = { messageHandlers: { bridge: { postMessage() {} } } };
  // Capacitor picks this up as the phone's bridge; after that the page sees no
  // window.Capacitor, so isNativeApp() stays false and local dev still opens.
  let taken = false;
  const bridge = {
    PluginHeaders: Object.entries(api).map(([name, m]) => ({ name, methods: [...Object.keys(m).map((k) => ({ name: k, rtype: "promise" })), { name: "addListener" }, { name: "removeListener" }] })),
    nativePromise: async (plugin, method, o) => { P.calls.push(`${plugin}.${method}`); return api[plugin][method](o || {}) || {}; },
    nativeCallback: (plugin, method, o, cb) => { if (method === "addListener") (P.listeners[`${plugin}:${o.eventName}`] ||= []).push(cb); return "cb"; },
  };
  Object.defineProperty(window, "Capacitor", { configurable: true, get: () => (taken ? undefined : bridge), set: () => { taken = true; } });
};

const day = (d) => new Date(Date.now() - d * 864e5).toISOString();
const shows = [{ id: "qshow", title: "QA show", art: "", episodes: [1, 2, 3].map((n) => ({ id: `e${n}`, title: `Episode ${n}`, pubDate: day(5 - n), audioUrl: `https://example.invalid/e${n}.mp3` })) }];

const browser = await launch();
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "America/Chicago" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.route((u) => !["localhost", "127.0.0.1"].includes(u.hostname), (r) => r.abort());
  await page.addInitScript(phone);
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.classList.contains("app-authed") || (document.getElementById("lockDevSignInBtn") && !document.getElementById("lockDevSignInBtn").hidden), { timeout: 20000 });
  if (!(await page.evaluate(() => document.body.classList.contains("app-authed")))) await page.click("#lockDevSignInBtn");
  await page.waitForFunction(() => !!window.__liveQA?.viewsReady?.(), { timeout: 20000 });
  const qa = (fn, arg) => page.evaluate(({ fn, arg }) => window.__liveQA[fn](arg), { fn, arg });
  await qa("setViewForQa", "personal");
  await page.waitForTimeout(400);
  await qa("listenSeedForQa", { podcasts: shows, books: [] });
  const siri = async (next, ms = 1500) => { await page.evaluate((n) => { window.__phone.next = n; if (n.playback) window.__phone.playing = n.playback.id; window.__phone.fire("LivSiri", "siri", {}); }, next); await page.waitForTimeout(ms); };
  const P = () => page.evaluate(() => { const { playing, hold, wrongStops, restarts, acked, snapshot } = window.__phone; return { playing, hold, wrongStops, restarts, acked, snapshot }; });

  console.log("▸ What Siri answers from");
  await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
  await page.waitForTimeout(1200);
  await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true }); });
  let s = (await P()).snapshot;
  check(s?.uid === "local-dev" && s.shows?.[0]?.episodes?.length === 3, "leaving the app writes the snapshot with the shows", JSON.stringify(s)?.slice(0, 200));
  check(JSON.stringify(s?.resume?.items?.map((i) => i.id)) === JSON.stringify(["e1", "e2", "e3"]), "with nothing to resume, 'play' starts the queue in order", JSON.stringify(s?.resume));
  check(s?.calendars?.[0]?.id === "personal" && s.ambient.some((a) => a.id === "brown" && a.layer.noise === "brown"), "calendars and Ambient sounds are there", JSON.stringify(s?.calendars));

  console.log("▸ Taking over what Siri started");
  await siri({ playback: { id: "e2", kind: "audio" }, progress: [{ id: "e1", kind: "audio", played: true }], entries: [] });
  let p = await P();
  const n = await qa("listenNowPlayingForQa");
  check(p.playing === "e2" && p.wrongStops === 0 && p.restarts === 0, "the sound was never stopped or restarted", JSON.stringify({ ...p, snapshot: 0 }));
  check(n.id === "e2" && n.playing, "the mini-player shows it playing", JSON.stringify(n));
  check((await qa("listenProgressForQa")).e1?.played === true, "an episode heard before that is marked played");
  check(!p.hold, "and the page is in charge again");
  const title = await page.evaluate(() => document.getElementById("miniPlayerTitle")?.textContent);
  check(title === "Episode 2", "with its title", title);

  console.log("▸ Added by voice");
  const id = (k) => `00000000-0000-4000-8000-00000000000${k}`;
  const uid = "local-dev";
  const entries = [
    { id: id(1), type: "event", title: "Dentist", view: "personal", uid, date: "2030-01-10", startTime: "14:00", endTime: "15:00" },
    { id: id(2), type: "event", title: "School play", view: "household", uid, date: "2030-01-11", location: "Gym" },
    { id: id(3), type: "task", title: "Call the bank", view: "personal", uid },
    { id: id(4), type: "task", title: "Swap filters", view: "household", uid, date: "2030-01-12" },
    { id: id(5), type: "grocery", title: "milk, qa eggs", view: "household", uid },
    { id: id(6), type: "event", title: "Not mine", view: "personal", uid: "someone-else", date: "2030-01-10" },
  ];
  await siri({ progress: [], entries }, 2500);
  let st = await qa("siriStateForQa");
  p = await P();
  check(st.view === "personal" && st.plan === "personal" && st.do === "personal", "the view on screen is unchanged", JSON.stringify([st.view, st.plan, st.do]));
  check(st.here.events.filter((e) => /siri/.test(e.id)).map((e) => e.title).join() === "Dentist", "the personal event is in Personal only", JSON.stringify(st.here.events.map((e) => e.title)));
  const play = st.household.plan?.planEvents?.find((e) => e.title === "School play");
  check(play?.allDay === true && play.location?.name === "Gym", "the household event is in Household, with its place", JSON.stringify(play));
  check(st.here.backlog.some((t) => t.title === "Call the bank"), "a task with no date is in the backlog");
  check((st.household.do?.doPlans?.["2030-01-12"]?.saturday || []).some((t) => t.title === "Swap filters"), "a dated household task is on its day", JSON.stringify(st.household.do?.doPlans?.["2030-01-12"]));
  check(["milk", "qa eggs"].every((g) => st.groceries.includes(g)), "both groceries are on the list", JSON.stringify(st.groceries));
  check(JSON.stringify(p.acked) === JSON.stringify([1, 2, 3, 4, 5].map(id)), "filed ones are cleared from the phone; another account's is kept", JSON.stringify(p.acked));
  await siri({ progress: [], entries }, 2500);
  st = await qa("siriStateForQa");
  check(st.here.events.filter((e) => e.title === "Dentist").length === 1 && st.here.backlog.filter((t) => t.title === "Call the bank").length === 1, "the same things again add nothing twice");

  check(errors.length === 0, "no page errors", errors.join(" | "));
} finally {
  await browser.close();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
