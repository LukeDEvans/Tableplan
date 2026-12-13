// Carryovers year to year (taxes/carryovers.js and the federal rules' carry-outs).
// Each comment shows the arithmetic; worksheets are the 2026 IRS ones named.
import { describe, it, expect } from "vitest";
import { evaluate } from "../taxes/engine.js";
import { dictionary as fed } from "../taxes/rules/federal-2026.js";
import { computeOne, computeReturns } from "../taxes/return.js";
import { carryoversFrom, carriedIn, carryoverLines, anyCarryover } from "../taxes/carryovers.js";
import { householdInputs } from "../taxes/facts.js";

const base = (extra = {}) => ({ filingStatus: "single", taxpayer: { age65: false, blind: false, ssn: true }, dependents: [], w2s: [{ owner: "taxpayer", wages: 50000, fedWithheld: 0 }], ...extra });
const v = (inputs, id) => evaluate(fed, inputs).value(id);

describe("capital loss carryover (Schedule D worksheet)", () => {
  it("short-term loss over $3,000 carries the rest", () => {
    // line 7 −3,000; carry 10,000 − 3,000 = 7,000 short-term
    const out = v(base({ capitalGains: { shortTerm: -10000, longTerm: 0 } }), "capitalLossCarryOut");
    expect(out).toEqual({ shortTerm: 7000, longTerm: 0 });
  });
  it("mixed losses use short-term first", () => {
    // l4 3,000; l5 2,000 → l8 0; l9 5,000 − (0 + 1,000) = 4,000 long-term
    expect(v(base({ capitalGains: { shortTerm: -2000, longTerm: -5000 } }), "capitalLossCarryOut")).toEqual({ shortTerm: 0, longTerm: 4000 });
  });
  it("no taxable income: none of the loss is used up", () => {
    // l1 = −3,000 − 16,100 = −19,100; l3 = 0 → l4 0 → all 10,000 carries
    const i = base({ w2s: [], capitalGains: { shortTerm: -10000, longTerm: 0 } });
    expect(v(i, "capitalLossCarryOut")).toEqual({ shortTerm: 10000, longTerm: 0 });
  });
});

describe("net operating loss", () => {
  it("a carried NOL is limited to 80% of taxable income", () => {
    // 0.8 × (40,000 − 16,100) = 19,120 used; 30,880 carries on
    const i = base({ w2s: [{ owner: "taxpayer", wages: 40000 }], carryovers: { nol: 50000 } });
    expect(v(i, "nolDeduction")).toBe(19120);
    expect(v(i, "agi")).toBe(20880);
    expect(v(i, "carryoversOut").nol).toBe(30880);
  });
  it("the 80% limit counts taxable Social Security and Schedule 1-A as they'd be with no NOL", () => {
    // No NOL: pension 40,000 + SS taxable 22,350 = AGI 62,350; − standard 18,150 (65+) − senior 6,000
    // = 38,200 → limit 0.8 × 38,200 = 30,560 (the old shortcut gave 0.8 × (40,000 − 18,150) = 17,480).
    const i = { ...base({ w2s: [], taxpayer: { age65: true, blind: false, ssn: true } }), retirement: [{ owner: "taxpayer", gross: 40000, taxable: 40000, code: "7" }], socialSecurity: [{ owner: "taxpayer", benefits: 30000 }], carryovers: { nol: 100000 } };
    expect(v(i, "nolDeduction")).toBe(30560);
    expect(v(i, "carryoversOut").nol).toBe(69440);
  });
  it("the 80% limit uses itemized deductions when the return itemizes", () => {
    // No NOL: 120,000 − itemized (30,000 + 6,000 + 7,000 = 43,000) = 77,000 → 0.8 × 77,000 = 61,600
    const i = base({ w2s: [{ owner: "taxpayer", wages: 120000 }], itemized: { mortgageInterest: 30000, realEstateTax: 6000, stateIncomeTax: 7000 }, carryovers: { nol: 200000 } });
    expect(v(i, "nolDeduction")).toBe(61600);
  });
  it("a business loss bigger than other income becomes an NOL", () => {
    // AGI 10,000 − 60,000 (less half of no SE tax) = −50,000 → NOL 50,000
    const i = base({ w2s: [{ owner: "taxpayer", wages: 10000 }], businesses: [{ owner: "taxpayer", income: 0, expenses: 60000 }] });
    expect(v(i, "agi")).toBe(-50000);
    expect(v(i, "carryoversOut").nol).toBe(50000);
  });
  it("business losses over $512,000 jointly are added back and carried", () => {
    // 600,000 − 512,000 = 88,000 added back on Schedule 1 line 8p
    const i = base({ filingStatus: "mfj", spouse: { ssn: true }, w2s: [{ owner: "taxpayer", wages: 900000 }], businesses: [{ owner: "spouse", income: 0, expenses: 600000 }] });
    expect(v(i, "excessBusinessLoss")).toBe(88000);
    expect(v(i, "agi")).toBe(900000 - 600000 + 88000);
    expect(v(i, "carryoversOut").nol).toBe(88000);
  });
});

