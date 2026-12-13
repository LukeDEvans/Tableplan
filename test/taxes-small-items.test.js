// Smaller items: Form 8814 / 8615 (a child's investment income), the adoption credit and
// foreign tax credit carried forward, Minnesota AMT (M1MT).
import { describe, it, expect } from "vitest";
import { evaluate } from "../taxes/engine.js";
import { dictionary as fed, P as FP } from "../taxes/rules/federal-2026.js";
import { computeOne } from "../taxes/return.js";
import { form8814, form8615 } from "../taxes/kiddie.js";
import { householdInputs } from "../taxes/facts.js";

const base = (extra = {}) => ({ filingStatus: "mfj", taxpayer: { ssn: true }, spouse: { ssn: true }, dependents: [], w2s: [{ owner: "taxpayer", wages: 120000 }], ...extra });

describe("a child's investment income", () => {
  it("Form 8814: free to $1,350, 10% on the next $1,350, the rest on your return", () => {
    // 4,000 of interest: tax 135; 1,300 added to the parents' income
    expect(form8814({ interest: 4000 })).toMatchObject({ eligible: true, tax: 135, included: 1300, ordinaryPart: 1300 });
    expect(form8814({ interest: 2000 })).toMatchObject({ tax: 65, included: 0 });
    expect(form8814({ interest: 14000 }).eligible).toBe(false);
  });
  it("qualified dividends keep their rate on the parents' return", () => {
    // 5,400 of dividends, all qualified: 2,700 included as qualified
    const x = form8814({ ordinary: 5400, qualified: 5400 });
    expect(x).toMatchObject({ included: 2700, qualifiedPart: 2700, ordinaryPart: 0 });
  });
  it("on the return: income and the 10% tax", () => {
    const withKid = evaluate(fed, base({ childInvestments: [{ name: "S", interest: 4000 }] }));
    const without = evaluate(fed, base());
    expect(withKid.value("agi") - without.value("agi")).toBe(1300);
    expect(withKid.value("line16Tax") - without.value("line16Tax")).toBeCloseTo(135 + 1300 * 0.12, 0);   // parents in the 12% bracket
  });
  it("facts: only a child who chose it, with no pay of their own", () => {
    const { inputs } = householdInputs({ w2s: [{ wages: 1 }], dependents: [{ name: "S", under17: true, kidInvest: { on: true, report8814: true, interest: 4000 } }, { name: "T", under17: true, kidInvest: { on: true, report8814: true, interest: 4000, earned: 500 } }] }, { filingStatus: "mfj" });
    expect(inputs.childInvestments.map((c) => c.name)).toEqual(["S"]);
  });
  it("Form 8615: over $2,700 at the parents' rate", () => {
    // 10,000 interest; child's taxable 8,650; NUI 7,300 at the parents' 22% + 1,350 at 10%
    const x = form8615({ unearned: 10000, parentTaxable: 150000, brackets: { single: FP.brackets.single, parent: FP.brackets.mfj } });
    expect(x.childTaxable).toBe(8650);
    expect(x.nui).toBe(7300);
    expect(x.tax).toBeCloseTo(7300 * 0.22 + 135, 1);
  });
});

describe("carried forward", () => {
  it("adoption credit over the tax carries 5 years and comes back in", () => {
    const i = base({ w2s: [{ owner: "taxpayer", wages: 40000 }], adoptions: [{ expenses: 17670 }] });
    const r = evaluate(fed, i);
    const out = r.value("carryoversOut").adoption;
    expect(out).toBeGreaterThan(0);
    const next = evaluate(fed, base({ carryovers: { adoption: out } }));
    expect(next.value("creditStack").adoption).toBeCloseTo(Math.min(out, next.value("taxBeforeCredits")), 0);
  });
  it("foreign tax over the limit carries; next year's room uses it", () => {
    const r = evaluate(fed, base({ foreignTaxPaid: 5000, foreignIncome: 10000 }));
    const used = r.value("creditStack").ftc;
    expect(r.value("carryoversOut").foreignTax).toBeCloseTo(5000 - used, 1);
    const next = evaluate(fed, base({ foreignTaxPaid: 0, foreignIncome: 20000, carryovers: { foreignTax: 1000 } }));
    expect(next.value("creditStack").ftc).toBe(1000);
  });
});

describe("Minnesota AMT (M1MT)", () => {
  it("an ordinary household owes none", () => {
    expect(computeOne(base()).minnesota.result.value("mnAmt")).toBe(0);
  });
  it("a big stock option exercise can", () => {
    const one = computeOne(base({ amtItems: { iso: 400000 } }));
    const mn = one.minnesota.result;
    expect(mn.value("mnAmti")).toBeGreaterThan(500000);
    expect(mn.value("mnAmt")).toBeGreaterThan(0);
    expect(mn.value("totalTax")).toBeCloseTo(mn.value("tax") + mn.value("mnAmt") - mn.value("nonrefundableCredits") + mn.value("homeBuyerExtraTax"), 1);
  });
});
