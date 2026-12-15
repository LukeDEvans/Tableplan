// Worked examples checked by hand against the 2026 law (Rev. Proc. 2025-32, the
// Minnesota 2026 inflation-adjusted amounts and it-algorithm-26). Each comment shows
// the arithmetic so a reviewer can follow it without the code.
import { describe, it, expect } from "vitest";
import { evaluate, UNKNOWN, taxTableIncome, bracketTax, round2 } from "../taxes/engine.js";
import { dictionary as fed, ordinaryTax, qdcgTax, P } from "../taxes/rules/federal-2026.js";
import { minnesotaTax, marriageCredit, credit529Max } from "../taxes/rules/minnesota-2026.js";
import { computeOne, computeReturns, splitInputs } from "../taxes/return.js";

describe("engine", () => {
  const dict = {
    a: { writable: true }, b: { writable: true, default: 2 },
    c: { compute: (g) => g("a") + g("b") }, d: { compute: (g) => g("c") * 2 },
    e: { compute: (g, { maybe }) => maybe("a", 10) + 1 },
  };
  it("computes known facts and reports what's missing", () => {
    const r = evaluate(dict, {});
    expect(r.value("d")).toBe(UNKNOWN);
    expect(r.missing("d")).toEqual(["a"]);
    expect(r.value("e")).toBe(11);
    expect(evaluate(dict, { a: 1 }).value("d")).toBe(6);
  });
  it("throws on a cycle", () => {
    expect(() => evaluate({ x: { compute: (g) => g("y") }, y: { compute: (g) => g("x") } }).value("x")).toThrow(/cycle/);
  });
  it("tax table bands", () => {
    expect(taxTableIncome(33900)).toBe(33925);
    expect(taxTableIncome(2010)).toBe(2012.5);
    expect(taxTableIncome(12)).toBe(10);
    expect(taxTableIncome(150000)).toBe(150000);
    expect(bracketTax(50000, [[10000, 0.1], [Infinity, 0.2]])).toBe(9000);
  });
});

describe("federal 2026 tax", () => {
  it("Tax Table under $100,000: single, $33,900 → $3,823", () => {
    // midpoint 33,925: 12,400 × 10% = 1,240; 21,525 × 12% = 2,583 → 3,823
    expect(ordinaryTax(33900, "single")).toBe(3823);
  });
  it("brackets at $100,000 and over: joint, $116,800 → $15,120", () => {
    // 2,480 + 76,000 × 12% (9,120) + 16,000 × 22% (3,520)
    expect(ordinaryTax(116800, "mfj")).toBe(15120);
  });
  it("capital gains worksheet: joint, $100,000 taxable with $30,000 qualified dividends → $8,072", () => {
    // ordinary 70,000 → table 7,907; 28,900 at 0% (to 98,900); 1,100 × 15% = 165
    expect(qdcgTax(100000, 30000, "mfj")).toBe(8072);
  });
  it("uses Rev. Proc. 2025-32 amounts", () => {
    expect(P.standard).toEqual({ single: 16100, mfj: 32200, mfs: 16100, hoh: 24150 });
    expect(P.brackets.mfj[5][0]).toBe(768700);
    expect(P.ctc.perChild).toBe(2200);
    expect(P.ctc.refundablePerChild).toBe(1700);
  });
});

describe("Minnesota 2026 tax", () => {
  it("$90,000 and over uses the brackets", () => {
    // 5,413.85 + 6.80% × 21,600 = 6,882.65 → 6,883 (it-algorithm-26)
    expect(minnesotaTax(111600, "mfj")).toBe(6883);
  });
  it("under $90,000 uses the $100 band's midpoint", () => {
    // MFS 68,400 → midpoint 68,450: 1,302.725 + 44,100 × 6.80% = 4,301.53 → 4,302
    expect(minnesotaTax(68400, "mfs")).toBe(4302);
    expect(minnesotaTax(15, "single")).toBe(0);
  });
});

// A two-earner household like the design's main case.
const household = {
  filingStatus: "mfj",
  taxpayer: { age65: false, blind: false, ssn: true },
  spouse: { age65: false, blind: false, ssn: true },
  dependents: [{ name: "Child", qualifyingChild: true, careQualifying: true, mnChild: true }],
  w2s: [
    { owner: "taxpayer", wages: 90000, fedWithheld: 9000, stateWithheld: 4500 },
    { owner: "spouse", wages: 60000, fedWithheld: 5000, stateWithheld: 3000 },
  ],
  interest: [{ owner: "taxpayer", amount: 500 }],
  itemized: { mortgageInterest: 9000, realEstateTax: 3500, charityCash: 1500, stateIncomeTax: null },
  dependentCareExpenses: 12000,
  mn: { contributions529: 3000 },
};

