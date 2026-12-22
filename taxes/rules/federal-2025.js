// taxes/rules/federal-2025.js — PURE: the 2025 federal return, for refiguring and
// amending a 2025 return (owner, 2026-12-05). The same rules as 2026
// (federal-2026.js `federalRules`) over the 2025 table and the law that applied then.
//
// Amounts: Rev. Proc. 2024-40 (brackets, EITC, AMT, adoption, saver's, HSA via 2024-25,
// student loan), as changed by P.L. 119-21 (OBBBA) for 2025: standard deduction
// $15,750 / $31,500 / $23,625, child tax credit $2,200, SALT cap $40,000 ($500,000),
// the senior / tips / overtime / car-loan deductions (2025–2028), $2.5M §179,
// 100% bonus after Jan 19, 2025, adoption credit refundable up to $5,000. SSA: wage
// base $176,100. Schedule SE 2025: farm optional method $10,860 / $7,840 / $7,240.
// Notice 2024-80: 70¢ a mile; $70,000 annual additions, $23,500 deferral (+$7,500).
//
// Law that started only in 2026 and is switched off here: the charity deduction for
// non-itemizers and the 0.5% floor, the 2/37 itemized cut, mortgage insurance as
// interest, the 90% gambling-loss limit, the $400 QBI minimum and the wider QBI phase-in
// ($50,000 / $100,000 in 2025), the bigger dependent care credit (2025: 35% down to 20%,
// $5,000 benefit exclusion). 2025 still had the enhanced premium tax credit (no 400%
// cliff, 8.5% cap) and capped repayment of advance credit.

import { P as P26, federalRules } from "./federal-2026.js";
import { PAST_TABLES } from "../check-past.js";

export const TAX_YEAR = 2025;

const T = PAST_TABLES[2025].federal;

export const P = Object.freeze({
  ...P26,
  brackets: T.brackets,
  capGains: T.capGains,
  standard: { single: 15750, mfj: 31500, mfs: 15750, hoh: 23625 },
  additionalStandard: { married: 1600, unmarried: 2000 },
  salt: { ...P26.salt, cap: 40000, threshold: 500000 },
  charityNonItemizer: { single: 0, hoh: 0, mfs: 0, mfj: 0 },
  charityFloorRate: 0,
  itemizedCut: false,
  dependentCare: { ...P26.dependentCare, top: 0.35, mid: 0.20, low: 0.20, secondThreshold: { mfj: Infinity, other: Infinity }, benefitExclusion: { mfs: 2500, other: 5000 } },
  educatorMax: 300,
  studentLoanPhaseout: { other: [85000, 100000], mfj: [170000, 200000] },
  // Form 8962 (2025): the 2024 poverty line (48 states), 0% to 8.5% of income, no cliff;
  // repayment capped by band (single / others): <200% $375 / $750, <300% $975 / $1,950,
  // <400% $1,625 / $3,250.
  ptc: {
    poverty: { base: 15060, perPerson: 5380 },
    bands: [[0, 150, 0, 0], [150, 200, 0, 0.02], [200, 250, 0.02, 0.04], [250, 300, 0.04, 0.06], [300, 400, 0.06, 0.085]],
    above400: 0.085,
    repaymentCap: [[200, 375, 750], [300, 975, 1950], [400, 1625, 3250]],
  },
  ira: { limit: 7000, catchUp: 1000, covered: { other: [79000, 89000], mfj: [126000, 146000], mfs: [0, 10000] }, spouseCovered: [236000, 246000] },
  savers: { ...P26.savers, tiers: { mfj: [47500, 51000, 79000], hoh: [35625, 38250, 59250], other: [23750, 25500, 39500] } },
  adoption: { max: 17280, refundable: 5000, phaseout: [259190, 299190] },
  gamblingLossRate: 1,
  excessBusinessLoss: { other: 313000, mfj: 626000 },
  mortgageInsurance: null,
  // The exemption phased out at 25¢ a dollar through 2025 (50¢ from 2026, OBBBA §70107).
  amt: { ...P26.amt, phaseRate: 0.25, exemption: { other: 88100, mfj: 137000, mfs: 68500 }, phaseStart: { other: 626350, mfj: 1252700, mfs: 626350 }, breakpoint: { other: 239100, mfs: 119550 } },
  socialSecurityWageBase: 176100,
  farm: { ...P26.farm, optional: { grossMax: 10860, netUnder: 7840, max: 7240 } },
  householdEmployee: { ...P26.householdEmployee, threshold: 2800 },
  selfEmployment: {
    ...P26.selfEmployment,
    mileage: [0.70, 0.70], annualAdditions: 70000, deferral: 23500, catchUp50: 7500,
    qbiMinimum: 0, qbiThreshold: { mfj: 394600, other: 197300, mfs: 197300 }, qbiRange: { mfj: 100000, other: 50000 },
  },
  hsa: { ...P26.hsa, self: 4300, family: 8550 },
  eitc: {
    ...P26.eitc,
    earnedAmount: [8490, 12730, 17880, 17880],
    max: [649, 4328, 7152, 8046],
    start: { other: [10620, 23350, 23350, 23350], mfj: [17730, 30470, 30470, 30470] },
    investmentLimit: 11950,
  },
});

export const { dictionary, ordinaryTax, amtOrdinaryTax, qdcgTax, qdcgTaxWith1250, startupDeduction } = federalRules(P, TAX_YEAR);

// Form 1040 line numbers, 2025 form (2026 renumbered some — see federal-2026.js).
export const LINES = Object.freeze({
  "1z": "wages", "2a": "taxExemptInterest", "2b": "taxableInterest", "3a": "qualifiedDividends", "3b": "ordinaryDividends",
  "4b": "iraTaxable", "5b": "pensionTaxable", "6a": "ssBenefits", "6b": "ssTaxable", "7": "capitalGainLine", "8": "schedule1Income",
  "9": "totalIncome", "10": "adjustmentsTotal", "11": "agi", "12": "deduction", "13a": "qbiDeduction", "13b": "schedule1A", "15": "taxableIncome",
  "16": "line16Tax", "23": "otherTaxes", "24": "totalTax", "25d": "withholding", "27": "earnedIncomeCredit", "28": "additionalChildCredit", "29": "aotcRefundable",
  "33": "totalPayments", "34": "refund", "37": "owed",
});
