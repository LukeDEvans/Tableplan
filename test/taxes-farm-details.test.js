// Farm details: mid-quarter convention, the §1231 look-back, co-op patrons and the
// §199A(g) deduction, farm income averaging (Schedule J), reading 1099-PATR / CCC-1099-G.
import { describe, it, expect } from "vitest";
import { evaluate } from "../taxes/engine.js";
import { dictionary as fed } from "../taxes/rules/federal-2026.js";
import { computeOne, computeReturns } from "../taxes/return.js";
import { midQuarterPercents, depreciationFor, salesSummary, schedule } from "../taxes/depreciation.js";
import { baseYearTax, baseYearsExtra } from "../taxes/schedule-j.js";
import { householdInputs } from "../taxes/facts.js";
import { readingToFacts } from "../taxes/read.js";
const applyReading = (facts, kind, reading, docId) => readingToFacts(facts, kind, { reading, confidence: "high" }, { docId });

const base = (extra = {}) => ({ filingStatus: "mfj", taxpayer: { ssn: true }, spouse: { ssn: true }, dependents: [], w2s: [{ owner: "spouse", wages: 80000 }], ...extra });

describe("mid-quarter convention (Pub. 946 tables A-2–A-5)", () => {
  it("matches the published percentages", () => {
    expect(midQuarterPercents("5", 4)).toEqual([5, 38, 22.8, 13.68, 10.94, 9.58]);
    expect(midQuarterPercents("7", 1).slice(0, 4)).toEqual([25, 21.43, 15.31, 10.93]);
    expect(midQuarterPercents("15", 4).slice(0, 4)).toEqual([1.25, 9.88, 8.89, 8]);
  });
  it("applies when over 40% is placed in October–December", () => {
    // 10,000 in March, 20,000 in November, both over their lives → mid-quarter: Q1 25%, Q4 3.57%
    const d = depreciationFor([
      { kind: "equipment", cost: 10000, placed: "2026-03-01", method: "macrs", activity: "farm:0" },
      { kind: "equipment", cost: 20000, placed: "2026-11-01", method: "macrs", activity: "farm:0" },
    ], 2026);
    expect(d.midQuarter).toBe(true);
    expect(d.regular).toBeCloseTo(2500 + 714, 0);
  });
});

describe("§1231 look-back (Form 4797 line 8)", () => {
  it("a gain is ordinary up to the last 5 years' net §1231 losses", () => {
    const sales = [{ ordinary: 0, section1231: 10000, unrecaptured1250: 0, rental: false }];
    const s = salesSummary(sales, { year: 2026, lookback: [{ year: 2022, amount: 3000 }, { year: 2024, amount: 4000 }, { year: 2020, amount: 9000 }] });
    expect(s).toMatchObject({ ordinary: 7000, longTerm: 3000, recaptured1231: 7000 });
    expect(s.lossesLeft).toEqual([]);
  });
  it("a net loss is carried for the next five years", () => {
    const r = evaluate(fed, base({ farms: [{ raised: 50000 }], assets: [{ kind: "equipment", cost: 10000, placed: "2024-01-05", method: "macrs", sold: { date: "2026-06-01", price: 1000 }, activity: "farm:0" }] }));
    const out = r.value("carryoversOut").section1231Losses;
    expect(out).toHaveLength(1);
    expect(out[0].year).toBe(2026);
  });
});

describe("co-op patrons", () => {
  it("the patron reduction: lesser of 9% of co-op QBI or 50% of the wages that go with it", () => {
    // farm all from co-op (coop = gross): reduction = min(9% × QBI, 50% × wages)
    const noWages = evaluate(fed, base({ farms: [{ owner: "taxpayer", coop: 60000 }] }));
    const withWages = evaluate(fed, base({ farms: [{ owner: "taxpayer", coop: 60000, workers: [{ name: "A", wages: 30000 }] }] }));
    const b0 = noWages.value("qbiBusinesses").list[0];
    expect(noWages.value("qbiDeduction")).toBeCloseTo(0.2 * b0.net, 1);   // no wages → no reduction
    const b1 = withWages.value("qbiBusinesses").list[0];
    expect(withWages.value("qbiDeduction")).toBeCloseTo(0.2 * b1.net - Math.min(0.09 * b1.net, 0.5 * 30000), 1);
  });
  it("the co-op's §199A(g) deduction is added", () => {
    const a = evaluate(fed, base({ farms: [{ owner: "taxpayer", coop: 60000 }] })).value("qbiDeduction");
    const b = evaluate(fed, base({ farms: [{ owner: "taxpayer", coop: 60000, coopDeduction: 1500 }] })).value("qbiDeduction");
    expect(b - a).toBeCloseTo(1500, 1);
  });
});