describe("a joint return, end to end", () => {
  const r = computeOne(household);
  const f = (id) => r.federal.result.value(id);
  const m = (id) => r.minnesota.result.value(id);
  it("federal", () => {
    expect(f("agi")).toBe(150500);
    // itemized 11,000 SALT + 9,000 mortgage + 747.50 charity < 32,200 standard
    expect(f("itemizing")).toBe(false);
    expect(f("nonItemizerCharity")).toBe(1500);
    expect(f("taxableIncome")).toBe(116800);
    expect(f("incomeTax")).toBe(15120);
    // 34% (AGI 500 over $150,000 → one point off 35%) × $3,000
    expect(f("dependentCareCredit")).toBe(1020);
    expect(f("childCreditBeforeLimit")).toBe(2200);
    expect(f("totalTax")).toBe(11900);
    expect(f("refund")).toBe(2100);
    expect(r.federal.lines["11a"]).toBe(150500);   // 2026 Form 1040 line 11a
  });
  it("Minnesota", () => {
    // 529: the credit ($250 after the joint phase-out) beats the $3,000 subtraction:
    //   subtraction: taxable 111,600 → 6,883 − marriage 260 = 6,623
    //   credit:      taxable 114,600 → 7,087 − marriage 260 − 250 = 6,577
    expect(m("use529Credit")).toBe(true);
    expect(m("taxableIncome")).toBe(114600);
    expect(m("tax")).toBe(7087);
    expect(m("marriageCredit")).toBe(260);
    expect(m("credit529")).toBe(250);
    expect(m("childCredit")).toBe(0);
    expect(m("refund")).toBe(923);
    // the gifts don't clear 1% of AGI + $500, so no charitable subtraction
    expect(m("charitySubtraction")).toBe(0);
  });
  it("totals both", () => {
    expect(r.total).toBe(3023);
    expect(r.missing).toEqual([]);
  });
});

describe("joint vs separate", () => {
  it("splits by owner and allocation", () => {
    const t = splitInputs(household, "taxpayer", {});
    expect(t.w2s).toHaveLength(1);
    expect(t.dependents).toHaveLength(1);
    expect(t.itemized.mortgageInterest).toBe(4500);
    const s = splitInputs(household, "spouse", { dependents: { 0: "spouse" } });
    expect(s.dependents).toHaveLength(1);
    expect(s.interest).toHaveLength(0);
  });
  it("compares both and picks the better", () => {
    const r = computeReturns(household);
    expect(r.joint.total).toBe(3023);
    // Separate (worked by hand): federal 279 + 67; Minnesota, each taking the 529
    // credit ($500 each, below the phase-out): 596 + 810. No marriage credit apart.
    expect(r.separate.taxpayer.federal.result.value("incomeTax")).toBe(10921);
    expect(r.separate.taxpayer.federal.result.value("refund")).toBe(279);
    expect(r.separate.spouse.federal.result.value("refund")).toBe(67);
    expect(r.separate.taxpayer.minnesota.result.value("refund")).toBe(596);
    expect(r.separate.spouse.minnesota.result.value("refund")).toBe(810);
    expect(r.separate.total).toBe(1752);
    expect(r.better).toBe("mfj");
    expect(r.difference).toBe(1271);
  });
  it("keeps the household's choice when it's made", () => {
    expect(computeReturns(household, { status: "mfs" }).chosenStatus).toBe("mfs");
  });
});

describe("refundable child credit and unknowns", () => {
  it("additional child tax credit: 15% of earned income over $2,500", () => {
    const r = computeOne({ filingStatus: "hoh", dependents: [{ qualifyingChild: true }, { qualifyingChild: true }], w2s: [{ wages: 20000, fedWithheld: 0 }] });
    // tax 0; min(4,400 unused, 2 × 1,700, 15% × 17,500 = 2,625)
    expect(r.federal.result.value("additionalChildCredit")).toBe(2625);
    // plus the EITC: two children, $20,025 midpoint under the $23,890 phase-out → $7,316
    expect(r.federal.result.value("earnedIncomeCredit")).toBe(7316);
    expect(r.federal.result.value("refund")).toBe(9941);
  });
  it("without a filing status, says what it needs", () => {
    const r = computeOne({ w2s: [{ wages: 1000 }] });
    expect(r.total).toBe(UNKNOWN);
    expect(r.missing).toContain("filingStatus");
  });
  it("flags what it doesn't compute instead of leaving it out", () => {
    const r = evaluate(fed, { filingStatus: "single", unsupported: { selfEmployment: true } });
    expect(r.value("notCovered")).toContain("selfEmployment");
  });
});

import { householdInputs, setPath, getPath, openQuestions, minnesotaFlags } from "../taxes/facts.js";

describe("household facts", () => {
  const saved = {
    dependents: [{ name: "Child", under17: true, daycare: true }],
    w2s: [{ owner: "taxpayer", wages: "90000", fedWithheld: 9000, stateWithheld: 4500 }, { owner: "spouse", wages: 60000, fedWithheld: 5000, stateWithheld: 3000 }],
    interest: [{ amount: 500 }],
    itemized: { mortgageInterest: 9000, realEstateTax: 3500 },
  };
  it("fills from Finance only what nobody entered, and says so", () => {
    const { inputs, sources } = householdInputs(saved, { financeTotals: { donation: 1500, childcare: 12000, 529: 3000 }, filingStatus: "mfj" });
    expect(inputs.itemized.charityCash).toBe(1500);
    expect(inputs.dependentCareExpenses).toBe(12000);
    expect(inputs.mn.contributions529).toBe(3000);
    expect(sources["itemized.charityCash"]).toBe("finance");
    expect(sources["itemized.mortgageInterest"]).toBe("entered");
    const typed = householdInputs({ ...saved, itemized: { ...saved.itemized, charityCash: 800 } }, { financeTotals: { donation: 1500 } });
    expect(typed.inputs.itemized.charityCash).toBe(800);
  });
  it("gives the same answer as the worked example", () => {
    const { inputs } = householdInputs(saved, { financeTotals: { donation: 1500, childcare: 12000, 529: 3000 }, filingStatus: "mfj" });
    expect(computeOne(inputs).total).toBe(3023);
  });
  it("paths, questions, Minnesota flags", () => {
    const x = setPath({}, "w2s.0.wages", 5);
    expect(x).toEqual({ w2s: [{ wages: 5 }] });
    expect(getPath(x, "w2s.0.wages")).toBe(5);
    expect(openQuestions({}).map((q) => q.id)).toEqual(["w2s", "spouseW2", "dependents"]);
    expect(minnesotaFlags(householdInputs(saved).inputs)).toEqual({});
  });
});

