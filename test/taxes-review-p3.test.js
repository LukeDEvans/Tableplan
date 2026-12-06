// The second review's small items (ISSUES.md P3, 2026-12-05).
import { describe, it, expect } from "vitest";
import { evaluate } from "../taxes/engine.js";
import { dictionary as fed } from "../taxes/rules/federal-2026.js";
import { householdInputs } from "../taxes/facts.js";
import { readingToFacts } from "../taxes/read.js";
const applyReading = (f, kind, reading, opts) => readingToFacts(f, kind, { reading, confidence: "high" }, opts);
import { diagnose } from "../taxes/diagnostics.js";
import { carryoversFrom } from "../taxes/carryovers.js";
import { computeReturns } from "../taxes/return.js";

const base = (x = {}) => ({ filingStatus: "mfj", taxpayer: { ssn: true }, spouse: { ssn: true }, dependents: [], w2s: [{ owner: "taxpayer", wages: 80000 }], ...x });

describe("1099-PATR", () => {
  it("box 7 sets the patron cut; no box 7 estimates from the co-op money", () => {
    const farm = (extra) => ({ owner: "taxpayer", raised: 100000, coop: 50000, wagesPaid: 0, ...extra });
    const est = evaluate(fed, base({ farms: [farm({})], w2s: [] })).value("qbiBusinesses").list[0].coopShare;
    const box7 = evaluate(fed, base({ farms: [farm({ qualifiedPayments: 15000 })], w2s: [] })).value("qbiBusinesses").list[0].coopShare;
    expect(est).toBeCloseTo(50000 / 150000, 3);
    expect(box7).toBeCloseTo(15000 / 150000, 3);
  });
  it("an empty form doesn't start a farm card; a real one does, and gets a second look", () => {
    const empty = applyReading({}, "1099-PATR", { payer: "Co-op", patronage: 0, nonpatronage: 0, perUnit: 0, withheld: 0, deduction199Ag: 0, qualifiedPayments: 0 }, { docId: "d1" });
    expect(empty.farms || []).toHaveLength(0);
    const f = applyReading({}, "1099-PATR", { payer: "Co-op", patronage: 400, withheld: 0, deduction199Ag: 0, qualifiedPayments: 400 }, { docId: "d2" });
    expect(f.farms).toHaveLength(1);
    const { inputs } = householdInputs(f, { filingStatus: "single" });
    expect(inputs.farms[0].qualifiedPayments).toBe(400);
    expect(diagnose({ facts: f, inputs, one: null, status: "single" }).some((c) => c.id === "farm-from-coop-0")).toBe(true);
  });
});

describe("AMT compares with line 16, Form 8814 included", () => {
  it("the child's tax is in the regular tax", () => {
    const kid = base({ childInvestments: [{ name: "K", interest: 6000 }] });
    const r = evaluate(fed, kid);
    expect(r.value("form8814").tax).toBeGreaterThan(0);
    // Regular tax counted for AMT is at least incomeTax + the 8814 tax, so no AMT here.
    expect(r.value("amt")).toBe(0);
  });
});

describe("NIIT: rentals", () => {
  it("rental income and rental recapture are investment income", () => {
    const i = base({ w2s: [{ owner: "taxpayer", wages: 300000 }],
      rentals: [{ owner: "taxpayer", rents: 30000, expenses: 10000 }],
      assets: [{ kind: "rentalBuilding", cost: 0, placed: "2020-01-01", activity: "rental:0" }, { kind: "equipment", cost: 10000, placed: "2024-03-01", method: "bonus", activity: "rental:0", sold: { date: "2026-05-01", price: 8000 } }] });
    const r = evaluate(fed, i);
    expect(r.value("assetSales").rentalOrdinary).toBeGreaterThan(0);
    const noRental = evaluate(fed, base({ w2s: [{ owner: "taxpayer", wages: 300000 }], interest: [] }));
    expect(r.value("niit")).toBeGreaterThan(noRental.value("niit") + 0.038 * 15000);
  });
});

describe("foreign tax and adoption carryovers expire", () => {
  it("drops years past the limit and carries the rest with their years", () => {
    const r = evaluate(fed, base({ carryovers: { adoption: 3000, adoptionYears: [{ year: 2020, amount: 1000 }, { year: 2023, amount: 2000 }], foreignTax: 500, foreignTaxYears: [{ year: 2015, amount: 200 }, { year: 2020, amount: 300 }] } }));
    const v = r.value("carryVintages");
    expect(v.adoption.total).toBe(2000);      // 2020 + 5 = 2025, gone in 2026
    expect(v.foreignTax.total).toBe(300);     // 2015 + 10 = 2025, gone
    expect(r.value("notCovered")).toContain("carryoverExpired");
    const out = r.value("carryoversOut");
    expect(out.adoptionYears.every((x) => x.year >= 2021)).toBe(true);
  });
  it("a new adoption credit not used is carried with this year", () => {
    const r = evaluate(fed, base({ w2s: [{ owner: "taxpayer", wages: 30000 }], adoptions: [{ expenses: 17000 }] }));
    const out = r.value("carryoversOut");
    expect(out.adoption).toBeGreaterThan(0);
    expect(out.adoptionYears.at(-1).year).toBe(2026);
  });
  it("separate returns merge the years", () => {
    const h = { ...base({ w2s: [{ owner: "taxpayer", wages: 20000 }, { owner: "spouse", wages: 20000 }] }), carryovers: { adoption: 2000, adoptionYears: [{ year: 2024, amount: 2000 }] } };
    const sep = computeReturns(h, { status: "mfs" }).separate;
    const c = carryoversFrom({ taxpayer: sep.taxpayer, spouse: sep.spouse });
    expect(c.adoptionYears[0].year).toBe(2024);
  });
});
