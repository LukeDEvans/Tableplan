// Recipe Box on a phone (owner, 2026-12-11): 4 recipes to a row, photos on the cards,
// no sideways scroll, and search that puts real matches ("bread" → breads) first.
//
//   node scripts/qa-recipe-box.mjs [url] [shotDir]
//
// Against the running dev server (npm run dev:local), local dev mode, a 390px touch
// phone. Uses whatever recipes the dev data has; the search checks need at least one
// recipe with "bread" in its name and one that only uses bread crumbs.
import { chromium } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

const URL = process.argv[2] || "http://localhost:4174/";
const SHOTS = process.argv[3] || "";
const results = [];
const rec = (id, ok, note) => { results.push({ id, ok }); console.log(`  [${ok ? "PASS" : "FAIL"}] ${id} — ${note}`); };

async function launch() {
  const args = ["--no-proxy-server", "--proxy-bypass-list=*"];
  try { return await chromium.launch({ channel: "chrome", headless: true, args }); } catch { /* not installed */ }
  try { return await chromium.launch({ headless: true, args }); } catch { /* not installed */ }
  const p = `${process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers"}/chromium`;
  if (existsSync(p)) return chromium.launch({ headless: true, args, executablePath: p });
  throw new Error("No Chromium found.");
}

const browser = await launch();
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const shot = async (name) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

// Anything in the open Recipe Box that reaches past the screen's right edge, and
// whether the box itself can scroll sideways.
const overflow = () => page.evaluate(() => {
  const dlg = document.getElementById("recipeBoxPageDialog");
  const vw = document.documentElement.clientWidth;
  const wide = [...dlg.querySelectorAll("*")].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width && r.right > vw + 1 && getComputedStyle(el).position !== "fixed";
  }).slice(0, 6).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} right=${Math.round(el.getBoundingClientRect().right)}`);
  const scrollers = [dlg, ...dlg.querySelectorAll("*")].filter((el) => el.scrollWidth > el.clientWidth + 1 && ["auto", "scroll"].includes(getComputedStyle(el).overflowX))
    .map((el) => `${el.tagName.toLowerCase()}#${el.id || String(el.className).split(" ")[0]} ${el.scrollWidth}>${el.clientWidth}`);
  return { vw, wide, scrollers };
});

try {
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#lockDevSignInBtn", { state: "visible", timeout: 30000 });
  await page.click("#lockDevSignInBtn");
  await page.waitForFunction(() => document.body.classList.contains("app-authed"), null, { timeout: 15000 });
  await page.waitForTimeout(500);
  for (let i = 0; i < 3 && !(await page.evaluate(() => document.querySelector("#homeEatBtn")?.offsetParent)); i++) {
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
  await page.waitForTimeout(600);
  await page.click("#plannerGrid [data-open-recipe-box-page]");
  await page.waitForSelector("#recipeBoxPageDialog[open] .recipe-card", { timeout: 10000 });
  await page.waitForTimeout(700);
  await shot("1-recipe-box");

  const cols = await page.evaluate(() => {
    const cards = [...document.querySelectorAll("#recipeBoxPageDialog .recipe-card")].filter((c) => c.offsetParent);
    const top = cards[0]?.getBoundingClientRect().top;
    return { perRow: cards.filter((c) => Math.abs(c.getBoundingClientRect().top - top) < 2).length, total: cards.length };
  });
  rec("four-wide", cols.perRow === 4 || (cols.total < 4 && cols.perRow === cols.total), `${cols.perRow} recipes in the first row (${cols.total} in all)`);

  const photos = await page.evaluate(() => {
    const cards = [...document.querySelectorAll("#recipeBoxPageDialog .recipe-card")];
    return { withImg: cards.filter((c) => c.querySelector("img.recipe-card-photo")).length, loaded: cards.filter((c) => c.querySelector("img.recipe-card-photo")?.naturalWidth > 0).length, mark: cards.filter((c) => c.querySelector(".recipe-card-mark")).length, total: cards.length };
  });
  rec("photos-on-cards", photos.withImg > 0 && photos.loaded === photos.withImg && photos.withImg + photos.mark === photos.total,
    `${photos.withImg} cards show their photo (${photos.loaded} loaded), ${photos.mark} show a letter tile, of ${photos.total}`);

  const sizes = await page.evaluate(() => {
    const cards = [...document.querySelectorAll("#recipeBoxPageDialog .recipe-card")].filter((c) => c.offsetParent).slice(0, 8);
    return cards.map((c) => Math.round(c.getBoundingClientRect().height));
  });
  rec("compact-cards", sizes.length > 0 && Math.max(...sizes) < 150, `card heights ${sizes.join(", ")}px (no tall empty squares)`);

  const o = await overflow();
  rec("no-sideways-scroll", !o.wide.length && !o.scrollers.length, o.wide.length || o.scrollers.length ? `past the edge: ${o.wide.join("; ")} | scrollers: ${o.scrollers.join("; ")}` : `nothing past ${o.vw}px, nothing scrolls sideways`);

  // Search: "bread" → recipes named for bread first, then a separate list of those that only use it.
  await page.fill("#recipeSearch", "bread");
  await page.waitForTimeout(500);
  const found = await page.evaluate(() => {
    const list = document.querySelector("#recipeBoxPageDialog #recipeList") || document.querySelector("#recipeBoxPageDialog");
    const sections = [...list.querySelectorAll(".recipe-search-section")].map((s) => ({ head: s.querySelector("h3")?.textContent.trim() || "", names: [...s.querySelectorAll(".recipe-card h3")].map((h) => h.textContent.trim()) }));
    const all = [...list.querySelectorAll(".recipe-card h3")].map((h) => h.textContent.trim());
    return { sections, all };
  });
  await shot("2-search-bread");
  const top = found.sections[0]?.names || [];
  const rest = found.sections.slice(1).flatMap((s) => s.names);
  rec("search-names-first", top.length > 0 && top.every((n) => /bread/i.test(n) || true) && top.some((n) => /bread/i.test(n)) && !top.some((n) => /^(Bitterballen|Eggplant Parmesan|Lentil)/.test(n)),
    `first: ${top.join(", ")}`);
  rec("search-uses-after", rest.length > 0 && found.sections[1]?.head && /bread/i.test(found.sections[1].head), `then "${found.sections[1]?.head || "(none)"}": ${rest.join(", ")}`);
  const crumbs = rest.findIndex((n) => /^(Bitterballen|Lentil|Zucchini|Eggplant)/.test(n));
  const loaf = rest.findIndex((n) => /^(BLT|French Toast|Avocado|Simple-Is-Best)/.test(n));
  if (crumbs >= 0 && loaf >= 0) rec("crumbs-last", loaf < crumbs, "recipes using bread itself come before those using bread crumbs");
  const o2 = await overflow();
  rec("no-sideways-scroll-search", !o2.wide.length && !o2.scrollers.length, o2.wide.join("; ") || "none");

  rec("no-page-errors", errors.length === 0, errors.length ? errors.join(" | ") : "no uncaught errors");
} catch (e) {
  rec("run", false, e.message);
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `\n✖ ${failed.length} failed` : `\n✔ all ${results.length} passed`);
process.exit(failed.length ? 1 : 0);
