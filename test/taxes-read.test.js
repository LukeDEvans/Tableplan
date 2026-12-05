import { describe, it, expect, vi, afterEach } from "vitest";
import { readPrompt, parseReading, readingToFacts, ownerFor, pastReturnToFacts, pastReturnSummary, expectedFromReturn } from "../taxes/read.js";
import { capitalGainsFrom } from "../taxes/facts.js";
import { linesFromItems } from "../taxes/pdf-text.js";
import { bundleTaxRead } from "../scripts/build-tax-read.mjs";
import { readFileSync } from "node:fs";

const w2Reply = JSON.stringify({ reading: { employer: "Acme Corp", employeeName: "Marijane Evans", wages: "84,000.00", fedWithheld: 9100, ssWages: 84000, medicareWages: 84000, medicareWithheld: 1218, dependentCareBenefits: 0, state: "mn", stateWages: 84000, stateWithheld: 4400, box12: [{ code: "dd", amount: 9000 }, { code: "??", amount: 1 }] }, confidence: "high", notes: "" });

describe("reading a form", () => {
  it("prompts never ask for ID numbers", () => {
    expect(readPrompt("W-2")).toMatch(/placeholders/);
    expect(() => readPrompt("1040-X")).toThrow();
  });
  it("checks every value", () => {
    const out = parseReading("W-2", `Here you go: ${w2Reply}`);
    expect(out.reading.wages).toBe(84000);
    expect(out.reading.state).toBe("MN");
    expect(out.reading.box12).toEqual([{ code: "DD", amount: 9000 }]);
    expect(parseReading("W-2", "no json")).toBeNull();
    expect(parseReading("W-2", JSON.stringify({ reading: { wages: "9e99", employer: "SSN-1 Acme" }, confidence: "sure" }))).toMatchObject({ reading: { wages: 0, employer: "Acme" }, confidence: "low" });
  });
  it("merges into the year's facts, once per document, owner by name", () => {
    const facts = { taxpayer: { name: "Luke" }, spouse: { name: "Marijane" } };
    expect(ownerFor("MARIJANE EVANS", facts)).toBe("spouse");
    expect(ownerFor("Luke Evans", facts)).toBe("taxpayer");
    const out = parseReading("W-2", w2Reply);
    let f = readingToFacts(facts, "W-2", out, { docId: "d1" });
    f = readingToFacts(f, "W-2", out, { docId: "d1" });
    expect(f.w2s).toHaveLength(1);
    expect(f.w2s[0]).toMatchObject({ owner: "spouse", employer: "Acme Corp", wages: 84000, stateWithheld: 4400, liv: true, doc: "d1", confidence: "high" });
    const g = readingToFacts(f, "1098", { reading: { lender: "U.S. Bank", mortgageInterest: 9123, balance: 300000, realEstateTax: 3500 }, confidence: "high" }, { docId: "d2" });
    expect(g.itemized).toMatchObject({ mortgageInterest: 9123, realEstateTax: 3500 });
    const i = readingToFacts(g, "1099-INT", { reading: { payer: "SoFi", recipientName: "Luke", amount: 412, usBondInterest: 50, withheld: 0, taxExempt: 0 }, confidence: "medium" }, { docId: "d3" });
    expect(i.interest[0]).toMatchObject({ payer: "SoFi", amount: 412, owner: "taxpayer" });
    expect(i.interest[0].usBondInterest).toBe(50);
  });
  it("a past return teaches next year", () => {
    const out = parseReading("return", JSON.stringify({ reading: { taxYear: 2025, filingStatus: "mfj", taxpayerFirstName: "Luke", spouseFirstName: "Marijane", dependents: [{ firstName: "Sophia", relationship: "daughter", childTaxCredit: true }], employers: ["Acme Corp", "Hennepin Healthcare"], payers: [{ form: "1099-INT", name: "SoFi" }, { form: "W-9", name: "x" }], lines: { agi: 148000, refund: 1900, itemized: false } }, confidence: "high" }));
    expect(out.reading.payers).toHaveLength(1);
    const next = pastReturnToFacts({}, out);
    expect(next.dependents).toEqual([{ name: "Sophia", under17: true, fromReturn: true }]);
    expect(next.spouse.name).toBe("Marijane");
    expect(pastReturnSummary(out, { docId: "" }).filedReturn.lines.agi).toBe(148000);
    expect(expectedFromReturn(out.reading).map((e) => e.form)).toEqual(["W-2", "W-2", "1099-INT"]);
  });
});

