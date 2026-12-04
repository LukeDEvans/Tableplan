// taxes/rules/minnesota-2026.js — PURE: the 2026 Minnesota return (Form M1) as facts.
//
// Minnesota starts from federal adjusted gross income (M1 line 1), so this dictionary
// reads the federal result: `fromFederal` (agi, ssBenefits, dependents count…) is
// handed in by the caller (taxes/return.js), never recomputed here.
//
// Amounts: Minnesota Department of Revenue, "Tax Year 2026 Inflation-Adjusted
// Amounts" (Dec 1, 2025) and the 2026 income tax algorithm (it-algorithm-26).
//
// Covered: brackets and the tax-table rounding, standard deduction (with aged/blind),
// dependent exemption, the 529 credit or subtraction (whichever saves more), U.S.
// bond interest subtraction, the marriage credit (Schedule M1MA), the Minnesota
// child tax credit, withholding and estimated payments.
// Flagged in `notCovered` when they apply (never silently zero): Social Security
// subtraction, Minnesota itemized deductions, deduction / exemption limits at high
// income, working family credit, dependent care credit, K-12 credit, charitable
// subtraction for non-itemizers, renter's credit.

import { clamp0, round2, dollars, bracketTax } from "../engine.js";

export const TAX_YEAR = 2026;

export const P = Object.freeze({
  // Upper edges; rates 5.35 / 6.80 / 7.85 / 9.85 %.
  brackets: {
    mfj: [[48700, 0.0535], [193480, 0.068], [337930, 0.0785], [Infinity, 0.0985]],
    mfs: [[24350, 0.0535], [96740, 0.068], [168965, 0.0785], [Infinity, 0.0985]],
    single: [[33310, 0.0535], [109430, 0.068], [203150, 0.0785], [Infinity, 0.0985]],
    hoh: [[41010, 0.0535], [164800, 0.068], [270060, 0.0785], [Infinity, 0.0985]],
  },
  standard: { mfj: 30600, qss: 30600, mfs: 15300, single: 15300, hoh: 23000 },
  additionalStandard: { married: 1600, unmarried: 2000 },
  dependentExemption: 5300,
  // Above these the standard deduction / itemized deductions are limited, and above
  // the exemption amounts the dependent exemption phases out (flagged, not computed).
  deductionLimitStart: { mfs: 122200, other: 244400 },
  exemptionLimitStart: { mfj: 366700, qss: 366700, hoh: 305600, single: 244500, mfs: 183350 },
  // 290.0661: $1,800 per qualifying child; reduced by 12% of the greater of AGI or
  // earned income over $38,770 (joint) / $32,680 (others) — combined with the working
  // family credit, which is flagged.
  childCredit: { perChild: 1800, threshold: { mfj: 38770, other: 32680 }, rate: 0.12 },
  // 290.0684: subtraction up to $1,500 ($3,000 joint) OR a nonrefundable credit of
  // 50% of contributions, up to $500. The credit's maximum drops 2% of AGI over $98,410
  // (individuals); joint: 1% over $98,410 down to $250, then 1% over $177,140
  // (2026 thresholds; statute's $78,340 / $141,010 indexed).
  subtraction529: { mfj: 3000, other: 1500 },
  credit529: { rate: 0.5, max: 500, jointFloor: 250, first: 98410, second: 177140, individualRate: 0.02, jointRate: 0.01 },
  // 290.0675 / Schedule M1MA (2026 computation steps): both spouses with earned income,
  // the lesser earner at least $31,000 and joint taxable income at least $49,000.
  // Under $125,000 of lesser earnings the look-up table works on band midpoints
  // ($1,000 bands of earnings; $10,000 bands of taxable income from $49,000).
  marriage: { minLesser: 31000, minJointTaxable: 49000, halfJointStandard: 15300, max: 1894, tableBelow: 125000 },
});

// Tax on the rate schedules (no table rounding), for the marriage credit's steps.
const scheduleTax = (x, status) => bracketTax(clamp0(x), P.brackets[status]);

