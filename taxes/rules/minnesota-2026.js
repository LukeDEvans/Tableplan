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
// child tax credit and working family credit (Schedule M1CWFC), the renter's credit (Schedule M1RENT, refundable on the M1),
// withholding and estimated payments. Also the homeowner's Homestead Credit Refund
// (Form M1PR) and its special refund (M1PR-SR), which are filed separately and are
// reported apart from the M1's refund.
// Flagged in `notCovered` when they apply (never silently zero): Social Security
// subtraction, Minnesota itemized deductions, deduction / exemption limits at high
// income, dependent care credit, charitable
// subtraction for non-itemizers.

import { clamp0, round2, dollars, bracketTax, sum } from "../engine.js";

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
  // 290.0122 / 290.0123: deductions over the start are cut by the lesser of 3% of AGI
  // over the start (+ another 10% of AGI over the second amount) or 80% of the
  // deduction; over $1,107,750 (any status), by 80% (2026 M1 instructions, Worksheets A
  // and B: 3% of AGI between $244,400 and $337,800, plus 10% above $337,800; half the
  // first two amounts separately).
  deductionLimitSecond: { mfs: 168900, other: 337800 },
  deductionLimitTop: 1107750,
  // Schedule M1MT (2026 final draft, 11/13/26; Minn. Stat. 290.091): 6.75% of Minnesota
  // AMTI less the exemption, which shrinks by 25% of AMTI over the phase-out start.
  amt: { rate: 0.0675, exemption: { mfj: 97470, mfs: 48740, other: 73100 }, phaseStart: { mfj: 150000, mfs: 75000, other: 112500 } },
  // M1M line 13, for people who don't itemize on M1SA: 50% of gifts over 1% of AGI
  // plus $500.
  charitySubtraction: { floor: 500, rate: 0.5 },
  // M1SA (290.0122): medical over 10% of AGI; real estate + personal property taxes up
  // to $10,000 ($5,000 separately), no state income or sales tax; mortgage interest as
  // federal; charity over 1% of AGI (from 2026).
  itemized: { medicalFloor: 0.10, taxCap: { other: 10000, mfs: 5000 }, charityFloor: 0.01 },
  // 290.0121: each dependent exemption is cut 2% for each $2,500 ($1,250 separately) or
  // fraction of AGI over the start.
  exemptionStep: { other: 2500, mfs: 1250 },
  // 290.067 dependent care credit (refundable): expenses up to $3,000 / $6,000 (less
  // excluded benefits, and not over the lower earner's pay) × 35%, less 1 point per
  // $2,000 or fraction of AGI over $15,000 (not under 20%), then less 5% of AGI over $65,610.
  dependentCare: { limitOne: 3000, limitTwo: 6000, top: 0.35, low: 0.20, floor: 15000, step: 2000, phaseStart: 65610, phaseRate: 0.05 },
  exemptionLimitStart: { mfj: 366700, qss: 366700, hoh: 305600, single: 244500, mfs: 183350 },
  // 290.0661: $1,800 per qualifying child; reduced by 12% of the greater of AGI or
  // earned income over $38,770 (joint) / $32,680 (others) — combined with the working
  // family credit, which is flagged.
  childCredit: { perChild: 1800, threshold: { mfj: 38770, other: 32680 }, rate: 0.12 },
  // 290.0671 working family credit (2026): 4% of the first $9,690 of earned income,
  // plus $1,020 / $2,330 / $2,770 for one / two / three+ qualifying older children
  // (EITC-qualifying children 18 or older). Needs federal EITC eligibility (a childless
  // claimant may be 19–64). Phased out together with the child credit (12%), or at 9%
  // for older children alone when no child credit applies.
  // 290.0674 K-12 education credit: 75% of education expenses (not private school
  // tuition), up to $1,500 per K-12 child, reduced $1 ($2 with two or more children) per
  // $4 of income over $77,550 (2026). 290.0132 subd. 4 subtraction: expenses the credit
  // didn't use, up to $1,625 per child in K–6 and $2,500 in 7–12 (tuition counts here).
  k12: { rate: 0.75, perChild: 1500, threshold: 77550, subtraction: { k6: 1625, "7-12": 2500 } },
  // 290.0132 subd. 26 Social Security subtraction, the greater of:
  //  simplified — taxable benefits, less 10% for each $4,000 ($2,000 separately) or
  //  fraction of AGI over $110,780 joint / $86,410 single, HOH / $55,390 separately (2026);
  //  alternate — the lesser of taxable benefits or $5,840 / $4,560 / $2,920, less 20% of
  //  provisional income over $88,630 / $69,250 / $44,315 (not indexed).
  socialSecurity: {
    simplified: { mfj: 110780, other: 86410, mfs: 55390 }, step: { mfs: 2000, other: 4000 },
    alternateMax: { mfj: 5840, other: 4560, mfs: 2920 }, alternateStart: { mfj: 88630, other: 69250, mfs: 44315 },
  },
  // 290.0682 student loan credit, per person (each spouse separately): the least of
  // payments less 10% of AGI over $10,000; earned income; interest paid + 10% of the
  // original loan amount; $500. Nonrefundable (confirmed against M1SLC, 2026-12-06).
  studentLoan: { max: 500, agiFloor: 10000, rate: 0.10, originalRate: 0.10 },
  workingFamily: { rate: 0.04, earnedAmount: 9690, older: [0, 1020, 2330, 2770], olderOnlyRate: 0.09 },
  // 290.0684: subtraction up to $1,500 ($3,000 joint) OR a nonrefundable credit of
  // 50% of contributions, up to $500. The credit's maximum drops 2% of AGI over $98,410
  // (individuals); joint: 1% over $98,410 down to $250, then 1% over $177,140
  // (2026 thresholds; statute's $78,340 / $141,010 indexed).
  subtraction529: { mfj: 3000, other: 1500 },
  credit529: { rate: 0.5, max: 500, jointFloor: 250, first: 98410, second: 177140, individualRate: 0.02, jointRate: 0.01 },
  // Household income (290A.03; 2026 M1RENT and M1PR instructions): $5,300 off if you
  // or your spouse is 65+ or disabled; dependent subtraction by count (5+ = $31,800).
  household: { age65OrDisabled: 5300, dependents: [0, 7420, 14310, 20670, 26500, 31800], retirementCap: { joint: 15000, other: 7500 } },
  // 290.0693 renter's credit, tax year 2026 (inflation-adjusted amounts, Dec 2025):
  // rent constituting property taxes = 17% of rent; the claimant pays `pct` of
  // household income plus `copay` of the rest; the credit is what remains, up to `max`.
  // [low, pct, copay, max]; $79,330 and up: none.
  rentPortion: 0.17,
  renters: [
    [0, 0.010, 0.05, 2780], [6820, 0.010, 0.10, 2780], [9060, 0.011, 0.10, 2700], [11320, 0.012, 0.10, 2640],
    [15880, 0.013, 0.15, 2560], [20410, 0.014, 0.15, 2490], [22670, 0.014, 0.20, 2430], [24920, 0.015, 0.20, 2360],
    [29470, 0.016, 0.20, 2290], [31740, 0.017, 0.25, 2290], [34000, 0.018, 0.25, 2290], [38540, 0.019, 0.30, 2290],
    [40800, 0.020, 0.30, 2290], [47590, 0.020, 0.35, 2290], [54390, 0.020, 0.40, 2290], [63470, 0.020, 0.45, 2080],
    [65720, 0.020, 0.45, 1870], [68000, 0.020, 0.45, 1590], [70280, 0.020, 0.50, 1390], [72530, 0.020, 0.50, 1250],
    [74810, 0.020, 0.50, 690], [77070, 0.020, 0.50, 270],
  ],
  rentersLimit: 79330,
  // 290A.04 homestead credit refund, 2026 Form M1PR Refund Worksheet (taxes payable
  // 2027, 2026 household income): [low, decimal, percentage, cap]; $147,110 and up: none.
  // The worksheet is exact; the M1PR's look-up table rounds to $25 steps of tax, so
  // the table can differ by a few dollars below $3,500 of tax.
  homestead: [
    [0, 0.010, 0.88, 3600], [2260, 0.011, 0.88, 3600], [4500, 0.012, 0.88, 3600], [6810, 0.013, 0.83, 3600],
    [9090, 0.014, 0.83, 3600], [11340, 0.015, 0.83, 3600], [15880, 0.016, 0.83, 3600], [18130, 0.017, 0.83, 3600],
    [20420, 0.018, 0.83, 3600], [22680, 0.019, 0.78, 3600], [24930, 0.020, 0.78, 3600], [31770, 0.020, 0.73, 3600],
    [38580, 0.020, 0.68, 3600], [54430, 0.020, 0.68, 2910], [79370, 0.020, 0.63, 2550], [90710, 0.021, 0.63, 2110],
    [102050, 0.022, 0.63, 1890], [113400, 0.023, 0.63, 1650], [124740, 0.024, 0.58, 1390], [131550, 0.025, 0.58, 1160],
    [136110, 0.025, 0.53, 950], [141610, 0.025, 0.53, 710],
  ],
  homesteadLimit: 147110,
  // 290A.04 subd. 2h special refund (M1PR-SR): net tax up more than 12% and at least
  // $100 from the year before; 60% of the increase over the larger of those, max $1,000.
  specialRefund: { minRate: 0.12, minIncrease: 100, rate: 0.60, max: 1000 },

  // 290.0675 / Schedule M1MA (2026 computation steps): both spouses with earned income,
  // the lesser earner at least $31,000 and joint taxable income at least $49,000.
  // Under $125,000 of lesser earnings the look-up table works on band midpoints
  // ($1,000 bands of earnings; $10,000 bands of taxable income from $49,000).
  marriage: { minLesser: 31000, minJointTaxable: 49000, halfJointStandard: 15300, max: 1894, tableBelow: 125000 },
});

