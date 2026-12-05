// Fixes from the review of PRs #409–#412 (ISSUES.md, 2026-12-05). Each test is the
// reviewer's probe, now giving the right answer.
import { describe, it, expect } from "vitest";
import { evaluate } from "../taxes/engine.js";
import { dictionary as fed } from "../taxes/rules/federal-2026.js";
import { computeOne, computeReturns } from "../taxes/return.js";
import { schedule, depreciationFor } from "../taxes/depreciation.js";
import { adoptFromLastYear } from "../taxes/carryovers.js";

const base = (extra = {}) => ({ filingStatus: "single", taxpayer: { ssn: true }, dependents: [], w2s: [{ owner: "taxpayer", wages: 60000 }], ...extra });

describe("equipment linked to a business that isn't there", () => {
  it("isn't depreciated anywhere, federal or Minnesota", () => {
    const one = computeOne(base({ businesses: [{ owner: "taxpayer", income: 30000 }], assets: [{ kind: "heavyVehicle", cost: 60000, placed: "2026-03-01", activity: "business:1", method: "179" }] }));
    expect(one.federal.result.value("depreciation").rows).toHaveLength(0);
    expect(one.federal.result.value("section179").allowed).toBe(0);
    expect(one.minnesota.result.value("bonusAddition")).toBe(0);
  });
  it("last year's assets follow their business by name", () => {
    const last = { businesses: [{ name: "Shop" }, { name: "Farm stand" }], assets: [{ kind: "equipment", cost: 1, placed: "2025-01-01", activity: "business:1" }] };
    const now = adoptFromLastYear({ businesses: [{ name: "Farm stand" }] }, last, 2026);
    expect(now.assets[0].activity).toBe("business:0");
    expect(adoptFromLastYear({ businesses: [{ name: "Other" }] }, last, 2026).assets[0].activity).toBe("");
  });
});

describe("separate returns: farm and business carry-ins go with the farm", () => {
  it("crop insurance and §179 carried in aren't lost", () => {
    const h = { ...base({ spouse: { ssn: true }, w2s: [{ owner: "taxpayer", wages: 30000 }, { owner: "spouse", wages: 90000 }] }),
      farms: [{ owner: "taxpayer", raised: 40000 }], carryovers: { cropInsurance: 20000, section179: 10000 } };
    const joint = computeOne({ ...h, filingStatus: "mfj" }).federal.result.value("farmIncome");
    const r = computeReturns({ ...h, filingStatus: "mfj" }, { status: "mfs" });
    const sep = r.separate.taxpayer.federal.result.value("farmIncome") + r.separate.spouse.federal.result.value("farmIncome");
    expect(sep).toBe(joint);
  });
});

describe("NIIT and selling equipment", () => {
  it("depreciation recapture doesn't take investment income away", () => {
    const inv = { w2s: [{ owner: "taxpayer", wages: 250000 }], dividends: [{ owner: "taxpayer", ordinary: 40000, qualified: 40000 }] };
    const without = evaluate(fed, base(inv)).value("niit");
    const withSale = evaluate(fed, base({ ...inv, farms: [{ raised: 50000 }], assets: [{ kind: "farmMachinery", cost: 60000, placed: "2024-03-01", sold: { date: "2026-08-01", price: 55000 }, activity: "farm:0" }] })).value("niit");
    expect(without).toBeGreaterThan(0);
    expect(withSale).toBeGreaterThanOrEqual(without);
  });
});

describe("Form 8801 limit", () => {
  it("other credits come off regular tax before the limit", () => {
    const i = base({ filingStatus: "mfj", spouse: { ssn: true }, w2s: [{ owner: "taxpayer", wages: 150000 }], dependents: [{ relationship: "child", age: 5, ssn: true, monthsLived: 12 }, { relationship: "child", age: 7, ssn: true, monthsLived: 12 }], carryovers: { amtCredit: 50000 } });
    const r = evaluate(fed, i);
    const s = r.value("creditStack");
    const limit = r.value("incomeTax") - (s.ftc + s.care + s.education + s.savers + s.ctc + s.adoption) - r.value("tentativeMinimumTax");
    expect(s.ctc).toBeGreaterThan(0);
    expect(s.amtCredit).toBeCloseTo(Math.max(0, limit), 1);
  });
});

describe("IRA basis is the same this year and next", () => {
  it("a conversion of a contribution that can't be deducted isn't taxed, even unmarked", () => {
    const i = base({ w2s: [{ owner: "taxpayer", wages: 200000 }], iraContributions: [{ owner: "taxpayer", traditional: 7000, covered: true }],
      retirement: [{ owner: "taxpayer", gross: 7000, taxable: 7000, code: "2", ira: true }], iraBasis: { taxpayer: { prior: 0, yearEndValue: 0 } } });
    const r = evaluate(fed, i);
    expect(r.value("iraTaxable")).toBe(0);
    expect(r.value("carryoversOut").iraBasis).toEqual({});
  });
});

describe("depreciation details", () => {
  it("bought and sold the same year: no bonus or §179", () => {
    const s = schedule({ kind: "equipment", cost: 20000, placed: "2026-02-01", sold: { date: "2026-11-01", price: 19000 } });
    expect(s[2026].total).toBe(0);
  });
  it("breeding cattle need 24 months for long-term", () => {
    const d = depreciationFor([{ kind: "breedingCattle", cost: 3000, placed: "2025-01-10", method: "macrs", sold: { date: "2026-07-10", price: 3500 }, activity: "farm:0" }], 2026);
    expect(d.sales[0].section1231).toBe(0);
    expect(d.sales[0].ordinary).toBe(d.sales[0].gain);
  });
});
