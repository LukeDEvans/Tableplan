// npm run qa:mail-unsubscribe  (dev server running: npm run dev:local)
// Mail › Unsubscribe / Block sender (owner, 2026-12-20): runs the REAL email ⋯
// menu and the Automation panel at 390px against a faked gmail function, and
// checks what each tap sends and shows.
import { chromium } from "playwright";
import { existsSync } from "node:fs";
const URL = process.argv[2] || "http://localhost:4174/";
async function launch() {
  const args = { headless: true, args: ["--no-proxy-server", "--proxy-bypass-list=*"] };
  try { return await chromium.launch({ ...args, channel: "chrome" }); } catch { /* not here */ }
  try { return await chromium.launch(args); } catch { /* not here */ }
  const sandbox = `${process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers"}/chromium`;
  if (existsSync(sandbox)) return chromium.launch({ ...args, executablePath: sandbox });
  throw new Error("No Chromium found");
}
const browser = await launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("dialog", (d) => d.accept());
const sent = [];
let blocked = [{ filterId: "f1", address: "notifications@github.com" }];
await page.route("**/.netlify/functions/gmail**", async (route) => {
  const body = JSON.parse(route.request().postData() || "{}");
  sent.push(body);
  const reply = {
    unsubscribe: { done: true, method: "one-click", address: "news@shop.com", name: "Shop" },
    blockSender: { ok: true, address: "notifications@github.com", filterId: "f1", labelId: "L", moved: 3 },
    blockedSenders: { senders: blocked },
    unblockSender: { ok: true },
  }[body.action] || {};
  if (body.action === "unblockSender") blocked = [];
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(reply) });
});
await page.route(/\/app\.js(\?.*)?$/, async (route) => {
  const res = await route.fetch();
  const body = await res.text();
  await route.fulfill({ response: res, body: body + "\n;window.__mu = { showMailMoreMenu, openContextSettingsDialog, fakeToken: () => { if (!supabaseClient) supabaseClient = { auth: { getSession: async () => ({ data: { session: { access_token: 'qa' } } }) } }; } };\n" });
});
await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.classList.contains("app-authed") || (document.querySelector("#lockDevSignInBtn")?.offsetParent != null), null, { timeout: 60000 });
if (await page.isVisible("#lockDevSignInBtn")) await page.tap("#lockDevSignInBtn");
await page.waitForFunction(() => document.body.classList.contains("app-authed"));
await page.waitForTimeout(600);
await page.evaluate(() => document.getElementById("homeMailBtn").click());
await page.waitForTimeout(800);
// callGmailApi needs a session token; local dev has none, so give it a fake one.
await page.evaluate(() => window.__mu.fakeToken());
const results = [];
const check = (name, cond) => results.push(`${cond ? "PASS" : "FAIL"}  ${name}`);
const openMenu = () => page.evaluate(() => {
  document.getElementById("mailConnectView").hidden = true;
  document.getElementById("mailMainView").hidden = false;
  const t = document.getElementById("mailThread"); t.hidden = false;
  t.innerHTML = `<div class="mail-thread-toolbar"><span class="mail-more-wrap"><button id="mailMoreBtn" type="button">⋯</button></span></div>`;
  const thread = { id: "t1", messages: [{ id: "msg123456", from: "GitHub <notifications@github.com>", subject: "x" }] };
  window.__mu.showMailMoreMenu(thread, thread.messages[0]);
});
await openMenu();
const items = await page.evaluate(() => [...document.querySelectorAll("#mailMoreMenu .mail-more-option")].map((b) => b.textContent.trim()));
check("menu lists Unsubscribe and Block sender", items.includes("Unsubscribe") && items.includes("Block sender"));
const hasSession = true; // fakeToken() above gives callGmailApi a session
await page.evaluate(() => document.querySelector('#mailMoreMenu [data-action="block-sender"]').click());
await page.waitForTimeout(700);
const toast1 = await page.evaluate(() => document.getElementById("mailToast")?.textContent || "");
if (hasSession) {
  check("Block sends blockSender with the sender's message id", sent.some((b) => b.action === "blockSender" && b.messageId === "msg123456"));
  check("Block toast names the sender and the moved count, with Undo", /Blocked notifications@github\.com · 3 moved to Filtered/.test(toast1) && /Undo/.test(toast1));
} else {
  check("(no session in local dev) Block reports the sign-in problem instead of failing silently", /Not signed in/.test(toast1));
}
await openMenu();
await page.evaluate(() => document.querySelector('#mailMoreMenu [data-action="unsubscribe"]').click());
await page.waitForTimeout(700);
const toast2 = await page.evaluate(() => document.getElementById("mailToast")?.textContent || "");
check("Unsubscribe shows a result toast", hasSession ? /Unsubscribed from Shop/.test(toast2) && /Block too/.test(toast2) : /Not signed in|unsubscribe/i.test(toast2));
await page.evaluate(() => window.__mu.openContextSettingsDialog("mail-ai"));
await page.waitForTimeout(800);
const head = await page.evaluate(() => [...document.querySelectorAll("#contextSettingsDialog h3")].some((h) => h.textContent.trim() === "Blocked senders"));
check("Automation shows a Blocked senders heading", head);
const listText = await page.evaluate(() => document.getElementById("mailBlockedList")?.textContent.trim() || "");
check("Blocked senders list loads (or says why not)", hasSession ? /notifications@github\.com/.test(listText) : listText.length > 0 && !/Loading/.test(listText));
if (hasSession) {
  await page.evaluate(() => document.querySelector("[data-unblock-filter]").click());
  await page.waitForTimeout(600);
  check("Unblock sends the filter id and empties the list", sent.some((b) => b.action === "unblockSender" && b.filterId === "f1") && /No blocked senders/.test(await page.evaluate(() => document.getElementById("mailBlockedList").textContent)));
}
check("no page errors", errors.length === 0);
console.log(results.join("\n"));
if (errors.length) console.log(errors);
await browser.close();
process.exit(results.some((r) => r.startsWith("FAIL")) ? 1 : 0);
