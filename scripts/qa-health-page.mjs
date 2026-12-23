// Health page + Meal Plan top row (owner, 2026-12-11).
//
//   node scripts/qa-health-page.mjs [url] [shotDir]
//
// Against the running dev server (npm run dev:local), local dev mode, a 390px phone.
// Checks: the Exercise page is now "Health" with Exercise | Nutrition tabs; Nutrition
// (moved out of the Meal Plan) renders there and #nutrition opens it; the Meal Plan has
// no Groceries or Nutrition buttons, and Recipe Book sits left of the day tabs at the
// bell's size and still opens the Recipe Box.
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
const swipeView = () => page.evaluate(() => {
  const el = document.querySelector("#homeViewBand");
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const touch = (cx) => new Touch({ identifier: 1, target: el, clientX: cx, clientY: y });
  el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, cancelable: true, touches: [touch(x)], changedTouches: [touch(x)] }));
  el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, cancelable: true, touches: [], changedTouches: [touch(x + 90)] }));
});
const visible = (sel) => page.evaluate((s) => !!document.querySelector(s)?.offsetParent, sel);

try {
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#lockDevSignInBtn", { state: "visible", timeout: 30000 });
  await page.click("#lockDevSignInBtn");
  await page.waitForFunction(() => document.body.classList.contains("app-authed"), null, { timeout: 15000 });
  await page.waitForTimeout(500);

  // ── Health (Personal view) ──
  for (let i = 0; i < 3 && !(await visible("#homeExerciseBtn")); i++) { await swipeView(); await page.waitForTimeout(400); }
  const homeLabel = await page.evaluate(() => document.querySelector("#homeExerciseBtn")?.textContent.trim());
  rec("menu-says-health", homeLabel === "Health", `landing link reads "${homeLabel}"`);
  await page.click("#homeExerciseBtn");
  await page.waitForTimeout(700);
  const head = await page.evaluate(() => ({
    title: document.querySelector("#pageTitle, .page-title")?.textContent.trim() || document.title,
    tabs: [...document.querySelectorAll("[data-health-tab]")].map((t) => `${t.textContent.trim()}${t.classList.contains("is-active") ? "*" : ""}`),
    exercise: !!document.querySelector("#playPlannerGrid")?.offsetParent,
  }));
  rec("health-page", head.tabs.join(",") === "Exercise*,Nutrition" && head.exercise, `tabs ${head.tabs.join(" | ")}; exercise rows showing: ${head.exercise}`);
  await shot("1-health-exercise");
  await page.click('[data-health-tab="nutrition"]');
  await page.waitForTimeout(600);
  const nut = await page.evaluate(() => ({
    pane: !!document.querySelector("#healthNutritionPane")?.offsetParent,
    grid: !!document.querySelector("#playPlannerGrid")?.offsetParent,
    members: document.querySelectorAll("#dailyDozenMembers button").length,
    date: document.querySelector("#dailyDozenDate")?.value || "",
    nutrition: document.querySelector("#foodHealthNutrition")?.children.length || 0,
    dialog: !!document.querySelector("#dailyDozenPageDialog"),
  }));
  rec("nutrition-tab", nut.pane && !nut.grid && nut.date && !nut.dialog, `nutrition shown, date ${nut.date}, ${nut.members} people, ${nut.nutrition} nutrition rows; old window gone: ${!nut.dialog}`);
  await page.click("#addFoodLogBtn");
  await page.waitForTimeout(400);
  const addOpen = await page.evaluate(() => [...document.querySelectorAll("dialog[open]")].map((d) => d.id).join(","));
  rec("nutrition-works", !!addOpen, `Add food opens: ${addOpen || "(nothing)"}`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  await shot("2-health-nutrition");
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  rec("health-fits", wide <= 0, `sideways overflow ${wide}px`);

  // ── Meal Plan (Household view) ──
  await page.evaluate(() => { location.hash = ""; });
  await page.click("#homeBtn, [data-home-btn], .page-title-home", { timeout: 2000 }).catch(() => {});
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.classList.contains("app-authed"), null, { timeout: 15000 }).catch(async () => {
    await page.click("#lockDevSignInBtn");
    await page.waitForFunction(() => document.body.classList.contains("app-authed"), null, { timeout: 15000 });
  });
  await page.waitForTimeout(500);
  for (let i = 0; i < 3 && !(await visible("#homeEatBtn")); i++) { await swipeView(); await page.waitForTimeout(400); }
  await page.click("#homeEatBtn");
  await page.waitForSelector("#plannerGrid .eat-top-row", { timeout: 15000 });
  await page.waitForTimeout(600);
  const top = await page.evaluate(() => {
    const row = document.querySelector("#plannerGrid .eat-top-row");
    const kids = [...row.children].map((c) => c.classList.contains("day-tabs") ? "tabs" : c.querySelector("[data-open-recipe-box-page]") ? "book" : c.querySelector("[data-eat-notif-toggle]") ? "bell" : c.className);
    const book = row.querySelector("[data-open-recipe-box-page]")?.getBoundingClientRect();
    const bell = row.querySelector("[data-eat-notif-toggle]")?.getBoundingClientRect();
    return {
      order: kids.join(" "),
      sameSize: book && bell && Math.abs(book.width - bell.width) < 1 && Math.abs(book.height - bell.height) < 1,
      size: book ? `${Math.round(book.width)}×${Math.round(book.height)}` : "",
      leftovers: document.querySelectorAll("#plannerGrid [data-open-groceries-page], #plannerGrid [data-open-daily-dozen-page], #plannerGrid .meal-plan-publish-row").length,
    };
  });
  rec("book-left-of-days", top.order === "book tabs bell" && top.sameSize, `top row: ${top.order}; book ${top.size}, same size as the bell: ${top.sameSize}`);
  rec("no-list-or-nutrition-buttons", top.leftovers === 0, `${top.leftovers} Groceries / Nutrition buttons left`);
  await shot("3-meal-plan");
  await page.click("#plannerGrid [data-open-recipe-box-page]");
  await page.waitForTimeout(500);
  rec("book-opens", await page.evaluate(() => !!document.querySelector("#recipeBoxPageDialog[open]")), "Recipe Book opens the Recipe Box");

  rec("no-page-errors", errors.length === 0, errors.length ? errors.join(" | ") : "no uncaught errors");
} catch (e) {
  rec("run", false, e.message);
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `\n✖ ${failed.length} failed` : `\n✔ all ${results.length} passed`);
process.exit(failed.length ? 1 : 0);