describe("pdf text lines", () => {
  it("joins items on a line left to right, lines top to bottom", () => {
    const it = (s, x, y) => ({ str: s, transform: [1, 0, 0, 1, x, y] });
    expect(linesFromItems([it("9,100.00", 300, 700), it("1 Wages", 50, 720), it("84,000.00", 300, 721), it("2 Federal", 50, 700)])).toBe("1 Wages 84,000.00\n2 Federal 9,100.00");
  });
});

describe("tax-read function", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("bundle is current", async () => {
    expect(readFileSync(new URL("../supabase/functions/tax-read/lib.bundle.js", import.meta.url), "utf8")).toBe(await bundleTaxRead());
  });
  it("refuses unmasked text and reads masked text", async () => {
    const env = { ANTHROPIC_API_KEY: "k", SUPABASE_URL: "https://s", SUPABASE_ANON_KEY: "a", SUPABASE_SERVICE_ROLE_KEY: "svc" };
    vi.stubGlobal("Deno", { env: { get: (k) => env[k] } });
    const calls = [];
    vi.stubGlobal("fetch", async (url, init = {}) => {
      calls.push(String(url));
      if (String(url).endsWith("/auth/v1/user")) return new Response(JSON.stringify({ id: "u1" }));
      if (String(url).includes("assistant_month_spend")) return new Response("1.5");
      if (String(url).includes("assistant_usage")) return new Response("", { status: 201 });
      if (String(url).includes("anthropic")) return new Response(JSON.stringify({ content: [{ text: w2Reply }], usage: { input_tokens: 900, output_tokens: 200 } }));
      return new Response("{}", { status: 404 });
    });
    const { handle } = await import("../supabase/functions/tax-read/index.ts");
    const post = (body) => handle(new Request("https://fn/tax-read", { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify(body) }));
    const bad = await post({ kind: "W-2", text: "Employee SSN 123-45-6789 wages 84,000.00 federal withheld 9,100" });
    expect(bad.status).toBe(400);
    expect(calls.some((u) => u.includes("anthropic"))).toBe(false);
    const ok = await post({ kind: "W-2", text: "Employee SSN-1 Form W-2 wages 84,000.00 federal withheld 9,100" });
    expect(ok.status).toBe(200);
    expect((await ok.json()).reading.wages).toBe(84000);
    expect(calls.some((u) => u.includes("assistant_usage"))).toBe(true);
  });
});

import { recognizeTaxForm } from "../taxes/tax-forms.js";
describe("Minnesota rent and property tax papers", () => {
  it("a 2027 property tax statement files with the 2026 return", () => {
    const f = recognizeTaxForm({ text: "Hennepin County Statement of Property Taxes Payable in 2027. Taxes payable 2026: 3,812.00 Taxes payable 2027: 4,105.00" }, { now: new Date("2027-03-20") });
    expect(f).toMatchObject({ form: "MN-PTR", year: 2026 });
  });
  it("reads a CRP and a statement into the home facts", () => {
    const crp = parseReading("MN-CRP", JSON.stringify({ reading: { landlord: "Uptown Lofts", renterName: "Luke", rentYear: 2026, rentPaid: "18,000", lineA: 0 }, confidence: "high" }));
    let f = readingToFacts({}, "MN-CRP", crp, { docId: "c1" });
    f = readingToFacts(f, "MN-CRP", { ...crp, reading: { ...crp.reading, rentPaid: 2000 } }, { docId: "c2" });
    expect(f.housing).toMatchObject({ type: "rent", rentPaid: 20000 });
    const ptr = parseReading("MN-PTR", JSON.stringify({ reading: { payableYear: 2027, propertyTax: 4105, priorYearTax: 3812 }, confidence: "high" }));
    const g = readingToFacts({ housing: { type: "own" } }, "MN-PTR", ptr, { docId: "p1" });
    expect(g.housing).toMatchObject({ type: "own", propertyTax: 4105, priorPropertyTax: 3812 });
  });
});

