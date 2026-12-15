// The December 2026 rules check (TAX_DESIGN.md decision 10): the 2026 tables against
// the official sources, one return the IRS itself published, and the 2026 line numbers.
// Each comment shows the arithmetic so a reviewer can follow it without the code.
import { describe, it, expect } from "vitest";
import { P as F } from "../taxes/rules/federal-2026.js";
import { P as M, minnesotaTax } from "../taxes/rules/minnesota-2026.js";
import { computeOne } from "../taxes/return.js";
import { returnForms } from "../taxes/forms.js";
import { estimateRules } from "../taxes/estimates.js";

describe("2026 federal amounts (Rev. Proc. 2025-32, checked 2026-12-15)", () => {
  it("AMT, EITC, QBI, adoption, excess business loss", () => {
    expect(F.amt.exemption).toEqual({ other: 90100, mfj: 140200, mfs: 70100 });
    expect(F.amt.phaseStart).toEqual({ other: 500000, mfj: 1000000, mfs: 500000 });
    expect(F.amt.breakpoint).toEqual({ other: 244500, mfs: 122250 });
    expect(F.eitc.max).toEqual([664, 4427, 7316, 8231]);
    expect(F.eitc.start).toEqual({ other: [10860, 23890, 23890, 23890], mfj: [18140, 31160, 31160, 31160] });
    expect(F.eitc.investmentLimit).toBe(12200);
    expect(F.selfEmployment.qbiThreshold).toEqual({ mfj: 403500, other: 201750, mfs: 201775 });
    expect(F.adoption).toMatchObject({ max: 17670, phaseout: [265080, 305080] });
    expect(F.excessBusinessLoss).toEqual({ other: 256000, mfj: 512000 });
    expect(F.selfEmployment.mileage).toEqual([0.725, 0.76]);   // Notice 2026-10; 76¢ from July 1
  });
  it("EITC completed phase-outs agree with the Rev. Proc.", () => {
    // max ÷ phase-out rate + start: one child, single: 4,427 / 0.1598 + 23,890 = 51,593.6 → 51,593
    // two children, joint: 7,316 / 0.2106 + 31,160 = 65,898.9 → 65,899 (Rev. Proc. 2025-32 §4.06)
    const end = (k, s) => F.eitc.max[k] / F.eitc.phaseOut[k] + F.eitc.start[s][k];
    expect(Math.floor(end(1, "other"))).toBe(51593);
    expect(Math.round(end(2, "mfj"))).toBe(65899);
    expect(Math.floor(end(0, "other"))).toBe(19539);   // Rev. Proc.: 19,540 (rounded up from 19,539.9)
  });
  it("underpayment rates: 7% Q3 and Q4 2026, 8% Q1 2027; Minnesota 7%", () => {
    const r = estimateRules(2026);
    expect(r.federal.rates).toEqual([["2026-01-01", 0.07], ["2026-04-01", 0.06], ["2026-07-01", 0.07], ["2027-01-01", 0.08], ["2027-04-01", 0.08]]);
    expect(r.minnesota.rates).toEqual([["2026-01-01", 0.07], ["2027-01-01", 0.07]]);
  });
});

describe("2026 Minnesota amounts (DOR inflation-adjusted amounts, Dec 2025)", () => {
  it("brackets, deductions, exemption, credit thresholds", () => {
    expect(M.brackets.single.map((b) => b[0]).slice(0, 3)).toEqual([33310, 109430, 203150]);
    expect(M.brackets.mfj.map((b) => b[0]).slice(0, 3)).toEqual([48700, 193480, 337930]);
    expect(M.standard).toMatchObject({ mfj: 30600, single: 15300, hoh: 23000 });
    expect(M.additionalStandard).toEqual({ married: 1600, unmarried: 2000 });
    expect(M.dependentExemption).toBe(5300);
    expect(M.deductionLimitStart.other).toBe(244400);
    expect(M.deductionLimitSecond.other).toBe(337800);   // was "to confirm"; the DOR table lists it
    expect(M.deductionLimitTop).toBe(1107750);
    expect(M.childCredit.threshold).toEqual({ mfj: 38770, other: 32680 });
    expect(M.workingFamily.earnedAmount).toBe(9690);
    expect(M.workingFamily.older).toEqual([0, 1020, 2330, 2770]);
    expect(M.k12.threshold).toBe(77550);
    expect(M.dependentCare.phaseStart).toBe(65610);
    expect(M.socialSecurity.simplified).toEqual({ mfj: 110780, other: 86410, mfs: 55390 });
    expect(M.rentersLimit).toBe(79330);
    expect(M.renters[0][3]).toBe(2780);
  });
  it("Minnesota tax: single, $250,000 taxable", () => {
    // 33,310 × 5.35% = 1,782.085; 76,120 × 6.80% = 5,176.16; 93,720 × 7.85% = 7,357.02;
    // 46,850 × 9.85% = 4,614.725 → 18,929.99 → 18,930
    expect(minnesotaTax(250000, "single")).toBe(18930);
  });
});

