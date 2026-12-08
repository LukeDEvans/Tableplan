// Fixes from the third review (#424–#432; ISSUES.md, 2026-12-06): the reviewer's probes.
import { describe, it, expect } from "vitest";
import { evaluate } from "../taxes/engine.js";
import { dictionary as fed } from "../taxes/rules/federal-2026.js";
import { dictionary as fed25 } from "../taxes/rules/federal-2025.js";
import { householdInputs } from "../taxes/facts.js";
import { carriedIn } from "../taxes/carryovers.js";
import { estimateRules } from "../taxes/estimates.js";

const base = (x = {}) => ({ filingStatus: "single", taxpayer: { ssn: true }, dependents: [], w2s: [{ owner: "taxpayer", wages: 80000 }], ...x });

describe("early Roth withdrawals", () => {
  it("a Roth 1099-R without the IRA box still goes through Form 8606 part III", () => {
    const r = evaluate(fed, base({ retirement: [{ owner: "taxpayer", ira: false, gross: 10000, code: "J", taxableNotDetermined: true }], rothBasis: { taxpayer: { contributions: 10000, conversions: 0, recentConversions: 0 } } }));
    expect(r.value("pensionTaxable")).toBe(0);
    expect(r.value("iraTaxable")).toBe(0);
  });
  it("conversions come out oldest first", () => {
    const r = evaluate(fed, base({ retirement: [{ owner: "taxpayer", ira: true, gross: 45000, code: "J" }], rothBasis: { taxpayer: { contributions: 20000, conversions: 50000, recentConversions: 20000 } } }));
    expect(r.value("earlyDistributionTax")).toBe(0);
  });
});

describe("2025 AMT exemption phases out at 25%", () => {
  it("single, $700,000 AMTI", () => {
    const r = evaluate(fed25, base({ w2s: [{ owner: "taxpayer", wages: 300000 }], amtItems: { iso: 400000 } }));
    expect(r.value("amtExemption")).toBeCloseTo(88100 - 0.25 * (r.value("amti") - 626350), 0);
  });
});

describe("a net §1231 loss year", () => {
  it("every §1231 gain counts as ordinary for QBI", () => {
    const sales = [
      { kind: "equipment", cost: 50000, placed: "2024-03-01", method: "bonus", activity: "business:0", sold: { date: "2026-06-01", price: 60000 } },
      { kind: "equipment", cost: 50000, placed: "2024-03-01", method: "macrs", activity: "business:0", sold: { date: "2026-06-01", price: 1000 } },
    ];
    const r = evaluate(fed, base({ businesses: [{ owner: "taxpayer", income: 50000 }], assets: sales }));
    const net = r.value("assetSales");
    const saleOrd = r.value("qbiSaleOrdinary")["business:0"];
    expect(saleOrd).toBeCloseTo(r.value("otherGains"), 0);
    expect(net.longTerm).toBe(0);
  });
});

describe("carried equipment keeps its mid-quarter decision through the inputs", () => {
  it("householdInputs passes midQuarter", () => {
    const { inputs } = householdInputs({ businesses: [{ name: "x" }], assets: [{ kind: "equipment", cost: 1000, placed: "2025-02-01", activity: "business:0", midQuarter: true }] }, { filingStatus: "single" });
    expect(inputs.assets[0].midQuarter).toBe(true);
  });
});

describe("paying during the year works for any year", () => {
  it("2025 has its own dates; 2027 is built from the calendar", () => {
    expect(estimateRules(2025).due[1]).toBe("2025-06-16");
    expect(estimateRules(2027).due).toEqual(["2027-04-15", "2027-06-15", "2027-09-15", "2028-01-18"]);
  });
});

describe("the 2/37 cut isn't in the AMT", () => {
  it("AMTI adds it back", () => {
    const i = base({ w2s: [{ owner: "taxpayer", wages: 1000000 }], itemized: { mortgageInterest: 60000, charityCash: 75000 } });
    const r = evaluate(fed, i);
    expect(r.value("itemizedReduction")).toBeGreaterThan(0);
    // AGI less the itemized deductions other than SALT, with no 2/37 cut.
    expect(r.value("amti")).toBeCloseTo(r.value("taxableIncome") + r.value("saltDeduction") - r.value("itemizedReduction"), 0);
  });
});

describe("HSA excess carries to next year", () => {
  it("out of this year, onto next year's card", () => {
    const r = evaluate(fed, base({ hsa: [{ owner: "taxpayer", coverage: "self", personal: 5400, employer: 0, distributions: 0, qualified: 0 }] }));
    expect(r.value("carryoversOut").hsaExcess.taxpayer).toBe(1000);
    const { facts } = carriedIn({ hsa: [{ owner: "taxpayer", coverage: "self" }] }, { carryoversOut: { hsaExcess: { taxpayer: 1000 } } });
    expect(facts.hsa[0].priorExcess).toBe(1000);
  });
});
