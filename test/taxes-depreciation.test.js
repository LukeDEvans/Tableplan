// Depreciation (Form 4562), selling business property (Form 4797) and Minnesota's
// bonus add-back. Percentages are Pub. 946 table A-1; comments show the arithmetic.
import { describe, it, expect } from "vitest";
import { evaluate } from "../taxes/engine.js";
import { dictionary as fed, qdcgTax, qdcgTaxWith1250, ordinaryTax } from "../taxes/rules/federal-2026.js";
import { computeOne, computeReturns } from "../taxes/return.js";
import { schedule, depreciationFor, salesSummary, bonusRate, assetsForYear } from "../taxes/depreciation.js";
import { householdInputs } from "../taxes/facts.js";
import { carryoversFrom, adoptFromLastYear } from "../taxes/carryovers.js";
import { returnForms } from "../taxes/forms.js";

const base = (extra = {}) => ({ filingStatus: "single", taxpayer: { ssn: true }, dependents: [], w2s: [{ owner: "taxpayer", wages: 60000 }], ...extra });
const v = (inputs, id) => evaluate(fed, inputs).value(id);

describe("schedules", () => {
  it("7-year farm machinery, electing out of bonus: 14.29% then 24.49%", () => {
    const s = schedule({ kind: "farmMachinery", cost: 100000, placed: "2026-05-01", method: "macrs" });
    expect(s[2026].total).toBe(14290);
    expect(s[2027].total).toBe(24490);
    expect(Object.values(s).reduce((t, e) => t + e.total, 0)).toBeCloseTo(100000, 0);
  });
  it("bonus is 100% after Jan 19, 2025 (the default)", () => {
    expect(bonusRate("2026-03-01")).toBe(1);
    expect(bonusRate("2025-01-10")).toBe(0.4);
    expect(schedule({ kind: "equipment", cost: 8000, placed: "2026-03-01" })[2026]).toMatchObject({ bonus: 8000, total: 8000 });
  });
  it("a 20-year farm building uses 150% declining balance: 3.75%", () => {
    expect(schedule({ kind: "farmBuilding", cost: 200000, placed: "2026-06-01", method: "macrs" })[2026].total).toBe(7500);
  });
  it("a rental house: 27.5-year mid-month", () => {
    // 275,000 ÷ 27.5 = 10,000 a year; placed in January: 11.5 months → 9,583.33
    const s = schedule({ kind: "residential", cost: 275000, placed: "2026-01-15" });
    expect(s[2026].total).toBeCloseTo(9583.33, 2);
    expect(s[2027].total).toBe(10000);
  });
  it("business use share", () => {
    expect(schedule({ kind: "computer", cost: 2000, placed: "2026-01-05", businessPct: 60 })[2026].total).toBe(1200);
  });
  it("a car is capped: $20,300 the first year with bonus, then the table on what's left", () => {
    // 40,000 car: year 1 cap 20,300; year 2 = 32% × 19,700 = 6,304
    const s = schedule({ kind: "car", cost: 40000, placed: "2026-03-01" });
    expect(s[2026].total).toBe(20300);
    expect(s[2027].total).toBe(6304);
  });
  it("a 2024 car with 60% bonus: 2024's caps, and later years use the table on cost less bonus", () => {
    // 40,000: bonus 24,000 + 20% × 16,000 = 27,200 → 2024 cap 20,400; year 2 = 32% × 16,000 = 5,120
    // (not 32% × 19,600 as the 100%-bonus safe harbor would give); 2030 takes the 6,800 left (cap 7,160)
    const s = schedule({ kind: "car", cost: 40000, placed: "2024-03-01" });
    expect(s[2024]).toMatchObject({ bonus: 20400, total: 20400 });
    expect(s[2025].total).toBe(5120);
    expect(s[2030].total).toBe(6800);
  });
  it("a car placed before 2024 keeps its own year's caps", () => {
    // 2021, 100% bonus: cap 18,200; year 2 = 32% × 1,800 = 576
    const s = schedule({ kind: "car", cost: 20000, placed: "2021-05-01" });
    expect(s[2021].total).toBe(18200);
    expect(s[2022].total).toBe(576);
  });
  it("a car used 50% or less for business: straight line, no bonus", () => {
    // 30,000 × 40% = 12,000 basis; 10% the first year = 1,200
    const s = schedule({ kind: "car", cost: 30000, placed: "2026-03-01", businessPct: 40 });
    expect(s[2026]).toMatchObject({ bonus: 0, total: 1200 });
  });
  it("a heavy SUV's §179 is capped at $32,000; bonus takes the rest", () => {
    const s = schedule({ kind: "heavySuv", cost: 70000, placed: "2026-02-01", method: "179" });
    expect(s[2026]).toMatchObject({ s179: 32000, bonus: 38000, total: 70000 });
  });
  it("the year it's sold gets half a year", () => {
    const s = schedule({ kind: "equipment", cost: 10000, placed: "2025-06-01", method: "macrs", sold: { date: "2026-08-01", price: 9000 } });
    expect(s[2026].total).toBeCloseTo(2449 / 2, 2);
  });
});