describe("Minnesota credits (2026)", () => {
  it("marriage credit matches the Department of Revenue's worked example", () => {
    // marriage-credit-computation-steps-ty2026: lesser earner 47,000–48,000, joint
    // taxable 159,000–169,000 → Tax C 10,445.85 − (1,722.70 + 8,714.30) = 8.85 → 9
    expect(marriageCredit(47200, 160000)).toBe(9);
    expect(marriageCredit(30000, 160000)).toBe(0);  // lesser earner under $31,000
    expect(marriageCredit(60000, 40000)).toBe(0);   // joint taxable under $49,000
    expect(marriageCredit(60000, 111600)).toBe(260);
    expect(marriageCredit(200000, 2000000)).toBeLessThanOrEqual(1894);
  });
  it("529 credit phase-out (2026 thresholds)", () => {
    expect(credit529Max(90000, "mfj")).toBe(500);
    expect(credit529Max(150500, "mfj")).toBe(250);   // joint floor until $177,140
    expect(credit529Max(187140, "mfj")).toBe(150);   // 1% over $177,140
    expect(credit529Max(110000, "single")).toBeCloseTo(268.2, 5); // 2% over $98,410
    expect(credit529Max(130000, "single")).toBe(0);
  });
});

import { nudges } from "../taxes/nudges.js";
describe("year-round tips", () => {
  const { inputs } = householdInputs({ dependents: [{ name: "C", under17: true }], w2s: [{ owner: "taxpayer", wages: 90000, fedWithheld: 9000, stateWithheld: 4500 }, { owner: "spouse", wages: 60000, fedWithheld: 5000, stateWithheld: 3000 }] }, { filingStatus: "mfj" });
  const compute = (inp) => computeOne({ ...inp, filingStatus: "mfj" }).total;
  it("December: the 529 when it saves real money", () => {
    const t = nudges({ inputs, compute, today: new Date("2026-12-04T12:00:00"), filingStatus: "mfj" });
    expect(t.map((x) => x.id)).toEqual(["529-december"]);
    expect(t[0].text).toMatch(/\$3,000 more into a 529 by December 31 would lower your Minnesota tax by about \$/);
  });
  it("mid-year: owing a lot", () => {
    const owe = { ...inputs, w2s: inputs.w2s.map((w) => ({ ...w, fedWithheld: 0 })) };
    const t = nudges({ inputs: owe, compute, today: new Date("2026-07-01T12:00:00") });
    expect(t[0].id).toBe("withholding-midyear");
  });
  it("nothing when nothing's worth saying", () => {
    expect(nudges({ inputs, compute, today: new Date("2026-10-01T12:00:00") })).toEqual([]);
  });
});

import { rentersCredit, homesteadRefund, specialRefund } from "../taxes/rules/minnesota-2026.js";
import { retirementFromW2s } from "../taxes/facts.js";
describe("Minnesota renter's credit and homestead credit refund (2026)", () => {
  it("renter's credit: 17% of rent over the income share, less the co-pay, up to the maximum", () => {
    // HI 40,000 (band 38,540–40,799: 1.9%, 30%, max 2,290); rent 12,000 → 2,040
    // 2,040 − 760 = 1,280 × 70% = 896
    expect(rentersCredit({ householdIncome: 40000, rentPaid: 12000 })).toBe(896);
    expect(rentersCredit({ householdIncome: 79330, rentPaid: 30000 })).toBe(0);   // over the limit
    expect(rentersCredit({ householdIncome: 5000, rentPaid: 60000 })).toBe(2780); // the maximum
    // CRP line A: × line 5 ÷ (line 5 + line A)
    expect(rentersCredit({ householdIncome: 40000, rentPaid: 12000, crpLineA: 10000, line5Income: 40000 })).toBe(717);
  });
  it("homestead credit refund: the M1PR worksheet", () => {
    // HI 100,000 (band 90,710–102,050: 0.021, 0.63, cap 2,110); tax 4,000
    // 4,000 − 2,100 = 1,900 × 0.63 = 1,197
    expect(homesteadRefund({ householdIncome: 100000, propertyTax: 4000 })).toBe(1197);
    expect(homesteadRefund({ householdIncome: 30000, propertyTax: 10000 })).toBe(3600); // cap
    expect(homesteadRefund({ householdIncome: 147110, propertyTax: 9000 })).toBe(0);    // limit
    expect(homesteadRefund({ householdIncome: 100000, propertyTax: 2000 })).toBe(0);    // under 2.1%
  });
  it("special refund: 60% of the increase over 12% (at least $100), up to $1,000", () => {
    // 3,000 → 4,000: 1,000 − 360 = 640 × 60% = 384
    expect(specialRefund({ propertyTax: 4000, priorPropertyTax: 3000 })).toBe(384);
    expect(specialRefund({ propertyTax: 3300, priorPropertyTax: 3000 })).toBe(0);
    expect(specialRefund({ propertyTax: 20000, priorPropertyTax: 5000 })).toBe(1000);
  });
  it("through the household: rent on the M1, the homestead refund apart", () => {
    const base = {
      dependents: [{ name: "C", under17: true }],
      w2s: [{ owner: "taxpayer", wages: 30000, fedWithheld: 1000, stateWithheld: 900 }, { owner: "spouse", wages: 25000, fedWithheld: 800, stateWithheld: 700 }],
    };
    const renting = householdInputs({ ...base, housing: { type: "rent", rentPaid: 18000 } }, { filingStatus: "mfj" }).inputs;
    const r = computeOne(renting).minnesota.result;
    // household income 55,000 − 7,420 (one dependent) = 47,580 (band 40,800–47,589: 2%, 30%)
    // 3,060 − 951.60 = 2,108.40 × 70% = 1,475.88 → 1,476
    expect(r.value("rentHouseholdIncome")).toBe(47580);
    expect(r.value("rentersCredit")).toBe(1476);
    const owning = householdInputs({ ...base, w2s: base.w2s.map((w, i) => (i ? w : { ...w, box12: [{ code: "D", amount: 3000 }, { code: "AA", amount: 1000 }] })), housing: { type: "own", propertyTax: 4000 } }, { filingStatus: "mfj" }).inputs;
    const o = computeOne(owning).minnesota.result;
    // 55,000 + 3,000 pre-tax − 7,420 − 4,000 contributions = 46,580 (band 38,580–54,430: 0.020, 0.68)
    // 4,000 − 931.60 = 3,068.40 × 0.68 = 2,086.51 → 2,087
    expect(o.value("homeHouseholdIncome")).toBe(46580);
    expect(o.value("homesteadRefund")).toBe(2087);
    expect(o.value("rentersCredit")).toBe(0);
    // The homestead refund isn't part of the M1's refund.
    expect(o.value("payments")).toBe(1600 + o.value("childCredit"));
    expect(retirementFromW2s(owning.w2s)).toEqual({ pretax: 3000, roth: 1000 });
  });
});

