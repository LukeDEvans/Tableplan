#!/usr/bin/env node
// Headless QA (owner, 2026-12-12): an item in the Listen queue that is marked
// played or removed while it plays stops, and the next item in the queue plays
// in its place; one that is paused just stops.
//
//   node scripts/qa-listen-replace-playing.mjs [url]   (default http://localhost:4174/; needs `npm run dev:local`)
//   Start from a clean local state (delete data/tableplan-state.json first).
import { chromium } from "playwright";
import { existsSync } from "node:fs";

const URL = process.argv[2] || "http://localhost:4174/";
const LAUNCH = { headless: true, args: ["--no-proxy-server", "--proxy-bypass-list=*", "--autoplay-policy=no-user-gesture-required"] };
const results = [];
const check = (cond, name, detail) => {
  results.push(cond);
  console.log(cond ? `  ✓ ${name}` : `  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
};
async function launch() {
  try { return await chromium.launch({ ...LAUNCH, channel: "chrome" }); } catch { /* none */ }
  try { return await chromium.launch(LAUNCH); } catch { /* none */ }
  const p = `${process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers"}/chromium`;
  if (existsSync(p)) return chromium.launch({ ...LAUNCH, executablePath: p });
  throw new Error("No Chromium available");
}

// 60 s of silence as a WAV, served for every episode's audio URL.
function silentWav(seconds = 60, rate = 8000) {
  const n = seconds * rate;
  const b = Buffer.alloc(44 + n);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write("data", 36); b.writeUInt32LE(n, 40);
  b.fill(128, 44);
  return b;
}
const WAV = silentWav();

const day = (d) => new Date(Date.now() - d * 864e5).toISOString();
const shows = [{ id: "qshow", title: "QA show", art: "", episodes: [
  { id: "e1", title: "Episode 1", pubDate: day(4), audioUrl: "https://example.invalid/e1.wav" },
  { id: "e2", title: "Episode 2", pubDate: day(3), audioUrl: "https://example.invalid/e2.wav" },
  { id: "e3", title: "Episode 3", pubDate: day(2), audioUrl: "https://example.invalid/e3.wav" },
  { id: "e4", title: "Episode 4", pubDate: day(1), audioUrl: "https://example.invalid/e4.wav" },
] }];

const browser = await launch();
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, timezoneId: "America/Chicago" });
  await context.route("https://example.invalid/**", (r) => r.fulfill({ status: 200, contentType: "audio/wav", body: WAV }));
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.classList.contains("app-authed") || (document.getElementById("lockDevSignInBtn") && !document.getElementById("lockDevSignInBtn").hidden), { timeout: 20000 });
  if (!(await page.evaluate(() => document.body.classList.contains("app-authed")))) await page.click("#lockDevSignInBtn");
  await page.waitForFunction(() => !!window.__liveQA?.viewsReady?.(), { timeout: 20000 });
  const qa = (fn, arg) => page.evaluate(({ fn, arg }) => window.__liveQA[fn](arg), { fn, arg });
  await qa("setViewForQa", "personal");
  await page.waitForTimeout(400);
  await qa("listenSeedForQa", { podcasts: shows, books: [] });
  await page.evaluate(() => { location.hash = "#media"; });
  await page.waitForTimeout(500);
  await qa("listenOpenQueueForQa", { resetOrder: true });
  await page.waitForTimeout(400);

  const now = () => qa("listenNowPlayingForQa");
  const waitPlaying = async (id) => {
    try { await page.waitForFunction((id) => { const n = window.__liveQA.listenNowPlayingForQa(); return n.id === id && n.playing; }, id, { timeout: 8000 }); return true; }
    catch { return false; }
  };
  const tap = async (sel) => { await page.evaluate((sel) => document.querySelector(sel)?.click(), sel); await page.waitForTimeout(300); };

  check(JSON.stringify(await qa("listenQueueForQa")) === JSON.stringify(["e1", "e2", "e3", "e4"]), "queue seeded", JSON.stringify(await qa("listenQueueForQa")));
  await tap('[data-all-play="e1"]');
  check(await waitPlaying("e1"), "e1 plays from the queue", JSON.stringify(await now()));

  await tap('[data-all-played="e1"]');
  check(await waitPlaying("e2"), "marking the playing e1 played → e2 plays in its place", JSON.stringify(await now()));
  check((await qa("listenProgressForQa"))?.e1?.played === true, "e1 stays played");
  // The bar and the queue show e2 as playing, not as "Up next" (owner, 2026-12-16).
  await page.waitForTimeout(500);
  const shown = await page.evaluate(() => ({
    idle: document.getElementById("miniPlayer")?.classList.contains("is-idle"),
    title: document.getElementById("miniPlayerTitle")?.textContent || "",
    sub: document.getElementById("miniPlayerShow")?.textContent || "",
    rows: [...document.querySelectorAll("#mediaAllList > *")].map((el) => el.classList.contains("playlist-section-head") ? `[${el.textContent}]` : el.dataset.allId),
  }));
  check(!shown.idle && shown.title === "Episode 2" && !/up next/i.test(shown.sub), "mini-player shows e2 as playing, not up next", JSON.stringify(shown));
  check(JSON.stringify(shown.rows) === JSON.stringify(["[Now Playing]", "e2", "[Up Next]", "e3", "e4"]), "queue lists e2 once, under Now Playing", JSON.stringify(shown.rows));

  await tap('[data-all-remove="e2"]');
  check(await waitPlaying("e3"), "removing the playing e2 → e3 plays in its place", JSON.stringify(await now()));

  // Something other than the playing item leaves → nothing changes.
  await tap('[data-all-played="e4"]');
  await page.waitForTimeout(500);
  let n = await now();
  check(n.id === "e3" && n.playing, "marking another item played leaves e3 playing", JSON.stringify(n));

  // Paused, then marked played → it stops; nothing starts.
  await page.evaluate(() => window.__liveQA.listenNowPlayingForQa() && document.getElementById("miniPlayerPlayPause")?.click());
  await page.waitForTimeout(500);
  n = await now();
  check(n.id === "e3" && !n.playing, "e3 paused", JSON.stringify(n));
  await tap('[data-all-played="e3"]');
  await page.waitForTimeout(500);
  n = await now();
  check(!n.id && !n.playing, "marking the paused e3 played stops it (nothing starts)", JSON.stringify(n));

  check(errors.length === 0, "no page errors", errors.join(" | "));
} finally {
  await browser.close();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
