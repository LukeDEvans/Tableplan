// Mail bell (Message page): the suggestions window stays on screen beside its bell in
// both layouts, with few or many suggestions.
//
//   node scripts/qa-mail-bell.mjs [url] [shotDir]
//
// Against the running dev server (npm run dev:local). Runs the real app.js functions,
// exposed by appending one line to the file as it is served (test only); no mailbox.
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
  for (const [width, height] of [[390, 844], [360, 640]]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.route(/\/app\.js(\?.*)?$/, async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, body: `${await res.text()}\n;window.__mailBell = { setMailNotifPanelOpen, renderMailSuggestions };\n` });
    });
    await page.goto(URL, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#lockDevSignInBtn", { state: "visible", timeout: 60000 });
    await page.click("#lockDevSignInBtn");
    await page.waitForFunction(() => document.body.classList.contains("app-authed"), null, { timeout: 15000 });
    await page.waitForTimeout(600);
    await page.evaluate(() => document.getElementById("homeMailBtn").click());
    await page.waitForTimeout(800);
    await page.click("#messageTabMail");
    await page.waitForTimeout(400);
    await page.evaluate(() => {
      document.getElementById("mailConnectView").hidden = true;
      document.getElementById("mailMainView").hidden = false;
    });
    for (const layout of ["top", "bottom"]) for (const count of [1, 12]) {
      await page.evaluate(([l, n]) => {
        document.body.dataset.controls = l;
        const items = Array.from({ length: n }, (_, i) => ({ id: `s${i}`, status: "pending", kind: "add_todo", title: `Return form ${i + 1}`, details: "Due at the front desk", emailSubject: "Example" }));
        window.__mailBell.renderMailSuggestions(items);
        window.__mailBell.setMailNotifPanelOpen(true);
        window.__mailBell.renderMailSuggestions(items);
      }, [layout, count]);
      await page.waitForTimeout(300);
      const m = await page.evaluate(() => {
        const box = (el) => { const r = el.getBoundingClientRect(); return { t: Math.round(r.top), b: Math.round(r.bottom), l: Math.round(r.left), r: Math.round(r.right) }; };
        const panel = document.getElementById("mailSuggestions");
        const last = [...panel.querySelectorAll(".mail-sugg-approve")].at(-1);
        last.scrollIntoView({ block: "nearest" });
        const lr = last.getBoundingClientRect();
        return { panel: box(panel), bell: box(document.getElementById("mailSuggCheckNow")), dock: box(document.getElementById("bottomDock")),
          lastTappable: document.elementFromPoint(lr.left + lr.width / 2, lr.top + lr.height / 2) === last };
      });
      const { panel, bell, dock } = m;
      const clearOfDock = panel.b <= dock.t || panel.t >= dock.b;
      const ok = panel.t >= 0 && panel.b <= height && panel.l >= 0 && panel.r <= width && clearOfDock && (panel.t >= bell.b || panel.b <= bell.t) && m.lastTappable;
      rec(`${layout}-${width}-${count}`, ok, JSON.stringify(m));
      if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: `${SHOTS}/mail-${layout}-${width}-${count}.png` }); }
      await page.evaluate(() => window.__mailBell.setMailNotifPanelOpen(false));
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