// Schedule M1MA. lesser: the lesser-earning spouse's earned income; jointTaxable: M1 line 9.
export function marriageCredit(lesser, jointTaxable) {
  const M = P.marriage;
  if (lesser < M.minLesser || jointTaxable < M.minJointTaxable) return 0;
  let e = lesser; let ti = jointTaxable;
  if (lesser < M.tableBelow) {
    e = Math.floor(lesser / 1000) * 1000 + 500;
    ti = M.minJointTaxable + Math.floor((jointTaxable - M.minJointTaxable) / 10000) * 10000 + 5000;
  }
  const a = clamp0(e - M.halfJointStandard);
  const b = ti - a;
  if (b <= 0) return 0;
  const credit = scheduleTax(ti, "mfj") - (scheduleTax(a, "single") + scheduleTax(b, "single"));
  return Math.min(M.max, Math.max(0, Math.round(credit)));
}

// The 529 credit's maximum after the phase-out, for AGI and filing status.
export function credit529Max(agi, status) {
  const C = P.credit529;
  if (status !== "mfj" && status !== "qss") return clamp0(C.max - C.individualRate * clamp0(agi - C.first));
  if (agi <= C.second) return Math.max(C.jointFloor, C.max - C.jointRate * clamp0(agi - C.first));
  return clamp0(C.jointFloor - C.jointRate * (agi - C.second));
}

const W = (extra = {}) => ({ writable: true, ...extra });
const isJoint = (s) => s === "mfj" || s === "qss";

// The Minnesota tax: under $90,000 the midpoint of a $100 band ($0–$20 is zero), else
// the brackets; rounded to the dollar.
export function minnesotaTax(taxable, status) {
  const x = clamp0(taxable);
  const table = P.brackets[status === "qss" ? "mfj" : status];
  if (x < 90000) {
    if (x < 20) return 0;
    const mid = x < 100 ? 60 : Math.floor(x / 100) * 100 + 50;
    return dollars(bracketTax(mid, table));
  }
  return dollars(bracketTax(x, table));
}