describe("earned income credits and the student loan phase-out (2026)", () => {
  const run = (saved, status) => computeOne(householdInputs(saved, { filingStatus: status }).inputs);
  it("federal EITC on the EIC Table's $50 midpoints", () => {
    // HOH, 2 children, $30,000: midpoint 30,025 → 7,316 − 21.06% × (30,025 − 23,890) = 6,023.97 → 6,024
    const two = run({ dependents: [{ name: "A", under17: true }, { name: "B", under17: true }], w2s: [{ wages: 30000 }] }, "hoh");
    expect(two.federal.result.value("earnedIncomeCredit")).toBe(6024);
    // single, no children, $12,000: 664 − 7.65% × (12,025 − 10,860) = 574.88 → 575
    expect(run({ w2s: [{ wages: 12000 }] }, "single").federal.result.value("earnedIncomeCredit")).toBe(575);
    // joint, 1 child, $50,000: 4,427 − 15.98% × (50,025 − 31,160) = 1,412.37 → 1,412
    expect(run({ dependents: [{ name: "A", under17: true }], w2s: [{ wages: 30000 }, { owner: "spouse", wages: 20000 }] }, "mfj").federal.result.value("earnedIncomeCredit")).toBe(1412);
    // investment income over $12,200: none
    expect(run({ w2s: [{ wages: 12000 }], interest: [{ amount: 12201 }] }, "single").federal.result.value("earnedIncomeCredit")).toBe(0);
    // childless and 65+: none
    expect(run({ taxpayer: { age65: true }, w2s: [{ wages: 12000 }] }, "single").federal.result.value("earnedIncomeCredit")).toBe(0);
  });
  it("Minnesota child + working family credit, phased out together", () => {
    // HOH, 2 children under 18, $30,000 (under $32,680): 3,600 + 4% × 9,690 = 3,987.60 → 3,988
    const r = run({ dependents: [{ name: "A", under17: true }, { name: "B", under17: true }], w2s: [{ wages: 30000 }] }, "hoh").minnesota.result;
    expect(r.value("childAndWorkingFamily").total).toBe(3988);
    expect(r.value("childCredit")).toBe(3600);
    expect(r.value("workingFamilyCredit")).toBe(388);
    // single, no children, $9,000: 4% × 9,000 = 360
    expect(run({ w2s: [{ wages: 9000 }] }, "single").minnesota.result.value("workingFamilyCredit")).toBe(360);
  });
  it("student loan interest phases out over $85,000–$100,000", () => {
    // MAGI 92,500 → half of $2,500
    const loan = { w2s: [{ wages: 92500 }], adjustments: { studentLoanInterest: 3000 } };
    expect(run(loan, "single").federal.result.value("studentLoanDeduction")).toBe(1250);
    expect(run(loan, "mfs").federal.result.value("studentLoanDeduction")).toBe(0);
    expect(run({ ...loan, w2s: [{ wages: 60000 }] }, "single").federal.result.value("studentLoanDeduction")).toBe(2500);
    expect(run({ ...loan, w2s: [{ wages: 101000 }] }, "single").federal.result.value("studentLoanDeduction")).toBe(0);
  });
});

