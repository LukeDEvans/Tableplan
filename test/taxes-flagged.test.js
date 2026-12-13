// The flagged items now figured (2026-12-05): partial home-sale exclusion, the 37%
// itemized limit, HSA excess, early Roth distributions, a farming loss carried back,
// Minnesota's AMT credit.
import { describe, it, expect } from "vitest";
import { evaluate } from "../taxes/engine.js";
import { dictionary as fed } from "../taxes/rules/federal-2026.js";
import { computeOne } from "../taxes/return.js";

const base = (x = {}) => ({ filingStatus: "mfj", taxpayer: { ssn: true }, spouse: { ssn: true }, dependents: [], w2s: [{ owner: "taxpayer", wages: 100000 }], ...x });

describe("partial home-sale exclusion", () => {
  it("12 months, a job move: half of $500,000", () => {
    const r = evaluate(fed, base({ homeSale: { gain: 300000, qualifies: false, reason: "work", months: 12 } }));
    expect(r.value("homeSaleGain")).toBe(50000);
    expect(r.value("notCovered")).not.toContain("homeSalePartial");
  });
  it("no reason: all taxable and flagged", () => {
    const r = evaluate(fed, base({ homeSale: { gain: 300000, qualifies: false } }));
    expect(r.value("homeSaleGain")).toBe(300000);
    expect(r.value("notCovered")).toContain("homeSalePartial");
  });
});

describe("the 2/37 itemized cut", () => {
  it("only in the top bracket", () => {
    const it = { mortgageInterest: 40000, stateIncomeTax: 10000, charityCash: 30000 };
    const low = evaluate(fed, base({ itemized: it }));
    expect(low.value("itemizedReduction")).toBe(0);
    const high = evaluate(fed, base({ w2s: [{ owner: "taxpayer", wages: 1000000 }], itemized: it }));
    expect(high.value("itemizedReduction")).toBeCloseTo((2 / 37) * high.value("itemizedDeductions"), 0);
    expect(high.value("deduction")).toBeCloseTo(high.value("itemizedDeductions") * 35 / 37, 0);
  });
});

describe("HSA excess", () => {
  const hsa = (h) => evaluate(fed, base({ hsa: [{ owner: "taxpayer", coverage: "self", employer: 0, distributions: 0, qualified: 0, ...h }] }));
  it("6% on what's over, nothing if taken out", () => {
    expect(hsa({ personal: 5400 }).value("hsaExcessTax")).toBe(60);
    expect(hsa({ personal: 5400, excessWithdrawn: true }).value("hsaExcessTax")).toBe(0);
  });
  it("last year's excess is used up by this year's room", () => {
    const r = hsa({ personal: 3400, priorExcess: 500 });
    expect(r.value("hsaDeduction")).toBe(3900);
    expect(r.value("hsaExcessTax")).toBe(0);
    expect(hsa({ personal: 4400, priorExcess: 500 }).value("hsaExcessTax")).toBe(30);
  });
});

describe("early Roth distribution (code J)", () => {
  it("contributions first, then conversions, then earnings", () => {
    const r = evaluate(fed, base({ retirement: [{ owner: "taxpayer", ira: true, gross: 20000, code: "J" }], rothBasis: { taxpayer: { contributions: 12000, conversions: 5000, recentConversions: 5000 } } }));
    expect(r.value("iraTaxable")).toBe(3000);
    expect(r.value("earlyDistributionTax")).toBe(800);  // 10% of 3,000 earnings + 5,000 recent conversion
    expect(r.value("notCovered")).not.toContain("rothEarlyDistribution");
  });
});

describe("a farming loss carried back", () => {
  it("leaves the carryforward and is flagged", () => {
    const i = base({ w2s: [], farms: [{ owner: "taxpayer", raised: 10000, expenses: 60000 }] });
    const fwd = evaluate(fed, i);
    expect(fwd.value("farmingLoss")).toBeGreaterThan(0);
    expect(fwd.value("notCovered")).toContain("farmLossCarryforward");
    const back = evaluate(fed, { ...i, farmLossCarryback: true });
    expect(back.value("nolCarryOut")).toBeCloseTo(fwd.value("nolCarryOut") - fwd.value("farmingLoss"), 2);
  });
});

describe("Minnesota AMT credit (M1MTC)", () => {
  it("comes back when regular tax is above the minimum", () => {
    const i = { ...base(), mn: { amtCreditCarry: 500 } };
    const one = computeOne(i);
    const m = one.minnesota.result;
    expect(m.value("mnAmtCreditAllowed")).toBe(500);
    expect(m.value("mnAmtCreditOut")).toBe(0);
    const none = computeOne(base()).minnesota.result;
    expect(none.value("totalTax") - m.value("totalTax")).toBe(500);
  });
});

describe("Minnesota credits for part-year and nonresidents", () => {
  it("a full-year nonresident gets no refundable credits", () => {
    const kid = { name: "K", under17: true, qualifyingChild: true, mnChild: true };
    const i = (r) => ({ ...base({ w2s: [{ owner: "taxpayer", wages: 25000 }], dependents: [kid] }), mn: { residency: r } });
    const part = computeOne(i({ fullYear: false, mnIncome: 12500 })).minnesota.result;
    const non = computeOne(i({ fullYear: false, mnIncome: 12500, notResident: true })).minnesota.result;
    expect(part.value("refundableCredits")).toBeGreaterThan(0);
    expect(non.value("refundableCredits")).toBe(0);
  });
});
