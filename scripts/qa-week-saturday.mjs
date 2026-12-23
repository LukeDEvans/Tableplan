// The Saturday–Friday week, and old Friday weeks moved into it (owner, 2026-12-11).
//
//   node scripts/qa-week-saturday.mjs [url] [shotDir]
//
// Against the running dev server (npm run dev:local) in local dev mode, a 390px phone,
// with data/tableplan-state.json seeded in the OLD shape (see the SEED note below), and
// today's date's week used as the reference. Checks: seven day tabs Saturday → Friday,
// every day with breakfast, lunch and dinner; the week label reads Sat – Fri; old
// meals land on their own dates (an old week's Friday breakfast and the next old week's
// Friday dinner both on one Friday); tasks and recurring days move too; no Friday-keyed
// weeks are left in the state, in memory or saved.
//
// SEED (relative to the Friday F of the current old week, i.e. the Friday on or before
// today): plans[F-7].slots["friday-finish"]["the owner Breakfast"] = Oatmeal;
// plans[F].slots: "friday-start" Combined Dinner = Pizza (the owner+the partner), saturday
// The owner Breakfast = Eggs, "friday-finish" the owner Lunch = Soup; doPlans[F]["friday-start"]
// = Groceries run; recurringTasks: Take out trash on ["friday-start", "monday"].
// The script writes that seed itself when run with --seed (dev data only).
import { chromium } from "playwright";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const APP_URL = args[0] || "http://localhost:4174/";
const SHOTS = args[1] || "";
const STATE_FILE = new URL("../data/tableplan-state.json", import.meta.url);
const results = [];
const rec = (id, ok, note) => { results.push({ id, ok }); console.log(`  [${ok ? "PASS" : "FAIL"}] ${id} — ${note}`); };

const pad = (n) => String(n).padStart(2, "0");
const key = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const add = (d, n) => { const c = new Date(d); c.setDate(c.getDate() + n); return c; };
const today = new Date(); today.setHours(0, 0, 0, 0);
const oldF = add(today, -((today.getDay() + 2) % 7)); // the Friday on or before today (old week key)
const sat = add(today, -((today.getDay() + 1) % 7)); // the Saturday on or before today (new week key)
const nextFri = add(oldF, 7);

if (process.argv.includes("--seed")) {
  const s = JSON.parse(readFileSync(STATE_FILE, "utf8"));
  const blank = () => ({ notes: "", manualGroceries: [], mealPlanView: "edit", publishedSlots: null, combinedMealSections: {}, publishedCombinedMealSections: {}, mealNotes: {}, slots: {} });
  const a = blank(); a.slots = { "friday-finish": { "Alex Breakfast": "grocery-item::Oatmeal::1", "Alex Lunch": "" } };
  const b = blank();
  b.slots = { "friday-start": { "Combined Dinner": "grocery-item::Pizza::1" }, saturday: { "Alex Breakfast": "grocery-item::Eggs::1" }, "friday-finish": { "Alex Lunch": "grocery-item::Soup::1" } };
  b.combinedMealSections = { "friday-start": { "Combined Dinner": ["Alex Dinner", "Jamie Dinner"] } };
  b.notes = "Costco run";
  s.mealPlanConfig = { members: [{ id: "m-alex", label: "Alex", dob: "", linkedUserId: null }, { id: "m-jamie", label: "Jamie", dob: "", linkedUserId: null }], mealTypes: [{ id: "mealtype-breakfast", label: "Breakfast" }, { id: "mealtype-lunch", label: "Lunch" }, { id: "mealtype-dinner", label: "Dinner" }] };
  s.plans = { [key(add(oldF, -7))]: a, [key(oldF)]: b };
  s.doPlans = { [key(oldF)]: { "friday-start": [{ id: "t-groc", title: "Groceries run", done: false }], tuesday: [{ id: "t-plumb", title: "Call plumber", done: false }] } };
  s.recurringTasks = [{ id: "r-trash", title: "Take out trash", dayIds: ["friday-start", "monday"] }];
  s.publishedWeeks = {};
  writeFileSync(STATE_FILE, JSON.stringify(s));
  console.log(`  seeded old weeks ${key(add(oldF, -7))} and ${key(oldF)} — restart the dev server, then run without --seed`);
  process.exit(0);
}

async function launch() {
  const a = ["--no-proxy-server", "--proxy-bypass-list=*"];
  try { return await chromium.launch({ channel: "chrome", headless: true, args: a }); } catch { /* not installed */ }
  try { return await chromium.launch({ headless: true, args: a }); } catch { /* not installed */ }
  const p = `${process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers"}/chromium`;
  if (existsSync(p)) return chromium.launch({ headless: true, args: a, executablePath: p });
  throw new Error("No Chromium found.");
}

const browser = await launch();
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const shot = async (name) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const fridayKeys = (obj) => Object.keys(obj || {}).filter((k) => new Date(`${k}T12:00:00Z`).getUTCDay() === 5);
const slotText = (dayId) => page.evaluate((d) => [...document.querySelectorAll(`#plannerGrid [data-meal-slot][data-day="${d}"]`)]
  .map((s) => `${s.dataset.meal}=${[...s.querySelectorAll("[data-meal-entry]")].map((e) => e.textContent.trim().replace(/\s+/g, " ")).join("+")}`), dayId);

