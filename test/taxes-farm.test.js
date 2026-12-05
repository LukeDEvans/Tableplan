// Farming (Schedule F, the farm optional method, Form 943 workers, the farmers'
// estimated tax rule) and household workers (Schedule H). Comments show the arithmetic.
import { describe, it, expect } from "vitest";
import { evaluate } from "../taxes/engine.js";
import { dictionary as fed } from "../taxes/rules/federal-2026.js";
import { computeOne } from "../taxes/return.js";
import { householdInputs } from "../taxes/facts.js";
import { underpaymentPenalty, requiredAnnualPayment } from "../taxes/estimates.js";
import { carryoversFrom } from "../taxes/carryovers.js";
import { returnForms } from "../taxes/forms.js";

const base = (extra = {}) => ({ filingStatus: "single", taxpayer: { ssn: true }, dependents: [], w2s: [{ owner: "taxpayer", wages: 40000 }], ...extra });
const v = (inputs, id) => evaluate(fed, inputs).value(id);

describe("Schedule F", () => {
  it("gross income lines 1–8 less expenses", () => {
    // 1a−1b 3,000 + raised 60,000 + co-op 2,000 + program 5,000 + custom hire 4,000 = 74,000; expenses 50,000
    const i = base({ farms: [{ owner: "taxpayer", resaleSales: 10000, resaleCost: 7000, raised: 60000, coop: 2000, agPayments: 5000, customHire: 4000, expenses: 50000 }] });
    const r = evaluate(fed, i);
    expect(r.value("scheduleFs")[0]).toMatchObject({ gross: 74000, profit: 24000 });
    expect(r.value("farmIncome")).toBe(24000);
    expect(r.value("seTax")).toBeCloseTo(24000 * 0.9235 * 0.153, 1);
    expect(r.value("qbi")).toBeCloseTo(24000 - r.value("halfSeTax"), 1);
  });
  it("conservation is limited to 25% of gross; the rest carries", () => {
    const i = base({ farms: [{ raised: 40000, expenses: 10000, conservation: 15000 }] });
    const r = evaluate(fed, i);
    expect(r.value("scheduleFs")[0]).toMatchObject({ conservation: 10000, conservationOver: 5000, profit: 20000 });
    expect(r.value("carryoversOut").conservation).toBe(5000);
  });
  it("crop insurance put off to next year comes back in", () => {
    const y1 = base({ farms: [{ raised: 30000, cropInsurance: 20000, cropDeferred: 20000 }] });
    expect(v(y1, "scheduleFs")[0].gross).toBe(30000);
    const out = carryoversFrom(computeOne(y1));
    expect(out.cropInsurance).toBe(20000);
    const { inputs } = householdInputs({ w2s: [{ wages: 40000 }], farms: [{ name: "Home place", raised: 10000 }] }, { lastYear: { carryoversOut: out }, filingStatus: "single" });
    expect(v({ ...inputs, filingStatus: "single" }, "scheduleFs")[0].gross).toBe(30000);
  });
  it("farm optional method: ⅔ of gross, up to $7,560, for Social Security", () => {
    // gross 9,000, loss → optional 6,000 net earnings; SE tax 6,000 × 15.3% = 918
    const i = base({ w2s: [], farms: [{ raised: 9000, expenses: 12000, optionalSE: true }] });
    const p = v(i, "selfEmploymentByPerson").taxpayer;
    expect(p.optionalUsed).toBe(true);
    expect(p.optional).toBe(6000);
    expect(p.seTax).toBeCloseTo(918, 1);
  });
  it("farm machinery depreciation and §179 go on Schedule F", () => {
    const i = base({ farms: [{ raised: 100000, expenses: 20000 }], assets: [{ kind: "farmMachinery", cost: 50000, placed: "2026-04-01", activity: "farm:0", method: "179" }] });
    expect(v(i, "farmIncome")).toBe(30000);
  });
});

