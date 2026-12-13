#!/usr/bin/env node
// Browser check for the Taxes screen (TAX_DESIGN.md step 5):
//   - Transactions: a Taxes button where the search box was; search is a square
//     magnifier button that opens the box and closes it again
//   - the Taxes window: filing choices, an estimate once W-2s are in, joint vs
//     separate side by side, "Liv still needs", the IP PIN tip
//   - the worked example (two W-2s, one child in daycare, mortgage, property tax)
//     gives the tested numbers; the Finance button shows the estimate after closing
//   - a past return (a PDF) is read on the device, its SSNs masked before sending,
//     and the reading shows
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


// A one-page text PDF, written by hand (no PDF library in the repo).
function textPdf(lines) {
  const esc = (t) => t.replace(/[\\()]/g, (c) => `\\${c}`);
  const stream = `BT /F1 11 Tf 50 750 Td 14 TL ${lines.map((l) => `(${esc(l)}) '`).join(" ")} ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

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
  // December: with nothing in the 529 yet, the year-end tip shows; it goes once the 529 is full.
  const tipBefore = await page.textContent(".tax-tips").catch(() => "");
  check(/into a 529 by December 31/.test(tipBefore || "") === (new Date().getMonth() === 11), `December 529 tip ${new Date().getMonth() === 11 ? "shown" : "not shown outside December"}`);
  // "This year" hides sections nothing applies to; checking an event shows them.
  check(!(await page.$('[data-tax-add="retirement"]')) && !(await page.$('[data-tax-add="studentLoans"]')), "unchecked events hide their sections");
  const ev = async (k) => { await page.check(`[data-tax-event="${k}"]`); await page.waitForTimeout(80); };
  await ev("investments"); await ev("retirement"); await ev("benefits"); await ev("loans");
  await add("interest"); await type("interest.0.payer", "SoFi"); await type("interest.0.amount", 0);
  await type("mn.contributions529", 3000);
  // Interest isn't on the screen yet, so this household is the tested one less $500 of interest.
  // Home: renting shows the CRP fields; owning shows the property tax fields and the
  // Homestead Credit Refund line under the estimate.
  await page.click('[data-tax-home="rent"]'); await page.waitForTimeout(80);
  check(Boolean(await page.$('[data-tax-path="housing.rentPaid"]')), "Rent shows the CRP rent field");
  await page.click('[data-tax-home="own"]'); await page.waitForTimeout(80);
  await type("housing.propertyTax", 4000);
  check(/Homestead Credit Refund ≈ \$[\d,]+, filed apart by August 16/.test(await page.textContent(".tax-estimate")), "Own shows the Homestead Credit Refund estimate");
  await page.click('[data-tax-home="none"]'); await page.waitForTimeout(80);
  // Investments: a 1099-R card and a loss carryover show on the screen.
  await add("retirement"); await type("retirement.0.payer", "Vanguard"); await type("retirement.0.gross", 0);
  check(Boolean(await page.$('[data-tax-path="retirement.0.code"]')), "retirement fields on the screen");
  // Carried between years: hidden until checked; then the carry-ins and what carries out.
  check(!(await page.$('[data-tax-path="capitalLossCarryover.shortTerm"]')), "carryovers hidden until they apply");
  await ev("carried");
  await type("capitalLossCarryover.shortTerm", 9000);
  check(/Carries to \d{4}/.test(await page.textContent("body")) && /Capital losses: \$6,000 short-term/.test(await page.textContent("body")), "a $9,000 loss carried in: $3,000 used, $6,000 carries on");
  await type("capitalLossCarryover.shortTerm", 0);
  await type("mn.contributions529", 3000);
  const big = (await page.textContent(".tax-big")).trim();
  check(/back$/.test(big), `estimate shows a refund (${big})`);
  const cells = await page.$$eval(".tax-compare-cell", (els) => els.map((e) => e.textContent.replace(/\s+/g, " ").trim()));
  check(cells.length === 2 && /Jointly/.test(cells[0]) && /Separately/.test(cells[1]), `joint and separate side by side (${cells.join(" | ")})`);
  check(/jointly is \$[\d,]+ better/.test(await page.textContent(".tax-estimate")), "says which is better");
  const focusKept = await page.evaluate(() => document.activeElement?.dataset?.taxPath);
  check(!(await page.$(".tax-tips")) || !/into a 529/.test(await page.textContent(".tax-tips")), "the 529 tip goes once it's full");
  check(focusKept === "mn.contributions529", `typing keeps focus in the box (${focusKept})`);
  const noSide = await page.evaluate(() => { const d = document.querySelector(".taxes-dialog"); return d.scrollWidth <= d.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1; });
  check(noSide, "no sideways scroll");
  await shot(page, "taxes-window", tag);

  // Life ahead (PRs #399–#405): paid leave, student loans, a business, planning, line by line, filing.
  await add("paidLeave"); await type("paidLeave.0.amount", 9000); await type("paidLeave.0.withheld", 900);
  await add("studentLoans"); await page.selectOption('[data-tax-path="studentLoans.0.owner"]', "spouse"); await page.waitForTimeout(80);
  await type("studentLoans.0.balance", 200000); await type("studentLoans.0.payments", 3000); await type("studentLoans.0.interest", 2000);
  await page.click('[data-tax-status="mfs"]'); await page.waitForTimeout(150); await page.click('[data-tax-status="mfj"]'); await page.waitForTimeout(150);
  const est2 = await page.textContent(".tax-estimate");
  check(/loan payment \(RAP\): \$[\d,]+\/mo jointly, \$[\d,]+\/mo separately/.test(est2), "loan payment jointly vs separately shown");
  check(Boolean(await page.$(".tax-plan")) && /Another child would change/.test(await page.textContent(".tax-plan")), "Planning ahead shows another child");
  await page.click(".tax-lines summary"); await page.waitForTimeout(60);
  check(/Form 1040/.test(await page.textContent(".tax-lines")) && /Paid family leave|paid family leave/.test(await page.textContent(".tax-lines")), "line by line lists Form 1040 with paid leave");
  await type("w2s.0.wages", 90001); await page.waitForTimeout(80);
  check(await page.evaluate(() => document.querySelector(".tax-lines")?.open === true), "line by line stays open while typing");
  check(Boolean(await page.$("[data-tax-filed]")), "Mark as filed offered");
  check(/Have ready when you file/.test(await page.textContent("body")) && /(Nothing stops you from filing|Not ready to file yet)/.test(await page.textContent("body")), "the error check shows in Filing");
  // Mark as filed, then change a number: the amended returns appear; undo after.
  await page.click("[data-tax-filed]"); await page.waitForTimeout(150);
  await ev("investments");
  const intN = (await page.$$('[data-tax-path$=".payer"][data-tax-path^="interest."]')).length;
  await add("interest"); await type(`interest.${intN}.amount`, 2000); await page.waitForTimeout(150);
  // The Filing section follows the typing (no redraw needed).
  const hasAmend = await page.$("[data-tax-amend]");
  check(Boolean(hasAmend), "after filing, a change shows the amended returns (1040-X)");
  if (hasAmend) { await page.click("[data-tax-amend] summary"); await page.waitForTimeout(80); check(/Form 1040-X/.test(await page.textContent("[data-tax-amend]")), "the 1040-X columns are listed"); }
  await page.click(`[data-tax-remove="interest.${intN}"]`); await page.waitForTimeout(80);
  await page.click("[data-tax-unfile]"); await page.waitForTimeout(80);
  // A business with a computer: depreciation shows and lowers the estimate.
  await ev("business");
  await add("businesses"); await type("businesses.0.name", "Prairie Acres"); await type("businesses.0.income", 20000);
  await add("assets"); await type("assets.0.name", "Laptop"); await type("assets.0.cost", 3000); await type("assets.0.placed", "2026-03-02");
  check(/Depreciation for 2026: \$3,000/.test(await page.textContent(".tax-dep")), "a $3,000 laptop is written off this year (bonus)");
  await page.selectOption('[data-tax-path="assets.0.method"]', "macrs"); await page.waitForTimeout(120);
  check(/Depreciation for 2026: \$429/.test(await page.textContent(".tax-dep")), "over its life: 14.29% the first year (7-year equipment)");
  // A farm with a hired worker (Form 943), and a nanny (Schedule H).
  await ev("farm");
  await add("farms"); await type("farms.0.name", "Home place"); await type("farms.0.raised", 50000);
  await add("farms.0.workers"); await type("farms.0.workers.0.name", "Sam"); await type("farms.0.workers.0.wages", 3000);
  check(/Form 943 for Home place: wages \$3,000; Social Security and Medicare \$230/.test(await page.textContent(".tax-farm-sum")), "farm worker's payroll taxes shown");
  check(Boolean(await page.$('[data-tax-path="assets.0.activity"] option[value="farm:0"]')), "the farm can own equipment");
  await type("farmAveraging.y2023", 20000); await type("farmAveraging.y2024", 20000); await type("farmAveraging.y2025", 20000);
  check(/Farm income averaging/.test(await page.textContent(".tax-farm-sum")), "farm income averaging is worked out once the base years are in");
  await ev("household");
  await add("householdEmployees"); await type("householdEmployees.0.name", "Nanny"); await type("householdEmployees.0.wages", 20000);
  check(/Schedule H: Social Security and Medicare \$3,060/.test(await page.textContent(".tax-hh-sum")), "nanny taxes on Schedule H shown");
  // A bank account abroad over $10,000: the FBAR, filed apart with FinCEN.
  await ev("foreign");
  await add("foreignAccounts"); await type("foreignAccounts.0.institution", "Rabobank"); await type("foreignAccounts.0.maxValue", 12000);
  check(/FBAR \(FinCEN Form 114\)/.test(await page.textContent(".tax-foreign-sum")) && /Schedule B part III/.test(await page.textContent(".tax-foreign-sum")), "a $12,000 foreign account needs an FBAR");
  await page.click('[data-tax-remove="foreignAccounts.0"]'); await page.waitForTimeout(60);
  await page.click('[data-tax-remove="householdEmployees.0"]'); await page.waitForTimeout(60);
  await page.click('[data-tax-remove="farms.0"]'); await page.waitForTimeout(60);
  await page.click('[data-tax-remove="assets.0"]'); await page.waitForTimeout(60);
  await page.click('[data-tax-remove="businesses.0"]'); await page.waitForTimeout(60);
  // Liv beside FreeTaxUSA: type a different AGI, the line is marked and the error check says so.
  check(Boolean(await page.$(".tax-ftu-sum")), "the FreeTaxUSA check is shown");
  await page.evaluate(() => { const d = [...document.querySelectorAll(".tax-ftu-form")].find((x) => /Form 1040/.test(x.querySelector("summary")?.textContent || "")); if (d) d.open = true; });
  const agiIn = await page.$('[data-tax-path="freeTaxUsa.k1040_11"]');
  check(Boolean(agiIn), "Form 1040 line 11 can be typed in");
  if (agiIn) {
    await agiIn.fill("1"); await page.waitForTimeout(400);
    check(/differ from FreeTaxUSA/.test(await page.textContent(".tax-ftu-sum")), "a different AGI is counted as a difference");
    check(/Liv \+/.test(await page.textContent('[data-ftu-st="k1040_11"]')), "the line shows how far apart they are");
    check(/Liv and FreeTaxUSA differ/.test(await page.textContent(".tax-diag")), "the error check says to find out why");
    const liv = (await page.textContent('[data-ftu-liv="k1040_11"]')).replace(/[^0-9]/g, "");
    await agiIn.fill(liv); await page.waitForTimeout(400);
    check(/match/.test(await page.textContent(".tax-ftu-sum")), "typing Liv's own amount matches");
    await agiIn.fill("1"); await page.waitForTimeout(300);
    await (await page.$(".tax-ftu-sum")).scrollIntoViewIfNeeded(); await shot(page, "freetaxusa", tag);
    await agiIn.fill(""); await page.waitForTimeout(200);
  }
  const noSide2 = await page.evaluate(() => { const d = document.querySelector(".taxes-dialog"); return d.scrollWidth <= d.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1; });
  check(noSide2, "no sideways scroll with the new sections");

  // Past-return import: the PDF's text is read on the device, the SSN is masked
  // before the request, and the reading comes back into the screen.
  let sent = "";
  await page.route("**/functions/v1/tax-read", async (route) => {
    sent = route.request().postData() || "";
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ confidence: "high", notes: "", reading: { taxYear: 2025, filingStatus: "mfj", taxpayerFirstName: "Luke", spouseFirstName: "Marijane", dependents: [], employers: ["Acme Corp", "Hennepin Healthcare"], payers: [{ form: "1099-INT", name: "SoFi" }], lines: { wages: 147000, taxableInterest: 480, ordinaryDividends: 0, qualifiedDividends: 0, capitalGain: 0, agi: 147480, deduction: 31500, taxableIncome: 115980, totalTax: 12100, withholding: 14000, refund: 1900, owed: 0 }, itemized: false, itemizedDetail: null, minnesota: { taxableIncome: 110000, tax: 6700, subtraction529: 3000, refund: 600, owed: 0 }, estimatedPayments: 0, appliedToNextYear: 0 } }) });
  });
  await page.setInputFiles("[data-tax-import]", { name: "2025 return.pdf", mimeType: "application/pdf", buffer: textPdf(["Form 1040 U.S. Individual Income Tax Return 2025", "Your social security number 123-45-6789", "Spouse 987-65-4321", "1a Wages 147,000", "11 Adjusted gross income 147,480", "34 Refund 1,900"]) });
  await page.waitForSelector(".tax-section .tax-card .tax-note b", { timeout: 15000 }).catch(() => null);
  const body = JSON.parse(sent || "{}");
  check(body.kind === "return" && /Adjusted gross income 147,480/.test(body.text || ""), "the return's text was read on the device and sent");
  check(!/123-45-6789|987-65-4321/.test(sent) && /SSN-1/.test(sent) && /SSN-2/.test(sent), "SSNs masked before sending");
  const card = await page.textContent(".tax-section .tax-card:has(b)").catch(() => "");
  check(/2025 return read/.test(card) && /\$147,480/.test(card) && /3 payers/.test(card), `the reading shows (${(card || "").replace(/\s+/g, " ").trim().slice(0, 90)})`);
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
