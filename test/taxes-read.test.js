import { describe, it, expect, vi, afterEach } from "vitest";
import { readPrompt, parseReading, readingToFacts, ownerFor, pastReturnToFacts, pastReturnSummary, expectedFromReturn } from "../taxes/read.js";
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
    expect(i.mn.usBondInterest).toBe(50);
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
