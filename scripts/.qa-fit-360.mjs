#!/usr/bin/env node
// Layouts (owner, 2026-11-29; both permanent 2026-11-30): Settings › Display ›
// Layout picks Top-down (header at the top, dock at the bottom — the original)
// or Bottom-up (header along the bottom of a phone screen, dock at the top).
// Checks Top-down on every page first, then Bottom-up: where the bars land, that
// the header's menus open upward and stay on screen, and that picking Top-down
// again puts everything back. Run it after any Bottom-up change — Top-down must
// still pass.
//
//   node scripts/qa-controls-bottom.mjs [url]   (default http://localhost:4174/; needs `npm run dev:local`)
//   QA_SHOTS=dir to save screenshots.
import { chromium } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

const URL = process.argv[2] || "http://localhost:4174/";
const SHOTS = process.env.QA_SHOTS || "";
const fails = [];
const check = (ok, label, detail = "") => {
  console.log(`  ${ok ? "✓" : "✗"} ${label}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) fails.push(label);
};
async function launch() {
  const args = { headless: true };
  try { return await chromium.launch({ ...args, channel: "chrome" }); } catch { /* not here */ }
  try { return await chromium.launch(args); } catch { /* not here */ }
  const sandbox = `${process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers"}/chromium`;
  if (existsSync(sandbox)) return chromium.launch({ ...args, executablePath: sandbox });
  throw new Error("No Chromium found");
}

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 2 });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("dialog", (d) => d.dismiss());
const shot = async (name) => { if (!SHOTS) return; mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

console.log(`▸ Layouts (Top-down / Bottom-up) QA against ${URL}`);
await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.classList.contains("app-authed") || (document.getElementById("lockDevSignInBtn") && !document.getElementById("lockDevSignInBtn").hidden), { timeout: 20000 });
if (!(await page.evaluate(() => document.body.classList.contains("app-authed")))) await page.click("#lockDevSignInBtn");
await page.waitForFunction(() => document.body.classList.contains("app-authed"), { timeout: 10000 });
await page.waitForTimeout(1500);

const setControls = async (on) => {
  await page.evaluate(() => { document.getElementById("contextSettingsDialog")?.close(); document.getElementById("generalSettingsMenuBtn")?.click(); });
  await page.waitForTimeout(150);
  await page.evaluate(() => document.querySelector('#contextSettingsBody [data-context-settings-action="display"]')?.click());
  await page.waitForTimeout(250);
  await page.evaluate((want) => {
    const opt = document.querySelector(`input[name="displayLayout"][value="${want ? "bottom" : "top"}"]`);
    if (opt && !opt.checked) opt.click();
  }, on);
  await page.waitForTimeout(150);
  await page.evaluate(() => document.getElementById("contextSettingsDialog")?.close());
  await page.waitForTimeout(300);
};
const goPage = async (btnId) => {
  await page.evaluate((id) => document.getElementById(id)?.click(), btnId);
  await page.waitForTimeout(900);
};
const boxes = () => page.evaluate(() => {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height) }; };
  const ws = document.querySelector(".workspace");
  return { vh: innerHeight, dock: r(document.getElementById("bottomDock")), bar: r(document.querySelector(".topbar")), gear: r(document.getElementById("livBtn")), workspace: r(ws), flipped: document.body.dataset.controls === "bottom" };
});

const PAGES = [["meal", "titleMealPlanBtn"], ["calendar", "titlePlanBtn"], ["news", "titleNewsBtn"], ["finance", "titleFinanceBtn"], ["shop", "titleShopBtn"], ["watch", "titleWatchBtn"], ["listen", "titleListenBtn"],
  // Added in the 2026-12-02 audit: every page the local-dev view reaches.
  ["message", "titleMailBtn"], ["document", "titleDocumentsBtn"], ["explore", "titleExploreBtn"], ["exercise", "titleExerciseBtn"], ["leisure", "titleLeisureBtn"]];

await setControls(false); // a previous run may have left Bottom-up on
check(await page.evaluate(() => document.body.dataset.controls === undefined), "Top-down: picked");
await shot("00-home-top");
// Top-down on every page: header at the top, dock at the bottom, page between.
for (const [name, id] of PAGES) {
  await goPage(id);
  const b = await boxes();
  check(!b.flipped && b.gear && b.gear.top < b.vh * 0.2, `top-down ${name}: settings button along the top`, JSON.stringify(b.gear));
  check(b.dock && b.dock.top > b.vh / 2, `top-down ${name}: dock along the bottom`, JSON.stringify(b.dock));
  check(b.workspace && b.bar && b.workspace.top >= b.bar.bottom - 1, `top-down ${name}: page window starts below the header`, JSON.stringify({ ws: b.workspace, bar: b.bar }));
  const fit = await page.evaluate(() => { const W = window.innerWidth; const clipped = []; const inScroller = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === "auto" || o === "scroll" || o === "hidden" || o === "clip") return true; } return false; }; for (const el of document.querySelectorAll("body *")) { const r = el.getBoundingClientRect(); if (!r.width || !r.height || r.bottom < 0 || r.top > window.innerHeight) continue; const cs = getComputedStyle(el); if (cs.visibility === "hidden" || cs.position === "fixed") continue; if (r.right > W + 1 && r.left < W && !inScroller(el)) clipped.push((el.id || el.className || el.tagName).toString().slice(0, 40) + "@" + Math.round(r.right)); } return { sw: Math.max(document.documentElement.scrollWidth, clipped.length ? W + 99 : 0), cw: W, clipped: clipped.slice(0, 5) }; });
  check(fit.sw <= fit.cw + 1, `top-down ${name}: no sideways scroll`, JSON.stringify(fit));
  await shot(`01-${name}-top`);
}

