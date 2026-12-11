// Meal Plan "+" chooser and press-and-hold menus (Luke, 2026-12-11).
//
//   node scripts/qa-meal-plan-hold.mjs [url] [shotDir]
//
// Against the running dev server (npm run dev:local) in local dev mode, on a phone-sized
// touch screen. Needs a meal plan with members (Settings › Meal Plan) — it seeds two
// recipes ("recipe-qa", "recipe-qa2") in the dev data; it clears and refills this week's
// Saturday, so run it against dev data only.
// Checks: no empty "choose" rows, no per-meal trash / auto-fill buttons, no week
// Auto-fill button; "+" opens Recipe / Ingredient / Out / Leftovers and Leftovers adds
// one; holding an entry (touch, so sortable.js arms first) opens its menu and Delete
// removes it; holding a meal opens its menu and "Delete meal" empties it; a shared
// (combined) meal offers "Delete and split", which brings each person's meal back.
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
const cdp = await context.newCDPSession(page);

// A real touch press-and-hold (pointerType "touch", so sortable.js's long-press drag arms too).
async function touchHold(selector, ms = 800) {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`nothing at ${selector}`);
  const x = box.x + Math.min(box.width / 2, 60), y = box.y + box.height / 2;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await page.waitForTimeout(ms);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(500);
}
const count = (sel) => page.evaluate((s) => document.querySelectorAll(s).length, sel);
const menuItems = () => page.evaluate(() => [...document.querySelectorAll(".folder-context-menu [role=menuitem]")].map((b) => b.textContent.trim()));
const closeMenus = () => page.evaluate(() => document.querySelectorAll(".folder-context-menu").forEach((m) => m.remove()));

