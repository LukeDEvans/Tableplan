// Section 199A (REIT) dividends — 1099-DIV box 5 — get the 20% deduction with no business.
import { describe, it, expect } from "vitest";
import { evaluate } from "../taxes/engine.js";
import { dictionary as fed } from "../taxes/rules/federal-2026.js";
import { readingToFacts } from "../taxes/read.js";
import { householdInputs } from "../taxes/facts.js";

const base = (extra = {}) => ({ filingStatus: "mfj", taxpayer: { ssn: true }, spouse: { ssn: true }, dependents: [], w2s: [{ owner: "taxpayer", wages: 120000 }], ...extra });

describe("REIT dividends", () => {
  it("20% of box 5, no business needed", () => {
    const r = evaluate(fed, base({ dividends: [{ owner: "taxpayer", ordinary: 2000, qualified: 1200, section199A: 500 }] }));
    expect(r.value("qbiDeduction")).toBe(100);
  });
  it("adds to a business's deduction, above the threshold too (no wage limit)", () => {
    const r = evaluate(fed, base({ w2s: [{ owner: "spouse", wages: 800000 }], dividends: [{ owner: "taxpayer", ordinary: 10000, section199A: 10000 }] }));
    expect(r.value("qbiDeduction")).toBe(2000);
  });
  it("read from a 1099-DIV and a consolidated 1099", () => {
    let f = readingToFacts({}, "1099-DIV", { reading: { payer: "Vanguard", recipientName: "", ordinary: 900, qualified: 300, capGainDist: 0, section199A: 250, withheld: 0 }, confidence: "high" }, { docId: "d1" });
    expect(householdInputs(f, { filingStatus: "mfj" }).inputs.dividends[0].section199A).toBe(250);
    f = readingToFacts({}, "1099-composite", { reading: { payer: "Fidelity", recipientName: "", interest: { amount: 0 }, dividends: { ordinary: 900, qualified: 300, capGainDist: 0, section199A: 120, withheld: 0 }, sales: [], withheld: 0 }, confidence: "high" }, { docId: "d2" });
    expect(householdInputs(f, { filingStatus: "mfj" }).inputs.dividends[0].section199A).toBe(120);
  });
});