describe("farm workers (Form 943)", () => {
  it("$2,500 total puts every worker under Social Security and Medicare; wages and the employer half are expenses", () => {
    // 2,000 + 1,000 = 3,000 ≥ 2,500 → 3,000 × 7.65% = 229.50 each side
    const i = base({ farms: [{ raised: 50000, workers: [{ name: "A", wages: 2000 }, { name: "B", wages: 1000 }] }] });
    const r = evaluate(fed, i);
    expect(r.value("farmPayroll")[0]).toMatchObject({ wages: 3000, employerFica: 229.5 });
    expect(r.value("scheduleFs")[0].profit).toBeCloseTo(50000 - 3000 - 229.5, 2);
  });
  it("your own child under 18 is exempt", () => {
    const i = base({ farms: [{ raised: 50000, workers: [{ name: "Kid", wages: 4000, ownChildUnder18: true }] }] });
    expect(v(i, "farmPayroll")[0].employerFica).toBe(0);
  });
  it("one worker under $150 when the farm pays under $2,500 isn't covered", () => {
    const i = base({ farms: [{ raised: 50000, workers: [{ name: "A", wages: 100 }, { name: "B", wages: 1000 }] }] });
    expect(v(i, "farmPayroll")[0].ficaWages).toBe(1000);
  });
});

describe("Schedule H (household workers)", () => {
  it("a nanny paid $20,000: 15.3% Social Security and Medicare, FUTA on $7,000", () => {
    // 20,000 × 15.3% = 3,060; 7,000 × 0.6% = 42
    const i = base({ householdEmployees: [{ name: "Nanny", wages: 20000, withheld: 0 }] });
    const r = evaluate(fed, i);
    expect(r.value("householdTax")).toMatchObject({ fica: 3060, futa: 42, total: 3102 });
    expect(r.value("otherTaxes")).toBe(3102);
  });
  it("under $3,000: no Social Security, but FUTA once $1,000 in a quarter", () => {
    expect(v(base({ householdEmployees: [{ name: "Sitter", wages: 2500 }] }), "householdTax")).toMatchObject({ fica: 0, futa: 15 });
  });
  it("your parent or child under 21 isn't covered", () => {
    expect(v(base({ householdEmployees: [{ name: "Grandma", wages: 10000, exempt: "parent" }] }), "householdTax").total).toBe(0);
  });
  it("income tax withheld is passed through", () => {
    expect(v(base({ householdEmployees: [{ name: "N", wages: 10000, withheld: 500 }] }), "householdTax").total).toBe(1530 + 42 + 500);
  });
});

describe("farmers' estimated tax", () => {
  it("two-thirds of gross income from farming", () => {
    expect(v(base({ w2s: [{ wages: 10000 }], farms: [{ raised: 80000, expenses: 40000 }] }), "farmGrossShare")).toBeCloseTo(80000 / 90000, 2);
  });
  it("one payment by January 15 of ⅔ of the tax", () => {
    expect(requiredAnnualPayment({ tax: 9000, priorTax: null, farmer: true })).toBe(6000);
    // Paid 6,000 on Jan 15: no penalty
    expect(underpaymentPenalty({ tax: 9000, estimatedDated: [{ date: "2027-01-15", amount: 6000 }], farmer: true }).penalty).toBe(0);
    // The same payment from someone who isn't a farmer owes a penalty for the earlier quarters
    expect(underpaymentPenalty({ tax: 9000, estimatedDated: [{ date: "2027-01-15", amount: 6000 }] }).penalty).toBeGreaterThan(0);
  });
});

describe("line by line", () => {
  it("lists Schedule F, Form 943 and Schedule H", () => {
    const one = computeOne(base({ farms: [{ name: "Home place", raised: 50000, workers: [{ name: "A", wages: 3000 }] }], householdEmployees: [{ name: "N", wages: 5000 }] }));
    const forms = returnForms(one).map((f) => f.form);
    expect(forms).toEqual(expect.arrayContaining(["Schedule F", "943", "Schedule H"]));
  });
});