import { capitalGainsFrom, householdInputs as hi } from "../taxes/facts.js";
import { computeOne as one } from "../taxes/return.js";
describe("investments", () => {
  const compositeReply = JSON.stringify({ confidence: "high", reading: {
    payer: "Fidelity", recipientName: "Luke Evans",
    interest: { amount: 120, usBondInterest: 80, withheld: 0, taxExempt: 0, foreignTax: 0 },
    dividends: { ordinary: 2400, qualified: 2000, capGainDist: 300, section199A: 0, withheld: 0, foreignTax: 45, foreignCountry: "Various" },
    sales: [{ category: "a", proceeds: "5,000", basis: 6000, washSale: 200, marketDiscount: 0 }, { category: "D", proceeds: 12000, basis: 7000, washSale: 0 }, { category: "Z", proceeds: 1, basis: 1 }],
    withheld: 0 } });
  it("reads a consolidated 1099 into interest, dividends and sales", () => {
    const out = parseReading("1099-composite", compositeReply);
    expect(out.reading.sales.map((x) => x.category)).toEqual(["A", "D"]);
    const f = readingToFacts({ taxpayer: { name: "Luke" } }, "1099-composite", out, { docId: "f1" });
    expect(f.interest[0]).toMatchObject({ payer: "Fidelity", amount: 120, usBondInterest: 80 });
    expect(f.dividends[0]).toMatchObject({ ordinary: 2400, qualified: 2000, capGainDist: 300, foreignTax: 45 });
    // A: 5,000 − 6,000 + 200 wash sale = −800; D: 12,000 − 7,000 = 5,000
    expect(capitalGainsFrom(f)).toMatchObject({ shortTerm: -800, longTerm: 5000 });
  });
  it("capital gains, the foreign tax credit and Minnesota's bond subtraction flow through", () => {
    const f = readingToFacts({}, "1099-composite", parseReading("1099-composite", compositeReply), { docId: "f1" });
    const { inputs } = hi({ ...f, w2s: [{ owner: "taxpayer", wages: 80000, fedWithheld: 8000, stateWithheld: 4000 }] }, { filingStatus: "single" });
    const r = one(inputs);
    const v = (id) => r.federal.result.value(id);
    // line 7: −800 short + (5,000 + 300 distributions) long = 4,500
    expect(v("capitalGainLine")).toBe(4500);
    // preferential: 2,000 qualified + min(5,300 long, 4,500 net) = 6,500
    expect(v("preferentialIncome")).toBe(6500);
    expect(v("foreignTaxCredit")).toBe(45);
    expect(r.minnesota.result.value("subtractions")).toBe(80);
  });
  it("1099-R: rollovers aren't taxed, early distributions add 10%", () => {
    const base = { w2s: [{ owner: "taxpayer", wages: 60000, fedWithheld: 6000 }] };
    const roll = one(hi({ ...base, retirement: [{ gross: 40000, taxable: 0, code: "G", ira: false }] }, { filingStatus: "single" }).inputs).federal.result;
    expect(roll.value("pensionTaxable")).toBe(0);
    const early = one(hi({ ...base, retirement: [{ gross: 10000, taxable: 10000, code: "1", ira: true, withheld: 2000 }] }, { filingStatus: "single" }).inputs).federal.result;
    expect(early.value("iraTaxable")).toBe(10000);
    expect(early.value("earlyDistributionTax")).toBe(1000);
    const r1 = parseReading("1099-R", JSON.stringify({ confidence: "high", reading: { payer: "Vanguard", recipientName: "Luke", gross: 10000, taxable: 10000, taxableNotDetermined: false, withheld: 2000, distributionCode: "7", iraSepSimple: true, stateWithheld: 500, state: "MN" } }));
    const fr = readingToFacts({}, "1099-R", r1, { docId: "r1" });
    expect(fr.retirement[0]).toMatchObject({ payer: "Vanguard", ira: true, code: "7", stateWithheld: 500 });
  });
  it("big foreign tax is flagged, not guessed; a past return's carryover comes forward", () => {
    const { inputs } = hi({ w2s: [{ wages: 50000 }], dividends: [{ ordinary: 9000, qualified: 9000, foreignTax: 450 }] }, { filingStatus: "single" });
    const r = one(inputs).federal;
    expect(r.result.value("foreignTaxCredit")).toBe(0);
    expect(r.notCovered).toContain("form1116");
    const ret = parseReading("return", JSON.stringify({ confidence: "high", reading: { taxYear: 2025, filingStatus: "single", lines: {}, capitalLossCarryover: { shortTerm: -1200, longTerm: 0 } } }));
    expect(pastReturnToFacts({}, ret).capitalLossCarryover).toMatchObject({ shortTerm: 1200, longTerm: 0, fromReturn: true });
  });
});