// ---- the rules, built from a year's table -----------------------------------------------
// `minnesotaRules(P, YEAR)`: everything below reads only its own P (minnesota-2025.js
// reuses it over the 2025 table).
export function minnesotaRules(P, YEAR) {
  const band = (table, income) => { let row = null; for (const r of table) if (income >= r[0]) row = r; return row; };

  // Schedule M1RENT: household income, rent paid (CRP line 3 total), CRP line A total,
  // and line 5 income (for the line-A fraction).
  function rentersCredit({ householdIncome, rentPaid, crpLineA = 0, line5Income = 0 }) {
    const hi = clamp0(householdIncome);
    if (hi >= P.rentersLimit || !(rentPaid > 0)) return 0;
    const [, pct, copay, max] = band(P.renters, hi);
    const rcpt = rentPaid * P.rentPortion;
    const credit = Math.min(max, clamp0(rcpt - pct * hi) * (1 - copay));
    const frac = crpLineA > 0 && line5Income > 0 ? Math.round((line5Income / (line5Income + crpLineA)) * 1e5) / 1e5 : 1;
    return dollars(credit * frac);
  }

  // Form M1PR Refund Worksheet: household income (line 13), property tax (line 16).
  function homesteadRefund({ householdIncome, propertyTax }) {
    const hi = clamp0(householdIncome);
    if (hi >= P.homesteadLimit || !(propertyTax > 0)) return 0;
    const [, decimal, percentage, cap] = band(P.homestead, hi);
    const over = propertyTax - hi * decimal;
    if (over <= 0) return 0;
    const base = Math.min(over * percentage, cap);
    // 2025 only: the 2026 Legislature added 14.88% to the refund (M1PR line 17a).
    return dollars(base + (P.homesteadBoost ? dollars(base) * P.homesteadBoost : 0));
  }

  // Schedule M1PR-SR: this year's and last year's net property tax on the homestead.
  function specialRefund({ propertyTax, priorPropertyTax }) {
    const S = P.specialRefund;
    if (!(priorPropertyTax > 0) || !(propertyTax > 0)) return 0;
    const increase = propertyTax - priorPropertyTax;
    if (increase <= priorPropertyTax * S.minRate || increase < S.minIncrease) return 0;
    return dollars(Math.min(S.max, S.rate * (increase - Math.max(priorPropertyTax * S.minRate, S.minIncrease))));
  }

  // Tax on the rate schedules (no table rounding), for the marriage credit's steps.
  const scheduleTax = (x, status) => bracketTax(clamp0(x), P.brackets[status]);

  // Schedule M1MA. lesser: the lesser-earning spouse's earned income; jointTaxable: M1 line 9.
  function marriageCredit(lesser, jointTaxable) {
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
  function credit529Max(agi, status) {
    const C = P.credit529;
    if (status !== "mfj" && status !== "qss") return clamp0(C.max - C.individualRate * clamp0(agi - C.first));
    if (agi <= C.second) return Math.max(C.jointFloor, C.max - C.jointRate * clamp0(agi - C.first));
    return clamp0(C.jointFloor - C.jointRate * (agi - C.second));
  }

  const W = (extra = {}) => ({ writable: true, ...extra });
  const isJoint = (s) => s === "mfj" || s === "qss";

  // The Minnesota tax: under $90,000 the midpoint of a $100 band ($0–$20 is zero), else
  // the brackets; rounded to the dollar.
  function minnesotaTax(taxable, status) {
    const x = clamp0(taxable);
    const table = P.brackets[status === "qss" ? "mfj" : status];
    if (x < 90000) {
      if (x < 20) return 0;
      const mid = x < 100 ? 60 : Math.floor(x / 100) * 100 + 50;
      return dollars(bracketTax(mid, table));
    }
    return dollars(bracketTax(x, table));
  }

  const dictionary = {
    filingStatus: W(),
    fromFederal: W(),                  // { agi, ssBenefits, itemizing, dependents: n, qualifyingChildrenMN: n, earnedIncome, earnedBySpouse: { taxpayer, spouse }, charityCash }
    taxpayer: W({ default: { age65: false, blind: false } }),
    spouse: W({ default: { age65: false, blind: false } }),
    mnWithholding: W({ default: 0 }),  // W-2 box 17 (MN) + 1099 state withholding
    mnEstimatedPayments: W({ default: 0 }),
    contributions529: W({ default: 0 }),
    usBondInterest: W({ default: 0 }),
    k12Children: W({ default: [] }),
    // Part-year residents (Schedule M1NR): { fullYear: false, mnIncome } — Minnesota-source
    // income, including everything earned while living here.
    residency: W({ default: { fullYear: true } }),
    studentLoans: W({ default: [] }),   // [{ owner, payments, interest, originalAmount }]
    homeBuyerAccount: W({ default: { interest: 0, nonqualified: 0 } }), // Schedule M1HOME
    // Schedule M1MB (Minn. Stat. 290.0131 subd. 9, 290.0133 subd. 11–12, 290.0134 subd. 13;
    // 2026 law HF 2438 kept it): 80% of federal bonus depreciation is added back the year
    // it's taken, then subtracted a fifth a year over the next five years. (Minnesota
    // follows federal §179 for property placed in service from 2020 on.)
    taxYear: W({ default: YEAR }),
    amtCreditCarry: W({ default: 0 }),       // Minnesota AMT credit carried in (Schedule M1MTC)
    bonusHistory: W({ default: [] }),        // [{ year, addition }] from earlier returns   // [{ band: "k6"|"7-12", expenses (credit-eligible), tuition }]
    mnUnsupported: W({ default: {} }), // { workingFamilyCredit, dependentCare, k12, mnItemized }
    // Home (owner, 2026-12-04): renters claim M1RENT on the M1; owners file M1PR apart.
    housing: W({ default: { type: "none" } }), // { type: "rent"|"own"|"none", rentPaid, crpLineA, propertyTax, priorPropertyTax, nontaxableIncome, pretaxRetirement, retirementContributions, disabled }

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
    socialSecuritySubtraction: {                                                              // M1M line 12
      compute: (g) => {
        const f = g("fromFederal");
        const benefits = clamp0(f.ssBenefits);
        const taxable = clamp0(benefits - clamp0(f.nontaxableSS));
        if (!taxable) return 0;
        const status = g("filingStatus");
        const key = isJoint(status) ? "mfj" : status === "mfs" ? "mfs" : "other";
        const S = P.socialSecurity;
        const over = clamp0(g("agi") - S.simplified[key]);
        const steps = Math.min(10, Math.ceil(over / (status === "mfs" ? S.step.mfs : S.step.other)));
        const simplified = clamp0(taxable * (1 - 0.1 * steps));
        // Worksheet for line 14 steps 9–19: AGI with the student loan deduction added back.
        const provisional = g("agi") + clamp0(f.studentLoanDeduction) - taxable + clamp0(f.taxExemptInterest) + benefits / 2;
        const alternate = clamp0(Math.min(taxable, S.alternateMax[key]) - 0.2 * clamp0(provisional - S.alternateStart[key]));
        return dollars(Math.max(simplified, alternate));
      },
    },
    // Schedule M1ED: the credit first, then the subtraction for what's left.
    k12: {
      compute: (g) => {
        const kids = g("k12Children").filter((k) => k && (k.band === "k6" || k.band === "7-12"));
        if (!kids.length) return { credit: 0, subtraction: 0 };
        const K = P.k12;
        const over = clamp0(g("agi") - K.threshold);
        const max = clamp0(K.perChild * kids.length - (kids.length === 1 ? 1 : 2) * Math.floor(over / 4));
        let room = max; let credit = 0; let subtraction = 0;
        for (const k of kids) {
          const exp = clamp0(k.expenses);
          const c = Math.min(K.rate * exp, room);
          room -= c; credit += c;
          subtraction += Math.min(clamp0(exp - c / K.rate) + clamp0(k.tuition), K.subtraction[k.band]);
        }
        return { credit: dollars(credit), subtraction: dollars(subtraction) };
      },
    },
    k12Credit: { compute: (g) => g("k12").credit },
    charitySubtraction: {                                                                     // M1M line 13
      compute: (g) => {
        const it = g("fromFederal").itemized || {};
        const gifts = clamp0(it.charityCash) + clamp0(it.charityNonCash);
        if (gifts <= P.charitySubtraction.floor) return 0;
        return dollars(P.charitySubtraction.rate * clamp0(gifts - 0.01 * clamp0(g("agi")) - P.charitySubtraction.floor));
      },
    },
    // The charity subtraction only applies without M1SA — taken from the standard-deduction
    // side so the itemizing choice doesn't loop on itself.
    // Schedule M1HOME: interest is subtracted (M1M line 29); a nonqualified withdrawal's
    // amount is added (M1M line 5) and taxed 10% more (M1 line 14).
    homeBuyerSubtraction: { compute: (g) => round2(clamp0((g("homeBuyerAccount") || {}).interest)) },
    bonusAddition: { compute: (g) => round2(0.8 * clamp0(g("fromFederal").bonusDepreciation)) },
    bonusSubtraction: {
      compute: (g) => {
        const y = g("taxYear");
        return round2(sum(g("bonusHistory").filter((b) => b.year >= y - 5 && b.year <= y - 1), (b) => clamp0(b.addition) / 5));
      },
    },
    bonusCarryOut: {
      compute: (g) => {
        const y = g("taxYear");
        const keep = g("bonusHistory").filter((b) => b.year >= y - 4 && b.year < y && b.addition > 0);
        const now = g("bonusAddition");
        return now > 0 ? [...keep, { year: y, addition: now }] : keep;
      },
    },
    homeBuyerAddition: { compute: (g) => round2(clamp0((g("homeBuyerAccount") || {}).nonqualified)) },
    homeBuyerExtraTax: { compute: (g) => dollars(0.10 * g("homeBuyerAddition")) },
    subtractionsBeforeCharity: { compute: (g) => round2(g("bonusSubtraction") + g("homeBuyerSubtraction") + g("subtraction529") + clamp0(g("usBondInterest")) + g("k12").subtraction + g("socialSecuritySubtraction")) },
    subtractions: { compute: (g) => round2(g("subtractionsBeforeCharity") + (g("mnItemizing") ? 0 : g("charitySubtraction"))) }, // M1M → M1 line 6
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
    exemptions: {
      compute: (g) => {
        const n = g("fromFederal").dependents || 0;
        if (!n) return 0;
        const status = g("filingStatus");
        const over = clamp0(g("agi") - P.exemptionLimitStart[status]);
        const steps = Math.ceil(over / (status === "mfs" ? P.exemptionStep.mfs : P.exemptionStep.other));
        return round2(n * P.dependentExemption * clamp0(1 - 0.02 * steps));
      },
    },
    itemizedRaw: {
      compute: (g) => {
        const f = g("fromFederal");
        const it = f.itemized || {};
        const I = P.itemized;
        const agi = g("agi");
        const medical = clamp0(clamp0(it.medical) - I.medicalFloor * agi);
        const taxes = Math.min(clamp0(it.realEstateTax) + clamp0(it.personalPropertyTax), g("filingStatus") === "mfs" ? I.taxCap.mfs : I.taxCap.other);
        const charity = clamp0(clamp0(it.charityCash) + clamp0(it.charityNonCash) - I.charityFloor * agi);
        return { medical: round2(medical), taxes: round2(taxes), mortgage: round2(clamp0(f.mortgageInterestDeduction)), charity: round2(charity), losses: round2(clamp0(f.gamblingLosses)) };
      },
    },
    // The 3% / 10% / 80% limit (medical and losses aren't limited).
    deductionCut: {
      compute: (g) => (limited) => {
        const status = g("filingStatus");
        const agi = g("agi");
        if (agi > P.deductionLimitTop) return 0.8 * limited;
        const start = status === "mfs" ? P.deductionLimitStart.mfs : P.deductionLimitStart.other;
        const second = status === "mfs" ? P.deductionLimitSecond.mfs : P.deductionLimitSecond.other;
        const cut = 0.03 * Math.min(clamp0(agi - start), second - start) + 0.10 * clamp0(agi - second);
        return Math.min(cut, 0.8 * limited);
      },
    },
    itemizedDeductions: {                                                                     // M1SA
      compute: (g) => {
        const r = g("itemizedRaw");
        const limited = r.taxes + r.mortgage + r.charity;
        return round2(r.medical + r.losses + limited - g("deductionCut")(limited));
      },
    },
    standardAfterLimit: { compute: (g) => round2(g("standardDeduction") - g("deductionCut")(g("standardDeduction"))) },
    // Minnesota may itemize whether or not the federal return did.
    mnItemizing: { compute: (g) => g("itemizedDeductions") > g("standardAfterLimit") + g("charitySubtraction") },
    deduction: { compute: (g) => (g("mnItemizing") ? g("itemizedDeductions") : g("standardAfterLimit")) },                      // M1 line 4
    taxableIncome: { compute: (g) => round2(clamp0(g("agi") + g("homeBuyerAddition") + g("bonusAddition") - g("subtractions") - g("deduction") - g("exemptions"))) }, // M1 line 9
    dependentCareCredit: {                                                                    // M1CD (refundable)
      compute: (g) => {
        const f = g("fromFederal");
        const D = P.dependentCare;
        const n = f.careQualifying || 0;
        if (!n || g("filingStatus") === "mfs") return 0;
        const earned = f.earnedBySpouse || {};
        const lowest = isJoint(g("filingStatus")) ? Math.min(earned.taxpayer || 0, earned.spouse || 0) : earned.taxpayer || 0;
        const expenses = Math.min(clamp0(f.dependentCareExpenses), clamp0((n >= 2 ? D.limitTwo : D.limitOne) - clamp0(f.dependentCareBenefits)), clamp0(lowest));
        const agi = g("agi");
        const rate = Math.max(D.low, D.top - Math.ceil(clamp0(agi - D.floor) / D.step) / 100);
        return dollars(clamp0(expenses * rate - D.phaseRate * clamp0(agi - D.phaseStart)));
      },
    },
    taxFullYear: { compute: (g) => minnesotaTax(g("taxableIncome"), g("filingStatus")) },     // M1 line 10
    // M1NR: Minnesota's share = Minnesota income ÷ federal AGI (0–100%). Credits are
    // taken by the same share here (M1NR's own credit rules are flagged).
    residencyRatio: {
      compute: (g) => {
        const r = g("residency") || {};
        if (r.fullYear !== false) return 1;
        const agi = g("agi");
        if (agi <= 0) return 1;
        return Math.min(1, Math.max(0, Math.round((Number(r.mnIncome) || 0) / agi * 10000) / 10000));
      },
    },
    tax: { compute: (g) => dollars(g("taxFullYear") * g("residencyRatio")) },                // M1 line 10 / M1NR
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
    studentLoanCredit: {                                                                      // M1SLC
      compute: (g) => {
        const S = P.studentLoan;
        const earned = g("fromFederal").earnedBySpouse || {};
        const agi = g("agi");
        let total = 0;
        for (const l of g("studentLoans")) {
          const who = l.owner === "spouse" ? "spouse" : "taxpayer";
          const a = clamp0(clamp0(l.payments) - S.rate * clamp0(agi - S.agiFloor));
          const c = Math.min(a, clamp0(earned[who]), clamp0(l.interest) + S.originalRate * clamp0(l.originalAmount), S.max);
          total += clamp0(c);
        }
        return dollars(total);
      },
    },
    // The student loan credit is for full- and part-year residents only (M1SLC).
    nonrefundableCredits: { compute: (g) => Math.min(g("tax"), dollars((g("marriageCredit") + g("credit529") + (g("residency")?.notResident ? 0 : g("studentLoanCredit"))) * g("residencyRatio"))) },
    // Schedule M1CWFC (refundable): the child credit and the working family credit,
    // phased out together by 12% of the greater of AGI or earned income over $38,770
    // (joint) / $32,680.
    childAndWorkingFamily: {
      compute: (g) => {
        const f = g("fromFederal");
        const kids = f.qualifyingChildrenMN || 0;
        const older = Math.min(3, f.olderChildrenMN || 0);
        const earned = clamp0(f.earnedIncome);
        const W = P.workingFamily;
        const wfc = f.eitcEligible && (earned > 0) ? W.rate * Math.min(earned, W.earnedAmount) + W.older[older] : 0;
        const ctc = kids * P.childCredit.perChild;
        const base = Math.max(g("agi"), earned);
        const th = isJoint(g("filingStatus")) ? P.childCredit.threshold.mfj : P.childCredit.threshold.other;
        const rate = !kids && older ? W.olderOnlyRate : P.childCredit.rate;
        const total = clamp0(ctc + wfc - rate * clamp0(base - th));
        return { total: dollars(total), ctc, wfc };
      },
    },
    childCredit: { compute: (g) => (g("childAndWorkingFamily").ctc ? Math.min(g("childAndWorkingFamily").total, g("childAndWorkingFamily").ctc) : 0) },
    workingFamilyCredit: { compute: (g) => clamp0(g("childAndWorkingFamily").total - g("childCredit")) },
    // Household income for M1RENT (line 10): M1 line 1 less the 65+/disabled and
    // dependent subtractions.
    rentHouseholdIncome: {
      compute: (g) => {
        const H = P.household;
        const t = g("taxpayer"); const s = g("spouse"); const h = g("housing") || {};
        const older = t.age65 || (isJoint(g("filingStatus")) && s.age65) || h.disabled;
        const deps = H.dependents[Math.min(g("fromFederal").dependents || 0, 5)];
        return clamp0(g("agi") - (older ? H.age65OrDisabled : 0) - deps);
      },
    },
    rentersCredit: {                                                                           // M1RENT → M1REF line 4
      compute: (g) => {
        const h = g("housing") || {};
        if (h.type !== "rent") return 0;
        return rentersCredit({ householdIncome: g("rentHouseholdIncome"), rentPaid: Number(h.rentPaid) || 0, crpLineA: Number(h.crpLineA) || 0, line5Income: g("agi") });
      },
    },
    // Household income for M1PR (line 13): adds nontaxable income (incl. pre-tax
    // retirement deferrals), then subtracts 65+/disabled, dependents and retirement
    // contributions (up to $7,500 / $15,000 joint).
    homeHouseholdIncome: {
      compute: (g) => {
        const H = P.household;
        const h = g("housing") || {};
        const joint = isJoint(g("filingStatus"));
        const added = clamp0(h.nontaxableIncome) + clamp0(h.pretaxRetirement) + clamp0(g("fromFederal").nontaxableSS);
        const t = g("taxpayer"); const s = g("spouse");
        const older = t.age65 || (joint && s.age65) || h.disabled;
        const deps = H.dependents[Math.min(g("fromFederal").dependents || 0, 5)];
        const retire = Math.min(clamp0(h.retirementContributions), joint ? H.retirementCap.joint : H.retirementCap.other);
        return clamp0(g("agi") + added - (older ? H.age65OrDisabled : 0) - deps - retire);
      },
    },
    homesteadRefund: {                                                                         // Form M1PR line 17 (filed apart)
      compute: (g) => {
        const h = g("housing") || {};
        return h.type === "own" ? homesteadRefund({ householdIncome: g("homeHouseholdIncome"), propertyTax: Number(h.propertyTax) || 0 }) : 0;
      },
    },
    homesteadSpecialRefund: {                                                                  // Schedule M1PR-SR (filed apart)
      compute: (g) => {
        const h = g("housing") || {};
        return h.type === "own" ? specialRefund({ propertyTax: Number(h.propertyTax) || 0, priorPropertyTax: Number(h.priorPropertyTax) || 0 }) : 0;
      },
    },
    // Schedule M1MT. AMTI (simplified — lines 1–20): federal AGI, plus the federal AMT
    // adjustments (Form 6251 lines 2c–3: stock options, private activity bonds, others) and
    // Minnesota additions, less the itemized deductions Minnesota AMT allows (medical,
    // charity), the state refund and Minnesota's subtractions. Compared with the tax from
    // the table (M1 line 10) on a full-year basis, then the part-year share.
    mnAmti: {
      compute: (g) => {
        const f = g("fromFederal");
        const r = g("itemizedRaw");
        const allowed = g("mnItemizing") ? r.medical + r.charity : 0;
        // M1MT (2026): additions are only M1M lines 7–9 and M1MB's (the bonus add-back) — not
        // the M1HOME addition; subtractions (lines 15–18) are the state refund, the bonus
        // subtraction, U.S. bond interest, and M1M lines 13–14 (charitable, Social Security) —
        // not the 529, K-12 or homebuyer-account subtractions.
        const charity = g("mnItemizing") ? 0 : g("charitySubtraction");
        const subs = g("bonusSubtraction") + clamp0(g("usBondInterest")) + g("socialSecuritySubtraction") + charity;
        return round2(g("agi") + clamp0(f.amtAdjustments) + g("bonusAddition") - allowed - clamp0(f.taxableStateRefund) - subs);
      },
    },
    mnAmt: {                                                                                  // M1 line 11
      compute: (g) => {
        const A = P.amt;
        const s = g("filingStatus");
        const k = s === "mfj" || s === "qss" ? "mfj" : s === "mfs" ? "mfs" : "other";
        const amti = clamp0(g("mnAmti"));
        const exemption = clamp0(A.exemption[k] - 0.25 * clamp0(amti - A.phaseStart[k]));
        const tentative = A.rate * clamp0(amti - exemption);
        return dollars(clamp0(tentative - g("taxFullYear")) * g("residencyRatio"));
      },
    },
    mnTentativeMinimum: {
      compute: (g) => {
        const A = P.amt;
        const s = g("filingStatus");
        const k = s === "mfj" || s === "qss" ? "mfj" : s === "mfs" ? "mfs" : "other";
        const amti = clamp0(g("mnAmti"));
        const exemption = clamp0(A.exemption[k] - 0.25 * clamp0(amti - A.phaseStart[k]));
        return dollars(A.rate * clamp0(amti - exemption) * g("residencyRatio"));
      },
    },
    // Schedule M1MTC: Minnesota AMT paid in earlier years comes back in a year the regular
    // tax (after the other credits) is above the tentative minimum tax. Liv carries the whole
    // AMT forward; strictly only the part from timing items (depreciation and the like)
    // counts, not itemized deductions — the flag says so.
    mnAmtCreditAllowed: {
      compute: (g) => {
        const carry = clamp0(g("amtCreditCarry"));
        if (!(carry > 0) || g("mnAmt") > 0) return 0;
        return dollars(Math.min(carry, clamp0(g("tax") - g("nonrefundableCredits") - g("mnTentativeMinimum"))));
      },
    },
    mnAmtCreditOut: { compute: (g) => round2(clamp0(g("amtCreditCarry")) - g("mnAmtCreditAllowed") + g("mnAmt")) },
    totalTax: { compute: (g) => round2(g("tax") + g("mnAmt") - g("nonrefundableCredits") - g("mnAmtCreditAllowed") + g("homeBuyerExtraTax")) },             // M1 line 17-ish
    // Part-year residents take the child and working family credit (and the others) by the
    // M1NR percentage (Minn. Stat. 290.0671); a full-year nonresident gets none of it, nor
    // the renter's credit (M1CWFC: "full- or part-year resident").
    refundableCredits: { compute: (g) => (g("residency")?.notResident ? 0 : dollars((g("childAndWorkingFamily").total + g("k12Credit") + g("dependentCareCredit")) * g("residencyRatio") + g("rentersCredit"))) },
    payments: { compute: (g) => round2(g("mnWithholding") + g("mnEstimatedPayments") + g("refundableCredits")) },
    refund: { compute: (g) => round2(clamp0(g("payments") - g("totalTax"))) },
    owed: { compute: (g) => round2(clamp0(g("totalTax") - g("payments"))) },

    notCovered: {
      compute: (g) => {
        const status = g("filingStatus");
        const f = g("fromFederal");
        const agi = g("agi");
        const out = Object.entries(g("mnUnsupported") || {}).filter(([, v]) => v).map(([k]) => k);
        if (g("residencyRatio") < 1) out.push("mnPartYear");
        if (g("mnAmt") > 0 || g("mnAmtCreditAllowed") > 0) out.push("mnAmtCredit");
        if (P.homesteadTableYear && P.homesteadTableYear !== YEAR && g("homesteadRefund") > 0) out.push("homesteadTableYear");
        return out;
      },
    },
  };

  return { dictionary, rentersCredit, homesteadRefund, specialRefund, marriageCredit, credit529Max, minnesotaTax };
}

export const { dictionary, rentersCredit, homesteadRefund, specialRefund, marriageCredit, credit529Max, minnesotaTax } = minnesotaRules(P, TAX_YEAR);

export const LINES = Object.freeze({ "1": "agi", "6": "subtractions", "4": "deduction", "9": "taxableIncome", "M1CD": "dependentCareCredit", "10": "tax", "11": "mnAmt", "M1C-1": "marriageCredit", "M1C-7": "credit529", "M1REF-4": "rentersCredit", "M1CWFC": "childAndWorkingFamily", "M1ED": "k12Credit", "refund": "refund", "owed": "owed", "M1PR-17": "homesteadRefund", "M1PR-SR": "homesteadSpecialRefund" });