await setControls(true);
check(await page.evaluate(() => document.body.dataset.controls === "bottom"), "Bottom-up: picked");
for (const [name, id] of PAGES) {
  await goPage(id);
  const b = await boxes();
  check(b.dock && b.dock.top <= 2, `bottom-up ${name}: dock along the top`, JSON.stringify(b.dock));
  check(b.gear && b.gear.bottom <= b.vh && b.gear.top > b.vh * 0.8, `bottom-up ${name}: settings button along the bottom`, JSON.stringify(b.gear));
  check(b.workspace && b.workspace.top >= b.dock.bottom - 1, `bottom-up ${name}: page window starts below the dock`, JSON.stringify({ ws: b.workspace, dock: b.dock }));
  check(b.workspace && b.bar && b.workspace.bottom <= b.bar.top + 1, `bottom-up ${name}: page window ends above the header`, JSON.stringify({ ws: b.workspace, bar: b.bar }));
  const fit = await page.evaluate(() => { const W = window.innerWidth; const clipped = []; const inScroller = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === "auto" || o === "scroll" || o === "hidden" || o === "clip") return true; } return false; }; for (const el of document.querySelectorAll("body *")) { const r = el.getBoundingClientRect(); if (!r.width || !r.height || r.bottom < 0 || r.top > window.innerHeight) continue; const cs = getComputedStyle(el); if (cs.visibility === "hidden" || cs.position === "fixed") continue; if (r.right > W + 1 && r.left < W && !inScroller(el)) clipped.push((el.id || el.className || el.tagName).toString().slice(0, 40) + "@" + Math.round(r.right)); } return { sw: Math.max(document.documentElement.scrollWidth, clipped.length ? W + 99 : 0), cw: W, clipped: clipped.slice(0, 5) }; });
  check(fit.sw <= fit.cw + 1, `bottom-up ${name}: no sideways scroll`, JSON.stringify(fit));
  await shot(`10-${name}-bottom`);
}

// Rows that sit at the window's foot in Bottom-up (2026-12-02 audit): Meal
// Plan's day tabs, Shop's tabs with Add item just above them, Inventory's tabs.
// And Calendar's view picker shows its whole word at this width.
{
  const footGap = (rowSel) => page.evaluate((rowSel) => {
    const row = [...document.querySelectorAll(rowSel)].find((el) => el.offsetParent);
    const ws = document.querySelector(".workspace");
    if (!row || !ws) return null;
    return Math.round(ws.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom);
  }, rowSel);
  await goPage("titleMealPlanBtn");
  let g = await footGap('[data-section="mealPrep"] .eat-top-row');
  check(g !== null && g >= 0 && g <= 8, "bottom-up meal: day tabs along the window's foot", String(g));
  await goPage("titleShopBtn");
  await page.evaluate(() => [...document.querySelectorAll(".shop-space-tabs button")].find((b) => b.textContent.trim() === "List")?.click());
  await page.waitForTimeout(500);
  g = await footGap("#shopMainPage #groceryStoreTabBar");
  check(g !== null && g >= 0 && g <= 8, "bottom-up shop: Checklist · List · Inventory along the window's foot", String(g));
  const order = await page.evaluate(() => { const f = document.getElementById("groceryForm").getBoundingClientRect(); const t = document.getElementById("groceryStoreTabBar").getBoundingClientRect(); return f.bottom <= t.top + 1; });
  check(order, "bottom-up shop: Add item sits just above the tabs");
  await page.evaluate(() => [...document.querySelectorAll(".shop-space-tabs button")].find((b) => b.textContent.trim() === "Inventory")?.click());
  await page.waitForTimeout(700);
  g = await footGap("#inventoryMainPage #inventorySpaceTabBar");
  check(g !== null && g >= 0 && g <= 8, "bottom-up inventory: tabs along the window's foot", String(g));
  await page.setViewportSize({ width: 360, height: 780 });
  await goPage("titlePlanBtn");
  const sel = await page.evaluate(() => { const s = document.querySelector("#planMainPage .plan-view-select"); if (!s) return null; const c = document.createElement("canvas").getContext("2d"); const cs = getComputedStyle(s); c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; const text = s.options[s.selectedIndex]?.text || ""; return { need: Math.ceil(c.measureText(text).width) + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight), have: Math.floor(s.clientWidth) }; });
  check(sel && sel.need <= sel.have + 2, "bottom-up calendar at 360px: the view picker's word fits", JSON.stringify(sel));
  await page.setViewportSize({ width: 360, height: 780 });
}