describe("charity over the AGI limit", () => {
  it("cash over 60% of AGI carries 5 years", () => {
    // AGI 50,000: 60% = 30,000 allowed; 10,000 carries
    const i = base({ itemized: { charityCash: 40000, realEstateTax: 0, mortgageInterest: 0 } });
    expect(v(i, "charityAllowed")).toBe(30000);
    expect(v(i, "carryoversOut").charity).toBe(10000);
  });
  it("a carried gift is used this year when there's room", () => {
    const i = base({ itemized: { charityCash: 1000 }, carryovers: { charity: 4000 } });
    expect(v(i, "charityAllowed")).toBe(5000);
    expect(v(i, "carryoversOut").charity).toBe(0);
  });
});

describe("minimum tax credit (Form 8801)", () => {
  it("is used up to regular tax over tentative minimum tax", () => {
    const i = base({ w2s: [{ owner: "taxpayer", wages: 150000 }], carryovers: { amtCredit: 3000 } });
    const r = evaluate(fed, i);
    const room = r.value("incomeTax") - r.value("tentativeMinimumTax");
    expect(room).toBeGreaterThan(3000);
    expect(r.value("creditStack").amtCredit).toBe(3000);
    expect(r.value("carryoversOut").amtCredit).toBe(0);
  });
  it("AMT from stock options becomes next year's credit", () => {
    const i = base({ w2s: [{ owner: "taxpayer", wages: 150000 }], amtItems: { iso: 200000 } });
    const r = evaluate(fed, i);
    expect(r.value("amt")).toBeGreaterThan(0);
    // credit = AMT × ISO ÷ (ISO + standard deduction added back)
    expect(r.value("carryoversOut").amtCredit).toBeCloseTo(r.value("amt") * 200000 / (200000 + 16100), 1);
  });
});

describe("IRA basis (Form 8606)", () => {
  it("backdoor Roth: an after-tax contribution converted is not taxed", () => {
    const i = base({ w2s: [{ owner: "taxpayer", wages: 200000 }], iraContributions: [{ owner: "taxpayer", traditional: 7500, nondeductible: 7500, covered: true }],
      retirement: [{ owner: "taxpayer", gross: 7500, taxable: 7500, code: "2", ira: true }], iraBasis: { taxpayer: { prior: 0, yearEndValue: 0 } } });
    expect(v(i, "iraDeduction")).toBe(0);
    expect(v(i, "iraTaxable")).toBe(0);
    expect(v(i, "carryoversOut").iraBasis).toEqual({});
  });
  it("pro rata with other IRA money", () => {
    // 7,500 basis × 7,500 ÷ (92,500 + 7,500) = 562.50 tax-free; 6,937.50 basis left
    const i = base({ retirement: [{ owner: "taxpayer", gross: 7500, taxable: 7500, code: "7", ira: true }], iraBasis: { taxpayer: { prior: 7500, yearEndValue: 92500 } } });
    expect(v(i, "iraTaxable")).toBe(6937.5);
    expect(v(i, "carryoversOut").iraBasis).toEqual({ taxpayer: 6937.5 });
  });
  it("a nondeductible contribution with no withdrawal adds to basis", () => {
    const i = base({ w2s: [{ owner: "taxpayer", wages: 200000 }], iraContributions: [{ owner: "taxpayer", traditional: 7500, covered: true }] });
    // covered and over $91,000: nothing deductible → 7,500 basis
    expect(v(i, "carryoversOut").iraBasis).toEqual({ taxpayer: 7500 });
  });
});

