// The business income deduction above the threshold (Form 8995-A): W-2 wage / UBIA
// limits, specified service businesses, the OBBBA $150,000 joint phase-in range, losses
// shared across businesses and carried forward. Comments show the arithmetic.
import { describe, it, expect } from "vitest";
import { evaluate } from "../taxes/engine.js";
import { dictionary as fed } from "../taxes/rules/federal-2026.js";
import { ubiaFor } from "../taxes/depreciation.js";

// A joint return where the spouse's wages set the taxable income.
const joint = (wages, extra = {}) => ({ filingStatus: "mfj", taxpayer: { ssn: true }, spouse: { ssn: true }, dependents: [], w2s: [{ owner: "spouse", wages }], ...extra });
const farm = (profit, extra = {}) => ({ farms: [{ owner: "taxpayer", name: "Home place", raised: profit, ...extra }] });
const r = (i) => evaluate(fed, i);
const twenty = (res) => 0.2 * res.value("qbiBusinesses").list[0].net;

describe("Form 8995-A", () => {
  it("below $403,500 jointly: 20% with no wage test", () => {
    const res = r(joint(150000, farm(60000)));
    expect(res.value("qbiDeduction")).toBeCloseTo(twenty(res), 1);
  });
  it("above $553,500 with no wages or property: only the $400 minimum", () => {
    const res = r(joint(700000, farm(80000)));
    expect(res.value("taxableBeforeQbi")).toBeGreaterThan(553500);
    expect(res.value("qbiDeduction")).toBe(400);
  });
  it("above the range: limited to 50% of W-2 wages paid", () => {
    // workers paid 20,000 → limit 10,000 (less than 20% of the farm's QBI)
    const res = r(joint(700000, farm(150000, { workers: [{ name: "A", wages: 20000 }] })));
    expect(twenty(res)).toBeGreaterThan(10000);
    expect(res.value("qbiDeduction")).toBe(10000);
  });
  it("…or 25% of wages + 2.5% of the property's cost (UBIA)", () => {
    // 600,000 of machinery bought this year: 2.5% = 15,000 (no wages)
    const res = r(joint(700000, { ...farm(400000), assets: [{ kind: "farmMachinery", cost: 600000, placed: "2026-03-01", activity: "farm:0", method: "macrs" }] }));
    expect(res.value("qbiBusinesses").list[0].ubia).toBe(600000);
    expect(res.value("qbiDeduction")).toBe(15000);
  });
  it("inside the range the cut phases in", () => {
    // taxable income set to threshold + 75,000 (half the 150,000 range), no wages → half of 20%
    const probe = r(joint(500000, farm(50000)));
    const ti = probe.value("taxableBeforeQbi");
    const res = r(joint(500000 + (403500 + 75000 - ti), farm(50000)));
    expect(res.value("taxableBeforeQbi")).toBeCloseTo(478500, 0);
    expect(res.value("qbiDeduction")).toBeCloseTo(twenty(res) / 2, 0);
  });
  it("a specified service business above the range gets nothing, even with wages", () => {
    const res = r(joint(700000, { businesses: [{ owner: "taxpayer", name: "Consulting", income: 100000, wagesPaid: 80000, sstb: true }] }));
    expect(res.value("qbiDeduction")).toBe(0);
  });
  it("the same business not a specified service: limited by wages, not cut off", () => {
    const res = r(joint(700000, { businesses: [{ owner: "taxpayer", name: "Feed store", income: 100000, wagesPaid: 80000 }] }));
    expect(res.value("qbiDeduction")).toBeCloseTo(twenty(res), 1);
  });
  it("a loss in one business is shared out against the others", () => {
    const res = r(joint(100000, { businesses: [{ owner: "taxpayer", name: "Shop", income: 50000 }], ...farm(10000, { expenses: 30000 }) }));
    const [shop, f] = res.value("qbiBusinesses").list;
    expect(f.net).toBe(0);
    expect(shop.net).toBeCloseTo(shop.qbi + f.qbi, 1);
  });
  it("a net loss carries forward and reduces next year's", () => {
    const res = r(joint(100000, farm(10000, { expenses: 30000 })));
    expect(res.value("carryoversOut").qbiLoss).toBeGreaterThan(0);
    const next = r(joint(100000, { ...farm(50000), carryovers: { qbiLoss: 20000 } }));
    const b = next.value("qbiBusinesses").list[0];
    expect(b.net).toBeCloseTo(b.qbi - 20000, 1);
  });
});

describe("UBIA", () => {
  it("counts property held at year end within the later of 10 years or its recovery period", () => {
    expect(ubiaFor({ kind: "equipment", cost: 10000, placed: "2017-05-01" }, 2026)).toBe(10000);
    expect(ubiaFor({ kind: "equipment", cost: 10000, placed: "2015-05-01" }, 2026)).toBe(0);
    expect(ubiaFor({ kind: "farmBuilding", cost: 10000, placed: "2010-05-01" }, 2026)).toBe(10000);
    expect(ubiaFor({ kind: "equipment", cost: 10000, placed: "2020-05-01", sold: { date: "2026-06-01" } }, 2026)).toBe(0);
  });
});