// The ticker sits under the player; the dock's colour reaches the top of the
// screen (simulated 47px status-bar inset), the page window starts under it.
await goPage("titleMealPlanBtn");
await page.evaluate(() => {
  document.documentElement.style.setProperty("--safe-top", "47px");
  document.body.classList.add("has-dock-ticker");
  const t = document.getElementById("dockTicker"); t.hidden = false;
  document.getElementById("dockTickerStage").innerHTML = '<div class="dtk-item" style="color:#fff;font-size:13px">Vikings 24, Packers 17 · Final</div>';
});
await page.waitForTimeout(300);
const tk = await page.evaluate(() => {
  const r = (id) => document.getElementById(id).getBoundingClientRect();
  return { dockTop: Math.round(r("bottomDock").top), player: Math.round(r("miniPlayer").bottom), ticker: Math.round(r("dockTicker").top), playerTop: Math.round(r("miniPlayer").top), dockBottom: Math.round(r("bottomDock").bottom), ws: Math.round(document.querySelector(".workspace").getBoundingClientRect().top) };
});
// The player tucks 10px up into the inset's spare room (2026-11-29), never higher.
check(tk.dockTop === 0 && tk.playerTop >= 37, "dock colour reaches the top; the player starts just under the clock", JSON.stringify(tk));
const prog = await page.evaluate(() => {
  const p = document.querySelector("#miniPlayer .mini-player-progress").getBoundingClientRect();
  const m = document.getElementById("miniPlayer").getBoundingClientRect();
  return { progBottom: Math.round(p.bottom), playerBottom: Math.round(m.bottom) };
});
check(Math.abs(prog.progBottom - prog.playerBottom) <= 1, "progress line along the player's bottom edge", JSON.stringify(prog));
check(tk.ticker >= tk.player - 1, "ticker sits under the player", JSON.stringify(tk));
check(tk.ws >= tk.dockBottom - 1, "page window starts under the dock", JSON.stringify(tk));
await shot("15-ticker-statusbar");
await page.evaluate(() => { document.documentElement.style.removeProperty("--safe-top"); document.body.classList.remove("has-dock-ticker"); document.getElementById("dockTicker").hidden = true; });

// Menus off the header open upward and stay on screen, clear of the dock.
await goPage("titleMealPlanBtn");
for (const [label, btn, menu] of [["page", "pageTitleWrap", "pageTitleMenu"], ["tools", "utilitiesBtn", "utilitiesMenu"]]) {
  await page.evaluate((id) => (id === "pageTitleWrap" ? document.getElementById("pageTitleBtn") : document.getElementById(id))?.click(), btn);
  await page.waitForTimeout(350);
  const m = await page.evaluate(([mid, bid]) => {
    const el = document.getElementById(mid); if (!el || el.hidden) return null;
    const b = el.getBoundingClientRect(); const dock = document.getElementById("bottomDock").getBoundingClientRect(); const bar = document.querySelector(".topbar").getBoundingClientRect();
    return { top: Math.round(b.top), bottom: Math.round(b.bottom), dockBottom: Math.round(dock.bottom), btnTop: Math.round(document.getElementById(bid).getBoundingClientRect().top) };
  }, [menu, btn]);
  check(m && m.bottom <= m.btnTop + 2 && m.top >= m.dockBottom - 2, `${label} menu opens upward, between the dock and the header`, JSON.stringify(m));
  await shot(`20-menu-${label}`);
  await page.keyboard.press("Escape");
  await page.mouse.click(195, 420);
  await page.waitForTimeout(250);
}

// Landing page.
await page.evaluate(() => document.querySelector(".brand-home, #homeBtn, [data-go-home]")?.click());
await page.evaluate(() => window.__liveQA?.goHome?.());
await page.waitForTimeout(600);
await shot("30-home-bottom");

const corners = await page.evaluate(() => {
  const g = document.getElementById("livBtn").getBoundingClientRect(), t = document.getElementById("utilitiesBtn").getBoundingClientRect();
  const h = document.getElementById("homeMainPage");
  return { gearL: Math.round(g.left), toolsR: Math.round(innerWidth - t.right), gearB: Math.round(innerHeight - g.bottom), toolsB: Math.round(innerHeight - t.bottom), homeScroll: h ? h.scrollHeight - h.clientHeight : 0 };
});
check(Math.abs(corners.gearB - corners.toolsB) <= 2 && corners.gearB <= 24, "Liv and tools sit low in the bottom corners", JSON.stringify(corners));
check(corners.homeScroll <= 2, "landing page needs no vertical scroll", JSON.stringify(corners));

// Back to normal.
await setControls(false);
await goPage("titleMealPlanBtn");
const back = await boxes();
check(!back.flipped && back.dock.top > back.vh / 2 && back.gear.top < back.vh / 3, "picking Top-down again puts everything back", JSON.stringify(back));
await shot("40-meal-back");

check(errors.length === 0, "no page errors", errors.join(" | "));
await browser.close();
console.log(fails.length ? `\n✗ ${fails.length} failed` : "\n✓ all passed");
process.exit(fails.length ? 1 : 0);