export const dictionary = {
  filingStatus: W(),
  fromFederal: W(),                  // { agi, ssBenefits, itemizing, dependents: n, qualifyingChildrenMN: n, earnedIncome, earnedBySpouse: { taxpayer, spouse }, charityCash }
  taxpayer: W({ default: { age65: false, blind: false } }),
  spouse: W({ default: { age65: false, blind: false } }),
  mnWithholding: W({ default: 0 }),  // W-2 box 17 (MN) + 1099 state withholding
  mnEstimatedPayments: W({ default: 0 }),
  contributions529: W({ default: 0 }),
  usBondInterest: W({ default: 0 }),
  mnUnsupported: W({ default: {} }), // { marriageCredit, workingFamilyCredit, dependentCare, k12, rentersCredit, mnItemized }

  agi: { compute: (g) => round2(g("fromFederal").agi) },                                   // M1 line 1
  subtraction529Max: { compute: (g) => Math.min(clamp0(g("contributions529")), isJoint(g("filingStatus")) ? P.subtraction529.mfj : P.subtraction529.other) },
  credit529Possible: { compute: (g) => Math.min(P.credit529.rate * clamp0(g("contributions529")), credit529Max(g("agi"), g("filingStatus"))) },
  // Both ways, keep whichever leaves less tax (Schedule M1529: one or the other).
  use529Credit: {
    compute: (g) => {
      if (!(g("contributions529") > 0) || !(g("credit529Possible") > 0)) return false;
      const base = g("agi") - clamp0(g("usBondInterest")) - g("standardDeduction") - g("exemptions");
      const status = g("filingStatus");
      const withSub = clamp0(minnesotaTax(clamp0(base - g("subtraction529Max")), status) - g("marriageCreditFor")(clamp0(base - g("subtraction529Max"))));
      const withCredit = clamp0(minnesotaTax(clamp0(base), status) - g("marriageCreditFor")(clamp0(base)) - g("credit529Possible"));
      return withCredit < withSub;
    },
  },
  subtraction529: { compute: (g) => (g("use529Credit") ? 0 : g("subtraction529Max")) },
  credit529: { compute: (g) => (g("use529Credit") ? dollars(g("credit529Possible")) : 0) },
  subtractions: { compute: (g) => round2(g("subtraction529") + clamp0(g("usBondInterest"))) }, // M1M → M1 line 6
  standardDeduction: {
    compute: (g) => {
      const status = g("filingStatus");
      const t = g("taxpayer"); const s = g("spouse");
      const married = status === "mfj" || status === "mfs" || status === "qss";
      let n = (t.age65 ? 1 : 0) + (t.blind ? 1 : 0);
      if (isJoint(status)) n += (s.age65 ? 1 : 0) + (s.blind ? 1 : 0);
      return P.standard[status] + n * (married ? P.additionalStandard.married : P.additionalStandard.unmarried);
    },
  },
  exemptions: { compute: (g) => (g("fromFederal").dependents || 0) * P.dependentExemption },
  taxableIncome: { compute: (g) => round2(clamp0(g("agi") - g("subtractions") - g("standardDeduction") - g("exemptions"))) }, // M1 line 9
  tax: { compute: (g) => minnesotaTax(g("taxableIncome"), g("filingStatus")) },              // M1 line 10
  // The marriage credit as a function of taxable income (the 529 choice tries two).
  marriageCreditFor: {
    compute: (g) => {
      if (!isJoint(g("filingStatus"))) return () => 0;
      const e = g("fromFederal").earnedBySpouse || {};
      const both = (e.taxpayer || 0) > 0 && (e.spouse || 0) > 0;
      const lesser = Math.min(e.taxpayer || 0, e.spouse || 0);
      return (ti) => (both ? marriageCredit(lesser, ti) : 0);
    },
  },
  marriageCredit: { compute: (g) => g("marriageCreditFor")(g("taxableIncome")) },           // M1C line 1
  nonrefundableCredits: { compute: (g) => Math.min(g("tax"), g("marriageCredit") + g("credit529")) },
  childCredit: {                                                                            // Schedule M1CWFC (refundable)
    compute: (g) => {
      const f = g("fromFederal");
      const kids = f.qualifyingChildrenMN || 0;
      if (!kids) return 0;
      const base = Math.max(g("agi"), clamp0(f.earnedIncome));
      const th = isJoint(g("filingStatus")) ? P.childCredit.threshold.mfj : P.childCredit.threshold.other;
      return dollars(clamp0(kids * P.childCredit.perChild - P.childCredit.rate * clamp0(base - th)));
    },
  },
  totalTax: { compute: (g) => round2(g("tax") - g("nonrefundableCredits")) },             // M1 line 17-ish
  payments: { compute: (g) => round2(g("mnWithholding") + g("mnEstimatedPayments") + g("childCredit")) },
  refund: { compute: (g) => round2(clamp0(g("payments") - g("totalTax"))) },
  owed: { compute: (g) => round2(clamp0(g("totalTax") - g("payments"))) },

  notCovered: {
    compute: (g) => {
      const status = g("filingStatus");
      const f = g("fromFederal");
      const agi = g("agi");
      const out = Object.entries(g("mnUnsupported") || {}).filter(([, v]) => v).map(([k]) => k);
      if (agi > (status === "mfs" ? P.deductionLimitStart.mfs : P.deductionLimitStart.other)) out.push("mnDeductionLimit");
      if (f.dependents && agi > P.exemptionLimitStart[status]) out.push("mnExemptionLimit");
      if (f.ssBenefits > 0) out.push("mnSocialSecuritySubtraction");
      if (f.itemizing) out.push("mnItemized");
      if (!f.itemizing && f.charityCash > 500) out.push("mnCharitableSubtraction");
      return out;
    },
  },
};

export const LINES = Object.freeze({ "1": "agi", "6": "subtractions", "9": "taxableIncome", "10": "tax", "M1C-1": "marriageCredit", "M1C-7": "credit529", "refund": "refund", "owed": "owed" });