describe("Schedule J", () => {
  it("base years use their rate schedules", () => {
    // The base year's Tax Table under $100,000 (the $50 row's midpoint), as Schedule J says:
    // 2024 joint, $50,000–$50,050 row: 10% of 23,200 + 12% of (50,025 − 23,200) = 5,539
    expect(baseYearTax(2024, 50000, "mfj")).toBe(5539);
    expect(baseYearTax(2023, 30000, "single")).toBe(Math.round(1100 + 0.12 * 19025));
    // Over $100,000 the rate schedule is exact.
    expect(baseYearTax(2024, 150000, "mfj")).toBeCloseTo(2320 + 0.12 * (94300 - 23200) + 0.22 * (150000 - 94300), 2);
    expect(baseYearsExtra({ 2023: 0, 2024: 0, 2025: 0 }, 30000, "mfj", 2026).extra).toBe(3 * 1003);  // $10,000 a year: the $10,000–$10,050 row
  });
  it("a big farm year with low base years saves tax", () => {
    const i = base({ w2s: [], farms: [{ owner: "taxpayer", raised: 400000 }], farmAveraging: { base: { 2023: 20000, 2024: 25000, 2025: 30000 } } });
    const r = evaluate(fed, i);
    const sj = r.value("scheduleJ");
    expect(sj.saving).toBeGreaterThan(10000);
    expect(r.value("line16Tax")).toBeCloseTo(r.value("incomeTax") - sj.saving, 1);
    expect(r.value("taxBeforeCredits")).toBeCloseTo(r.value("line16Tax") + r.value("amt") + r.value("excessAdvancePtc"), 1);
  });
  it("needs all three base years", () => {
    const { inputs } = householdInputs({ farms: [{ raised: 100000 }], farmAveraging: { y2024: 1, y2025: 2 } }, { filingStatus: "mfj" });
    expect(inputs.farmAveraging).toBeNull();
    const { inputs: full } = householdInputs({ farms: [{ raised: 100000 }], farmAveraging: { y2023: 0, y2024: 1, y2025: 2 } }, { filingStatus: "mfj" });
    expect(full.farmAveraging.base).toEqual({ 2023: 0, 2024: 1, 2025: 2 });
  });
});

describe("reading farm forms", () => {
  it("1099-PATR fills the farm's co-op lines; a typed value wins", () => {
    const f = applyReading({}, "1099-PATR", { payer: "CHS", recipientName: "", patronage: 4000, nonpatronage: 0, perUnit: 1000, withheld: 0, deduction199Ag: 800 }, "doc1");
    expect(f.farms).toHaveLength(1);
    const { inputs, sources } = householdInputs(f, { filingStatus: "mfj" });
    expect(inputs.farms[0]).toMatchObject({ coop: 5000, coopDeduction: 800 });
    expect(sources["farms.0.coop"]).toBe("read");
    const typed = householdInputs({ ...f, farms: [{ ...f.farms[0], coop: 100 }] }, { filingStatus: "mfj" }).inputs;
    expect(typed.farms[0].coop).toBe(100);
  });
  it("a CCC-1099-G's agricultural payments go to the farm, not unemployment", () => {
    const f = applyReading({}, "1099-G", { payer: "Commodity Credit Corporation", recipientName: "", unemployment: 0, stateRefund: 0, withheld: 0, paidLeave: 0, paidLeaveKind: "", stateWithheld: 0, agricultural: 12000 }, "doc2");
    const { inputs } = householdInputs(f, { filingStatus: "mfj" });
    expect(inputs.farms[0].agPayments).toBe(12000);
    expect(inputs.unemploymentForms?.length || 0).toBe(0);
  });
});
