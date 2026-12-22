#!/usr/bin/env node
// Headless QA for Liv as the home base (AI_ASSISTANT_DESIGN.md "Third round"): the Liv
// line on the landing page, the count on her button and the Needs you tray in the chat,
// at phone sizes, with the landing page still not scrolling.
//   node scripts/qa-liv-home.mjs [url]   (needs `npm run dev:local`; QA_SHOT=/prefix saves pictures)
import { chromium } from "playwright";

const URL = process.argv[2] || "http://localhost:4174/";
const SHOT = process.env.QA_SHOT || "";
let failed = 0;
const check = (cond, name, detail = "") => { if (!cond) failed++; console.log(cond ? `  ✓ ${name}` : `  ✗ ${name} ${detail}`); };
const ROWS = [
  { id: "11111111-1111-4111-8111-111111111111", source: "household", kind: "question", ref: "q", title: "Marijane: Tacos on Wednesday instead of the curry we planned?", answers: ["Yes", "No"], answered_at: null, key_version: null },
  { id: "22222222-2222-4222-8222-222222222222", source: "duet", kind: "status", ref: "d", status: "needs_you", title: "Shipt cart is ready to check out", body: "14 items from Target.", key_version: null },
];

const browser = await chromium.launch({ headless: true, channel: "chrome", args: ["--no-proxy-server", "--proxy-bypass-list=*"] });
try {
  for (const [w, h] of [[390, 844], [360, 640]]) {
    console.log(`${w}×${h}`);
    const page = await (await browser.newContext({ viewport: { width: w, height: h }, timezoneId: "America/Chicago" })).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(URL, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => document.body.classList.contains("app-authed") || (document.getElementById("lockDevSignInBtn") && !document.getElementById("lockDevSignInBtn").hidden), { timeout: 20000 });
    if (!(await page.evaluate(() => document.body.classList.contains("app-authed")))) await page.click("#lockDevSignInBtn");
    await page.waitForFunction(() => !!window.__liveQA?.livNeeds, { timeout: 20000 });
    await page.waitForTimeout(800);
    await page.evaluate(() => window.__liveQA.goHome());
    const scroll = () => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    await page.evaluate(() => window.__liveQA.livNeeds([]));
    const before = await scroll();
    check(!(await page.isVisible(".liv-badge")), "no count when nothing needs you");
    const n = await page.evaluate((rows) => window.__liveQA.livNeeds(rows), ROWS);
    check(n === 2, "two things need you", String(n));
    check((await page.textContent(".liv-badge")) === "2", "the count is on her button");
    check(/2 things need you/.test(await page.textContent("#homeLivLine")), "the line says so");
    check((await scroll()) <= Math.max(0, before), "the landing page doesn't scroll because of the line", `${before} → ${await scroll()}`);
    if (SHOT) await page.screenshot({ path: `${SHOT}-home-${w}.png` });
    await page.click("#homeLivLine");
    await page.waitForTimeout(500);
    check(await page.isVisible("#aiChatNeeds .liv-need.is-question"), "the tray opens with the chat");
    const wide = await page.evaluate(() => { const d = document.querySelector(".ai-chat-drawer"); return d.scrollWidth - d.clientWidth; });
    check(wide <= 0, "nothing runs off sideways", String(wide));
    if (SHOT) await page.screenshot({ path: `${SHOT}-chat-${w}.png` });
    await page.click("#aiChatNeeds .is-card button:has-text('Done')");
    check((await page.textContent(".liv-needs-head")) === "Needs you · 1", "Done takes a card away");
    // Liv's mark on a task she changed: it's there, and a tap says what she did.
    await page.click("#aiChatCloseBtn");
    await page.waitForTimeout(400);
    await page.evaluate(() => { window.__liveQA.openTasksForQa(); window.__liveQA.livTaskMarkSeed("Take the winter coats to the dry cleaner before the holiday", "Luke"); });
    await page.waitForTimeout(300);
    check(await page.isVisible(".liv-task-mark"), "a changed task shows her mark");
    if (SHOT) await page.screenshot({ path: `${SHOT}-task-${w}.png` });
    await page.click(".liv-task-mark");
    await page.waitForSelector("#mailToast", { timeout: 4000 }).catch(() => {});
    check(/Luke asked Liv: moved to Friday/.test((await page.textContent("#mailToast").catch(() => "")) || ""), "tapping it says what she did");
    // What she changed on this page, and suggested actions on an open recipe.
    await page.evaluate(() => { document.getElementById("mailToast")?.remove(); document.getElementById("tasksPageDialog").close(); window.__liveQA.goHome(); });
    await page.evaluate(() => document.getElementById("homeWatchBtn").click());
    await page.waitForTimeout(600);
    await page.evaluate(() => window.__liveQA.livChanges([
      { id: "c1", tool: "add_watch_item", source: "Liv", summary: "Added \"The Bear\" to the household Watch list, with a long name that wraps onto a second line.", created_at: new Date().toISOString(), can_undo: true },
      { id: "c2", tool: "set_watch_status", source: "Liv", summary: "Marked \"Paddington 2\" watched.", created_at: new Date().toISOString(), can_undo: false },
    ]));
    check(/Liv changed 2 things here/.test((await page.textContent("#livPageStrip").catch(() => "")) || ""), "the page says what she changed");
    await page.click("#livPageStrip .liv-page-strip-head > button:first-child");
    check((await page.locator(".liv-page-strip-undo").count()) === 1, "with Undo where it can be undone");
    if (SHOT) await page.screenshot({ path: `${SHOT}-strip-${w}.png` });
    await page.click(".liv-page-strip-close");
    check(!(await page.isVisible("#livPageStrip")), "and goes away once seen");
    const recipe = await page.evaluate(() => window.__liveQA.openRecipeForQa());
    await page.waitForTimeout(700);
    check(!recipe || (await page.locator("#recipeViewContent .liv-page-actions button").count()) === 2, "an open recipe offers two things", String(recipe));
    if (SHOT) await page.screenshot({ path: `${SHOT}-recipe-${w}.png` });
    check(!errors.length, "no page errors", errors.join(" | "));
    await page.close();
  }
} finally { await browser.close(); }
if (failed) { console.error(`${failed} failed`); process.exit(1); }
