import { describe, it, expect } from "vitest";
import { rapMonthly, ibrMonthly, paymentByStatus } from "../taxes/loans.js";
import { householdInputs } from "../taxes/facts.js";
import { computeOne, computeReturns } from "../taxes/return.js";

describe("student loan payments (RAP / IBR)", () => {
  it("RAP tiers, $50 per dependent, $10 minimum", () => {
    expect(rapMonthly({ agi: 8000 })).toBe(10);
    expect(rapMonthly({ agi: 60000 })).toBe(250);            // 5% × 60,000 / 12
    expect(rapMonthly({ agi: 60000, dependents: 1 })).toBe(200);
    expect(rapMonthly({ agi: 150000, dependents: 2 })).toBe(1150); // 10% → 1,250 − 100
    expect(rapMonthly({ agi: 15000, dependents: 1 })).toBe(10);
  });
  it("IBR: 10% over 150% of the poverty line", () => {
    // family of 3: 1.5 × (15,650 + 11,000) = 39,975; (80,000 − 39,975) × 10% / 12 = 333.54
    expect(ibrMonthly({ agi: 80000, familySize: 3 })).toBe(333.54);
  });
  it("separately, only the borrower's income counts", () => {
    const p = paymentByStatus({ owner: "spouse", plan: "rap" }, { joint: { agi: 140000, dependents: 1, balances: { spouse: 200000 } }, separate: { agi: 70000, dependents: 0 } });
    expect(p).toEqual({ joint: 1116.67, separate: 350 }); // 10% of 140,000 − $50; 6% of 70,000
  });
});

describe("Minnesota student loan credit (M1SLC)", () => {
  const run = (saved, status) => computeOne(householdInputs(saved, { filingStatus: status }).inputs);
  it("payments over 10% of AGI above $10,000, capped at $500 per person", () => {
    // AGI 39,100 (after the $900 interest deduction) → 10% × 29,100 = 2,910; payments 3,400 → 490
    const r = run({ w2s: [{ wages: 40000 }], studentLoans: [{ payments: 3400, interest: 900, originalAmount: 60000 }] }, "single").minnesota.result;
    expect(r.value("studentLoanCredit")).toBe(490);
    const both = run({ w2s: [{ wages: 30000 }, { owner: "spouse", wages: 10000 }], studentLoans: [{ payments: 5000, interest: 900, originalAmount: 60000 }, { owner: "spouse", payments: 4000, interest: 2000, originalAmount: 200000 }] }, "mfj").minnesota.result;
    expect(both.value("studentLoanCredit")).toBe(1000); // 500 each
  });
  it("forgiveness: PSLF isn't income, income-driven forgiveness is", () => {
    const pslf = run({ w2s: [{ wages: 60000 }], studentLoans: [{ forgiven: 50000, forgivenTaxFree: true }] }, "single").federal.result;
    expect(pslf.value("cancelledDebtIncome")).toBe(0);
    const idr = run({ w2s: [{ wages: 60000 }], studentLoans: [{ forgiven: 50000 }] }, "single").federal.result;
    expect(idr.value("cancelledDebtIncome")).toBe(50000);
  });
  it("the interest deduction reads the loans list", () => {
    const r = run({ w2s: [{ wages: 60000 }], studentLoans: [{ interest: 1800 }, { owner: "spouse", interest: 1500 }] }, "single").federal.result;
    expect(r.value("studentLoanDeduction")).toBe(2500);
  });
});
