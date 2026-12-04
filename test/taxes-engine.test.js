// Worked examples checked by hand against the 2026 law (Rev. Proc. 2025-32, the
// Minnesota 2026 inflation-adjusted amounts and it-algorithm-26). Each comment shows
// the arithmetic so a reviewer can follow it without the code.
import { describe, it, expect } from "vitest";
import { evaluate, UNKNOWN, taxTableIncome, bracketTax } from "../taxes/engine.js";
import { dictionary as fed, ordinaryTax, qdcgTax, P } from "../taxes/rules/federal-2026.js";
import { minnesotaTax } from "../taxes/rules/minnesota-2026.js";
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
    expect(r.federal.lines["11"]).toBe(150500);
  });
  it("Minnesota", () => {
    // 150,500 − 3,000 (529) − 30,600 − 5,300 = 111,600
    expect(m("taxableIncome")).toBe(111600);
    expect(m("tax")).toBe(6883);
    expect(m("childCredit")).toBe(0);
    expect(m("refund")).toBe(617);
    expect(r.minnesota.notCovered).toEqual(expect.arrayContaining(["mn529CreditCheck", "mnCharitableSubtraction"]));
  });
  it("totals both", () => {
    expect(r.total).toBe(2717);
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
    expect(r.joint.total).toBe(2717);
    // Separate (worked by hand): federal 279 + 67, Minnesota 198 + 412
    expect(r.separate.taxpayer.federal.result.value("incomeTax")).toBe(10921);
    expect(r.separate.taxpayer.federal.result.value("refund")).toBe(279);
    expect(r.separate.spouse.federal.result.value("refund")).toBe(67);
    expect(r.separate.taxpayer.minnesota.result.value("refund")).toBe(198);
    expect(r.separate.spouse.minnesota.result.value("refund")).toBe(412);
    expect(r.separate.total).toBe(956);
    expect(r.better).toBe("mfj");
    expect(r.difference).toBe(1761);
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
    expect(r.federal.result.value("refund")).toBe(2625);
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
    expect(computeOne(inputs).total).toBe(2717);
  });
  it("paths, questions, Minnesota flags", () => {
    const x = setPath({}, "w2s.0.wages", 5);
    expect(x).toEqual({ w2s: [{ wages: 5 }] });
    expect(getPath(x, "w2s.0.wages")).toBe(5);
    expect(openQuestions({}).map((q) => q.id)).toEqual(["w2s", "spouseW2", "dependents"]);
    expect(minnesotaFlags(householdInputs(saved).inputs)).toEqual({ marriageCredit: true });
  });
});
