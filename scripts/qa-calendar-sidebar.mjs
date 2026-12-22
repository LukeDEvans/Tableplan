// QA: the Calendar sidebar (owner, 2026-12-08) — tap a calendar's name for its
// settings, long-press a row for its menu (Show only this calendar / Show all /
// Edit / Delete), events coloured by their calendar, and a "No calendar" row for
// events whose calendar is gone. Against the dev server (npm run dev:local).
// Run: node scripts/qa-calendar-sidebar.mjs   (delete data/tableplan-state.json first)
import { chromium } from "playwright";

const APP_URL = process.env.QA_URL || "http://localhost:4174/";
const d = new Date(); const key = (n) => { const x = new Date(d); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; };
const PINK = "#e91e63", GREEN = "#0b8043";

let failed = 0;
const check = (ok, label, detail = "") => { console.log(`${ok ? "  ✓" : "  ✗"} ${label}${!ok && detail ? ` — ${detail}` : ""}`); if (!ok) failed++; };

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ["--no-proxy-server"] });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
const errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("dialog", (dl) => dl.accept());
await page.goto(APP_URL, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.classList.contains("app-authed") || (document.getElementById("lockDevSignInBtn") && !document.getElementById("lockDevSignInBtn").hidden), { timeout: 60000 });
if (!(await page.evaluate(() => document.body.classList.contains("app-authed")))) await page.click("#lockDevSignInBtn");
await page.waitForTimeout(1200);
await page.evaluate(() => document.getElementById("titlePlanBtn")?.click());
await page.waitForTimeout(900);

// Two calendars of your own; Urban Greens starts pink.
async function addCal(name, color) {
  await page.evaluate(() => window.__liveQA.openAddPlanCalendarForQa());
  await page.waitForTimeout(300);
  await page.fill("#planNewCalName", name);
  await page.evaluate((c) => { const r = document.querySelector("#planNewCalColorPicker [data-custom-radio]"); r.value = c; r.checked = true; }, color);
  await page.click("#addPlanCalBtn");
  await page.waitForTimeout(500);
}
await addCal("Urban Greens", PINK);
await addCal("Family", "#4285f4");
const cals = await page.evaluate(() => window.__liveQA.planCalendarsForQa());
const ug = cals.find((c) => c.name === "Urban Greens"), fam = cals.find((c) => c.name === "Family");
check(ug?.color === PINK && fam, "two calendars added", JSON.stringify(cals));

// Work saved pink in Urban Greens; an old event whose calendar was deleted, also pink.
await page.evaluate(([ugId, a, b]) => window.__liveQA.planSeedForQa([
  { id: "w1", title: "Work", date: a, startTime: "08:00", endTime: "16:00", allDay: false, calendarId: ugId, color: "#e91e63" },
  { id: "o1", title: "Old thing", date: b, allDay: true, calendarId: "deleted-cal", color: "#e91e63" },
]), [ug.id, key(0), key(1)]);

console.log("Colour follows the calendar");
await page.evaluate(() => window.__liveQA.openEditPlanCalendarForQa(window.__liveQA.planCalendarsForQa().find((c) => c.name === "Urban Greens").id));
await page.waitForTimeout(300);
await page.evaluate((c) => { const r = document.querySelector("#planNewCalColorPicker [data-custom-radio]"); r.value = c; r.checked = true; }, GREEN);
await page.click("#addPlanCalBtn");
await page.waitForTimeout(500);
let evs = await page.evaluate(([a, b]) => window.__liveQA.planEventsDetailForQa(a, b), [key(0), key(1)]);
check(evs.find((e) => e.title === "Work")?.color === GREEN, "recolouring Urban Greens recolours its saved-pink Work event", JSON.stringify(evs));

console.log("The sidebar");
await page.evaluate(() => { const sb = document.getElementById("planSidebar"); if (!sb?.classList.contains("is-open")) document.getElementById("planSidebarToggle")?.click(); });
await page.waitForTimeout(500);
const nocal = await page.evaluate(() => { const r = document.querySelector('.plan-cal-nocal-row'); return r && { name: r.querySelector(".plan-cal-name").textContent, count: r.querySelector(".plan-cal-count").textContent, color: r.querySelector(".plan-cal-dot").style.getPropertyValue("--dot-color") }; });
check(nocal?.name === "No calendar" && nocal.count === "1" && nocal.color === PINK, "a pink \"No calendar\" row for the orphaned event", JSON.stringify(nocal));