describe("1098-T and 1098-E", () => {
  it("a dependent's tuition statement becomes a student; 1098-Es add up", () => {
    const t = parseReading("1098-T", JSON.stringify({ reading: { school: "U of M", studentName: "Ann Evans", paymentsReceived: 6000, scholarships: 1000, atLeastHalfTime: true, graduate: false }, confidence: 0.9 }));
    let f = readingToFacts({ dependents: [{ name: "Ann" }] }, "1098-T", t, { docId: "t1" });
    expect(f.students[0]).toMatchObject({ who: "dep:Ann", expenses: 6000, scholarships: 1000, aotc: true });
    const e1 = parseReading("1098-E", JSON.stringify({ reading: { lender: "A", interest: 800 }, confidence: 0.9 }));
    const e2 = parseReading("1098-E", JSON.stringify({ reading: { lender: "B", interest: 450.5 }, confidence: 0.9 }));
    f = readingToFacts(readingToFacts(f, "1098-E", e1, { docId: "e1" }), "1098-E", e2, { docId: "e2" });
    expect(f.adjustments.studentLoanInterest).toBe(1250.5);
    f = readingToFacts(f, "1098-E", e1, { docId: "e1" });
    expect(f.adjustments.studentLoanInterest).toBe(1250.5);
  });
});

describe("SSA-1099, 1099-G, 1099-SA", () => {
  it("each lands in its place", () => {
    const facts = { spouse: { name: "Jo" } };
    const ss = parseReading("1099-SSA", JSON.stringify({ reading: { beneficiaryName: "Jo Evans", netBenefits: 24000, withheld: 1200 }, confidence: 0.9 }));
    let f = readingToFacts(facts, "1099-SSA", ss, { docId: "s1" });
    expect(f.socialSecurity[0]).toMatchObject({ owner: "spouse", benefits: 24000, withheld: 1200 });
    const g = parseReading("1099-G", JSON.stringify({ reading: { payer: "MN DEED", recipientName: "Luke", unemployment: 4000, stateRefund: 300, refundYear: 2025, withheld: 400 }, confidence: 0.9 }));
    f = readingToFacts(f, "1099-G", g, { docId: "g1" });
    expect(f.unemploymentForms[0]).toMatchObject({ owner: "taxpayer", amount: 4000, withheld: 400 });
    expect(f.stateRefund1099G.amount).toBe(300);
    expect(f.taxableStateRefund).toBeUndefined();
    const sa = parseReading("1099-SA", JSON.stringify({ reading: { trustee: "HSA Bank", recipientName: "Luke", distribution: 1500, code: "1", accountType: "HSA" }, confidence: 0.9 }));
    f = readingToFacts(f, "1099-SA", sa, { docId: "h1" });
    expect(f.hsa[0]).toMatchObject({ owner: "taxpayer", distributions: 1500, coverage: "self" });
  });
});