describe("selling (Form 4797)", () => {
  it("equipment: gain up to the depreciation taken is ordinary", () => {
    // 10,000 tractor, all bonus in 2025 → basis 0; sold 2026 for 6,000 → 6,000 ordinary recapture
    const d = depreciationFor([{ kind: "farmMachinery", cost: 10000, placed: "2025-03-01", sold: { date: "2026-09-01", price: 6000 }, activity: "farm:0" }], 2026);
    expect(d.sales[0]).toMatchObject({ gain: 6000, ordinary: 6000, section1231: 0 });
    // Recapture is ordinary income — never in investment income, so nothing to take back for NIIT.
    expect(salesSummary(d.sales)).toMatchObject({ ordinary: 6000, longTerm: 0, activeGain: 0 });
  });
  it("a building: depreciation taken is unrecaptured §1250 gain (25% max)", () => {
    const sale = depreciationFor([{ kind: "residential", cost: 275000, placed: "2020-01-15", sold: { date: "2026-07-01", price: 350000 }, activity: "rental:0" }], 2026).sales[0];
    expect(sale.unrecaptured1250).toBeGreaterThan(60000);
    expect(sale.section1231).toBeCloseTo(sale.gain, 2);
    expect(salesSummary([sale])).toMatchObject({ ordinary: 0, activeGain: 0 });
  });
  it("a net §1231 loss is ordinary", () => {
    const d = depreciationFor([{ kind: "equipment", cost: 10000, placed: "2024-01-05", method: "macrs", sold: { date: "2026-06-01", price: 1000 } }], 2026);
    expect(d.sales[0].section1231).toBeLessThan(0);
    expect(salesSummary(d.sales).ordinary).toBeLessThan(0);
  });
  it("25% cap: in the 32% bracket the §1250 part costs 25%, not 32%", () => {
    // 250,000 taxable, 50,000 of it unrecaptured §1250 gain (all of the preferential income)
    const asOrdinary = ordinaryTax(250000, "single");
    const t = qdcgTaxWith1250(250000, 50000, 50000, "single");
    expect(t).toBeLessThan(asOrdinary);
    expect(t).toBeGreaterThan(qdcgTax(250000, 50000, "single"));
    // 200,000–201,775 at 24% stays; 201,775–250,000 at 32% → 25%: saves 48,225 × 7%
    expect(t).toBeCloseTo(asOrdinary - 48225 * 0.07, 0);
  });
});

describe("on the return", () => {
  it("depreciation lowers the business profit and SE tax", () => {
    const i = base({ businesses: [{ owner: "taxpayer", income: 50000, expenses: 10000 }], assets: [{ kind: "computer", cost: 3000, placed: "2026-02-01", activity: "business:0" }] });
    const r = evaluate(fed, i);
    expect(r.value("businessIncome")).toBe(37000);
  });
  it("§179 is limited to income from work; the rest carries", () => {
    // no wages; business 20,000 before §179; 50,000 elected → 20,000 now, 30,000 carries
    const i = base({ w2s: [], businesses: [{ owner: "taxpayer", income: 20000, expenses: 0 }], assets: [{ kind: "equipment", cost: 50000, placed: "2026-02-01", method: "179", activity: "business:0" }] });
    const r = evaluate(fed, i);
    expect(r.value("section179")).toMatchObject({ allowed: 20000, carryOut: 30000 });
    expect(r.value("businessIncome")).toBe(0);
    expect(r.value("carryoversOut").section179).toBe(30000);
  });
  it("wages count toward the §179 limit", () => {
    const i = base({ businesses: [{ owner: "taxpayer", income: 5000 }], assets: [{ kind: "equipment", cost: 20000, placed: "2026-02-01", method: "179", activity: "business:0" }] });
    expect(v(i, "section179").allowed).toBe(20000);
    expect(v(i, "businessIncome")).toBe(-15000);
  });
  it("rental depreciation goes on Schedule E", () => {
    const i = base({ rentals: [{ owner: "taxpayer", rents: 24000, expenses: 8000, active: true }], assets: [{ kind: "residential", cost: 275000, placed: "2026-01-15", activity: "rental:0" }] });
    expect(v(i, "rentalNet")).toBeCloseTo(24000 - 8000 - 9583.33, 1);
  });
  it("equipment sale recapture is ordinary income (Schedule 1 line 4), not SE income", () => {
    const i = base({ businesses: [{ owner: "taxpayer", income: 30000 }], assets: [{ kind: "equipment", cost: 10000, placed: "2025-03-01", sold: { date: "2026-09-01", price: 6000 }, activity: "business:0" }] });
    const r = evaluate(fed, i);
    expect(r.value("otherGains")).toBe(6000);
    expect(r.value("seTax")).toBeCloseTo(30000 * 0.9235 * 0.153, 0);
  });
});

