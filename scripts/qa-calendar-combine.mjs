// QA: combined calendars (CALENDAR_COMBINE_DESIGN.md). Against the dev server
// (npm run dev:local), with the calendar proxy answered by this script: two
// AMiON-style links that share one shift, disagree about another, and each have
// one of their own. Checks the Links list, the merged calendar and the ⚠ copies.
// Run: node scripts/qa-calendar-combine.mjs   (delete data/tableplan-state.json first)
import { chromium } from "playwright";

const APP_URL = process.env.QA_URL || "http://localhost:4174/";
const LINK_A = "https://www.amion.com/cgi-bin/ocs?Vcal=7.1500&Lo=qa";
const LINK_B = "https://www.amion.com/cgi-bin/ocs?Vcal=7.1260&Lo=qa";
const d = new Date(); const key = (n) => { const x = new Date(d); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; };
const FEEDS = {
  [LINK_A]: [
    { uid: "a1", title: "Peds Hospitalist", date: key(0), startTime: "13:00", endTime: "17:00", allDay: false },
    { uid: "a2", title: "Peds Hospitalist", date: key(1), startTime: "13:00", endTime: "17:00", allDay: false },
    { uid: "a3", title: "Clinic", date: key(2), startTime: "08:00", endTime: "12:00", allDay: false },
  ],
  [LINK_B]: [
    { uid: "b1", title: "Peds Hospitalist", date: key(0), startTime: "13:00", endTime: "17:00", allDay: false }, // repeat
    { uid: "b2", title: "Peds Hospitalist", date: key(1), startTime: "13:00", endTime: "18:00", allDay: false }, // disagrees
    { uid: "b3", title: "Nights", date: key(3), startTime: "19:00", endTime: "07:00", allDay: false },
  ],
};

let failed = 0;
const check = (ok, label, detail = "") => { console.log(`${ok ? "  ✓" : "  ✗"} ${label}${!ok && detail ? ` — ${detail}` : ""}`); if (!ok) failed++; };

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: ["--no-proxy-server"] });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("dialog", (dl) => dl.dismiss());
await page.route("**/ics-proxy*", (route) => {
  const u = new URL(route.request().url()).searchParams.get("url");
  const events = FEEDS[u];
  return events ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ events }) }) : route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
});
await page.goto(APP_URL, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.classList.contains("app-authed") || (document.getElementById("lockDevSignInBtn") && !document.getElementById("lockDevSignInBtn").hidden), { timeout: 60000 });
if (!(await page.evaluate(() => document.body.classList.contains("app-authed")))) await page.click("#lockDevSignInBtn");
await page.waitForTimeout(1200);
await page.evaluate(() => document.getElementById("titlePlanBtn")?.click());
await page.waitForTimeout(900);

console.log("Add a calendar with two links");
await page.evaluate(() => window.__liveQA?.openAddPlanCalendarForQa?.() ?? document.querySelector("[data-plan-add-cal], #planAddCalBtn, .plan-add-cal-btn")?.click());
await page.waitForTimeout(400);
check(await page.evaluate(() => document.getElementById("planAddCalDialog")?.open), "Add Calendar opens");
await page.fill("#planNewCalName", "Jamie Work");
await page.fill("#planNewCalUrl", LINK_A);
await page.waitForTimeout(150);
check(await page.evaluate(() => !document.getElementById("planCalLinks").hidden), "More links appears once a link is typed");
await page.fill("#planCalLinkInput", LINK_B);
await page.click("#planCalLinkAdd");
await page.fill("#planCalLinkInput", LINK_B);
await page.click("#planCalLinkAdd");
check(await page.evaluate(() => document.querySelectorAll("#planCalLinks .plan-cal-link-row").length === 1), "the second link is listed once (a repeat is refused)");
await page.click("#addPlanCalBtn");
await page.waitForTimeout(1500);

const cal = await page.evaluate(() => window.__liveQA.planCalendarsForQa?.().find((c) => c.name === "Jamie Work"));
check(cal && cal.url && (cal.moreLinks || []).length === 1, "saved: first link + one more", JSON.stringify(cal));

const evs = await page.evaluate(([a, b]) => window.__liveQA.planEventsDetailForQa(a, b), [key(0), key(3)]);
const jamie = evs.filter((e) => e.calendarName === "Jamie Work");
check(jamie.filter((e) => e.date === key(0)).length === 1, "a shift in both links shows once", JSON.stringify(jamie.filter((e) => e.date === key(0))));
const day1 = jamie.filter((e) => e.date === key(1));
check(day1.length === 2 && day1.every((e) => e.title.startsWith("⚠ ")), "a shift the links disagree about shows twice, marked ⚠", JSON.stringify(day1.map((e) => e.title + " " + e.startTime + "-" + e.endTime)));
check(day1.some((e) => /also 1–6p \(AMiON 7\.1260\)/.test(e.notes || "")), "the ⚠ copy says what the other link has", JSON.stringify(day1.map((e) => e.notes)));
check(jamie.some((e) => e.date === key(2) && e.title === "Clinic") && jamie.some((e) => e.date === key(3) && e.title === "Nights"), "each link's own shifts are there");

console.log("Edit: the Links list");
await page.evaluate((id) => window.__liveQA.openEditPlanCalendarForQa(id), cal.id);
await page.waitForTimeout(400);
const rows = await page.evaluate(() => [...document.querySelectorAll("#planCalLinks .plan-cal-link-name")].map((e) => e.textContent.trim()));
check(JSON.stringify(rows) === JSON.stringify(["AMiON 7.1500", "AMiON 7.1260"]), "Links lists both, named", JSON.stringify(rows));
check(await page.evaluate(() => document.getElementById("planNewCalUrl").hidden), "the single URL box gives way to the list");
await page.evaluate(() => document.querySelector("#planCalLinks [data-plan-cal-link-remove]")?.click()); // remove the first
await page.waitForTimeout(100);
await page.click("#addPlanCalBtn");
await page.waitForTimeout(1500);
const after = await page.evaluate(() => window.__liveQA.planCalendarsForQa().find((c) => c.name === "Jamie Work"));
check(after.url.includes("7.1260") && !(after.moreLinks || []).length, "removing the first link promotes the next", JSON.stringify(after));
const evs2 = await page.evaluate(([a, b]) => window.__liveQA.planEventsDetailForQa(a, b), [key(0), key(3)]);
const jamie2 = evs2.filter((e) => e.calendarName === "Jamie Work");
check(!jamie2.some((e) => e.title === "Clinic") && !jamie2.some((e) => e.title.startsWith("⚠")), "with one link left, its events alone, no ⚠", JSON.stringify(jamie2.map((e) => e.title)));
check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "no sideways scroll");
check(errors.length === 0, "no page errors", errors.join(" | "));
await browser.close();
console.log(failed ? `✗ ${failed} failed` : "✓ all passed");
process.exit(failed ? 1 : 0);
