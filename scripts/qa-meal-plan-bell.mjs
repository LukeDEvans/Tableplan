// Meal Plan bell: the new-recipes window opens at a usable size beside its own bell,
// in both layouts, and tapping the bell again closes it.
//
//   node scripts/qa-meal-plan-bell.mjs [url] [shotDir]
//
// Against the running dev server (npm run dev:local), local dev mode, phone widths.
import { chromium } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

const URL = process.argv[2] || "http://localhost:4174/";
const SHOTS = process.argv[3] || "";
let failed = 0;
const rec = (id, ok, note) => { if (!ok) failed++; console.log(`  [${ok ? "PASS" : "FAIL"}] ${id} — ${note}`); };

async function launch() {
  const args = ["--no-proxy-server", "--proxy-bypass-list=*"];
  try { return await chromium.launch({ channel: "chrome", headless: true, args }); } catch { /* not installed */ }
  try { return await chromium.launch({ headless: true, args }); } catch { /* not installed */ }
  const p = `${process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers"}/chromium`;
  if (existsSync(p)) return chromium.launch({ headless: true, args, executablePath: p });
  throw new Error("No Chromium found.");
}

const browser = await launch();
try {
  for (const width of [390, 360]) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(URL, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#lockDevSignInBtn", { state: "visible", timeout: 30000 });
    await page.click("#lockDevSignInBtn");
    await page.waitForFunction(() => document.body.classList.contains("app-authed"), null, { timeout: 15000 });
    // Meal Plan is a Household page: swipe the landing page to that view first.
    const onHousehold = () => page.evaluate(() => !!document.querySelector("#homeEatBtn")?.offsetParent);
    await page.waitForTimeout(500);
    for (let i = 0; i < 3 && !(await onHousehold()); i++) {
      await page.evaluate(() => {
        const el = document.querySelector("#homeViewBand");
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        const touch = (cx) => new Touch({ identifier: 1, target: el, clientX: cx, clientY: y });
        el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, cancelable: true, touches: [touch(x)], changedTouches: [touch(x)] }));
        el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, cancelable: true, touches: [], changedTouches: [touch(x + 90)] }));
      });
      await page.waitForTimeout(400);
    }
    await page.click("#homeEatBtn");
    await page.waitForSelector("#plannerGrid [data-eat-notif-toggle]", { state: "visible", timeout: 10000 });
    await page.evaluate(() => window.__liveQA.mpSetSuggestions([
      { url: "https://example.com/1", title: "Soup", source: "Example" },
      { url: "https://example.com/2", title: "Stew", source: "Example" },
    ]));
    for (const layout of ["top", "bottom"]) {
      await page.evaluate((l) => { document.body.dataset.controls = l; }, layout);
      await page.waitForTimeout(400);
      await page.click("#plannerGrid [data-eat-notif-toggle]");
      await page.waitForTimeout(400);
      const box = await page.evaluate(() => {
        const r = document.querySelector("#plannerGrid .eat-notif-panel")?.getBoundingClientRect();
        if (!r) return null;
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), onTop: !!hit?.closest(".eat-notif-panel") };
      });
      const ok = !!box && box.w > width * 0.8 && box.h > 300 && box.x >= 0 && box.x + box.w <= width && box.onTop;
      rec(`${layout}-${width}-opens`, ok, JSON.stringify(box));
      if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: `${SHOTS}/bell-${layout}-${width}.png` }); }
      await page.click("#plannerGrid [data-eat-notif-toggle]", { timeout: 3000 });
      await page.waitForTimeout(200);
      rec(`${layout}-${width}-closes`, await page.evaluate(() => !document.querySelector("#plannerGrid .eat-notif-panel")), "second tap closes it");
    }
    rec(`${width}-no-page-errors`, !errors.length, errors.join(" | ") || "none");
    await context.close();
  }
} catch (e) {
  rec("run", false, e.message);
} finally {
  await browser.close();
}
console.log(failed ? `\n✖ ${failed} failed` : "\n✔ all passed");
process.exit(failed ? 1 : 0);