console.log("Tap a calendar's name");
await page.evaluate((id) => document.querySelector(`#plan-cal-row-${id} .plan-cal-name`).click(), ug.id);
await page.waitForTimeout(300);
const dlg = await page.evaluate(() => ({ open: document.getElementById("planAddCalDialog").open, title: document.getElementById("planCalDialogTitle").textContent, links: !document.getElementById("planCalLinks").hidden, urlBox: document.getElementById("planNewCalUrl").hidden, del: !document.getElementById("planCalDialogDeleteBtn").hidden, head: document.querySelector("#planCalLinks .plan-cal-links-title")?.textContent || "" }));
check(dlg.open && dlg.title === "Edit Calendar" && dlg.del, "opens Edit Calendar with Delete", JSON.stringify(dlg));
check(dlg.links && dlg.urlBox && /Outside calendars/.test(dlg.head), "your own calendar offers Outside calendars", JSON.stringify(dlg));
await page.fill("#planCalLinkInput", "https://www.amion.com/cgi-bin/ocs?Vcal=7.1500&Lo=qa");
await page.click("#planCalLinkAdd");
await page.click("#addPlanCalBtn");
await page.waitForTimeout(600);
const ug2 = await page.evaluate(() => window.__liveQA.planCalendarsForQa().find((c) => c.name === "Urban Greens"));
check(ug2.url && ug2.ownEvents, "an outside link saves, and the calendar stays yours (ownEvents)", JSON.stringify(ug2));
await page.evaluate(() => window.__liveQA.openPlanEventDialogForQa());
await page.waitForTimeout(400);
const pickerHas = await page.evaluate((id) => { const p = document.getElementById("planEventCalPicker"); return p ? [...p.options].map((o) => o.value).includes(id) : null; }, ug.id);
check(pickerHas === true, "still offered when adding an event", String(pickerHas));
await page.evaluate(() => document.querySelectorAll("dialog[open]").forEach((d) => d.close()));

async function longPress(selector) {
  const box = await page.locator(selector).boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await page.waitForTimeout(700);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(250);
}

console.log("Long-press a calendar");
await longPress(`#plan-cal-row-${ug.id} .plan-cal-name`);
let menu = await page.evaluate(() => [...document.querySelectorAll(".plan-cal-row-menu button")].map((b) => b.textContent));
check(menu.includes("Show only this calendar") && menu.includes("Edit") && menu.includes("Delete"), "opens the menu", JSON.stringify(menu));
check(!(await page.evaluate(() => document.getElementById("planAddCalDialog").open)), "the long-press doesn't also open Edit");
await page.evaluate(() => [...document.querySelectorAll(".plan-cal-row-menu button")].find((b) => b.textContent === "Show only this calendar").click());
await page.waitForTimeout(500);
const after = await page.evaluate(() => ({ cals: window.__liveQA.planCalendarsForQa().map((c) => [c.name, c.enabled]), hidden: window.__liveQA.planHiddenSourcesForQa() }));
check(JSON.stringify(after.cals.sort()) === JSON.stringify([["Family", false], ["Urban Greens", true]]), "Show only: Urban Greens on, Family off", JSON.stringify(after.cals));
check(["eat", "play", "do", "birthday", "finance", "nocal"].every((k) => after.hidden[k] === true), "…and the app rows and No calendar off", JSON.stringify(after.hidden));
evs = await page.evaluate(([a, b]) => window.__liveQA.planEventsDetailForQa(a, b), [key(0), key(1)]);
check(evs.length && evs.every((e) => e.calendarId === ug.id), "only Urban Greens events on the calendar", JSON.stringify(evs.map((e) => e.title)));

console.log("Show all calendars");
await longPress(`#plan-cal-row-${fam.id} .plan-cal-name`);
await page.evaluate(() => [...document.querySelectorAll(".plan-cal-row-menu button")].find((b) => b.textContent === "Show all calendars").click());
await page.waitForTimeout(500);
const all = await page.evaluate(() => ({ cals: window.__liveQA.planCalendarsForQa().map((c) => c.enabled), hidden: window.__liveQA.planHiddenSourcesForQa() }));
check(all.cals.every(Boolean) && Object.values(all.hidden).every((v) => !v), "everything back on", JSON.stringify(all));

console.log("No calendar: move its events");
await page.evaluate(() => document.querySelector(".plan-cal-nocal-row .plan-cal-name").click());
await page.waitForTimeout(250);
menu = await page.evaluate(() => [...document.querySelectorAll(".plan-cal-row-menu button")].map((b) => b.textContent));
check(menu.includes("Move to Family"), "tapping its name offers Move to …", JSON.stringify(menu));
await page.evaluate(() => [...document.querySelectorAll(".plan-cal-row-menu button")].find((b) => b.textContent === "Move to Family").click());
await page.waitForTimeout(500);
const raw = await page.evaluate(() => window.__liveQA.planEventsRawForQa());
check(raw.find((e) => e.id === "o1")?.calendarId === fam.id, "the orphaned event moved into Family", JSON.stringify(raw));
check(!(await page.evaluate(() => document.querySelector(".plan-cal-nocal-row"))), "the No calendar row goes away");

console.log("Laptop: right-click");
await page.evaluate((id) => document.querySelector(`#plan-cal-row-${id} .plan-cal-name`).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 200, button: 2 })), fam.id);
await page.waitForTimeout(250);
menu = await page.evaluate(() => [...document.querySelectorAll(".plan-cal-row-menu button")].map((b) => b.textContent));
check(menu.includes("Show only this calendar"), "right-click opens the same menu", JSON.stringify(menu));

check(!errors.length, "no page errors", errors.join(" | "));
await browser.close();
console.log(failed ? `\n✗ ${failed} check(s) failed` : "\n✔ calendar sidebar QA passed");
process.exit(failed ? 1 : 0);
