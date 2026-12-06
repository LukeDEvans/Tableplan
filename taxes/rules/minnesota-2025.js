// taxes/rules/minnesota-2025.js — PURE: the 2025 Minnesota return over the same rules
// as 2026 (minnesota-2026.js `minnesotaRules`).
//
// Amounts: Minnesota Department of Revenue, "Tax Year 2025 Inflation-Adjusted Amounts"
// (Dec 2024) — brackets, standard deduction, dependent exemption and its disallowed
// amounts, deduction limits, Social Security subtraction, AMT exemption, dependent care
// and K-12 thresholds, child credit $1,750 and the working family credit, the 529
// credit thresholds, the renter's credit table ($2,720 max, none at $77,570).
// Not published there and carried from 2026 (close, but to confirm against the 2025
// forms): the household-income dependent subtractions, the marriage credit maximum,
// the AMT phase-out starts. The Homestead Credit Refund for 2025 (taxes payable 2026)
// uses a table not in that list — `homestead2025` is flagged and the 2026 table used.

import { P as P26, minnesotaRules } from "./minnesota-2026.js";
import { PAST_TABLES } from "../check-past.js";

export const TAX_YEAR = 2025;

export const P = Object.freeze({
  ...P26,
  brackets: PAST_TABLES[2025].minnesota.brackets,
  standard: { mfj: 29900, qss: 29900, mfs: 14950, single: 14950, hoh: 22500 },
  additionalStandard: { married: 1550, unmarried: 2000 },
  dependentExemption: 5200,
  deductionLimitStart: { mfs: 119475, other: 238950 },
  deductionLimitSecond: { mfs: 165150, other: 330300 },
  deductionLimitTop: 1083150,
  amt: { ...P26.amt, exemption: { mfj: 95300, mfs: 47660, other: 71470 } },
  // Charity over 1% of AGI on M1SA starts in 2026.
  itemized: { ...P26.itemized, charityFloor: 0 },
  dependentCare: { ...P26.dependentCare, phaseStart: 64150 },
  exemptionLimitStart: { mfj: 358550, qss: 358550, hoh: 298800, single: 239050, mfs: 179275 },
  childCredit: { ...P26.childCredit, perChild: 1750, threshold: { mfj: 37910, other: 31950 } },
  k12: { ...P26.k12, threshold: 75820 },
  socialSecurity: { ...P26.socialSecurity, simplified: { mfj: 108320, other: 84490, mfs: 54160 } },
  workingFamily: { ...P26.workingFamily, earnedAmount: 9480, older: [0, 1000, 2270, 2710] },
  credit529: { ...P26.credit529, first: 96220, second: 173200 },
  renters: [
    [0, 0.010, 0.05, 2720], [6670, 0.010, 0.10, 2720], [8860, 0.011, 0.10, 2640], [11070, 0.012, 0.10, 2580],
    [15530, 0.013, 0.15, 2500], [19960, 0.014, 0.15, 2440], [22160, 0.014, 0.20, 2380], [24360, 0.015, 0.20, 2300],
    [28820, 0.016, 0.20, 2240], [31030, 0.017, 0.25, 2240], [33240, 0.018, 0.25, 2240], [37690, 0.019, 0.30, 2240],
    [39890, 0.020, 0.30, 2240], [46540, 0.020, 0.35, 2240], [53180, 0.020, 0.40, 2240], [62060, 0.020, 0.45, 2040],
    [64260, 0.020, 0.45, 1830], [66480, 0.020, 0.45, 1550], [68720, 0.020, 0.50, 1360], [70920, 0.020, 0.50, 1220],
    [73140, 0.020, 0.50, 680], [75350, 0.020, 0.50, 270],
  ],
  rentersLimit: 77570,
  marriage: { ...P26.marriage, halfJointStandard: 14950 },
  homesteadTableYear: 2026,
});

export const { dictionary, rentersCredit, homesteadRefund, specialRefund, marriageCredit, credit529Max, minnesotaTax } = minnesotaRules(P, TAX_YEAR);

export { LINES } from "./minnesota-2026.js";