try {
  await page.goto(APP_URL, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#lockDevSignInBtn", { state: "visible", timeout: 30000 });
  await page.click("#lockDevSignInBtn");
  await page.waitForFunction(() => document.body.classList.contains("app-authed"), null, { timeout: 15000 });
  await page.waitForTimeout(500);
  // Tasks and recurring tasks, read before switching views (in local dev each view
  // swaps in its own Tasks copy, and Household's starts empty).
  const early = await page.evaluate(() => window.__liveQA.weeksForQa());
  for (let i = 0; i < 3 && !(await page.evaluate(() => document.querySelector("#homeEatBtn")?.offsetParent)); i++) {
    await page.evaluate(() => {
      const el = document.querySelector("#homeViewBand");
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const t = (cx) => new Touch({ identifier: 1, target: el, clientX: cx, clientY: y });
      el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, cancelable: true, touches: [t(x)], changedTouches: [t(x)] }));
      el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, cancelable: true, touches: [], changedTouches: [t(x + 90)] }));
    });
    await page.waitForTimeout(400);
  }
  await page.click("#homeEatBtn");
  await page.waitForSelector("#plannerGrid [data-day-tab]", { state: "attached", timeout: 15000 });
  await page.waitForTimeout(700);

  const tabs = await page.evaluate(() => [...document.querySelectorAll("#plannerGrid [data-day-tab]")].map((t) => t.dataset.dayTab));
  rec("seven-days-sat-to-fri", tabs.join(",") === "saturday,sunday,monday,tuesday,wednesday,thursday,friday", tabs.join(", "));
  const label = await page.evaluate(() => document.querySelector("#weekLabel")?.textContent.trim());
  const want = `${sat.toLocaleDateString(undefined, { month: "short", day: "numeric" })} - ${add(sat, 6).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
  rec("week-label", label === want, `"${label}" (want "${want}")`);

  // Every day has the three meals.
  const perDay = await page.evaluate(() => {
    const out = {};
    for (const tab of document.querySelectorAll("#plannerGrid [data-day-tab]")) {
      tab.click();
      out[tab.dataset.dayTab] = [...new Set([...document.querySelectorAll("#plannerGrid [data-meal-slot]")].map((s) => s.dataset.meal.replace(/^(Alex|Jamie|Combined) /, "")))].sort().join("/");
    }
    return out;
  });
  rec("full-days", Object.values(perDay).every((v) => v === "Breakfast/Dinner/Lunch"), Object.entries(perDay).map(([d, v]) => `${d}:${v}`).join(" "));

  // This week's Friday (= the old week's Friday, oldF... unless today is Saturday) — find the Friday holding the moved meals.
  await page.click('#plannerGrid [data-day-tab="friday"]');
  await page.waitForTimeout(300);
  const fri = await slotText("friday");
  await shot("1-friday");
  const fridayIsOldF = key(add(sat, 6)) === key(oldF);
  if (fridayIsOldF) {
    rec("old-friday-joined", fri.some((s) => /Alex Breakfast=.*Oatmeal/.test(s)) && fri.some((s) => /Combined Dinner=.*Pizza/.test(s)),
      `Friday ${key(oldF)}: ${fri.filter((s) => !s.endsWith("=")).join("; ")}`);
  }
  // Next week: Saturday's eggs and its Friday's soup (old week oldF's saturday and friday-finish).
  await page.click("#nextWeekBtn, [data-week-next], .week-next-btn").catch(() => {});
  const wk = await page.evaluate(() => window.__liveQA.weeksForQa());
  const satKey = key(add(oldF, 1));
  rec("moved-meals", wk.plans[satKey]?.slots?.saturday?.["Alex Breakfast"] === "grocery-item::Eggs::1"
    && wk.plans[satKey]?.slots?.friday?.["Alex Lunch"] === "grocery-item::Soup::1"
    && wk.plans[key(add(oldF, -6))]?.slots?.friday?.["Combined Dinner"] === "grocery-item::Pizza::1"
    && wk.plans[key(add(oldF, -6))]?.slots?.friday?.["Alex Breakfast"] === "grocery-item::Oatmeal::1"
    && wk.plans[satKey]?.notes === "Costco run",
    `Sat ${satKey}: eggs, soup on ${key(nextFri)}; Fri ${key(oldF)}: oatmeal + pizza; notes kept`);
  rec("moved-tasks", early.doPlans[key(add(oldF, -6))]?.friday?.[0]?.title === "Groceries run" && early.doPlans[satKey]?.tuesday?.[0]?.title === "Call plumber" && !fridayKeys(early.doPlans).length,
    `Groceries run on Fri ${key(oldF)}, plumber on Tue`);
  rec("recurring-days", JSON.stringify(early.recurringTasks.find((t) => t.id === "r-trash")?.dayIds) === JSON.stringify(["friday", "monday"]), JSON.stringify(early.recurringTasks.map((t) => t.dayIds)));
  rec("no-old-weeks-in-memory", !fridayKeys(wk.plans).length && !fridayKeys(wk.doPlans).length, `Friday-keyed: plans ${fridayKeys(wk.plans).join(",") || "none"}, tasks ${fridayKeys(wk.doPlans).join(",") || "none"}`);
  await page.waitForTimeout(2500); // let the save land
  const saved = JSON.parse(readFileSync(STATE_FILE, "utf8"));
  rec("no-old-weeks-saved", !fridayKeys(saved.plans).length, `saved plans: ${Object.keys(saved.plans || {}).join(", ")}`);
  rec("no-page-errors", errors.length === 0, errors.length ? errors.join(" | ") : "no uncaught errors");
} catch (e) {
  rec("run", false, e.message);
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `\n✖ ${failed.length} failed` : `\n✔ all ${results.length} passed`);
process.exit(failed.length ? 1 : 0);