describe("education credits (2026)", () => {
  const run = (saved, status) => computeOne(householdInputs(saved, { filingStatus: status }).inputs);
  it("AOTC: $2,500 per student, 40% refundable, phased out over $160k–$180k joint", () => {
    const base = { w2s: [{ wages: 100000, fedWithheld: 8000 }], students: [{ who: "taxpayer", expenses: 6000, scholarships: 1000, aotc: true }] };
    const r = run(base, "mfj").federal.result;
    // net 5,000 → 2,000 + 25% × 2,000 = 2,500; refundable 1,000; nonrefundable 1,500
    expect(r.value("aotcAllowed")).toBe(2500);
    expect(r.value("aotcRefundable")).toBe(1000);
    expect(r.value("educationCredit")).toBe(1500);
    // MAGI 170,000: factor (180,000 − 170,000) / 20,000 = 0.5 → 1,250; refundable 500
    const half = run({ ...base, w2s: [{ wages: 170000 }] }, "mfj").federal.result;
    expect(half.value("aotcAllowed")).toBe(1250);
    expect(half.value("aotcRefundable")).toBe(500);
    expect(run(base, "mfs").federal.result.value("aotcAllowed")).toBe(0);
  });
  it("lifetime learning: 20% of up to $10,000, nonrefundable", () => {
    const r = run({ w2s: [{ wages: 60000 }], students: [{ who: "taxpayer", expenses: 12000 }] }, "single").federal.result;
    expect(r.value("educationCredit")).toBe(2000);
    expect(r.value("aotcRefundable")).toBe(0);
  });
});

describe("Minnesota K-12 credit and subtraction (2026)", () => {
  const run = (saved, status) => computeOne(householdInputs(saved, { filingStatus: status }).inputs);
  const kid = (extra) => ({ name: "A", under17: true, k12Band: "k6", ...extra });
  it("75% credit up to $1,500 under $77,550", () => {
    const r = run({ dependents: [kid({ k12Expenses: 1000 })], w2s: [{ wages: 50000 }] }, "hoh").minnesota.result;
    expect(r.value("k12Credit")).toBe(750);
    expect(r.value("k12").subtraction).toBe(0);
  });
  it("over the limit, the credit shrinks and the rest is subtracted", () => {
    // one child, AGI 79,550: max 1,500 − 2,000/4 = 1,000; expenses 2,000 → credit 1,000 (uses 1,333.33);
    // subtraction min(666.67 + 3,000 tuition, 1,625) = 1,625
    const r = run({ dependents: [kid({ k12Expenses: 2000, k12Tuition: 3000 })], w2s: [{ wages: 79550 }] }, "hoh").minnesota.result;
    expect(r.value("k12Credit")).toBe(1000);
    expect(r.value("k12").subtraction).toBe(1625);
  });
});

describe("HSA, Social Security and unemployment (2026)", () => {
  const run = (saved, status) => computeOne(householdInputs(saved, { filingStatus: status }).inputs);
  it("Form 8889: the deduction is what's left of the limit after payroll money", () => {
    const r = run({ w2s: [{ wages: 80000, box12: [{ code: "W", amount: 2000 }] }], hsa: [{ coverage: "family", personal: 8000 }] }, "mfj").federal.result;
    expect(r.value("hsaDeduction")).toBe(6750);                       // 8,750 − 2,000
    expect(r.value("hsaExcessTax")).toBe(75);                        // 10,000 put in: 6% of the 1,250 over
    const spent = run({ w2s: [{ wages: 80000 }], hsa: [{ coverage: "self", personal: 1000, distributions: 3000, qualified: 2000 }] }, "single").federal.result;
    expect(spent.value("hsaTaxable")).toBe(1000);
    expect(spent.value("hsaExtraTax")).toBe(200);
    // both spouses on family coverage share one limit
    const both = run({ w2s: [{ wages: 80000 }], hsa: [{ coverage: "family", personal: 5000 }, { owner: "spouse", coverage: "family", personal: 5000 }] }, "mfj").federal.result;
    expect(both.value("hsaDeduction")).toBe(8750);
  });
  it("1099-G withholding counts; unemployment is income", () => {
    const r = run({ w2s: [{ wages: 30000 }], unemploymentForms: [{ amount: 5000, withheld: 500 }] }, "single").federal.result;
    expect(r.value("schedule1Income")).toBe(5000);
    expect(r.value("withholding")).toBe(500);
  });
  it("Minnesota Social Security subtraction: the greater of the two methods", () => {
    // joint, benefits 30,000, wages 60,000: provisional 60,000 + 15,000 = 75,000;
    // taxable = min(0.5 × (75,000 − 32,000) capped at 6,000, …) + 0.85 × (75,000 − 44,000) = 6,000 + 26,350 = 32,350 → capped 85% = 25,500
    const r = run({ w2s: [{ wages: 60000 }], socialSecurity: [{ benefits: 30000 }] }, "mfj");
    expect(r.federal.result.value("ssTaxable")).toBe(25500);
    // AGI 85,500 < 110,780: simplified = all 25,500
    expect(r.minnesota.result.value("socialSecuritySubtraction")).toBe(25500);
    // AGI 120,500: 9,720 over → 3 steps → 70% of 25,500 = 17,850
    const hi = run({ w2s: [{ wages: 95000 }], socialSecurity: [{ benefits: 30000 }] }, "mfj");
    expect(hi.federal.result.value("agi")).toBe(120500);
    expect(hi.minnesota.result.value("socialSecuritySubtraction")).toBe(17850);
  });
});