try {
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#lockDevSignInBtn", { state: "visible", timeout: 30000 });
  await page.click("#lockDevSignInBtn");
  await page.waitForFunction(() => document.body.classList.contains("app-authed"), null, { timeout: 15000 });
  // Meal Plan lives in Household: swipe the landing page's view band over to it.
  await page.waitForTimeout(500);
  for (let i = 0; i < 3 && !(await page.evaluate(() => document.querySelector("#homeEatBtn")?.offsetParent)); i++) {
    await page.evaluate(() => {
      const el = document.querySelector("#homeViewBand");
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const touch = (cx, cy) => new Touch({ identifier: 1, target: el, clientX: cx, clientY: cy });
      el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, cancelable: true, touches: [touch(x, y)], changedTouches: [touch(x, y)] }));
      el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, cancelable: true, touches: [], changedTouches: [touch(x + 90, y)] }));
    });
    await page.waitForTimeout(400);
  }
  await page.click("#homeEatBtn");
  await page.waitForSelector("#plannerGrid [data-meal-slot]", { state: "attached", timeout: 15000 });
  await page.waitForTimeout(600);

  // Saturday has every meal (the week's first Friday has only dinner, its last only breakfast and lunch).
  await page.click("#plannerGrid [data-day-tab]:nth-child(2)");
  await page.waitForTimeout(400);
  // Start from an empty Saturday: day tab → right-click → Clear day (accept its confirm).
  page.once("dialog", (d) => d.accept());
  await page.click("#plannerGrid [data-day-tab]:nth-child(2)", { button: "right" });
  await page.click(".folder-context-menu [data-clear-planner-day]");
  await page.waitForTimeout(400);
  const { day, meals } = await page.evaluate(() => {
    const slots = [...document.querySelectorAll("#plannerGrid [data-meal-slot]")];
    return { day: slots[0].dataset.day, meals: slots.map((s) => s.dataset.meal) };
  });

  rec("no-choose-rows", (await count("#plannerGrid [data-empty-meal-entry], #plannerGrid .meal-pick-group")) === 0, "no empty Recipe/Ingredient/Out/Leftovers rows in the planner");
  rec("no-trash-or-autofill", (await count("#plannerGrid .slot-delete-btn, #plannerGrid .slot-generate-btn, #plannerGrid [data-open-meal-autofill]")) === 0 && !(await page.$("#mealAutoFillDialog")),
    "no per-meal trash or auto-fill button, no week Auto-fill button or dialog");
  await shot("1-planner-empty");

  // "+" → chooser → Leftovers
  const dinner = meals.find((m) => /dinner/i.test(m)) || meals[0];
  const plus = `#plannerGrid [data-add-meal-entry][data-meal="${dinner}"]`;
  await page.locator(plus).scrollIntoViewIfNeeded();
  const startCount = await count(`#plannerGrid [data-meal-slot][data-meal="${dinner}"] [data-meal-entry]`);
  await page.click(plus);
  await page.waitForTimeout(200);
  const choices = await menuItems();
  rec("plus-chooser", JSON.stringify(choices) === JSON.stringify(["Recipe", "Ingredient", "Out", "Leftovers"]), `"+" opened: ${choices.join(" / ")}`);
  await shot("2-plus-chooser");
  await page.click('.meal-add-chooser [data-meal-add-choice="leftovers"]');
  await page.waitForTimeout(400);
  const leftovers = await count(`#plannerGrid [data-meal-slot][data-meal="${dinner}"] [data-meal-entry]`);
  rec("plus-adds", leftovers === startCount + 1, `Leftovers added → ${startCount} → ${leftovers} entries in ${dinner}`);
  await page.keyboard.press("Escape").catch(() => {});
  await page.evaluate(() => document.activeElement?.blur?.());

  // A recipe as the second entry: "+" again must not be blocked by an open row.
  await page.evaluate(([d, m]) => window.__liveQA.mpAddRecipeEntry(d, m, "recipe-qa"), [day, dinner]);
  await page.waitForTimeout(400);
  await shot("3-planner-with-entry");

  // Hold an entry → its menu → Delete
  const entrySel = `#plannerGrid [data-meal-slot][data-meal="${dinner}"] [data-meal-entry]`;
  const before = await count(entrySel);
  await touchHold(entrySel);
  const entryMenu = await menuItems();
  rec("hold-entry-menu", entryMenu.includes("Delete"), `holding an entry opened: ${entryMenu.join(" / ") || "(nothing)"}`);
  await shot("4-entry-hold-menu");
  if (entryMenu.includes("Delete")) {
    await page.locator(".folder-context-menu [data-remove-meal-entry-menu]").click();
    await page.waitForTimeout(400);
    const after = await count(entrySel);
    rec("hold-entry-delete", after === before - 1, `Delete from the menu: ${before} → ${after} entries`);
    rec("menu-no-click-through", await page.evaluate(() => !!document.querySelector("#plannerGrid [data-meal-slot]")?.offsetParent && !document.querySelector("dialog[open]")),
      "the tap on Delete didn't also open what was under the menu");
  }
  await closeMenus();

  // Hold the whole meal (its heading) → Delete meal
  await page.evaluate(([d, m]) => window.__liveQA.mpAddRecipeEntry(d, m, "recipe-qa"), [day, dinner]);
  await page.waitForTimeout(400);
  await touchHold(`#plannerGrid [data-meal-slot][data-meal="${dinner}"] .slot-topline`);
  const slotMenu = await menuItems();
  rec("hold-meal-menu", slotMenu.includes("Delete meal"), `holding the meal opened: ${slotMenu.join(" / ") || "(nothing)"}`);
  await shot("5-meal-hold-menu");
  if (slotMenu.includes("Delete meal")) {
    await page.locator(".folder-context-menu [data-delete-meal-slot-menu]").click();
    await page.waitForTimeout(400);
    rec("hold-meal-delete", (await count(entrySel)) === 0, "Delete meal emptied it");
  }
  await closeMenus();

  // Shared meal: combine two people's dinners (drag one heading onto the other), then
  // hold it → "Delete and split" → each person's dinner is back.
  const dinners = meals.filter((m) => /dinner/i.test(m));
  if (dinners.length >= 2) {
    await page.evaluate(([d, m]) => window.__liveQA.mpAddRecipeEntry(d, m, "recipe-qa2"), [day, dinners[0]]);
    await page.waitForTimeout(300);
    await page.dragAndDrop(`#plannerGrid [data-meal-section-drag][data-meal="${dinners[0]}"]`, `#plannerGrid [data-meal-slot][data-meal="${dinners[1]}"]`);
    await page.waitForTimeout(500);
    const combined = await page.evaluate(() => [...document.querySelectorAll("#plannerGrid [data-meal-slot]")].map((s) => s.dataset.meal).find((m) => /^Combined /.test(m)) || "");
    if (!combined) {
      rec("hold-combined-split", false, "couldn't combine two dinners headless (drag of the heading) — not checked");
    } else {
      await touchHold(`#plannerGrid [data-meal-slot][data-meal="${combined}"] .slot-topline`);
      const cMenu = await menuItems();
      await shot("6-combined-hold-menu");
      const ok = cMenu.includes("Delete and split");
      if (ok) {
        await page.locator(".folder-context-menu [data-delete-meal-slot-menu]").click();
        await page.waitForTimeout(500);
      }
      const back = await page.evaluate(() => [...document.querySelectorAll("#plannerGrid [data-meal-slot]")].map((s) => s.dataset.meal));
      rec("hold-combined-split", ok && dinners.every((m) => back.includes(m)) && !back.includes(combined),
        `shared ${combined} menu: ${cMenu.join(" / ")}; after: ${back.filter((m) => /dinner/i.test(m)).join(", ")}`);
    }
  }
  await shot("7-final");
  rec("no-page-errors", errors.length === 0, errors.length ? errors.join(" | ") : "no uncaught errors");
} catch (e) {
  rec("run", false, e.message);
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `\n✖ ${failed.length} failed` : `\n✔ all ${results.length} passed`);
process.exit(failed.length ? 1 : 0);