describe("1099-NEC and 1099-K", () => {
  it("add up into the person's business unless the income was typed", () => {
    const a = parseReading("1099-NEC", JSON.stringify({ reading: { payer: "Acme", recipientName: "Luke", amount: 3000 }, confidence: 0.9 }));
    const b = parseReading("1099-K", JSON.stringify({ reading: { payer: "Stripe", recipientName: "Luke", amount: 2000 }, confidence: 0.9 }));
    let f = readingToFacts({}, "1099-NEC", a, { docId: "n1" });
    expect(f.businesses).toEqual([expect.objectContaining({ owner: "taxpayer", name: "Acme", income: 3000 })]);
    f = readingToFacts(f, "1099-K", b, { docId: "k1" });
    expect(f.businesses[0].income).toBe(5000);
    f = { ...f, businesses: [{ ...f.businesses[0], income: 9000, incomeTyped: true }] };
    f = readingToFacts(f, "1099-NEC", a, { docId: "n1" });
    expect(f.businesses[0].income).toBe(9000);
  });
});

describe("1095-A, W-2G, 1099-C", () => {
  it("fill the marketplace totals and the lists", () => {
    const a = parseReading("1095-A", JSON.stringify({ reading: { marketplace: "MNsure", premiums: 6000, slcsp: 7000, advance: 3000 }, confidence: 0.9 }));
    let f = readingToFacts({}, "1095-A", a, { docId: "a1" });
    expect(f.marketplace).toEqual({ premiums: 6000, slcsp: 7000, advance: 3000 });
    f = readingToFacts(f, "1095-A", a, { docId: "a1" });
    expect(f.marketplace.premiums).toBe(6000);
    const w = parseReading("W-2G", JSON.stringify({ reading: { payer: "Casino", winnerName: "Luke", winnings: 1500, withheld: 360 }, confidence: 0.9 }));
    f = readingToFacts(f, "W-2G", w, { docId: "w1" });
    expect(f.gambling[0]).toMatchObject({ winnings: 1500, withheld: 360 });
    const c = parseReading("1099-C", JSON.stringify({ reading: { creditor: "Bank", debtorName: "Luke", amount: 800 }, confidence: 0.9 }));
    f = readingToFacts(f, "1099-C", c, { docId: "c1" });
    expect(f.cancelledDebt[0]).toMatchObject({ amount: 800 });
  });
});

describe("1099-DA and K-1", () => {
  it("digital-asset sales count by term; a K-1 lands in the list", () => {
    const da = parseReading("1099-DA", JSON.stringify({ reading: { broker: "Coinbase", recipientName: "Luke", sales: [{ category: "G", proceeds: 1000, basis: 600 }, { category: "J", proceeds: 3000, basis: 1000 }, { category: "A", proceeds: 1, basis: 0 }] }, confidence: 0.9 }));
    expect(da.reading.sales).toHaveLength(2);
    const f = readingToFacts({}, "1099-DA", da, { docId: "d1" });
    expect(f.sales[0]).toMatchObject({ payer: "Coinbase", digital: true });
    const k = parseReading("K-1", JSON.stringify({ reading: { entity: "Fund LP", partnerName: "Luke", kind: "1065", ordinary: -500, interest: 40, longTerm: 1200, qbi: -500 }, confidence: 0.9 }));
    const g = readingToFacts(f, "K-1", k, { docId: "k1" });
    expect(g.k1s[0]).toMatchObject({ entity: "Fund LP", ordinary: -500, longTerm: 1200 });
  });
});
describe("digital-asset boxes", () => {
  it("J–L are long-term", () => {
    expect(capitalGainsFrom({ sales: [{ rows: [{ category: "G", proceeds: 1000, basis: 600 }, { category: "J", proceeds: 3000, basis: 1000 }] }] })).toMatchObject({ shortTerm: 400, longTerm: 2000 });
  });
});

describe("Paid Leave 1099-G", () => {
  it("goes to paid leave, not unemployment", () => {
    const g = parseReading("1099-G", JSON.stringify({ reading: { payer: "Minnesota Paid Leave", recipientName: "Luke", paidLeave: 9000, paidLeaveKind: "family", withheld: 900, stateWithheld: 400 }, confidence: 0.9 }));
    const f = readingToFacts({}, "1099-G", g, { docId: "p1" });
    expect(f.paidLeave[0]).toMatchObject({ amount: 9000, kind: "family", withheld: 900, stateWithheld: 400 });
    expect(f.unemploymentForms).toBeUndefined();
  });
});