describe("self-employment (2026)", () => {
  const run = (saved, status) => computeOne(householdInputs(saved, { filingStatus: status }).inputs);
  it("Schedule C, SE tax, half deducted, QBI", () => {
    // profit 50,000 − 1,000 mi × 0.725 − 1,000 × 0.76 − 200 sq ft × $5 = 47,515
    const r = run({ businesses: [{ income: 60000, expenses: 10000, milesH1: 1000, milesH2: 1000, homeOfficeSqFt: 200 }] }, "single").federal.result;
    expect(r.value("businessIncome")).toBe(47515);
    // SE: 47,515 × 0.9235 = 43,880.10; × 15.3% = 6,713.66
    expect(r.value("seTax")).toBe(6713.66);
    expect(r.value("halfSeTax")).toBe(3356.83);
    // AGI 44,158.17; taxable before QBI 44,158.17 − 16,100 = 28,058.17
    // QBI 44,158.17 × 20% = 8,831.63 vs 20% × 28,058.17 = 5,611.63 → 5,611.63
    expect(r.value("qbiDeduction")).toBe(5611.63);
    expect(r.value("earnedIncome")).toBe(44158.17);
  });
  it("W-2 wages use up the Social Security base first", () => {
    const r = run({ w2s: [{ wages: 180000 }], businesses: [{ income: 20000 }] }, "single").federal.result;
    // net 18,470; SS on 184,500 − 180,000 = 4,500 → 558; Medicare 535.63 → 1,093.63
    expect(r.value("seTax")).toBe(1093.63);
  });
  it("SE health insurance and the SEP are capped by the profit", () => {
    const r = run({ businesses: [{ income: 30000, healthPremiums: 6000, employerContribution: 10000 }] }, "single").federal.result;
    // net 27,705; SE 4,238.87; half 2,119.43(5); base 27,880.57 → SEP 20% = 5,576.11
    expect(r.value("seRetirement")).toBe(5576.11);
    expect(r.value("seHealth")).toBe(6000);
    expect(r.value("notCovered")).toContain("seRetirementOver");
    expect(run({ businesses: [{ income: 30000, healthPremiums: 6000, employerPlan: true }] }, "single").federal.result.value("seHealth")).toBe(0);
  });
  it("under $400 of net earnings, no SE tax", () => {
    expect(run({ w2s: [{ wages: 40000 }], businesses: [{ income: 400 }] }, "single").federal.result.value("seTax")).toBe(0);
  });
});

describe("item 6: PTC, IRA, saver's, adoption, other income, Minnesota itemizing (2026)", () => {
  const run = (saved, status) => computeOne(householdInputs(saved, { filingStatus: status }).inputs);
  it("Form 8962: share of income toward the benchmark; full payback", () => {
    // single, $40,000 → 40,000 / 15,650 = 255% → 8.44 + (9.96 − 8.44) × 5/50 = 8.592% → 0.0859
    // contribution 3,436; PTC = min(6,000, 7,000 − 3,436) = 3,564; advance 3,000 → 564 more
    const r = run({ w2s: [{ wages: 40000 }], marketplace: { premiums: 6000, slcsp: 7000, advance: 3000 } }, "single").federal.result;
    expect(r.value("premiumTaxCredit")).toMatchObject({ pct: 255, figure: 0.0859, ptc: 3564 });
    expect(r.value("netPremiumTaxCredit")).toBe(564);
    // over 400%: everything paid back
    const hi = run({ w2s: [{ wages: 70000 }], marketplace: { premiums: 6000, slcsp: 7000, advance: 3000 } }, "single").federal.result;
    expect(hi.value("excessAdvancePtc")).toBe(3000);
  });
  it("IRA deduction phases out when covered at work", () => {
    // single, covered, MAGI 86,000: 7,500 × (91,000 − 86,000) / 10,000 = 3,750
    const r = run({ w2s: [{ wages: 86000 }], ira: { taxpayer: { traditional: 7500, covered: true } } }, "single").federal.result;
    expect(r.value("iraDeduction")).toBe(3750);
    expect(run({ w2s: [{ wages: 86000 }], ira: { taxpayer: { traditional: 7500 } } }, "single").federal.result.value("iraDeduction")).toBe(7500);
  });
  it("saver's credit tiers", () => {
    // joint AGI 50,000: 20% of 2,000 + 2,000
    const r = run({ w2s: [{ wages: 30000, box12: [{ code: "D", amount: 3000 }] }, { owner: "spouse", wages: 20000 }], ira: { spouse: { roth: 1000 } } }, "mfj").federal.result;
    expect(r.value("saversCredit")).toBe(600); // 20% × (2,000 + 1,000)
  });
  it("adoption: $5,120 refundable, the rest against tax", () => {
    const r = run({ w2s: [{ wages: 100000, fedWithheld: 10000 }], adoptions: [{ expenses: 20000 }] }, "mfj").federal.result;
    expect(r.value("adoptionCredit")).toEqual({ refundable: 5120, nonrefundable: 12550 });
  });
  it("W-2G, 1099-C and a home sale", () => {
    const r = run({ w2s: [{ wages: 50000 }], gambling: [{ winnings: 2000, withheld: 480 }], cancelledDebt: [{ amount: 3000, excluded: 1000 }], homeSale: { gain: 300000, qualifies: true } }, "single").federal.result;
    expect(r.value("schedule1Income")).toBe(4000);
    expect(r.value("homeSaleGain")).toBe(50000);
    expect(r.value("withholding")).toBe(480);
  });
  it("Minnesota itemizes on its own rules, with the 3% limit and exemption cut", () => {
    // joint AGI 150,000: mortgage 20,000 + taxes min(12,000, 10,000) + charity 5,000 − 1,500 = 33,500 > 30,600
    const r = run({ w2s: [{ wages: 150000 }], itemized: { mortgageInterest: 20000, realEstateTax: 12000, charityCash: 5000 } }, "mfj").minnesota.result;
    expect(r.value("itemizedDeductions")).toBe(33500);
    expect(r.value("mnItemizing")).toBe(true);
    // AGI 260,000: cut = 3% × 15,600 = 468
    const hi = run({ w2s: [{ wages: 260000 }] }, "mfj").minnesota.result;
    expect(hi.value("standardAfterLimit")).toBe(30132);
  });
  it("Minnesota dependent care credit", () => {
    // HOH, 1 child, AGI 30,000, $4,000 paid: 3,000 × (35% − 8 points = 27%) = 810
    const r = run({ dependents: [{ name: "A", under17: true, daycare: true }], dependentCareExpenses: 4000, w2s: [{ wages: 30000 }] }, "hoh").minnesota.result;
    expect(r.value("dependentCareCredit")).toBe(810);
  });
});