describe("carrying between years", () => {
  const last = { carryoversOut: { capitalLoss: { shortTerm: 7000, longTerm: 0 }, passive: 1200, charity: 0, nol: 30880, amtCredit: 0, foreignTax: 0, section179: 0, iraBasis: { spouse: 7500 }, mnBonus: [] } };
  it("fills this year's carry-ins from last year's carry-out", () => {
    const { facts, sources } = carriedIn({}, last);
    expect(facts.capitalLossCarryover).toMatchObject({ shortTerm: 7000, longTerm: 0 });
    expect(facts.carryovers).toMatchObject({ passive: 1200, nol: 30880 });
    expect(facts.iraBasis.spouse.prior).toBe(7500);
    expect(sources["carryovers.nol"]).toBe("lastYear");
  });
  it("a typed value wins", () => {
    const { facts } = carriedIn({ carryovers: { nol: 100 }, capitalLossCarryover: { shortTerm: 1, typed: true } }, last);
    expect(facts.carryovers.nol).toBe(100);
    expect(facts.capitalLossCarryover.shortTerm).toBe(1);
  });
  it("the filed snapshot wins over the working figure", () => {
    const { facts } = carriedIn({}, { ...last, filed: { carryovers: { ...last.carryoversOut, nol: 5 } } });
    expect(facts.carryovers.nol).toBe(5);
  });
  it("householdInputs uses them", () => {
    const { inputs, sources } = householdInputs({ w2s: [{ wages: 40000 }] }, { lastYear: last, filingStatus: "single" });
    expect(inputs.carryovers.nol).toBe(30880);
    expect(inputs.capitalGains.carryoverShort).toBe(7000);
    expect(inputs.passiveCarryover).toBe(1200);
    expect(inputs.iraBasis.spouse.prior).toBe(7500);
    expect(sources["capitalLossCarryover.shortTerm"]).toBe("lastYear");
  });
  it("one year's carry-out round-trips into the next", () => {
    const y1 = computeOne(base({ capitalGains: { shortTerm: -10000, longTerm: 0 } }));
    const out = carryoversFrom(y1);
    expect(out.capitalLoss.shortTerm).toBe(7000);
    expect(anyCarryover(out)).toBe(true);
    const { inputs } = householdInputs({ w2s: [{ wages: 50000 }] }, { lastYear: { carryoversOut: out }, filingStatus: "single" });
    // Next year: 7,000 carried, 3,000 used, 4,000 left
    const y2 = computeOne({ ...inputs, filingStatus: "single" });
    expect(y2.federal.result.value("capitalGainLine")).toBe(-3000);
    expect(carryoversFrom(y2).capitalLoss.shortTerm).toBe(4000);
  });
  it("separate returns add up, and each keeps their own IRA basis", () => {
    const h = base({ spouse: { ssn: true }, w2s: [{ owner: "taxpayer", wages: 60000 }, { owner: "spouse", wages: 200000 }],
      iraContributions: [{ owner: "spouse", traditional: 7500, covered: true }] });
    const r = computeReturns({ ...h, filingStatus: "mfj" }, { status: "mfs" });
    const out = carryoversFrom(r.chosen);
    expect(out.iraBasis).toEqual({ spouse: 7500 });
  });
  it("says what carries in words", () => {
    const lines = carryoverLines({ ...last.carryoversOut, mnBonus: [{ year: 2026, addition: 8000 }] }, { year: 2026 });
    expect(lines.join(" | ")).toMatch(/Capital losses: \$7,000 short-term/);
    expect(lines.join(" | ")).toMatch(/Spouse's after-tax IRA money \(basis\): \$7,500/);
    expect(lines.join(" | ")).toMatch(/Minnesota depreciation still to subtract: \$8,000/);
  });
});

describe("charity over the AGI limits (Pub. 526 worksheet 2 order)", () => {
  const giver = (itemized, carryovers = {}) => base({ w2s: [{ owner: "taxpayer", wages: 100000 }], itemized: { mortgageInterest: 20000, ...itemized }, carryovers });
  it("cash comes first, and the non-cash limit is 50% of AGI less the cash deducted", () => {
    // AGI 100,000: cash 50,000 ≤ 60,000 all deducted; non-cash room 50,000 − 50,000 = 0 → 30,000 carries
    const i = giver({ charityCash: 50000, charityNonCash: 30000 });
    expect(v(i, "charityAllowed")).toBe(50000);
    expect(v(i, "carryoversOut")).toMatchObject({ charity: 0, charityNonCash: 30000 });
  });
  it("a non-cash gift carried in stays under the 50% limit", () => {
    // cash 20,000; non-cash room 50,000 − 20,000 = 30,000; carried non-cash 40,000 → 30,000 used, 10,000 on
    const i = giver({ charityCash: 20000 }, { charityNonCash: 40000 });
    expect(v(i, "charityAllowed")).toBe(50000);
    expect(v(i, "carryoversOut")).toMatchObject({ charity: 0, charityNonCash: 10000 });
  });
  it("carried cash is used after this year's cash, up to 60%", () => {
    // this year 45,000; carried 25,000 → 15,000 fits under 60,000, 10,000 carries on as cash
    const i = giver({ charityCash: 45000 }, { charity: 25000 });
    expect(v(i, "charityAllowed")).toBe(60000);
    expect(v(i, "carryoversOut")).toMatchObject({ charity: 10000, charityNonCash: 0 });
  });
});
