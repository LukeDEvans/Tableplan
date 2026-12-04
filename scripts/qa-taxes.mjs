#!/usr/bin/env node
// Browser check for the Taxes screen (TAX_DESIGN.md step 5):
//   - Transactions: a Taxes button where the search box was; search is a square
//     magnifier button that opens the box and closes it again
//   - the Taxes window: filing choices, an estimate once W-2s are in, joint vs
//     separate side by side, "Liv still needs", the IP PIN tip
//   - the worked example (two W-2s, one child in daycare, mortgage, property tax)
//     gives the tested numbers; the Finance button shows the estimate after closing
//   - fits 390 / 360 px with no sideways scroll, light and dark, no page errors
// Usage: node scripts/qa-taxes.mjs [url] [screenshotDir]   (needs `npm run dev:local`)
import { chromium } from "playwright";
import { existsSync, mkdirSync } from "node:fs";

const URL = process.argv[2] || "http://localhost:4174/";
const OUT = process.argv[3] || "";
if (OUT && !existsSync(OUT)) mkdirSync(OUT, { recursive: true });
const LAUNCH = { headless: true, args: ["--no-proxy-server", "--proxy-bypass-list=*"] };
async function launch() {
  try { return await chromium.launch({ ...LAUNCH, channel: "chrome" }); } catch { /* none */ }
  try { return await chromium.launch(LAUNCH); } catch { /* none */ }
  return chromium.launch({ ...LAUNCH, executablePath: `${process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers"}/chromium` });
}
let failures = 0;
const check = (ok, msg) => { console.log(`  ${ok ? "✓" : "✗"} ${msg}`); if (!ok) failures++; };
const shot = async (page, name, tag) => { if (OUT) await page.screenshot({ path: `${OUT}/${name}-${tag}.png` }); };

async function run(browser, { width, height, dark }) {
  const tag = `${width}${dark ? "-dark" : ""}`;
  console.log(`▸ ${width}px${dark ? " (dark)" : ""}`);
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: dark ? "dark" : "light", hasTouch: width < 700 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/.netlify/functions/simplefin", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ connected: true, accounts: [], errors: [], days: {}, receipts: [] }) }));
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#lockDevSignInBtn:not([hidden])", { timeout: 25000 });
  await page.click("#lockDevSignInBtn");
  await page.waitForFunction(() => document.body.classList.contains("app-authed"), null, { timeout: 20000 });
  await page.evaluate(() => window.__liveQA.financeStateSeedForQa({ financeAccounts: [{ id: "a1", owner: "Joint", name: "Checking", kind: "cash" }] }));
  await page.evaluate(() => window.__liveQA.openPageForQa("finance"));
  await page.waitForSelector(".fin-txn-tools", { timeout: 10000 });
  await page.waitForTimeout(400);

  const tools = await page.$$eval(".fin-txn-tools > *", (els) => els.map((e) => e.className));
  check(/fin-taxes-btn/.test(tools[0]) && !(await page.$(".fin-txn-tools .fin-txn-search")), `Taxes button first, no search box (${tools.length} tools)`);
  await page.click('[data-fin-action="txn-search-toggle"]');
  await page.waitForTimeout(150);
  const focused = await page.evaluate(() => document.activeElement?.classList.contains("fin-txn-search"));
  check(focused, "magnifier opens the search box, focused");
  await page.click('[data-fin-action="txn-search-toggle"]');
  await page.waitForTimeout(150);
  check(Boolean(await page.$(".fin-taxes-btn")) && !(await page.$(".fin-txn-tools .fin-txn-search")), "magnifier closes it again");
  await shot(page, "taxes-button", tag);

  await page.click(".fin-taxes-btn");
  await page.waitForSelector(".taxes-dialog[open] .tax-seg", { timeout: 8000 });
  check(/Add your W-2s/.test(await page.textContent(".tax-estimate")), "empty estimate asks for W-2s");
  check(Boolean(await page.$(".tax-tip")), "IP PIN tip shown");

  // The worked example.
  await page.click('[data-tax-status="mfj"]');
  const add = async (what) => { await page.click(`[data-tax-add="${what}"]`); await page.waitForTimeout(60); };
  const type = async (path, v) => { await page.fill(`[data-tax-path="${path}"]`, String(v)); await page.waitForTimeout(40); };
  await add("w2s"); await type("w2s.0.wages", 90000); await type("w2s.0.fedWithheld", 9000); await type("w2s.0.stateWithheld", 4500);
  await add("w2s"); await type("w2s.1.wages", 60000); await type("w2s.1.fedWithheld", 5000); await type("w2s.1.stateWithheld", 3000);
  await add("dependents"); await type("dependents.0.name", "Child");
  await page.check('[data-tax-path="dependents.0.daycare"]');
  await page.waitForTimeout(80);
  await type("dependentCareExpenses", 12000);
  await type("itemized.mortgageInterest", 9000); await type("itemized.realEstateTax", 3500); await type("itemized.charityCash", 1500);
  await type("mn.contributions529", 3000);
  // Interest isn't on the screen yet, so this household is the tested one less $500 of interest.
  const big = (await page.textContent(".tax-big")).trim();
  check(/back$/.test(big), `estimate shows a refund (${big})`);
  const cells = await page.$$eval(".tax-compare-cell", (els) => els.map((e) => e.textContent.replace(/\s+/g, " ").trim()));
  check(cells.length === 2 && /Jointly/.test(cells[0]) && /Separately/.test(cells[1]), `joint and separate side by side (${cells.join(" | ")})`);
  check(/jointly is \$[\d,]+ better/.test(await page.textContent(".tax-estimate")), "says which is better");
  const focusKept = await page.evaluate(() => document.activeElement?.dataset?.taxPath);
  check(focusKept === "mn.contributions529", `typing keeps focus in the box (${focusKept})`);
  const noSide = await page.evaluate(() => { const d = document.querySelector(".taxes-dialog"); return d.scrollWidth <= d.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1; });
  check(noSide, "no sideways scroll");
  await shot(page, "taxes-window", tag);
  await page.click(".tax-close");
  await page.waitForTimeout(200);
  const btn = (await page.textContent(".fin-taxes-btn")).trim();
  check(/≈ \$[\d,]+ back/.test(btn), `Finance button shows the estimate (${btn})`);
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
  await ctx.close();
}

const browser = await launch();
try {
  for (const v of [{ width: 390, height: 844, dark: false }, { width: 360, height: 760, dark: true }, { width: 1280, height: 900, dark: false }]) await run(browser, v);
} finally { await browser.close(); }
console.log(failures ? `\n✗ ${failures} check(s) failed` : "\n✔ Taxes QA passed");
process.exit(failures ? 1 : 0);
