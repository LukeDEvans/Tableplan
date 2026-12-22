#!/usr/bin/env node
// Headless QA for the Listen queue in the Bottom-up layout (owner, 2026-12-01):
// the queue starts at the bottom, by the bar, and goes up, like Mail — Now
// Playing lowest, Up Next stacked above it in play order; each section head
// sits above its rows; a short queue sits at the bottom; a long one opens on
// its bottom. Top-down keeps the old top-to-bottom order.
//
//   node scripts/qa-listen-queue-bottom.mjs [url]   (default http://localhost:4174/; needs `npm run dev:local`)
//   Start from a clean local state (delete data/tableplan-state.json first).
import { chromium } from "playwright";
import { existsSync } from "node:fs";

const URL = process.argv[2] || "http://localhost:4174/";
const SHOTS = process.env.QA_SHOTS || "";
const LAUNCH = { headless: true, args: ["--no-proxy-server", "--proxy-bypass-list=*"] };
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

const day = (n) => new Date(Date.now() - n * 864e5).toISOString();
const show = (count) => [{ id: "qshow", title: "Queue show", art: "", episodes:
  Array.from({ length: count }, (_, i) => ({ id: `e${i + 1}`, title: `Episode ${i + 1}`, pubDate: day(count - i), audioUrl: `https://example.invalid/e${i + 1}.mp3` })) }];

const browser = await launch();
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, timezoneId: "America/Chicago" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const shot = async (name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.classList.contains("app-authed") || (document.getElementById("lockDevSignInBtn") && !document.getElementById("lockDevSignInBtn").hidden), { timeout: 20000 });
  if (!(await page.evaluate(() => document.body.classList.contains("app-authed")))) await page.click("#lockDevSignInBtn");
  await page.waitForFunction(() => !!window.__liveQA?.viewsReady?.(), { timeout: 20000 });
  await page.evaluate(() => window.__liveQA.setViewForQa("personal"));
  await page.waitForTimeout(400);

  const setControls = async (on) => {
    await page.evaluate(() => { document.getElementById("contextSettingsDialog")?.close(); document.getElementById("generalSettingsMenuBtn")?.click(); });
    await page.waitForTimeout(150);
    await page.evaluate(() => document.querySelector('#contextSettingsBody [data-context-settings-action="display"]')?.click());
    await page.waitForTimeout(250);
    await page.evaluate((want) => {
      const opt = document.querySelector(`input[name="displayLayout"][value="${want ? "bottom" : "top"}"]`);
      if (opt && !opt.checked) opt.click();
    }, on);
    await page.waitForTimeout(250);
    await page.evaluate(() => document.getElementById("contextSettingsDialog")?.close());
    await page.waitForTimeout(150);
  };
  const openQueue = async (resetOrder = false) => {
    await page.evaluate(() => document.getElementById("titleListenBtn")?.click());
    await page.waitForTimeout(900);
    await page.evaluate((resetOrder) => window.__liveQA.listenOpenQueueForQa({ resetOrder }), resetOrder);
    await page.waitForTimeout(400);
  };
  // Rows and heads as drawn, top of the screen first.
  const drawn = () => page.evaluate(() => {
    const list = document.getElementById("mediaAllList");
    const r = list.getBoundingClientRect();
    const kids = [...list.children].map((el) => ({ el, top: el.getBoundingClientRect().top }))
      .filter((k) => k.top < r.bottom && k.el.getBoundingClientRect().bottom > r.top)
      .sort((a, b) => a.top - b.top)
      .map(({ el }) => el.dataset.allId || `[${el.textContent.trim()}]`);
    const last = list.lastElementChild?.getBoundingClientRect();
    const first = list.firstElementChild?.getBoundingClientRect();
    return { kids, listBottom: r.bottom, listTop: r.top, nowBottom: first?.bottom, gapAtBottom: r.bottom - Math.max(...[...list.children].map((c) => c.getBoundingClientRect().bottom)), lastTop: last?.top, dir: getComputedStyle(list).flexDirection };
  });

  // A short queue, nothing loaded.
  await page.evaluate((p) => window.__liveQA.listenSeedForQa({ podcasts: p, books: [] }), show(3));
  await setControls(true);
  await openQueue(true); // a previous run may have left a dragged order
  let d = await drawn();
  await shot("bottom-short");
  check(d.dir === "column-reverse", "bottom-up: the queue is drawn upward", d.dir);
  check(JSON.stringify(d.kids) === JSON.stringify(["[Up Next]", "e3", "e2", "e1"]), "bottom-up: Up Next head on top, first to play at the bottom", JSON.stringify(d.kids));
  check(d.gapAtBottom < 2, "bottom-up: a short queue sits at the bottom", String(d.gapAtBottom));

  // Something paused mid-play → Now Playing at the very bottom, its head above it.
  await page.evaluate(() => { localStorage.setItem("live-queue-held-v1", "e2"); window.__liveQA.listenSetPositionForQa({ id: "e2", position: 120, duration: 1800 }); });
  await openQueue();
  d = await drawn();
  {
    check(JSON.stringify(d.kids) === JSON.stringify(["[Up Next]", "e3", "e1", "[Now Playing]", "e2"]), "bottom-up: Now Playing lowest, its head above it", JSON.stringify(d.kids));
  }
  await shot("bottom-now-playing");

  // Drag the top row down below its neighbour: in a list drawn upward that
  // moves it EARLIER in the queue (it plays sooner).
  const box = (id) => page.evaluate((id) => { const b = document.querySelector(`#mediaAllList [data-all-id="${id}"] .article-row-main`).getBoundingClientRect(); return { x: b.left + b.width / 2, top: b.top, bottom: b.bottom }; }, id);
  const from = await box("e3"), to = await box("e1");
  await page.mouse.move(from.x, (from.top + from.bottom) / 2);
  await page.mouse.down();
  for (let y = (from.top + from.bottom) / 2; y <= to.bottom - 6; y += 8) { await page.mouse.move(from.x, y); await page.waitForTimeout(16); }
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForTimeout(400);
  const q = await page.evaluate(() => window.__liveQA.listenQueueForQa());
  d = await drawn();
  check(JSON.stringify(d.kids) === JSON.stringify(["[Up Next]", "e1", "e3", "[Now Playing]", "e2"]), "bottom-up drag: the row lands where it was dropped", JSON.stringify(d.kids));
  check(q.indexOf("e3") < q.indexOf("e1"), "bottom-up drag: moved down = plays sooner", JSON.stringify(q));

  // A long queue opens on its bottom.
  await page.evaluate((p) => window.__liveQA.listenSeedForQa({ podcasts: p, books: [] }), show(30));
  await openQueue();
  d = await drawn();
  await shot("bottom-long");
  const lowest = d.kids[d.kids.length - 1];
  check(lowest === "e1" || lowest === "e2", "bottom-up: a long queue opens at its bottom (next to play)", JSON.stringify(d.kids));

  // Top-down is unchanged.
  await setControls(false);
  await openQueue();
  d = await drawn();
  await shot("top-long");
  check(d.dir !== "column-reverse", "top-down: drawn top to bottom", d.dir);
  check(d.kids[0] === "[Now Playing]" || d.kids[0] === "[Up Next]", "top-down: a section head first", JSON.stringify(d.kids.slice(0, 3)));

  check(errors.length === 0, "no page errors", errors.join(" | "));
} finally {
  await browser.close();
}
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
