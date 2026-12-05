import { describe, it, expect } from "vitest";
import { underpaymentPenalty, requiredAnnualPayment, nextYearEstimates, w4Extra, paychecksLeft, payingDuringYear } from "../taxes/estimates.js";
import { householdInputs } from "../taxes/facts.js";
import { computeOne } from "../taxes/return.js";

describe("estimated tax and the underpayment penalty (2026)", () => {
  it("required annual payment: smaller of 90% now and 100%/110% of last year", () => {
    expect(requiredAnnualPayment({ tax: 10000, priorTax: 9000, priorAgi: 100000 })).toBe(9000);
    expect(requiredAnnualPayment({ tax: 10000, priorTax: 8500, priorAgi: 200000 })).toBe(9000);   // 110% = 9,350 > 9,000
    expect(requiredAnnualPayment({ tax: 10000, priorTax: 8000, priorAgi: 200000 })).toBe(8800);
    expect(requiredAnnualPayment({ tax: 10000, priorTax: 8000, priorAgi: 80000, filingStatus: "mfs" })).toBe(8800);
    expect(requiredAnnualPayment({ tax: 10000 })).toBe(9000);
  });
  it("Form 2210 regular method, worked by hand", () => {
    // 2,250 due each quarter, 1,000 withheld each. Shortfall 1,250 for 61 days at 6%,
    // 2,500 × 92 days at 6%, 3,750 × 108 days at 6% + 14 days at 8%, 5,000 × 90 days at 8%:
    // 12.53 + 37.81 + 66.58 + 11.51 + 98.63 = 227.06
    expect(underpaymentPenalty({ tax: 10000, withholding: 4000, priorTax: 9000, priorAgi: 100000 })).toMatchObject({ penalty: 227, required: 9000 });
  });
  it("no penalty under the floor, with no tax last year, or once safe", () => {
    expect(underpaymentPenalty({ tax: 10000, withholding: 9100 }).reason).toBe("under-floor");
    expect(underpaymentPenalty({ tax: 10000, withholding: 0, priorTax: 0, priorAgi: 50000 }).penalty).toBe(0);
    expect(underpaymentPenalty({ tax: 10000, withholding: 4000, estimated: 5000, priorTax: 9000 }).penalty).toBe(0);
    expect(underpaymentPenalty({ jurisdiction: "minnesota", tax: 3000, withholding: 2600 }).reason).toBe("under-floor");
  });
  it("dated estimated payments count from when they're made", () => {
    // all 5,000 paid on January 15: quarters 1–3 short until then
    const late = underpaymentPenalty({ tax: 10000, withholding: 4000, estimatedDated: [{ date: "2027-01-15", amount: 5000 }], priorTax: 9000 });
    expect(late.penalty).toBe(128); // 12.53 + 37.81 + 66.58 + 11.51 = 128.43
  });
  it("next year's estimates, the W-4 and paychecks left", () => {
    expect(nextYearEstimates({ tax: 10000, agi: 160000, withholding: 6000 })).toMatchObject({ target: 11000, each: 1250 });
    expect(w4Extra({ net: -1300, paychecksLeft: 13 })).toBe(100);
    expect(paychecksLeft(new Date("2026-07-01T12:00:00Z"), "biweekly")).toBe(13); // 26 × 183/364
  });
  it("puts it together for a return", () => {
    const one = computeOne(householdInputs({ w2s: [{ wages: 120000, fedWithheld: 5000, stateWithheld: 3000 }] }, { filingStatus: "single" }).inputs);
    const pay = payingDuringYear(one, { prior: { federalTax: 15000, agi: 110000, mnTax: 6000 }, filingStatus: "single", today: new Date("2026-07-01T12:00:00Z") });
    expect(pay.fedTax).toBeGreaterThan(10000);
    expect(pay.federal.penalty).toBeGreaterThan(0);
    expect(pay.w4.federal).toBeGreaterThan(0);
    expect(pay.minnesota.penalty).toBeGreaterThan(0);
  });
});

describe("next quarterly payment for the self-employed", () => {
  it("splits what's left over the remaining due dates", () => {
    const one = computeOne(householdInputs({ businesses: [{ income: 60000 }] }, { filingStatus: "single" }).inputs);
    const pay = payingDuringYear(one, { filingStatus: "single", today: new Date("2026-08-01T12:00:00Z") });
    expect(pay.installment.date).toBe("2026-09-15");
    // two installments left, nothing paid: 90% of the tax / 2
    expect(pay.installment.amount).toBe(Math.ceil(0.9 * pay.fedTax / 2));
  });
});