describe("investors and high income (2026)", () => {
  const run = (saved, status) => computeOne(householdInputs(saved, { filingStatus: status }).inputs);
  it("AMT from an ISO exercise", () => {
    // single, wages 150,000, ISO spread 200,000. Taxable 133,900; regular tax 26,410.
    // AMTI = 133,900 + 16,100 + 200,000 = 350,000; exemption 90,100; base 259,900
    // TMT = 0.28 × 259,900 − 4,890 = 67,882; AMT = 67,882 − regular tax
    const r = run({ w2s: [{ wages: 150000 }], amtItems: { iso: 200000 } }, "single").federal.result;
    expect(r.value("amti")).toBe(350000);
    expect(r.value("amtExemption")).toBe(90100);
    expect(r.value("tentativeMinimumTax")).toBe(67882);
    expect(r.value("amt")).toBe(round2(67882 - r.value("incomeTax")));
    expect(run({ w2s: [{ wages: 150000 }] }, "single").federal.result.value("amt")).toBe(0);
  });
  it("exemption phases out at 50¢ per dollar", () => {
    const r = run({ w2s: [{ wages: 600000 }] }, "single").federal.result;
    // AMTI = taxable + standard = 600,000 → exemption 90,100 − 50,000 = 40,100
    expect(r.value("amtExemption")).toBe(40100);
  });
  it("rental loss: $25,000 allowance phased out over $100,000", () => {
    // MAGI 120,000 → allowance 25,000 − 10,000 = 15,000; loss 20,000 → 15,000 allowed, 5,000 waits
    const r = run({ w2s: [{ wages: 120000 }], rentals: [{ rents: 10000, expenses: 30000 }] }, "single").federal.result;
    expect(r.value("passiveResult")).toEqual({ allowed: -15000, suspended: 5000 });
    expect(r.value("agi")).toBe(105000);
  });
  it("K-1s flow to their lines; SE earnings get SE tax", () => {
    const r = run({ w2s: [{ wages: 50000 }], k1s: [{ ordinary: 10000, interest: 200, dividends: 300, qualified: 300, longTerm: 1000, seEarnings: 10000, qbi: 10000 }] }, "single").federal.result;
    expect(r.value("scheduleEIncome")).toBe(10000);
    expect(r.value("taxableInterest")).toBe(200);
    expect(r.value("seTax")).toBe(1412.96); // 10,000 × 0.9235 × 15.3%
    expect(r.value("qbiDeduction")).toBeGreaterThan(0);
  });
  it("Form 1116 limit; stock-from-work basis", () => {
    const r = run({ w2s: [{ wages: 100000 }], dividends: [{ ordinary: 10000, qualified: 0, foreignTax: 1000 }], foreignIncome: 10000 }, "single").federal.result;
    // credit = min(1,000, tax × 10,000 / taxable)
    const expected = round2(Math.min(1000, r.value("incomeTax") * 10000 / r.value("taxableIncome")));
    expect(r.value("foreignTaxCredit")).toBe(expected);
    expect(r.value("notCovered")).not.toContain("form1116");
    const s = run({ w2s: [{ wages: 100000 }], capitalGains: { shortTerm: 5000 }, basisAdjustment: { shortTerm: 4000 } }, "single").federal.result;
    expect(s.value("netShortTerm")).toBe(1000);
  });
});

describe("Minnesota, checked against the 2026 M1 / M1M instructions", () => {
  const run = (saved, status) => computeOne(householdInputs(saved, { filingStatus: status }).inputs);
  it("Worksheet A: 3% between $244,400 and $337,800, 10% above", () => {
    // AGI 400,000: 3% × 93,400 = 2,802 + 10% × 62,200 = 6,220 → 9,022; 80% of 30,600 = 24,480
    expect(run({ w2s: [{ wages: 400000 }] }, "mfj").minnesota.result.value("standardAfterLimit")).toBe(21578);
    // over $1,107,750: 80% off
    expect(run({ w2s: [{ wages: 1200000 }] }, "mfj").minnesota.result.value("standardAfterLimit")).toBe(6120);
  });
  it("charitable subtraction without M1SA: 50% of gifts over 1% of AGI + $500", () => {
    // AGI 100,000, gifts 3,000: 50% × (3,000 − 1,000 − 500) = 750
    const r = run({ w2s: [{ wages: 100000 }], itemized: { charityCash: 3000 } }, "mfj").minnesota.result;
    expect(r.value("mnItemizing")).toBe(false);
    expect(r.value("charitySubtraction")).toBe(750);
  });
});

