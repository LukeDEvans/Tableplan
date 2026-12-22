#!/usr/bin/env node
// Browser check for "every purchase listed, whatever the evidence"
// (FINANCE_EVIDENCE_DESIGN.md, the owner 2026-11-29), through the real Finance page:
//   - a receipt with no bank charge yet is a row ("waiting"), labeled like a
//     charge and counted in the month's Groceries
//   - a receipt that fits a bank charge is not a second row
//   - a scan whose read failed shows as "Receipt · needs a read", no amount
//   - a receipt the bank never matched in time ("no charge") counts nowhere and
//     offers Paid cash (→ a Cash transaction, counted again) / Not a purchase
//   - no page errors; no sideways scroll at 390 / 360 px, light and dark
// Usage: node scripts/qa-finance-evidence.mjs [url] [screenshotDir]   (needs `npm run dev:local`)
import { chromium } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

const URL = process.argv[2] || "http://localhost:4174/";
const OUT = process.argv[3] || "";
if (OUT && !existsSync(OUT)) mkdirSync(OUT, { recursive: true });
const LAUNCH = { headless: true, args: ["--no-proxy-server", "--proxy-bypass-list=*"] };
async function launch() {
  try { return await chromium.launch({ ...LAUNCH, channel: "chrome" }); } catch { /* none */ }
  try { return await chromium.launch(LAUNCH); } catch { /* none */ }
  const p = `${process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers"}/chromium`;
  return chromium.launch({ ...LAUNCH, executablePath: p });
}
let failures = 0;
const check = (ok, msg) => { console.log(`  ${ok ? "✓" : "✗"} ${msg}`); if (!ok) failures++; };
const shot = async (page, name, tag) => { if (OUT) await page.screenshot({ path: `${OUT}/${name}-${tag}.png` }); };
const pad = (n) => String(n).padStart(2, "0");
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function bankData() {
  const now = new Date();
  const day = (offset) => { const d = new Date(now); d.setDate(now.getDate() - Math.min(offset, now.getDate() - 1)); d.setHours(12, 0, 0, 0); return d.toISOString(); };
  const txns = [
    { id: "T1", posted: day(0), amount: -84.12, description: "TRADER JOE S #710 MPLS", pending: false },
    { id: "T2", posted: day(1), amount: -61.07, description: "TARGET T-2177 MPLS", pending: false },
    { id: "T3", posted: day(2), amount: 2450, description: "PAYROLL ACME CORP", pending: false },
  ];
  return [{ id: "B-JOINT", org: "SoFi", name: "Checking", balance: 4200, balanceDate: day(0), transactions: txns }];
}

