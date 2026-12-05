// End to end: a realistic Minnesota household through facts → inputs → both returns.
// The figures were checked by hand against the 2026 tables (see the comments).
import { describe, it, expect } from "vitest";
import { householdInputs } from "../taxes/facts.js";
import { computeReturns } from "../taxes/return.js";

const base = () => ({
  w2s: [
    { owner: "taxpayer", employer: "Co-op", wages: 30000, fedWithheld: 1500, stateWithheld: 1200 },
    { owner: "spouse", employer: "Hospital", wages: 75000, fedWithheld: 6000, stateWithheld: 3500 },
  ],
  paidLeave: [{ owner: "taxpayer", payer: "MN Paid Leave", amount: 12000, kind: "family" }],
  studentLoans: [{ owner: "spouse", servicer: "MOHELA", interest: 2500 }],
  dependents: [{ name: "Sophia", under17: true, daycare: true }],
  dependentCareExpenses: 8000,
});
const run = (facts) => {
  const { inputs } = householdInputs(facts, { filingStatus: "mfj" });
  return computeReturns({ ...inputs, filingStatus: "mfj" }, { status: "mfj" }).chosen;
};

describe("a two-earner household with paid leave, a child and student loans", () => {
  const one = run(base());
  const f = one.federal.result;
  const m = one.minnesota.result;
  it("federal", () => {
    // 105,000 wages + 12,000 paid leave − 2,500 loan interest.
    expect(f.value("agi")).toBe(114500);
    expect(f.value("taxableIncome")).toBe(114500 - 32200);
    // 10% of 24,800 + 12% of the rest, from the tax table's $50 rows.
    expect(Math.abs(f.value("incomeTax") - (2480 + 0.12 * (82300 - 24800)))).toBeLessThan(10);
    // One child: $3,000 of care at 35% (OBBBA), $2,200 child tax credit.
    expect(f.value("dependentCareCredit")).toBe(1050);
    expect(f.value("creditStack").ctc).toBe(2200);
    expect(f.value("refund") - f.value("owed")).toBe(f.value("withholding") - f.value("totalTax"));
  });
  it("Minnesota", () => {
    expect(m.value("agi")).toBe(114500);
    // The working family credit is phased out at this income.
    expect(m.value("childAndWorkingFamily").total).toBe(0);
    expect(m.value("refund") - m.value("owed")).toBeCloseTo(4700 - m.value("totalTax"), 0);
  });
});

describe("the same household with a small farm and a nanny", () => {
  const facts = {
    ...base(),
    farms: [{ owner: "taxpayer", name: "Evans Acres", raised: 20000, expenses: 15000 }],
    householdEmployees: [{ name: "Nanny", wages: 18000 }],
  };
  const plain = run(base()).federal.result;
  const f = run(facts).federal.result;
  it("adds the farm profit and its self-employment tax", () => {
    expect(f.value("agi")).toBeGreaterThan(plain.value("agi"));
    expect(f.value("seTax")).toBeGreaterThan(0);
  });
  it("adds Schedule H for the nanny", () => {
    expect(f.value("householdTax").total).toBeGreaterThan(18000 * 0.15);
    expect(f.value("totalTax")).toBeGreaterThan(plain.value("totalTax") + 18000 * 0.15);
  });
});