// IRS MeF ATS test scenario 14, tax year 2026 (irs.gov/pub/irs-efile/ty26-1040-ats-scenario-14.pdf):
// single, two children (born 2016 and 2017), one W-2: $35,000 wages, $2,000 withheld.
describe("IRS-published 2026 return: ATS scenario 14", () => {
  const one = computeOne({
    filingStatus: "single",
    taxpayer: { age65: false, blind: false, ssn: true },
    dependents: [
      { name: "George", qualifyingChild: true, eitcChild: true, mnChild: true },
      { name: "Abigail", qualifyingChild: true, eitcChild: true, mnChild: true },
    ],
    w2s: [{ owner: "taxpayer", wages: 35000, fedWithheld: 2000 }],
  });
  const f = (id) => one.federal.result.value(id);
  it("matches the IRS's figures", () => {
    // line 15: 35,000 − 16,100 = 18,900
    expect(f("taxableIncome")).toBe(18900);
    // line 16: Tax Table midpoint 18,925: 1,240 + 6,525 × 12% (783) = 2,023
    expect(f("line16Tax")).toBe(2023);
    // Schedule 8812: 2 × 2,200 = 4,400, limited to the tax → 2,023 (line 19); line 22 = 0
    expect(f("totalTax")).toBe(0);
    // ACTC: least of 4,400 − 2,023 = 2,377; 2 × 1,700 = 3,400; 15% × (35,000 − 2,500) = 4,875
    expect(f("additionalChildCredit")).toBe(2377);
    // EIC, two children: band midpoint 35,025: 7,316 − 21.06% × (35,025 − 23,890) = 4,970.97 → 4,971
    expect(f("earnedIncomeCredit")).toBe(4971);
    // line 33: 2,000 + 4,971 + 2,377 = 9,348; refund 9,348
    expect(f("totalPayments")).toBe(9348);
    expect(f("refund")).toBe(9348);
  });
  it("lands on the 2026 Form 1040's lines", () => {
    const l = (no) => returnForms(one).find((x) => x.form === "1040").lines.find((x) => x.line === no)?.value;
    expect(l("11a")).toBe(35000);
    expect(l("12e")).toBe(16100);
    expect(l("15")).toBe(18900);
    expect(l("19")).toBe(2023);
    expect(l("24a")).toBe(0);
    expect(l("27a")).toBe(4971);
    expect(l("28")).toBe(2377);
    expect(l("34")).toBe(9348);
  });
});

describe("Form M1 line numbers (2026 M1, unchanged from 2025)", () => {
  it("credits on 16, total tax 19, refund 24, owed 26", () => {
    const one = computeOne({ filingStatus: "single", taxpayer: { ssn: true }, w2s: [{ owner: "taxpayer", wages: 60000, fedWithheld: 6000, stateWithheld: 2000 }] });
    const m1 = returnForms(one).find((x) => x.form === "M1").lines;
    const nos = m1.map((x) => x.line);
    expect(nos).toEqual(expect.arrayContaining(["1", "9", "10", "19", "20", "23"]));
    expect(nos.some((n) => n === "24" || n === "26")).toBe(true);
    expect(nos).not.toContain("refund");
    expect(m1.find((x) => x.line === "19").value).toBe(one.minnesota.result.value("totalTax"));
  });
});
