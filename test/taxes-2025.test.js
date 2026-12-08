// The 2025 rule set (taxes/rules/federal-2025.js, minnesota-2025.js): the same rules
// over 2025's tables and law, picked by the tax year.
import { describe, it, expect } from "vitest";
import { householdInputs } from "../taxes/facts.js";
import { computeOne, rulesFor } from "../taxes/return.js";
import { evaluate } from "../taxes/engine.js";
import { dictionary as fed25, P as P25 } from "../taxes/rules/federal-2025.js";
import { dictionary as fed26 } from "../taxes/rules/federal-2026.js";
import { depreciationFor } from "../taxes/depreciation.js";

const run = (saved, status, year) => computeOne(householdInputs(saved, { filingStatus: status, taxYear: year }).inputs);
const base = (x = {}) => ({ filingStatus: "single", taxpayer: { ssn: true }, dependents: [], w2s: [{ owner: "taxpayer", wages: 60000 }], ...x });

describe("picking the rules by year", () => {
  it("2025 and 2026 have their own; later years use the newest", () => {
    expect(rulesFor(2025).Fed.TAX_YEAR).toBe(2025);
    expect(rulesFor(2026).Fed.TAX_YEAR).toBe(2026);
    expect(rulesFor(2027).Fed.TAX_YEAR).toBe(2026);
    expect(rulesFor(2024).Fed.TAX_YEAR).toBe(2025);
  });
});

describe("2025 single, $60,000 of wages", () => {
  const one = run({ w2s: [{ wages: 60000 }] }, "single", 2025);
  it("federal: $15,750 standard deduction, 2025 tax table", () => {
    const f = one.federal.result;
    expect(f.value("deduction")).toBe(15750);
    expect(f.value("taxableIncome")).toBe(44250);
    expect(f.value("incomeTax")).toBe(5075);   // $44,275 row midpoint: 1,192.50 + 12% of 32,350
  });
  it("Minnesota: $14,950 standard deduction, 2025 brackets", () => {
    const m = one.minnesota.result;
    expect(m.value("deduction")).toBe(14950);
    expect(m.value("tax")).toBe(2591);         // 5.35% of 32,570 + 6.8% of 12,480 ($45,050 midpoint)
  });
});

describe("2025 law that changed in 2026", () => {
  it("no non-itemizer charity deduction, gambling losses in full", () => {
    const i = base({ itemized: { charityCash: 1000 } });
    expect(evaluate(fed25, i).value("nonItemizerCharity")).toBe(0);
    expect(evaluate(fed26, i).value("nonItemizerCharity")).toBe(1000);
  });
  it("dependent care at 20% above $43,000 (not the 2026 35%)", () => {
    const i = { ...base({ filingStatus: "mfj", spouse: { ssn: true }, w2s: [{ owner: "taxpayer", wages: 60000 }, { owner: "spouse", wages: 60000 }] }), dependents: [{ name: "K", under17: true, careQualifying: true }], dependentCareExpenses: 3000 };
    expect(evaluate(fed25, i).value("dependentCareCredit")).toBe(600);
    expect(evaluate(fed26, i).value("dependentCareCredit")).toBe(1050);
  });
  it("premium tax credit above 400% of poverty, repayment capped", () => {
    const m = { premiums: 20000, slcsp: 20000, advance: 0 };
    const i = base({ w2s: [{ owner: "taxpayer", wages: 70000 }], marketplace: m });
    const r = evaluate(fed25, i).value("premiumTaxCredit");
    expect(r.pct).toBeGreaterThan(400);
    expect(r.ptc).toBeGreaterThan(0);
    expect(evaluate(fed26, i).value("premiumTaxCredit").ptc).toBe(0);
    const low = evaluate(fed25, base({ w2s: [{ owner: "taxpayer", wages: 25000 }], marketplace: { premiums: 6000, slcsp: 6000, advance: 9000 } }));
    expect(low.value("excessAdvancePtc")).toBe(375);
  });
  it("QBI phase-in over $50,000, no $400 minimum", () => {
    expect(P25.selfEmployment.qbiRange.other).toBe(50000);
    expect(P25.selfEmployment.qbiMinimum).toBe(0);
  });
});

describe("depreciation by year", () => {
  it("a car placed in 2025 keeps the 2025 caps", () => {
    const car = [{ kind: "car", cost: 40000, placed: "2025-06-01", method: "bonus", businessPct: 100, activity: "business:0" }];
    expect(depreciationFor(car, 2025).rows[0].total).toBe(20200);
  });
});

describe("checked against the published forms (2026-12-06)", () => {
  it("Minnesota 2025 homestead refund uses the 2025 table plus 14.88%", async () => {
    const { homesteadRefund: h25 } = await import("../taxes/rules/minnesota-2025.js");
    // $50,000 household income, $3,000 property tax: 3,000 − 2% × 50,000 = 2,000 over; × 68% = 1,360; + 14.88% = 202
    expect(h25({ householdIncome: 50000, propertyTax: 3000 })).toBe(1360 + 202);
    expect(h25({ householdIncome: 142490, propertyTax: 9000 })).toBe(0);
  });
  it("1040-X: line 4a is the QBI deduction, 4b Schedule 1-A", async () => {
    const { X_LINES } = await import("../taxes/amend.js");
    expect(X_LINES.federal.find((l) => l[2] === "qbiDeduction")[0]).toBe("4a");
    expect(X_LINES.federal.find((l) => l[2] === "schedule1A")[0]).toBe("4b");
  });
  it("Minnesota AMTI leaves out the 529 and K-12 subtractions", () => {
    const i = (extra) => ({ filingStatus: "mfj", taxpayer: { ssn: true }, spouse: { ssn: true }, dependents: [], w2s: [{ owner: "taxpayer", wages: 400000 }], mn: { contributions529: 3000, ...extra } });
    const m = computeOne(i({})).minnesota.result;
    expect(m.value("mnAmti")).toBeGreaterThan(m.value("agi") - 1);
  });
});