describe("Minnesota bonus add-back (M1MB)", () => {
  it("adds back 80% of bonus and subtracts a fifth of earlier years'", () => {
    const h = base({ businesses: [{ owner: "taxpayer", income: 50000 }], assets: [{ kind: "equipment", cost: 10000, placed: "2026-02-01", activity: "business:0" }], mn: { bonusHistory: [{ year: 2025, addition: 5000 }] } });
    const one = computeOne(h);
    const mn = one.minnesota.result;
    expect(mn.value("bonusAddition")).toBe(8000);
    expect(mn.value("bonusSubtraction")).toBe(1000);
    expect(mn.value("bonusCarryOut")).toEqual([{ year: 2025, addition: 5000 }, { year: 2026, addition: 8000 }]);
    expect(carryoversFrom(one).mnBonus).toEqual([{ year: 2025, addition: 5000 }, { year: 2026, addition: 8000 }]);
  });
  it("householdInputs reads the history carried from last year", () => {
    const { inputs } = householdInputs({ w2s: [{ wages: 1 }] }, { lastYear: { carryoversOut: { mnBonus: [{ year: 2025, addition: 4000 }] } } });
    expect(inputs.mn.bonusHistory).toEqual([{ year: 2025, addition: 4000 }]);
  });
});

describe("separate returns and next year", () => {
  it("an asset goes with its business's owner, and indexes are remapped", () => {
    const h = base({ spouse: { ssn: true }, w2s: [{ owner: "taxpayer", wages: 60000 }, { owner: "spouse", wages: 90000 }],
      businesses: [{ owner: "spouse", income: 10000 }, { owner: "taxpayer", income: 20000 }],
      assets: [{ kind: "computer", cost: 2000, placed: "2026-02-01", activity: "business:1" }] });
    const r = computeReturns({ ...h, filingStatus: "mfj" }, { status: "mfs" });
    expect(r.separate.taxpayer.federal.result.value("businessIncome")).toBe(18000);
    expect(r.separate.spouse.federal.result.value("businessIncome")).toBe(10000);
  });
  it("next year keeps what's still owned", () => {
    const list = [{ kind: "equipment", placed: "2024-01-01", cost: 1, sold: { date: "2025-05-01", price: 1 } }, { kind: "equipment", placed: "2025-01-01", cost: 1 }];
    expect(assetsForYear(list, 2026)).toHaveLength(1);
    const adopted = adoptFromLastYear({}, { assets: list, businesses: [{ name: "Acre Farm Supply", income: 5000, owner: "spouse" }] }, 2026);
    expect(adopted.assets).toHaveLength(1);
    expect(adopted.businesses[0]).toMatchObject({ name: "Acre Farm Supply", owner: "spouse", fromLastYear: true });
    expect(adopted.businesses[0].income).toBeUndefined();
    expect(adoptFromLastYear({ assets: [{}] , businesses: [{}] }, { assets: list, businesses: [{ name: "x" }] }, 2026)).toBeNull();
  });
});

describe("line by line", () => {
  it("lists Form 4562, Form 4797 and Schedule M1MB", () => {
    const one = computeOne(base({ businesses: [{ owner: "taxpayer", income: 30000 }], assets: [
      { kind: "equipment", cost: 10000, placed: "2026-03-01", activity: "business:0" },
      { kind: "equipment", cost: 10000, placed: "2025-03-01", sold: { date: "2026-09-01", price: 6000 }, activity: "business:0" },
    ] }));
    const forms = returnForms(one).map((f) => f.form);
    expect(forms).toEqual(expect.arrayContaining(["4562", "4797", "M1MB"]));
  });
});