describe("separate returns don't count household items twice", () => {
  it("splits owner lists and shared amounts", () => {
    const { inputs } = householdInputs({
      w2s: [{ wages: 60000 }, { owner: "spouse", wages: 40000 }],
      gambling: [{ owner: "spouse", winnings: 1000 }],
      rentals: [{ rents: 12000, expenses: 2000 }],
      marketplace: { premiums: 6000, slcsp: 7000, advance: 2000 },
      dividends: [{ ordinary: 1000, foreignTax: 100 }],
    }, { filingStatus: "mfj" });
    const r = computeReturns(inputs, { status: "mfs" });
    const t = r.separate.taxpayer.federal.result; const s = r.separate.spouse.federal.result;
    expect(t.value("gamblingWinnings") + s.value("gamblingWinnings")).toBe(1000);
    expect(t.value("rentalNet") + s.value("rentalNet")).toBe(10000);
    expect(t.value("excessAdvancePtc") + s.value("excessAdvancePtc")).toBe(2000);
    expect(t.value("foreignTaxPaid") + s.value("foreignTaxPaid")).toBe(100);
  });
});

describe("Minnesota Paid Leave (2026)", () => {
  const run = (saved, status) => computeOne(householdInputs(saved, { filingStatus: status }).inputs);
  it("family leave is taxable, not earned income; withholding counts on both returns", () => {
    const r = run({ w2s: [{ wages: 30000 }], paidLeave: [{ amount: 9000, withheld: 900, stateWithheld: 400 }] }, "single");
    expect(r.federal.result.value("paidLeaveIncome")).toBe(9000);
    expect(r.federal.result.value("agi")).toBe(39000);
    expect(r.federal.result.value("earnedIncome")).toBe(30000);
    expect(r.federal.result.value("withholding")).toBe(900);
    expect(r.minnesota.result.value("mnWithholding")).toBe(400);
  });
  it("medical leave: the employee-paid share is excluded", () => {
    // Typed as all the benefits: half (the employee's premium share) is left out.
    const r = run({ w2s: [{ wages: 30000 }], paidLeave: [{ amount: 8000, kind: "medical", amountIs: "total" }] }, "single");
    expect(r.federal.result.value("paidLeaveIncome")).toBe(4000);
    // The 1099-G already shows only the taxable part (DEED, 2026).
    const form = run({ w2s: [{ wages: 30000 }], paidLeave: [{ amount: 4000, kind: "medical" }] }, "single");
    expect(form.federal.result.value("paidLeaveIncome")).toBe(4000);
  });
});

describe("buying a home (2026)", () => {
  const run = (saved, status) => computeOne(householdInputs(saved, { filingStatus: status }).inputs);
  it("points and mortgage insurance; PMI phases out over $100,000", () => {
    const base = { housing: { type: "own" }, itemized: { mortgageInterest: 18000, mortgagePoints: 3000, mortgageInsurance: 1500, realEstateTax: 6000, mortgageBalance: 400000 } };
    const r = run({ ...base, w2s: [{ wages: 90000 }] }, "mfj").federal.result;
    expect(r.value("mortgageInterestDeduction")).toBe(21000);
    expect(r.value("mortgageInsuranceDeduction")).toBe(1500);
    // AGI 104,000 → 4 steps → 60% left = 900 (the Thomson Reuters example)
    expect(run({ ...base, w2s: [{ wages: 104000 }] }, "mfj").federal.result.value("mortgageInsuranceDeduction")).toBe(900);
    expect(run({ ...base, w2s: [{ wages: 110000 }] }, "mfj").federal.result.value("mortgageInsuranceDeduction")).toBe(0);
  });
  it("Minnesota first-time homebuyer account: interest subtracted; misuse added + 10%", () => {
    const r = run({ w2s: [{ wages: 60000 }], homeBuyerAccount: { interest: 400 } }, "single").minnesota.result;
    expect(r.value("homeBuyerSubtraction")).toBe(400);
    const bad = run({ w2s: [{ wages: 60000 }], homeBuyerAccount: { nonqualified: 2000 } }, "single").minnesota.result;
    expect(bad.value("homeBuyerExtraTax")).toBe(200);
  });
});

describe("business start-up costs (§195)", () => {
  const run = (saved, status) => computeOne(householdInputs(saved, { filingStatus: status }).inputs);
  it("$5,000 the first year plus the rest over 180 months", () => {
    // $11,000 costs, opened in July 2026: 5,000 + 6,000 / 180 × 6 = 5,200
    const r = run({ businesses: [{ income: 30000, startupCosts: 11000, startYear: 2026, startMonth: 7 }] }, "single").federal.result;
    expect(r.value("businessIncome")).toBe(24800);
  });
  it("over $50,000 the first-year amount shrinks", async () => {
    const { startupDeduction, P } = await import("../taxes/rules/federal-2026.js");
    expect(startupDeduction({ startupCosts: 53000, startYear: 2026, startMonth: 1 }, P.selfEmployment.startup, 2026)).toBe(round2(2000 + 51000 / 180 * 12));
    expect(startupDeduction({ startupCosts: 11000, startYear: 2025, startMonth: 7 }, P.selfEmployment.startup, 2026)).toBe(round2(6000 / 180 * 12));
  });
});

describe("separate returns split the homebuyer account", () => {
  it("doesn't subtract the interest twice", () => {
    const { inputs } = householdInputs({ w2s: [{ wages: 60000 }, { owner: "spouse", wages: 40000 }], homeBuyerAccount: { interest: 400 } }, { filingStatus: "mfj" });
    const r = computeReturns(inputs, { status: "mfs" });
    expect(r.separate.taxpayer.minnesota.result.value("homeBuyerSubtraction") + r.separate.spouse.minnesota.result.value("homeBuyerSubtraction")).toBe(400);
  });
});