async function run(browser, { width, height, dark }) {
  const tag = `${width}${dark ? "-dark" : ""}`;
  console.log(`▸ ${width}px${dark ? " (dark)" : ""}`);
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light", hasTouch: width < 700 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const accounts = bankData();
  await page.route("**/.netlify/functions/simplefin", async (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    const send = (data) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(data) });
    if (body.action === "status") return send({ connected: true, connectedAt: "2026-01-01T00:00:00Z" });
    if (body.action === "accounts") return send({ accounts, errors: [], cached: true, fetchedAt: new Date().toISOString() });
    if (body.action === "history") return send({ days: {} });
    if (body.action === "receipts") return send({ receipts: [] });
    return send({});
  });
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#lockDevSignInBtn:not([hidden])", { timeout: 25000 });
  await page.click("#lockDevSignInBtn");
  await page.waitForFunction(() => document.body.classList.contains("app-authed"), null, { timeout: 20000 });
  await page.waitForTimeout(600);

  const now = new Date();
  const ago = (n) => { const d = new Date(now); d.setDate(now.getDate() - n); return keyOf(d); };
  const today = keyOf(now);
  const inMonth = (n) => (now.getDate() > n ? ago(n) : today);
  // Household receipts become rows only in Household's books (finance-labeled.js
  // ownBooks, 2026-12-03); local dev opens in Personal for the admin.
  await page.evaluate(() => window.__liveQA.setViewForQa("household"));
  await page.evaluate(({ today, yday, old, oldOnline, inMonth0 }) => {
    const groups = [
      { id: "g-needs", label: "Needs", idealPct: 50, categories: [{ id: "groc", name: "Groceries", mode: "sum", activeItemId: "", items: [{ id: "i1", name: "", amount: 800, note: "" }] }] },
      { id: "g-wants", label: "Wants", idealPct: 30, categories: [{ id: "booze", name: "Booze", mode: "sum", activeItemId: "", items: [{ id: "i2", name: "", amount: 100, note: "" }] }] },
    ];
    window.__liveQA.financeStateSeedForQa({
      financeAccounts: [{ id: "a1", owner: "Joint", name: "SoFi — Checking", kind: "cash", linkedId: "B-JOINT" }],
      financeBudgetGroups: groups,
      financeTxnLabels: { T1: "cat:g-needs:groc", "rcpt:r-tj2": "cat:g-wants:booze" },
      receipts: [
        // Matches T1 (same store, amount, day): no second row.
        { id: "r-tj1", storeName: "Trader Joe's", purchaseDate: inMonth0, total: 84.12, source: "scan", lineItems: [{ id: "l1", rawText: "Bananas", normalizedName: "Bananas", totalPrice: 84.12 }] },
        // No charge yet, labeled Booze on its own row: counted.
        { id: "r-tj2", storeName: "Trader Joe's", purchaseDate: yday, total: 23.47, source: "scan", lineItems: [{ id: "l2", rawText: "Wine", normalizedName: "Wine", totalPrice: 23.47 }] },
        // The read failed.
        { id: "r-unread", storeName: "", purchaseDate: today, total: 0, source: "scan", extraction: { engine: "claude-vision", status: "unread", rawOutput: "Could not process image" } },
        // Never matched: one paid in cash, one not a purchase.
        { id: "r-old", storeName: "Farmers Market", purchaseDate: old, total: 18, source: "scan", lineItems: [] },
        { id: "r-old2", storeName: "Hardware Hank", purchaseDate: oldOnline, total: 12.5, source: "scan", lineItems: [] },
      ],
    });
  }, { today, yday: inMonth(1), old: ago(14), oldOnline: ago(13), inMonth0: inMonth(0) });
  await page.evaluate(() => window.__liveQA.openPageForQa("finance"));
  await page.waitForSelector(".fin-txn-row", { timeout: 10000 }).catch(() => null);
  await page.waitForTimeout(500);

  const rows = async () => page.$$eval(".fin-txn-list .fin-txn-row", (els) => els.map((e) => ({
    id: e.dataset.id, name: e.querySelector(".fin-txn-name")?.textContent.trim() || "",
    flag: e.querySelector(".fin-txn-flag")?.textContent.trim() || "", amt: e.querySelector(".fin-txn-amt")?.textContent.trim() || "",
    receipt: e.classList.contains("is-receipt-only"),
  })));
  let list = await rows();
  const byId = (id) => list.find((r) => r.id === id);
  check(!byId("rcpt:r-tj1") && Boolean(byId("T1")), "a receipt that fits its bank charge is not a second row");
  // No "waiting" bubble on list rows since 2026-12-01 (owner): the row is the receipt's own.
  check(byId("rcpt:r-tj2")?.receipt === true && byId("rcpt:r-tj2")?.amt === "−$23.47" && !byId("rcpt:r-tj2")?.flag, `a receipt with no charge yet is listed as its own row (${JSON.stringify(byId("rcpt:r-tj2"))})`);
  check(byId("rcpt:r-unread")?.name === "Receipt · needs a read" && byId("rcpt:r-unread")?.flag === "needs a read", `a failed read is listed as needing a read (${JSON.stringify(byId("rcpt:r-unread"))})`);
  // The month's totals count the waiting receipt (Booze 23.47), not the stale ones.
  const spentBefore = await page.evaluate(() => window.__liveQA.financeStateForQa("financeMonthActuals"));
  const month = keyOf(now).slice(0, 7);
  await page.click(".fin-tabbar .fin-tab:nth-child(2)").catch(() => null);
  await page.waitForTimeout(300);
  const budgetText = await page.evaluate(() => document.getElementById("financePlannerGrid")?.innerText || "");
  check(/Booze[\s\S]{0,80}\$23\.47/.test(budgetText), "Budget counts the receipt-only purchase in its category (Booze $23.47)");
  await shot(page, "finance-evidence-budget", tag);
  await page.click(".fin-tabbar .fin-tab:nth-child(1)").catch(() => null);
  await page.waitForTimeout(300);

  // Stale receipts: shown only in their month; switch to it if needed.
  const oldMonth = ago(14).slice(0, 7);
  if (oldMonth !== month) {
    await page.evaluate((m) => window.__liveQA.financeJumpMonthForQa?.(m), oldMonth);
  }
  list = await rows();
  const stale = byId("rcpt:r-old");
  if (oldMonth !== month && !stale) {
    console.log("  · (the stale receipts fall in last month; checking via search instead)");
    if (!(await page.$(".fin-txn-tools .fin-txn-search"))) await page.click('.fin-txn-tools [data-fin-action="txn-search-toggle"]');
    await page.fill(".fin-txn-tools .fin-txn-search", "Farmers");
    await page.waitForTimeout(400);
    list = await rows();
  }
  check(byId("rcpt:r-old")?.flag === "no charge", `a receipt the bank never matched says "no charge" (${JSON.stringify(byId("rcpt:r-old"))})`);
  await page.click('.fin-txn-row[data-id="rcpt:r-old"]');
  await page.waitForTimeout(300);
  check(Boolean(await page.$('.fin-txn-card [data-fin-action="receipt-paid-cash"]')) && Boolean(await page.$('.fin-txn-card [data-fin-action="receipt-not-purchase"]')), "its card offers Paid cash and Not a purchase");
  await shot(page, "finance-evidence-stale", tag);
  await page.click('.fin-txn-card [data-fin-action="receipt-paid-cash"]');
  await page.waitForTimeout(400);
  const manual = await page.evaluate(() => window.__liveQA.financeStateForQa("financeManualTxns"));
  const receipts = await page.evaluate(() => window.__liveQA.financeStateForQa("receipts"));
  const cash = (manual || []).find((m) => m.account === "Cash" && Math.abs(m.amount + 18) < 0.01);
  check(Boolean(cash), "Paid cash makes a Cash transaction for the receipt's total");
  check(cash && (receipts || []).find((r) => r.id === "r-old")?.financeTxnId === cash.id, "…and links the receipt to it");
  list = await rows();
  check(!byId("rcpt:r-old"), "the receipt's row is gone (the cash transaction carries it)");

  // Width and errors
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(wide <= 0, `no sideways scroll (${wide}px)`);
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
  await ctx.close();
}

const browser = await launch();
try {
  for (const v of [{ width: 390, height: 844 }, { width: 360, height: 760, dark: true }, { width: 1280, height: 860 }]) await run(browser, v);
} finally { await browser.close(); }
console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✔ all checks passed");
process.exit(failures ? 1 : 0);
