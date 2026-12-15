// taxes/rules/federal-2026.js — PURE: the 2026 federal return (Form 1040) as facts.
//
// Law: the Internal Revenue Code as amended by P.L. 119-21 (the 2025 reconciliation
// act, "OBBB"); amounts from Rev. Proc. 2025-32 (Oct 9, 2025) unless noted. Every
// amount lives in P below, so the yearly update changes numbers here and tests, not
// the engine.
//
// Covered and tested (TAX_DESIGN.md "well tested"): wages, interest, dividends,
// capital gains/losses (net, with the $3,000 limit), retirement distributions, Social
// Security, unemployment, other income, HSA / student-loan / educator adjustments,
// standard vs itemized deductions (medical, SALT cap, mortgage interest, charity),
// the senior / tips / overtime / car-loan deductions, ordinary and capital-gains tax,
// child and other-dependent credits (with the refundable part), child and dependent
// care credit, net investment income tax, Additional Medicare Tax, withholding and
// estimated payments.
//
// Also: capital gains from the Form 8949 categories (taxes/facts.js sums them), the
// foreign tax credit by election without Form 1116 (≤ $300 / $600 joint), and the 10%
// additional tax on early retirement distributions (1099-R code 1).
//
// Not covered yet → listed in `notCovered` when the inputs need them (never silently
// zero): self-employment (Schedule C/SE), premium tax
// credit, AMT, rental / K-1 income, Form 1116, the traditional IRA deduction, a
// dependent's own return.

import { bracketTax, taxTableIncome, sum, clamp0, dollars, round2, evaluate } from "../engine.js";
import { depreciationFor, salesSummary, ubiaFor } from "../depreciation.js";
import { bestElection } from "../schedule-j.js";
import { form8814 } from "../kiddie.js";

export const TAX_YEAR = 2026;

export const P = Object.freeze({
  brackets: {
    // Rev. Proc. 2025-32 §4.01 (upper edges; rates 10/12/22/24/32/35/37 %).
    single: [[12400, 0.10], [50400, 0.12], [105700, 0.22], [201775, 0.24], [256225, 0.32], [640600, 0.35], [Infinity, 0.37]],
    mfj: [[24800, 0.10], [100800, 0.12], [211400, 0.22], [403550, 0.24], [512450, 0.32], [768700, 0.35], [Infinity, 0.37]],
    mfs: [[12400, 0.10], [50400, 0.12], [105700, 0.22], [201775, 0.24], [256225, 0.32], [384350, 0.35], [Infinity, 0.37]],
    hoh: [[17700, 0.10], [67450, 0.12], [105700, 0.22], [201750, 0.24], [256200, 0.32], [640600, 0.35], [Infinity, 0.37]],
  },
  // Maximum 0% and 15% capital-gains amounts (§4.03).
  capGains: { single: [49450, 545500], mfj: [98900, 613700], mfs: [49450, 306850], hoh: [66200, 579600] },
  standard: { single: 16100, mfj: 32200, mfs: 16100, hoh: 24150 },
  // Additional standard deduction, 65 or older / blind, per condition.
  additionalStandard: { married: 1650, unmarried: 2050 },
  // §70103: $6,000 per person 65+, phased out at 6% of MAGI over $75,000 ($150,000 joint); not with MFS.
  senior: { amount: 6000, threshold: { single: 75000, hoh: 75000, mfj: 150000 }, rate: 0.06 },
  // §70201 / §70202: tips up to $25,000; overtime premium up to $12,500 ($25,000 joint);
  // both reduced $100 per $1,000 of MAGI over $150,000 ($300,000 joint); not with MFS.
  tips: { cap: 25000, threshold: { single: 150000, hoh: 150000, mfj: 300000 }, per1000: 100 },
  overtime: { cap: { single: 12500, hoh: 12500, mfj: 25000 }, threshold: { single: 150000, hoh: 150000, mfj: 300000 }, per1000: 100 },
  // §70203: qualified passenger-vehicle loan interest up to $10,000, reduced $200 per $1,000 over $100,000 ($200,000 joint).
  carLoan: { cap: 10000, threshold: { single: 100000, hoh: 100000, mfs: 100000, mfj: 200000 }, per1000: 200 },
  // §70120: SALT cap $40,400 for 2026 ($20,200 MFS), less 30% of MAGI over $505,000 ($252,500), not below $10,000 ($5,000).
  salt: { cap: 40400, threshold: 505000, floor: 10000, rate: 0.30, mfsFactor: 0.5 },
  // §70424 / §70425 (from 2026): charitable deduction for non-itemizers $1,000 ($2,000 joint);
  // itemized charity counts only above 0.5% of AGI.
  charityNonItemizer: { single: 1000, hoh: 1000, mfs: 1000, mfj: 2000 },
  charityFloorRate: 0.005,
  // §68 (OBBBA, from 2026): the 2/37 cut on itemized deductions in the top bracket.
  itemizedCut: true,
  medicalFloorRate: 0.075,
  mortgageDebtLimit: { mfs: 375000, other: 750000 },
  capitalLossLimit: { mfs: 1500, other: 3000 },
  // §24: $2,200 per qualifying child; $1,700 refundable; $500 other dependents;
  // phase-out $50 per $1,000 (or part) over $400,000 joint / $200,000 others.
  ctc: { perChild: 2200, refundablePerChild: 1700, otherDependent: 500, threshold: { mfj: 400000, other: 200000 }, per1000: 50, earnedFloor: 2500, earnedRate: 0.15 },
  // §21 as amended by §70405 (from 2026): 50% less 1 point per $2,000 of AGI over $15,000
  // (not below 35%), then less 1 point per $2,000 ($4,000 joint) over $75,000 ($150,000 joint), not below 20%.
  // Expense limit $3,000 / $6,000 for two or more, less excluded employer benefits (W-2 box 10).
  dependentCare: { limitOne: 3000, limitTwo: 6000, top: 0.50, mid: 0.35, low: 0.20, firstThreshold: 15000, step: 2000, secondThreshold: { mfj: 150000, other: 75000 }, secondStep: { mfj: 4000, other: 2000 }, benefitExclusion: { mfs: 3750, other: 7500 } },
  // Not inflation-adjusted.
  niit: { rate: 0.038, threshold: { mfj: 250000, qss: 250000, mfs: 125000, single: 200000, hoh: 200000 } },
  addlMedicare: { rate: 0.009, threshold: { mfj: 250000, mfs: 125000, single: 200000, hoh: 200000 }, regularRate: 0.0145 },
  socialSecurity: { base1: { mfj: 32000, other: 25000, mfsTogether: 0 }, base2: { mfj: 44000, other: 34000, mfsTogether: 0 } },
  // §904(j): foreign tax credit without Form 1116 when all foreign tax is on 1099
  // passive income and totals $300 or less ($600 joint).
  foreignTaxElection: { single: 300, hoh: 300, mfs: 300, mfj: 600 },
  // §72(t): 10% additional tax on early distributions (1099-R code 1, no known exception).
  earlyDistributionRate: 0.10,
  educatorMax: 350,                                   // §62(d)(3), 2026
  // §221: $2,500, reduced proportionally over MAGI $85,000–$100,000 ($175,000–$205,000
  // joint); none for married filing separately (Rev. Proc. 2025-32 §4.29).
  studentLoanMax: 2500,
  studentLoanPhaseout: { other: [85000, 100000], mfj: [175000, 205000] },
  // §32 earned income credit (Rev. Proc. 2025-32 §4.06): by qualifying children 0/1/2/3+:
  // phase-in rate, earned income amount, maximum, phase-out rate, phase-out start
  // (other / joint). Investment income over $12,200 → none. The IRS EIC Table works on
  // $50 bands' midpoints, so Liv does too.
  // Form 8863 (§25A): AOTC 100% of the first $2,000 + 25% of the next $2,000 per
  // student, 40% refundable; lifetime learning 20% of up to $10,000 per return. Both
  // phase out over MAGI $80,000–$90,000 ($160,000–$180,000 joint; not indexed); none
  // for married filing separately.
  // Self-employment (Schedule C / SE, Form 8995).
  //  mileage: 72.5¢ to June 30, 76¢ from July 1, 2026 (Notice 2026-10, Ann. 2026-11);
  //  simplified home office $5 a square foot up to 300, not more than the profit;
  //  SE tax 92.35% of profit, 12.4% to the $184,500 wage base less W-2 Social Security
  //  wages, 2.9% Medicare, nothing under $400; half deductible.
  //  Retirement (Notice 2025-67): employer part (SEP / solo 401(k)) 20% of profit less
  //  half the SE tax, $72,000 cap; elective deferrals $24,500 (+$8,000 at 50+) less
  //  deferrals at other jobs.
  //  QBI (Rev. Proc. 2025-32 §4.26; OBBBA): 20% of QBI, at most 20% of taxable income
  //  less net capital gain; at least $400 with $1,000+ of QBI. Above $201,750 /
  //  $403,500 (Form 8995-A) each business's 20% is limited to the larger of 50% of the
  //  W-2 wages it paid or 25% of wages + 2.5% of its qualified property (UBIA), and a
  //  specified service business (health, law, consulting, finance…) is phased out —
  //  over the next $75,000 / $150,000 (OBBBA §70105, from 2026; was $50k / $100k).
  // Form 8962 (Rev. Proc. 2025-25; the 2021–2025 enhancement ended): household income
  // as % of the 2025 poverty line ($15,650 + $5,500 a person, 48 states), the share of
  // income expected toward the benchmark plan, nothing over 400%, and no cap on paying
  // back advance credit (OBBBA, from 2026).
  ptc: {
    poverty: { base: 15650, perPerson: 5500 },
    bands: [[0, 133, 0.021, 0.021], [133, 150, 0.0314, 0.0419], [150, 200, 0.0419, 0.066], [200, 250, 0.066, 0.0844], [250, 300, 0.0844, 0.0996], [300, 400, 0.0996, 0.0996]],
  },
  // IRA (Notice 2025-67): $7,500, +$1,100 at 50. A deduction phases out when covered by a
  // plan at work: $81,000–$91,000 single/HOH, $129,000–$149,000 joint, $0–$10,000
  // separately; not covered but the spouse is: $242,000–$252,000.
  ira: { limit: 7500, catchUp: 1100, covered: { other: [81000, 91000], mfj: [129000, 149000], mfs: [0, 10000] }, spouseCovered: [242000, 252000] },
  // Saver's credit (Form 8880): 50% / 20% / 10% of up to $2,000 a person by AGI.
  savers: { perPerson: 2000, tiers: { mfj: [48500, 52500, 80500], hoh: [36375, 39375, 60375], other: [24250, 26250, 40250] }, rates: [0.5, 0.2, 0.1] },
  // Adoption (Form 8839): $17,670 per child, up to $5,120 of it refundable; phased out
  // over MAGI $265,080–$305,080.
  adoption: { max: 17670, refundable: 5120, phaseout: [265080, 305080] },
  // Home sale (§121): $250,000 / $500,000 joint excluded when owned and lived in 2 of 5 years.
  homeSaleExclusion: { other: 250000, mfj: 500000 },
  // Gambling losses (OBBBA, from 2026): 90% of losses, up to winnings, if itemizing.
  gamblingLossRate: 0.9,
  // §170(b): cash gifts to public charities up to 60% of AGI, other property up to 50%
  // (30% for appreciated property — not split out); the excess carries 5 years.
  charityLimit: { cash: 0.6, noncash: 0.5 },
  // §172: a net operating loss from 2018 on offsets up to 80% of taxable income.
  nolRate: 0.8,
  // §461(l) (OBBBA, Rev. Proc. 2025-32 §4.31): net business loss over $256,000
  // ($512,000 joint) isn't allowed this year; it becomes a net operating loss.
  excessBusinessLoss: { other: 256000, mfj: 512000 },
  // Mortgage insurance (PMI, FHA, VA, USDA) counts as mortgage interest again from 2026
  // (OBBBA, permanent): cut 10% for each $1,000 or part of AGI over $100,000 ($500 over
  // $50,000 separately), gone at $110,000.
  mortgageInsurance: { start: { other: 100000, mfs: 50000 }, step: { other: 1000, mfs: 500 }, rate: 0.10 },
  // Form 6251 (Rev. Proc. 2025-32 §4.10; OBBBA §70107): exemption $90,100 / $140,200
  // joint / $70,100 separately, cut 50¢ per $1 of AMTI over $500,000 ($1,000,000 joint);
  // 26% to $244,500 ($122,250 separately), 28% above; capital gains keep their rates.
  amt: { exemption: { other: 90100, mfj: 140200, mfs: 70100 }, phaseStart: { other: 500000, mfj: 1000000, mfs: 500000 }, phaseRate: 0.5, breakpoint: { other: 244500, mfs: 122250 } },
  // §469(i): up to $25,000 of rental loss with active participation, cut 50% of MAGI over
  // $100,000 (gone at $150,000); half for separate filers who lived apart, none otherwise.
  passive: { allowance: 25000, start: 100000, rate: 0.5 },
  socialSecurityWageBase: 184500,                     // SSA, 2026
  // Schedule F / farming (Pub. 225). Soil and water conservation is deductible up to 25%
  // of gross income from farming (the rest carries). Schedule SE farm optional method
  // (2026 instructions): gross farm income ≤ $11,340 or net farm profit < $8,186 → may
  // report ⅔ of gross, up to $7,560, as net earnings (four quarters of Social Security).
  farm: { conservationRate: 0.25, optional: { grossMax: 11340, netUnder: 8186, max: 7560 } },
  // Farm workers (Pub. 51): Social Security and Medicare apply to a worker paid $150+ in
  // the year, or to everyone once the farm pays $2,500+ in total; your own child under 18
  // is exempt. FUTA once farm cash wages reach $20,000 in a quarter (or 10+ workers in 20
  // weeks): 0.6% of the first $7,000 per worker (not your spouse or child under 21).
  farmPayroll: { perWorker: 150, total: 2500, fica: 0.0765, futaRate: 0.006, futaBase: 7000 },
  // Schedule H (Pub. 926, 2026): Social Security and Medicare (15.3%, both halves) on a
  // household worker paid $3,000+ in cash; not for your spouse, your child under 21, your
  // parent, or a worker under 18 for whom it isn't their main job. FUTA (0.6% of the
  // first $7,000 each) once household cash wages reach $1,000 in a quarter.
  householdEmployee: { threshold: 3000, fica: 0.153, futaRate: 0.006, futaBase: 7000 },
  selfEmployment: {
    mileage: [0.725, 0.76], homeOfficeRate: 5, homeOfficeMax: 300,
    seFactor: 0.9235, ssRate: 0.124, medicareRate: 0.029, seFloor: 400,
    employerRate: 0.20, annualAdditions: 72000, deferral: 24500, catchUp50: 8000,
    // §195 start-up costs: up to $5,000 deducted the year the business opens (less any
    // costs over $50,000), the rest over 180 months from the month it opens.
    startup: { first: 5000, ceiling: 50000, months: 180 },
    qbiRate: 0.20, qbiMinimum: 400, qbiMinimumFloor: 1000, qbiThreshold: { mfj: 403500, other: 201750, mfs: 201775 }, qbiRange: { mfj: 150000, other: 75000 },
  },
  // Form 8889 (Rev. Proc. 2025-19): $4,400 self-only / $8,750 family, +$1,000 at 55+.
  // Spouses who both have family coverage share one family limit (split evenly here).
  // Withdrawals not spent on medical care are income plus 20% (none at 65+).
  hsa: { self: 4400, family: 8750, catchUp: 1000, extraTaxRate: 0.20, excessRate: 0.06 },
  education: { aotcFirst: 2000, aotcSecond: 2000, aotcSecondRate: 0.25, refundableRate: 0.40, llcRate: 0.20, llcMax: 10000,
    phaseout: { other: [80000, 90000], mfj: [160000, 180000] } },
  eitc: {
    phaseIn: [0.0765, 0.34, 0.40, 0.45],
    earnedAmount: [8680, 13020, 18290, 18290],
    max: [664, 4427, 7316, 8231],
    phaseOut: [0.0765, 0.1598, 0.2106, 0.2106],
    start: { other: [10860, 23890, 23890, 23890], mfj: [18140, 31160, 31160, 31160] },
    investmentLimit: 12200,
  },
});

// ---- the rules, built from a year's table -----------------------------------------------
// `federalRules(P, YEAR)`: everything below reads only its own P, so another year's rule
// set (federal-2025.js) is the same rules over that year's table and law switches.
export function federalRules(P, YEAR) {
  // Filing status → the key the tables use (qualifying surviving spouse uses joint tables).
  const fs = (status) => (status === "qss" ? "mfj" : status);
  const married = (status) => status === "mfj" || status === "mfs" || status === "qss";
  const byStatus = (table, status, fallback = "other") => table[fs(status)] ?? table[fallback];

  // Ordinary tax: the Tax Table under $100,000, the brackets above.
  function ordinaryTax(taxable, status) {
    const x = clamp0(taxable);
    const table = P.brackets[fs(status)];
    if (x < 100000) return dollars(bracketTax(taxTableIncome(x), table));
    return round2(bracketTax(x, table));
  }

  // Qualified Dividends and Capital Gain Tax Worksheet (Form 1040 instructions).
  // Form 6251 part III ordinary rates: 26%, then 28% over the breakpoint.
  function amtOrdinaryTax(x, status) {
    const bp = status === "mfs" ? P.amt.breakpoint.mfs : P.amt.breakpoint.other;
    const v = clamp0(x);
    return round2(v <= bp ? 0.26 * v : 0.28 * v - 0.02 * bp);
  }
  const ordinaryTaxRegular = (x, status) => ordinaryTax(x, status);

  function qdcgTax(taxable, preferential, status, ordinaryTax = ordinaryTaxRegular) {
    const ti = clamp0(taxable);
    const pref = Math.min(clamp0(preferential), ti);
    if (pref <= 0) return ordinaryTax(ti, status);
    const [zeroTop, fifteenTop] = P.capGains[fs(status)];
    const ordinaryPart = ti - pref;
    const atZero = Math.min(ti, zeroTop) - Math.min(ordinaryPart, zeroTop);
    const room15 = Math.min(ti, fifteenTop) - ordinaryPart - atZero;
    const at15 = Math.max(0, Math.min(pref - atZero, room15));
    const at20 = pref - atZero - at15;
    const tax = ordinaryTax(ordinaryPart, status) + at15 * 0.15 + at20 * 0.20;
    return round2(Math.min(tax, ordinaryTax(ti, status)));
  }

  // Schedule D Tax Worksheet, for unrecaptured §1250 gain (depreciation on a building
  // sold): that part of the gain is taxed at ordinary rates but never over 25%; it sits
  // just above ordinary income, below the 0/15/20% gains.
  function qdcgTaxWith1250(taxable, preferential, unrecaptured, status) {
    const u = Math.min(clamp0(unrecaptured), clamp0(preferential), clamp0(taxable));
    if (!u) return qdcgTax(taxable, preferential, status);
    const asOrdinary = qdcgTax(taxable, preferential - u, status);
    const lo = clamp0(taxable) - clamp0(Math.min(preferential, taxable));
    let excess = 0; let lower = 0;
    for (const [upTo, rate] of P.brackets[fs(status)]) {
      const a = Math.max(lo, lower); const b = Math.min(lo + u, upTo);
      if (b > a && rate > 0.25) excess += (b - a) * (rate - 0.25);
      lower = upTo;
    }
    return round2(Math.min(asOrdinary - excess, ordinaryTax(taxable, status)));
  }

  // §195: { startupCosts, startYear, startMonth (1–12) } → this year's start-up deduction.
  function startupDeduction(b, R, year) {
    const costs = clamp0(b?.startupCosts);
    const startYear = Number(b?.startYear) || year;
    if (!costs || startYear > year) return 0;
    const first = clamp0(Math.min(R.first, R.first - (costs - R.ceiling)));
    const rest = clamp0(costs - first) / R.months;
    const startMonth = Math.min(12, Math.max(1, Number(b?.startMonth) || 1));
    if (startYear === year) return round2(first + rest * (13 - startMonth));
    const monthsBefore = (year - startYear) * 12 - (startMonth - 1);
    const monthsLeft = clamp0(R.months - monthsBefore);
    return round2(rest * Math.min(12, monthsLeft));
  }

  // A 1099-R's taxable amount: a direct rollover (code G, or H to a Roth) is none; box 2a
  // when given; the gross when box 2a is blank or "not determined" (flagged below).
  function retirementTaxable(r) {
    const code = String(r.code || "").toUpperCase();
    if (/[GH]/.test(code)) return 0;
    if (r.taxable != null && !r.taxableNotDetermined) return Number(r.taxable) || 0;
    return Number(r.gross) || 0;
  }

  // Phase-out "per $1,000 or part" (CTC) and "per $1,000" (tips, overtime, car loan).
  const per1000Ceil = (over) => Math.ceil(clamp0(over) / 1000);
  const per1000 = (over) => clamp0(over) / 1000;

  const W = (extra = {}) => ({ writable: true, ...extra });

  // ---- the dictionary --------------------------------------------------------------------

  const dictionary = {
    // Writable facts — what Liv reads from documents and past returns, or asks.
    filingStatus: W(),
    taxpayer: W({ default: { age65: false, blind: false, ssn: true } }),
    spouse: W({ default: { age65: false, blind: false, ssn: true } }),
    dependents: W({ default: [] }),          // [{ name, qualifyingChild (under 17 at year end, SSN), other }]
    w2s: W({ default: [] }),                 // [{ owner, wages, fedWithheld, medicareWages, medicareWithheld, stateWages, stateWithheld, dependentCareBenefits }]
    interest: W({ default: [] }),            // 1099-INT [{ amount, taxExempt, withheld }]
    dividends: W({ default: [] }),           // 1099-DIV [{ ordinary, qualified, capGainDist, withheld }]
    capitalGains: W({ default: { shortTerm: 0, longTerm: 0, carryoverShort: 0, carryoverLong: 0 } }),
    retirement: W({ default: [] }),          // 1099-R [{ gross, taxable, withheld, ira }]
    socialSecurity: W({ default: [] }),      // SSA-1099 [{ benefits, withheld }]
    unemployment: W({ default: 0 }),
    unemploymentForms: W({ default: [] }),   // 1099-G [{ owner, amount (box 1), withheld (box 4) }]
    // State paid family / medical leave (Minnesota Paid Leave, from 2026; Rev. Rul. 2025-4,
    // Notice 2026-6, DEED's tax fact sheet): family leave is taxable in full; medical
    // leave only the share bought with employer premiums (employee-paid share is
    // excluded). Reported on a 1099-G, not as wages — so it isn't earned income.
    // [{ owner, amount, withheld, stateWithheld, kind: "family"|"medical", employeeShare }]
    paidLeave: W({ default: [] }),
    // Student loans per person (for Minnesota's credit and the payment comparison; the
    // federal interest deduction reads adjustments.studentLoanInterest).
    studentLoans: W({ default: [] }),
    // Form 8889 per person: { owner, coverage: "self"|"family", age55, personal (contributions
    // made outside payroll), employer (W-2 box 12 W), distributions (1099-SA box 1),
    // qualified (the part spent on medical care) }
    hsa: W({ default: [] }),
    // Schedule C per business: { owner, income (gross receipts incl. 1099-NEC / 1099-K),
    // expenses, milesH1 / milesH2 (business miles before / from July 1), homeOfficeSqFt,
    // healthPremiums (self-employed health insurance), employerPlan (could join a
    // spouse's or employer's plan), employerContribution (SEP / solo 401(k) employer part),
    // deferral (solo 401(k) elective deferral), age50 }
    businesses: W({ default: [] }),
    // Schedule F per farm: { owner, name, resaleSales, resaleCost (lines 1a/1b), raised (2),
    // coop (3b taxable patronage), agPayments (4b), ccc (5a), cropInsurance (6b), cropDeferred
    // (6d: received this year, elected to report next year), customHire (7), other (8),
    // expenses (everything else, not labor or depreciation), conservation (12), labor (24, wages
    // not in the workers list), milesH1 / milesH2, healthPremiums, employerPlan, optionalSE,
    // workers: [{ name, wages, ownChildUnder18, spouse }], futa (paid $20,000+ in a quarter) }
    farms: W({ default: [] }),
    // Schedule H: [{ name, wages (cash), withheld (federal income tax withheld), exempt
    // ("spouse" | "child" | "parent" | "under18") }]; householdFutaQuarter: $1,000+ in a quarter.
    householdEmployees: W({ default: [] }),
    // Form 8814: children's interest and dividends reported here, [{ name, interest,
    // ordinary, qualified, capGainDist }] (taxes/kiddie.js).
    childInvestments: W({ default: [] }),
    // Schedule J: { base: { 2023: taxable income, 2024: …, 2025: … } } from those returns.
    farmAveraging: W({ default: null }),
    householdFutaQuarter: W({ default: null }),
    // Things a business, farm or rental depreciates (taxes/depreciation.js has the shape).
    assets: W({ default: [] }),
    taxYear: W({ default: YEAR }),
    marketplace: W({ default: null }),       // 1095-A totals { premiums (col A), slcsp (col B), advance (col C) }
    // IRA contributions for the year per person: { owner, traditional, roth, covered (by a
    // plan at work), age50 }
    iraContributions: W({ default: [] }),
    adoptions: W({ default: [] }),           // [{ expenses }] per child
    gambling: W({ default: [] }),            // W-2G [{ owner, winnings, withheld }]
    gamblingLosses: W({ default: 0 }),
    cancelledDebt: W({ default: [] }),       // 1099-C [{ owner, amount, excluded }]
    homeSale: W({ default: null }),          // { gain, qualifies (2 of 5 years), reason ("work"|"health"|"unforeseen"), months }
    rothBasis: W({ default: {} }),           // { taxpayer: { contributions, conversions, recentConversions } } (Form 8606 part III)
    farmLossCarryback: W({ default: false }), // carry this year's farming loss back 2 years (Form 1045) instead of forward
    // Schedule E rentals: [{ owner, rents, expenses (incl. depreciation, mortgage interest,
    // property tax for the rental), active (active participation) }]
    rentals: W({ default: [] }),
    passiveCarryover: W({ default: 0 }),     // rental losses held back from earlier years
    // K-1s (1065 / 1120-S / 1041): [{ owner, ordinary (box 1), rental (box 2), interest,
    // dividends, qualified, shortTerm, longTerm, guaranteed, seEarnings (1065 box 14A),
    // qbi (box 20 Z / 17 V), passive }]
    k1s: W({ default: [] }),
    // Form 6251 items: ISO bargain element, private activity bond interest, other.
    amtItems: W({ default: { iso: 0, privateBonds: 0, other: 0 } }),
    foreignIncome: W({ default: null }),     // foreign-source income for Form 1116
    carryovers: W({ default: {} }),          // { charity, nol, amtCredit, foreignTax }
    // Form 8606 per person: nondeductible IRA basis carried from earlier years, and the
    // value of all traditional / SEP / SIMPLE IRAs on Dec 31 (for the pro-rata rule).
    iraBasis: W({ default: {} }),            // { taxpayer: { prior, yearEndValue }, spouse: { … } }
    taxableStateRefund: W({ default: 0 }),   // 1099-G box 2, only the taxable part
    otherIncome: W({ default: 0 }),
    livedApartAllYear: W({ default: false }),// MFS: Social Security base amounts
    adjustments: W({ default: { hsa: 0, studentLoanInterest: 0, educator: 0, ira: 0 } }),
    // Form 8863, one entry per student: { who, expenses (1098-T box 1 + required books),
    // scholarships (box 5 and other tax-free aid), aotc: eligible for the American
    // opportunity credit (first four years, at least half-time, claimed ≤ 4 times) }.
    students: W({ default: [] }),
    newDeductions: W({ default: { qualifiedTips: 0, qualifiedOvertime: 0, carLoanInterest: 0 } }),
    itemized: W({ default: { medical: 0, stateIncomeTax: null, realEstateTax: 0, personalPropertyTax: 0, mortgageInterest: 0, mortgagePoints: 0, mortgageBalance: 0, charityCash: 0, charityNonCash: 0 } }),
    forceItemize: W({ default: false }),     // MFS when the spouse itemizes
    forceStandard: W({ default: false }),    // MFS when neither spouse itemizes
    dependentCareExpenses: W({ default: 0 }),
    foreignTaxPaid: W({ default: 0 }),       // 1099-DIV box 7 + 1099-INT box 6
    estimatedPayments: W({ default: 0 }),
    // Things this rule set doesn't compute yet; any nonzero value lands in notCovered.
    unsupported: W({ default: {} }),         // { selfEmployment, rental, k1, foreign, eitcClaim, educationCredits, premiumTaxCredit }

    // Income (Form 1040 lines 1–9)
    wages: { compute: (g) => round2(sum(g("w2s"), (w) => w.wages)) },                       // line 1z
    taxExemptInterest: { compute: (g) => round2(sum(g("interest"), (i) => i.taxExempt)) },  // 2a
    taxableInterest: { compute: (g) => round2(sum(g("interest"), (i) => i.amount) + sum(g("k1s"), (k) => k.interest)) },       // 2b
    // Form 8814 per child, and the totals that land on this return.
    form8814: {
      compute: (g) => {
        const kids = g("childInvestments").map((c) => ({ name: c.name || "", ...form8814(c) })).filter((x) => x.eligible && x.total > 0);
        const add = (k) => round2(sum(kids, (x) => x[k]));
        return { kids, tax: add("tax"), qualifiedPart: add("qualifiedPart"), capGainPart: add("capGainPart"), ordinaryPart: add("ordinaryPart") };
      },
    },
    qualifiedDividends: { compute: (g) => round2(sum(g("dividends"), (d) => d.qualified) + sum(g("k1s"), (k) => k.qualified) + g("form8814").qualifiedPart) },// 3a
    ordinaryDividends: { compute: (g) => round2(sum(g("dividends"), (d) => d.ordinary) + sum(g("k1s"), (k) => k.dividends) + g("form8814").qualifiedPart) },  // 3b
    // Form 8606 part I, per person: with basis, the nontaxable share of IRA money taken
    // out (including Roth conversions) is basis × out ÷ (Dec 31 value + out).
    // Contributions treated as after-tax in a year with IRA money taken out: wages alone are
    // past the phase-out. The deduction (iraDeductionByPerson) skips the same ones, so a
    // contribution is never both deducted and counted as basis. (MAGI can't be used here —
    // it depends on the taxable part of the distribution; flag iraSameYearByWages says when
    // MAGI would have allowed some deduction.)
    iraSureNondeductible: {
      compute: (g) => {
        const status = g("filingStatus");
        const list = g("iraContributions");
        const anyCovered = list.some((c) => c.covered);
        const takes = g("retirement").some((r) => r.ira && !/[GHQ]/.test(String(r.code || "").toUpperCase()));
        return list.map((c) => {
          if (!takes) return false;
          const range = c.covered ? (status === "mfj" ? P.ira.covered.mfj : status === "mfs" ? P.ira.covered.mfs : P.ira.covered.other) : anyCovered && status === "mfj" ? P.ira.spouseCovered : null;
          return Boolean(range && g("wages") >= range[1]);
        });
      },
    },
    iraBasisUse: {
      compute: (g) => {
        const out = {};
        for (const o of ["taxpayer", "spouse"]) {
          const b = g("iraBasis")?.[o] || {};
          // After-tax contributions this year: marked ones, plus ones that can't be deductible
          // whatever else happens — covered at work (or a covered spouse) with wages alone past
          // the phase-out (checked without the IRA money itself, which the deduction depends on).
          const sure = g("iraSureNondeductible");
          const nondeductible = sum(g("iraContributions").map((c, i) => [c, i]).filter(([c]) => (c.owner || "taxpayer") === o), ([c, i]) => Math.max(clamp0(c.nondeductible), sure[i] ? clamp0(c.traditional) : 0));
          const basis = clamp0(b.prior) + clamp0(nondeductible);
          const dists = g("retirement").filter((r) => r.ira && (r.owner || "taxpayer") === o && !/[GH]/.test(String(r.code || "").toUpperCase()) && !/[Q]/.test(String(r.code || "").toUpperCase()));
          const taken = sum(dists, (r) => r.gross);
          const nontaxable = basis > 0 && taken > 0 ? Math.min(taken, basis * taken / (clamp0(b.yearEndValue) + taken)) : 0;
          out[o] = { basis: round2(basis), taken: round2(taken), nontaxable: round2(nontaxable), hasBasis: basis > 0 };
        }
        return out;
      },
    },
    iraTaxable: {                                                                            // 4b
      compute: (g) => {
        const use = g("iraBasisUse");
        const roth = g("rothEarly");
        let total = 0;
        for (const o of ["taxpayer", "spouse"]) if (roth[o]) total += roth[o].taxable;
        for (const r of g("retirement").filter((x) => x.ira)) {
          const o = r.owner === "spouse" ? "spouse" : "taxpayer";
          if (roth[o] && /J/.test(String(r.code || "").toUpperCase())) continue;
          const u = use[o];
          if (u.hasBasis && !/[GHQ]/.test(String(r.code || "").toUpperCase())) total += clamp0(r.gross) - (u.taken ? u.nontaxable * clamp0(r.gross) / u.taken : 0);
          else total += retirementTaxable(r);
        }
        return round2(total);
      },
    },
    // A Roth IRA's 1099-R usually doesn't tick the IRA/SEP/SIMPLE box: a code J item with
    // Roth basis typed goes through rothEarly (line 4b) instead.
    pensionTaxable: { compute: (g) => { const roth = g("rothEarly"); return round2(sum(g("retirement").filter((r) => !r.ira && !(/J/.test(String(r.code || "").toUpperCase()) && roth[(r.owner || "taxpayer") === "spouse" ? "spouse" : "taxpayer"])), retirementTaxable)); } },// 5b
    // Form 8606 part III: a Roth IRA distribution before 59½ (code J) comes out of your own
    // contributions first, then conversions (oldest first), then earnings. Only earnings are
    // taxable; the 10% applies to earnings and to conversions less than 5 years old.
    // rothBasis: { taxpayer: { contributions, conversions, recentConversions } } (none → as reported).
    rothEarly: {
      compute: (g) => {
        const out = {};
        for (const o of ["taxpayer", "spouse"]) {
          const b = g("rothBasis")?.[o];
          const list = g("retirement").filter((r) => (r.owner || "taxpayer") === o && /J/.test(String(r.code || "").toUpperCase()));
          const gross = sum(list, (r) => r.gross);
          if (!b || !(gross > 0)) { out[o] = null; continue; }
          const fromContrib = Math.min(gross, clamp0(b.contributions));
          const fromConv = Math.min(gross - fromContrib, clamp0(b.conversions));
          const earnings = clamp0(gross - fromContrib - fromConv);
          const older = clamp0(clamp0(b.conversions) - clamp0(b.recentConversions));
          const recent = clamp0(fromConv - older);
          out[o] = { gross: round2(gross), taxable: round2(earnings), penaltyBase: round2(earnings + recent) };
        }
        return out;
      },
    },
    earlyDistributionTax: {                                                                                  // Schedule 2 line 8 (Form 5329)
      compute: (g) => round2((sum(g("retirement").filter((r) => String(r.code || "").includes("1")), retirementTaxable) + sum(Object.values(g("rothEarly")).filter(Boolean), (x) => x.penaltyBase)) * P.earlyDistributionRate),
    },
    netShortTerm: { compute: (g) => { const c = g("capitalGains"); return round2((c.shortTerm || 0) - clamp0(c.carryoverShort) + sum(g("k1s"), (k) => k.shortTerm)); } },
    netLongTerm: { compute: (g) => { const c = g("capitalGains"); return round2((c.longTerm || 0) - clamp0(c.carryoverLong) + sum(g("dividends"), (d) => d.capGainDist) + g("homeSaleGain") + sum(g("k1s"), (k) => k.longTerm) + g("assetSales").longTerm + g("form8814").capGainPart); } },
    capitalGainLine: {                                                                          // 7 (Schedule D line 16 / 21)
      compute: (g) => {
        const net = g("netShortTerm") + g("netLongTerm");
        const limit = g("filingStatus") === "mfs" ? P.capitalLossLimit.mfs : P.capitalLossLimit.other;
        return round2(net < 0 ? -Math.min(-net, limit) : net);
      },
    },
    // Preferential income for the worksheet: qualified dividends + the smaller of net LTCG and net gain.
    preferentialIncome: { compute: (g) => round2(g("qualifiedDividends") + clamp0(Math.min(g("netLongTerm"), g("netShortTerm") + g("netLongTerm")))) },
    // Form 4562 for the year (and the sales for Form 4797).
    // Only assets linked to a business, farm or rental on this return count (one whose
    // business was removed waits until it's linked again).
    depreciation: {
      compute: (g) => {
        const lists = { business: g("businesses"), farm: g("farms"), rental: g("rentals") };
        const linked = g("assets").filter((a) => { const [k, i] = String(a.activity || "").split(":"); return Boolean(lists[k]?.[Number(i)]); });
        return depreciationFor(linked, g("taxYear"));
      },
    },
    depreciationOf: { compute: (g) => (key) => g("depreciation").byActivity[key] || { s179: 0, other: 0 } },
    scheduleCsBefore179: {
      compute: (g) => {
        const S = P.selfEmployment;
        const dep = g("depreciationOf");
        return g("businesses").map((b, i) => {
          const startup = startupDeduction(b, S.startup, g("taxYear"));
          const gross = clamp0(b.income) - clamp0(b.expenses) - startup - clamp0(b.milesH1) * S.mileage[0] - clamp0(b.milesH2) * S.mileage[1] - dep(`business:${i}`).other;
          const office = Math.min(Math.min(clamp0(b.homeOfficeSqFt), S.homeOfficeMax) * S.homeOfficeRate, clamp0(gross));
          return { key: `business:${i}`, owner: b.owner || "taxpayer", profit: round2(gross - office), homeOffice: round2(office), b };
        });
      },
    },
    // Farm payroll (Form 943) per farm: wages and the employer's share of taxes are farm expenses.
    farmPayroll: {
      compute: (g) => {
        const F = P.farmPayroll;
        return g("farms").map((fm) => {
          const workers = (fm.workers || []).filter((w) => clamp0(w.wages) > 0);
          const total = sum(workers, (w) => clamp0(w.wages));
          let ficaWages = 0; let futaWages = 0;
          for (const w of workers) {
            const wages = clamp0(w.wages);
            if (!w.ownChildUnder18 && (wages >= F.perWorker || total >= F.total)) ficaWages += wages;
            if (fm.futa && !w.ownChildUnder21 && !w.ownChildUnder18 && !w.spouse) futaWages += Math.min(wages, F.futaBase);
          }
          const fica = round2(ficaWages * F.fica);
          return { wages: round2(total), ficaWages: round2(ficaWages), employerFica: fica, withholdFica: fica, futa: round2(futaWages * F.futaRate), workers: workers.length };
        });
      },
    },
    // Schedule F (cash method). Gross income lines 1–8; expenses; conservation limited.
    scheduleFsBefore179: {
      compute: (g) => {
        const S = P.selfEmployment;
        const dep = g("depreciationOf");
        const pay = g("farmPayroll");
        const co = g("carryovers") || {};
        return g("farms").map((fm, i) => {
          const deferredIn = i === 0 ? clamp0(co.cropInsurance) : 0;
          const gross = clamp0(fm.resaleSales) - clamp0(fm.resaleCost) + clamp0(fm.raised) + clamp0(fm.coop) + clamp0(fm.agPayments) + clamp0(fm.ccc)
            + clamp0(clamp0(fm.cropInsurance) - clamp0(fm.cropDeferred)) + deferredIn + clamp0(fm.customHire) + (Number(fm.other) || 0);
          const conservationWant = clamp0(fm.conservation) + (i === 0 ? clamp0(co.conservation) : 0);
          const conservation = Math.min(conservationWant, P.farm.conservationRate * clamp0(gross));
          const p = pay[i];
          const expenses = clamp0(fm.expenses) + clamp0(fm.labor) + p.wages + p.employerFica + p.futa + conservation
            + clamp0(fm.milesH1) * S.mileage[0] + clamp0(fm.milesH2) * S.mileage[1] + dep(`farm:${i}`).other;
          return { key: `farm:${i}`, owner: fm.owner || "taxpayer", gross: round2(gross), profit: round2(gross - expenses), conservation: round2(conservation), conservationOver: round2(conservationWant - conservation), cropDeferred: round2(clamp0(fm.cropDeferred)), b: fm };
        });
      },
    },
    scheduleFs: {
      compute: (g) => {
        const share = g("section179").share;
        return g("scheduleFsBefore179").map((c) => ({ ...c, profit: round2(c.profit - (share[c.key] || 0)) }));
      },
    },
    farmIncome: { compute: (g) => round2(sum(g("scheduleFs"), (c) => c.profit)) },                 // Sch 1 line 6
    // Farmers' estimated tax (Form 2210-F): two-thirds of gross income from farming.
    farmGrossShare: {
      compute: (g) => {
        const farm = sum(g("scheduleFs"), (c) => c.gross);
        if (!(farm > 0)) return 0;
        const all = g("wages") + g("taxableInterest") + g("ordinaryDividends") + clamp0(g("capitalGainLine")) + farm + sum(g("businesses"), (b) => clamp0(b.income))
          + sum(g("retirement"), (r) => clamp0(r.gross)) + sum(g("rentals"), (r) => clamp0(r.rents)) + clamp0(g("otherIncome")) + g("unemploymentTotal") + g("paidLeaveIncome");
        return all > 0 ? round2(farm / all) : 0;
      },
    },
    // Schedule H.
    householdTax: {
      compute: (g) => {
        const H = P.householdEmployee;
        const list = g("householdEmployees").filter((e) => clamp0(e.wages) > 0);
        if (!list.length) return { fica: 0, futa: 0, withheld: 0, total: 0, ficaWages: 0 };
        const covered = (e) => !["spouse", "child", "parent"].includes(e.exempt);
        let ficaWages = 0; let futaWages = 0;
        for (const e of list) {
          const w = clamp0(e.wages);
          if (covered(e) && e.exempt !== "under18" && w >= H.threshold) ficaWages += w;
          if (covered(e)) futaWages += Math.min(w, H.futaBase);
        }
        const total = sum(list, (e) => clamp0(e.wages));
        const futaApplies = g("householdFutaQuarter") ?? total >= 1000;
        const fica = round2(ficaWages * H.fica);
        const futa = futaApplies ? round2(futaWages * H.futaRate) : 0;
        const withheld = round2(sum(list, (e) => clamp0(e.withheld)));
        return { fica, futa, withheld, total: round2(fica + futa + withheld), ficaWages: round2(ficaWages), futaApplies };
      },
    },
    // §179 (Form 4562 part I): this year's elected amount plus last year's carryover, up to
    // the taxable income from all active work (wages and business profits before §179);
    // the rest carries forward. Shared out to the activities by what each elected.
    section179: {
      compute: (g) => {
        const d = g("depreciation");
        const carryIn = clamp0((g("carryovers") || {}).section179);
        const want = d.section179Elected + carryIn;
        if (!want) return { allowed: 0, carryOut: 0, share: {} };
        const active = g("wages") + sum(g("scheduleCsBefore179"), (c) => c.profit) + sum(g("scheduleFsBefore179"), (c) => c.profit) + g("k1Nonpassive");
        const allowed = Math.min(want, clamp0(active));
        const f = allowed / want;
        const share = {};
        for (const [k, v] of Object.entries(d.byActivity)) if (v.s179) share[k] = round2(v.s179 * f);
        // A carryover with nothing elected this year lands on the first business or farm.
        if (carryIn) { const k = Object.keys(share)[0] || (g("businesses").length ? "business:0" : g("farms").length ? "farm:0" : "business:0"); share[k] = round2((share[k] || 0) + carryIn * f); }
        return { allowed: round2(allowed), carryOut: round2(want - allowed), share };
      },
    },
    scheduleCs: {
      compute: (g) => {
        const share = g("section179").share;
        return g("scheduleCsBefore179").map((c) => ({ ...c, profit: round2(c.profit - (share[c.key] || 0)) }));
      },
    },
    businessIncome: { compute: (g) => round2(sum(g("scheduleCs"), (c) => c.profit)) },                                     // Sch 1 line 3
    // Schedule SE for each person, and what follows from it (retirement, health insurance).
    selfEmploymentByPerson: {
      compute: (g) => {
        const S = P.selfEmployment;
        const out = {};
        for (const c of g("scheduleCs")) {
          const o = c.owner === "spouse" ? "spouse" : "taxpayer";
          out[o] ||= { profit: 0, premiums: 0, employerPlan: false, employer: 0, deferral: 0, age50: false };
          const p = out[o];
          p.profit += c.profit; p.premiums += clamp0(c.b.healthPremiums); p.employerPlan ||= Boolean(c.b.employerPlan);
          p.employer += clamp0(c.b.employerContribution); p.deferral += clamp0(c.b.deferral); p.age50 ||= Boolean(c.b.age50);
        }
        for (const c of g("scheduleFs")) {
          const o = c.owner === "spouse" ? "spouse" : "taxpayer";
          out[o] ||= { profit: 0, premiums: 0, employerPlan: false, employer: 0, deferral: 0, age50: false };
          const p = out[o];
          p.profit += c.profit; p.premiums += clamp0(c.b.healthPremiums); p.employerPlan ||= Boolean(c.b.employerPlan);
          p.farmProfit = (p.farmProfit || 0) + c.profit; p.farmGross = (p.farmGross || 0) + c.gross; p.farmOptional ||= Boolean(c.b.optionalSE);
        }
        for (const k of g("k1s")) {
          if (!(Number(k.seEarnings) > 0)) continue;
          const o = k.owner === "spouse" ? "spouse" : "taxpayer";
          out[o] ||= { profit: 0, premiums: 0, employerPlan: false, employer: 0, deferral: 0, age50: false };
          out[o].profit += Number(k.seEarnings);
        }
        const FO = P.farm.optional;
        for (const [o, p] of Object.entries(out)) {
          let net = p.profit * S.seFactor;
          // Farm optional method (Schedule SE part II): ⅔ of gross farm income, up to $7,560,
          // in place of the farm's actual net earnings — when it's more.
          p.optionalUsed = false;
          if (p.farmOptional && (p.farmGross <= FO.grossMax || p.farmProfit < FO.netUnder)) {
            const opt = Math.min((2 / 3) * clamp0(p.farmGross), FO.max);
            const actual = p.farmProfit * S.seFactor;
            if (opt > actual) { net = net - actual + opt; p.optionalUsed = true; p.optional = round2(opt); }
          }
          const ssWages = sum(g("w2s").filter((w) => (w.owner || "taxpayer") === o), (w) => w.ssWages ?? w.wages);
          p.net = round2(net);
          p.seTax = net < S.seFloor ? 0 : round2(S.ssRate * Math.min(net, clamp0(P.socialSecurityWageBase - ssWages)) + S.medicareRate * net);
          p.halfSE = round2(p.seTax / 2);
          const base = clamp0(p.profit - p.halfSE);
          const employer = Math.min(p.employer, S.employerRate * base, S.annualAdditions);
          const otherDeferrals = sum(g("w2s").filter((w) => (w.owner || "taxpayer") === o), (w) => sum((w.box12 || []).filter((x) => ["D", "E", "G", "S", "AA", "BB"].includes(x?.code)), (x) => x.amount));
          const deferral = Math.min(p.deferral, clamp0(S.deferral + (p.age50 ? S.catchUp50 : 0) - otherDeferrals), clamp0(base - employer), clamp0(S.annualAdditions - employer));
          p.retirement = round2(employer + deferral);
          p.retirementOver = round2(p.employer + p.deferral - p.retirement);
          p.health = p.employerPlan ? 0 : round2(Math.min(p.premiums, clamp0(p.profit - p.halfSE - p.retirement)));
        }
        return out;
      },
    },
    seTax: { compute: (g) => round2(Object.values(g("selfEmploymentByPerson")).reduce((t, p) => t + p.seTax, 0)) },         // Sch 2 line 4
    halfSeTax: { compute: (g) => round2(Object.values(g("selfEmploymentByPerson")).reduce((t, p) => t + p.halfSE, 0)) },    // Sch 1 line 15
    seRetirement: { compute: (g) => round2(Object.values(g("selfEmploymentByPerson")).reduce((t, p) => t + p.retirement, 0)) }, // Sch 1 line 16
    seHealth: { compute: (g) => round2(Object.values(g("selfEmploymentByPerson")).reduce((t, p) => t + p.health, 0)) },     // Sch 1 line 17
    seNetEarnings: { compute: (g) => round2(Object.values(g("selfEmploymentByPerson")).reduce((t, p) => t + (p.seTax ? p.net : 0), 0)) },
    unemploymentTotal: { compute: (g) => round2(g("unemployment") + sum(g("unemploymentForms"), (u) => u.amount)) },       // Sch 1 line 7
    paidLeaveIncome: {                                                                       // Sch 1 line 8z
      compute: (g) => round2(sum(g("paidLeave"), (p) => (p.kind === "medical" ? clamp0(p.amount) * (1 - Math.min(1, Math.max(0, p.employeeShare ?? 0.5))) : clamp0(p.amount)))),
    },
    hsaForms: {
      compute: (g) => {
        const H = P.hsa;
        const list = g("hsa");
        const families = list.filter((h) => h.coverage === "family").length;
        return list.map((h) => {
          if (!h || !(h.coverage === "self" || h.coverage === "family")) {
            const taxable = clamp0(clamp0(h?.distributions) - clamp0(h?.qualified));
            return { deduction: 0, excess: 0, taxable, extraTax: 0 };
          }
          const base = h.coverage === "family" ? (families > 1 ? H.family / 2 : H.family) : H.self;
          const limit = base + (h.age55 ? H.catchUp : 0);
          const employer = clamp0(h.employer); const personal = clamp0(h.personal);
          const room = clamp0(limit - employer);
          // Excess from earlier years still in the account is used up by this year's unused
          // room (and deducted); whatever's left is taxed 6% again (Form 5329 part VII).
          const prior = clamp0(h.priorExcess);
          const absorbed = Math.min(prior, clamp0(room - personal));
          const deduction = Math.min(personal, room) + absorbed;
          const excess = clamp0(personal + employer - limit);
          const employerExcess = clamp0(employer - limit);
          // Taken out (with its earnings) by the due date → no 6%.
          const kept = (h.excessWithdrawn ? 0 : excess) + prior - absorbed;
          const taxable = clamp0(clamp0(h.distributions) - clamp0(h.qualified));
          return { deduction: round2(deduction), excess: round2(excess), employerExcess: round2(employerExcess), excessKept: round2(kept), excessTax: round2(H.excessRate * kept), taxable: round2(taxable), extraTax: round2(h.age65 || h.disabled ? 0 : taxable * H.extraTaxRate) };
        });
      },
    },
    hsaDeduction: { compute: (g) => round2(sum(g("hsaForms"), (h) => h.deduction)) },                                        // Sch 1 line 13
    hsaTaxable: { compute: (g) => round2(sum(g("hsaForms"), (h) => h.taxable)) },                                            // Sch 1 line 8f
    hsaExtraTax: { compute: (g) => round2(sum(g("hsaForms"), (h) => h.extraTax)) },                                          // Sch 2 line 17c
    hsaExcessTax: { compute: (g) => round2(sum(g("hsaForms"), (h) => h.excessTax || 0)) },                                  // Form 5329 line 49 → Sch 2 line 8
    gamblingWinnings: { compute: (g) => round2(sum(g("gambling"), (w) => w.winnings)) },                                  // Sch 1 line 8b
    cancelledDebtIncome: { compute: (g) => round2(sum(g("cancelledDebt"), (d) => clamp0(clamp0(d.amount) - clamp0(d.excluded)))) }, // 8c
    homeSaleGain: {
      compute: (g) => {
        const h = g("homeSale");
        if (!h || !(h.gain > 0)) return 0;
        const full = g("filingStatus") === "mfj" ? P.homeSaleExclusion.mfj : P.homeSaleExclusion.other;
        // §121(c): selling early because of a job move, health or unforeseen circumstances
        // gets the share of the exclusion for the months owned and lived there (of 24).
        const partial = !h.qualifies && ["work", "health", "unforeseen"].includes(h.reason) && h.months > 0;
        const ex = h.qualifies ? full : partial ? full * Math.min(24, h.months) / 24 : 0;
        return round2(clamp0(h.gain - ex));
      },
    },
    rentalNet: { compute: (g) => { const dep = g("depreciationOf"); return round2(g("rentals").reduce((t, r, i) => t + clamp0(r.rents) - clamp0(r.expenses) - dep(`rental:${i}`).other - dep(`rental:${i}`).s179, 0) - clamp0(g("passiveCarryover"))); } },
    // Form 4797: selling business, farm or rental property.
    assetSales: { compute: (g) => salesSummary(g("depreciation").sales, { year: g("taxYear"), lookback: (g("carryovers") || {}).section1231Losses || [] }) },
    otherGains: { compute: (g) => g("assetSales").ordinary },                                   // Sch 1 line 4
    // K-1 passive income can absorb passive losses; nonpassive K-1 income just adds.
    k1Nonpassive: { compute: (g) => round2(sum(g("k1s").filter((k) => !k.passive), (k) => (Number(k.ordinary) || 0) + (Number(k.rental) || 0) + clamp0(k.guaranteed))) },
    k1Passive: { compute: (g) => round2(sum(g("k1s").filter((k) => k.passive), (k) => (Number(k.ordinary) || 0) + (Number(k.rental) || 0))) },
    incomeBeforeScheduleE: {
      compute: (g) => round2(g("wages") + g("taxableInterest") + g("ordinaryDividends") + g("iraTaxable") + g("pensionTaxable") + g("capitalGainLine") + g("businessIncome") + g("farmIncome") + g("unemploymentTotal") + g("taxableStateRefund") + g("otherIncome") + g("hsaTaxable") + g("gamblingWinnings") + g("cancelledDebtIncome") + g("paidLeaveIncome") + g("otherGains")),
    },
    // Form 8582 (simplified): passive income and losses net; a net loss from rentals with
    // active participation is allowed up to the $25,000 allowance; the rest waits.
    passiveResult: {
      compute: (g) => {
        const net = g("rentalNet") + g("k1Passive");
        if (net >= 0) return { allowed: round2(net), suspended: 0 };
        const status = g("filingStatus");
        const active = g("rentals").some((r) => r.active !== false);
        let cap = 0;
        if (active && !(status === "mfs" && !g("livedApartAllYear"))) {
          const half = status === "mfs" ? 0.5 : 1;
          cap = clamp0(P.passive.allowance * half - P.passive.rate * clamp0(g("incomeBeforeScheduleE") - P.passive.start * half));
        }
        const loss = Math.min(-net, cap, clamp0(-g("rentalNet")));
        return { allowed: round2(-loss), suspended: round2(-net - loss) };
      },
    },
    scheduleEIncome: { compute: (g) => round2(g("passiveResult").allowed + g("k1Nonpassive")) },                        // Sch 1 line 5
    schedule1BeforeNol: { compute: (g) => round2(g("scheduleEIncome") + g("businessIncome") + g("farmIncome") + g("unemploymentTotal") + g("taxableStateRefund") + g("otherIncome") + g("hsaTaxable") + g("gamblingWinnings") + g("cancelledDebtIncome") + g("paidLeaveIncome") + g("excessBusinessLoss") + g("otherGains") + g("form8814").ordinaryPart) },
    // §461(l): business losses (Schedules C and F, nonpassive K-1s) over the threshold are
    // added back (Schedule 1 line 8p) and carried as a net operating loss.
    netBusinessIncome: { compute: (g) => round2(g("businessIncome") + g("farmIncome") + g("k1Nonpassive")) },
    excessBusinessLoss: {
      compute: (g) => {
        const status = g("filingStatus");
        const th = status === "mfj" || status === "qss" ? P.excessBusinessLoss.mfj : P.excessBusinessLoss.other;
        return round2(clamp0(-g("netBusinessIncome") - th));
      },
    },
    // Schedule 1 line 8a: a carried net operating loss, up to 80% of taxable income figured
    // without it (§172(a)(2)(B)) and without the QBI deduction. That taxable income comes from
    // a second run of this return with the NOL left out, so taxable Social Security, the IRA
    // and Schedule 1-A deductions and itemizing all count as they would with no NOL.
    incomeBeforeNol: { compute: (g) => round2(g("wages") + g("taxableInterest") + g("ordinaryDividends") + g("iraTaxable") + g("pensionTaxable") + g("capitalGainLine") + g("schedule1BeforeNol")) },
    nolDeduction: {
      compute: (g, ctx) => {
        const co = g("carryovers") || {};
        const nol = clamp0(co.nol);
        if (!nol) return 0;
        const inputs = {};
        for (const k of WRITABLE) { const v = ctx.maybe(k, undefined); if (v !== undefined) inputs[k] = v; }
        inputs.carryovers = { ...co, nol: 0 };
        const without = evaluate(dictionary, inputs).value("taxableBeforeQbi");
        if (typeof without !== "number") return 0;
        return round2(Math.min(nol, P.nolRate * clamp0(without)));
      },
    },
    schedule1Income: { compute: (g) => round2(g("schedule1BeforeNol") - g("nolDeduction")) },          // 8
    incomeBeforeSS: { compute: (g) => round2(g("incomeBeforeNol") - g("nolDeduction")) },
    ssBenefits: { compute: (g) => round2(sum(g("socialSecurity"), (s) => s.benefits)) },     // 6a
    baseAdjustments: {
      compute: (g) => {
        const a = g("adjustments");
        return round2(clamp0(a.hsa) + g("hsaDeduction") + g("halfSeTax") + g("seRetirement") + g("seHealth") + Math.min(clamp0(a.educator), g("filingStatus") === "mfj" ? P.educatorMax * 2 : P.educatorMax) + clamp0(a.ira));
      },
    },
    // IRA deduction worksheet: MAGI leaves out the IRA and student loan deductions.
    iraMagi: { compute: (g) => round2(g("incomeBeforeSS") + g("ssTaxableFor")(g("baseAdjustments")) - g("baseAdjustments")) },
    iraDeduction: { compute: (g) => round2(g("iraDeductionByPerson").taxpayer + g("iraDeductionByPerson").spouse) },   // Sch 1 line 20
    iraDeductionByPerson: {
      compute: (g) => {
        const I = P.ira;
        const status = g("filingStatus");
        const list = g("iraContributions");
        const by = { taxpayer: 0, spouse: 0 };
        if (!list.some((c) => clamp0(c.traditional) > 0)) return by;
        const earned = g("earnedByPerson");
        const magi = g("iraMagi");
        const anyCovered = list.some((c) => c.covered);
        const sure = g("iraSureNondeductible");
        for (const [i, c] of list.entries()) {
          const who = c.owner === "spouse" ? "spouse" : "taxpayer";
          if (sure[i]) continue;
          const comp = status === "mfj" ? earned.taxpayer + earned.spouse : earned[who];
          const limit = Math.min(I.limit + (c.age50 ? I.catchUp : 0), clamp0(comp));
          let range = null;
          if (c.covered) range = status === "mfj" ? I.covered.mfj : status === "mfs" ? I.covered.mfs : I.covered.other;
          else if (anyCovered && status === "mfj") range = I.spouseCovered;
          let allowed = limit;
          if (range) {
            const [lo, hi] = range;
            if (magi >= hi) allowed = 0;
            else if (magi > lo) { allowed = Math.ceil((limit * (hi - magi) / (hi - lo)) / 10) * 10; if (allowed < 200) allowed = 200; allowed = Math.min(allowed, limit); }
          }
          // A contribution marked nondeductible (a backdoor Roth) isn't deducted.
          const d = Math.min(clamp0(clamp0(c.traditional) - clamp0(c.nondeductible)), allowed);
          by[who] = round2(by[who] + d);
        }
        return by;
      },
    },
    otherAdjustments: { compute: (g) => round2(g("baseAdjustments") + g("iraDeduction")) },
    // Student Loan Interest Deduction Worksheet: MAGI is income before this deduction.
    studentLoanDeduction: {
      compute: (g) => {
        const status = g("filingStatus");
        if (status === "mfs") return 0;
        const paid = Math.min(clamp0(g("adjustments").studentLoanInterest), P.studentLoanMax);
        if (!paid) return 0;
        const [lo, hi] = status === "mfj" || status === "qss" ? P.studentLoanPhaseout.mfj : P.studentLoanPhaseout.other;
        const magi = g("incomeBeforeSS") + g("ssTaxableBeforeStudentLoan") - g("otherAdjustments");
        if (magi <= lo) return round2(paid);
        if (magi >= hi) return 0;
        return round2(paid * (1 - Math.round(((magi - lo) / (hi - lo)) * 1000) / 1000));
      },
    },
    adjustmentsTotal: { compute: (g) => round2(g("otherAdjustments") + g("studentLoanDeduction")) },        // 10 (Schedule 1 part II)
    // Social Security Benefits Worksheet, given the adjustments it subtracts.
    ssTaxableFor: {
      compute: (g) => {
        const b = g("ssBenefits");
        const status = g("filingStatus");
        const key = status === "mfj" || status === "qss" ? "mfj" : status === "mfs" && !g("livedApartAllYear") ? "mfsTogether" : "other";
        const base = g("incomeBeforeSS") + g("taxExemptInterest") + b / 2;
        return (adjustments) => {
          if (b <= 0) return 0;
          const provisional = base - adjustments;                                             // worksheet line 8
          const base1 = P.socialSecurity.base1[key];
          if (provisional <= base1) return 0;
          const l10 = provisional - base1;
          const l11 = P.socialSecurity.base2[key] - base1;
          const l12 = clamp0(l10 - l11);
          const l15 = Math.min(Math.min(l10, l11) / 2, b / 2);
          return round2(Math.min(l15 + l12 * 0.85, b * 0.85));
        };
      },
    },
    // The student loan worksheet counts taxable benefits figured without its own deduction.
    ssTaxableBeforeStudentLoan: { compute: (g) => g("ssTaxableFor")(g("otherAdjustments")) },
    ssTaxable: { compute: (g) => g("ssTaxableFor")(g("adjustmentsTotal")) },                   // 6b
    totalIncome: { compute: (g) => round2(g("incomeBeforeSS") + g("ssTaxable")) },          // 9
    agi: { compute: (g) => round2(g("totalIncome") - g("adjustmentsTotal")) },              // 11
    magi: { compute: (g) => g("agi") },  // + excluded foreign income etc. (not covered)

    // Deductions (lines 12–14)
    standardDeduction: {
      compute: (g) => {
        const status = g("filingStatus");
        const t = g("taxpayer"); const s = g("spouse");
        const per = married(status) ? P.additionalStandard.married : P.additionalStandard.unmarried;
        let n = (t.age65 ? 1 : 0) + (t.blind ? 1 : 0);
        if (status === "mfj" || status === "qss") n += (s.age65 ? 1 : 0) + (s.blind ? 1 : 0);
        return P.standard[fs(status)] + n * per;
      },
    },
    saltDeduction: {
      compute: (g) => {
        const it = g("itemized");
        // Employee Paid Leave premiums count as state income tax (Rev. Rul. 2025-4).
        const stateTax = it.stateIncomeTax ?? sum(g("w2s"), (w) => (w.stateWithheld || 0) + (w.paidLeavePremium || 0));
        const paid = clamp0(stateTax) + clamp0(it.realEstateTax) + clamp0(it.personalPropertyTax);
        const f = g("filingStatus") === "mfs" ? P.salt.mfsFactor : 1;
        const cap = Math.max(P.salt.floor * f, P.salt.cap * f - P.salt.rate * clamp0(g("magi") - P.salt.threshold * f));
        return round2(Math.min(paid, cap));
      },
    },
    mortgageInterestDeduction: {
      compute: (g) => {
        const it = g("itemized");
        // Points on buying the main home deduct in the year paid (1098 box 6).
        const interest = clamp0(it.mortgageInterest) + clamp0(it.mortgagePoints);
        const limit = g("filingStatus") === "mfs" ? P.mortgageDebtLimit.mfs : P.mortgageDebtLimit.other;
        const bal = clamp0(it.mortgageBalance);
        return round2(bal > limit ? interest * (limit / bal) : interest);
      },
    },
    mortgageInsuranceDeduction: {                                                            // Schedule A line 8d
      compute: (g) => {
        const paid = clamp0(g("itemized").mortgageInsurance);
        const M = P.mortgageInsurance;
        if (!paid || !M) return 0;                     // not deductible before 2026
        const k = g("filingStatus") === "mfs" ? "mfs" : "other";
        const steps = Math.ceil(clamp0(g("agi") - M.start[k]) / M.step[k]);
        return round2(paid * clamp0(1 - M.rate * steps));
      },
    },
    // Schedule A lines 11–13 with the AGI limits (Pub. 526 worksheet 2 order): cash first, up
    // to 60% of AGI; then non-cash, up to 50% of AGI less the cash deducted. What's over
    // carries 5 years and keeps its kind (cash 60%, non-cash 50%); in each kind this year's
    // gifts are used before the carried ones (§170(d)(1)).
    charityParts: {
      compute: (g) => {
        const it = g("itemized");
        const co = g("carryovers") || {};
        const agi = clamp0(g("agi"));
        const L = P.charityLimit;
        const cashNow = Math.min(clamp0(it.charityCash), L.cash * agi);
        const cashCarry = Math.min(clamp0(co.charity), clamp0(L.cash * agi - cashNow));
        const room = clamp0(L.noncash * agi - cashNow - cashCarry);
        const ncNow = Math.min(clamp0(it.charityNonCash), room);
        const ncCarry = Math.min(clamp0(co.charityNonCash), clamp0(room - ncNow));
        return {
          allowed: round2(ncNow + ncCarry + cashNow + cashCarry),
          cashOut: round2(clamp0(it.charityCash) + clamp0(co.charity) - cashNow - cashCarry),
          nonCashOut: round2(clamp0(it.charityNonCash) + clamp0(co.charityNonCash) - ncNow - ncCarry),
        };
      },
    },
    charityAllowed: { compute: (g) => g("charityParts").allowed },
    charityCarryOut: { compute: (g) => round2(g("charityParts").cashOut + g("charityParts").nonCashOut) },
    itemizedDeductions: {                                                                     // Schedule A line 17
      compute: (g) => {
        const it = g("itemized");
        const agi = g("agi");
        const medical = clamp0(clamp0(it.medical) - P.medicalFloorRate * agi);
        const charity = clamp0(g("charityAllowed") - P.charityFloorRate * agi);
        const gambling = Math.min(P.gamblingLossRate * clamp0(g("gamblingLosses")), g("gamblingWinnings"));
        return round2(medical + g("saltDeduction") + g("mortgageInterestDeduction") + g("mortgageInsuranceDeduction") + charity + gambling);
      },
    },
    // §68 (from 2026): itemized deductions are cut by 2/37 of the lesser of the deductions or
    // the income above where the 37% bracket starts (taxable income figured without this cut,
    // plus the itemized deductions — here AGI less Schedule 1-A; the QBI deduction is left
    // out of that, which can only make the cut a little larger).
    itemizedReduction: {
      compute: (g) => {
        const it = g("itemizedDeductions");
        if (!(it > 0) || !P.itemizedCut) return 0;    // from 2026
        const b = P.brackets[g("filingStatus") === "qss" ? "mfj" : g("filingStatus")] || P.brackets.single;
        const start = b[b.length - 2][0];
        return round2((2 / 37) * Math.min(it, clamp0(g("agi") - g("schedule1A") - start)));
      },
    },
    itemizedAllowed: { compute: (g) => round2(g("itemizedDeductions") - g("itemizedReduction")) },
    itemizing: { compute: (g) => Boolean(g("forceItemize")) || (!g("forceStandard") && g("itemizedAllowed") > g("standardDeduction")) },
    deduction: { compute: (g) => (g("itemizing") ? g("itemizedAllowed") : g("standardDeduction")) },        // 12
    // Charity for people who don't itemize (from 2026), cash gifts only.
    nonItemizerCharity: {
      compute: (g) => (g("itemizing") ? 0 : Math.min(clamp0(g("itemized").charityCash), byStatus(P.charityNonItemizer, g("filingStatus"), "single"))),
    },
    seniorDeduction: {
      compute: (g) => {
        const status = g("filingStatus");
        if (status === "mfs") return 0;
        const t = g("taxpayer"); const s = g("spouse");
        const people = (t.age65 ? 1 : 0) + ((status === "mfj" || status === "qss") && s.age65 ? 1 : 0);
        if (!people) return 0;
        const th = P.senior.threshold[fs(status)] ?? P.senior.threshold.single;
        return round2(people * clamp0(P.senior.amount - P.senior.rate * clamp0(g("magi") - th)));
      },
    },
    tipsDeduction: {
      compute: (g) => {
        const status = g("filingStatus");
        if (status === "mfs") return 0;
        const th = P.tips.threshold[fs(status)] ?? P.tips.threshold.single;
        return round2(clamp0(Math.min(clamp0(g("newDeductions").qualifiedTips), P.tips.cap) - P.tips.per1000 * Math.floor(per1000(g("magi") - th))));
      },
    },
    overtimeDeduction: {
      compute: (g) => {
        const status = g("filingStatus");
        if (status === "mfs") return 0;
        const k = fs(status);
        const cap = P.overtime.cap[k] ?? P.overtime.cap.single;
        const th = P.overtime.threshold[k] ?? P.overtime.threshold.single;
        return round2(clamp0(Math.min(clamp0(g("newDeductions").qualifiedOvertime), cap) - P.overtime.per1000 * Math.floor(per1000(g("magi") - th))));
      },
    },
    carLoanDeduction: {
      compute: (g) => {
        const th = P.carLoan.threshold[fs(g("filingStatus"))] ?? P.carLoan.threshold.single;
        return round2(clamp0(Math.min(clamp0(g("newDeductions").carLoanInterest), P.carLoan.cap) - P.carLoan.per1000 * Math.ceil(per1000(g("magi") - th))));
      },
    },
    schedule1A: { compute: (g) => round2(g("seniorDeduction") + g("tipsDeduction") + g("overtimeDeduction") + g("carLoanDeduction")) },                       // 13b
    taxableBeforeQbi: { compute: (g) => round2(clamp0(g("agi") - g("deduction") - g("nonItemizerCharity") - g("schedule1A"))) },
    // Form 4797 ordinary income from a business's or farm's equipment counts as its QBI
    // (§1245 recapture, a net §1231 loss, the §1231 look-back amount — Reg. §1.199A-3(b)(2)(ii)(A));
    // only gain treated as capital is left out. By activity key.
    qbiSaleOrdinary: {
      compute: (g) => {
        const sales = g("depreciation").sales.filter((x) => !x.rental);
        const all = g("depreciation").sales;
        const net1231 = sum(all, (x) => x.section1231);
        const pos = sum(all, (x) => clamp0(x.section1231));
        const recaptured = g("assetSales").recaptured1231;
        const out = {};
        for (const x of sales) {
          let v = x.ordinary;
          if (net1231 < 0) v += x.section1231;          // §1231(a)(2): all of it ordinary
          else if (recaptured > 0 && pos > 0) v += recaptured * clamp0(x.section1231) / pos;
          out[x.activity] = round2((out[x.activity] || 0) + v);
        }
        return out;
      },
    },
    qbi: { compute: (g) => round2(g("businessIncome") + g("farmIncome") + sum(g("k1s"), (k) => k.qbi) + sum(g("qbiBusinesses").list.filter((b) => b.key), (b) => b.saleOrdinary || 0) - g("halfSeTax") - g("seHealth") - g("seRetirement")) },
    // Form 8995-A part by part. Each business: its QBI (profit less its share of half the
    // SE tax, SE health insurance and SE retirement), the W-2 wages it paid, and the UBIA of
    // its property still in its depreciable period (the later of 10 years or the recovery
    // period). Losses (and a qualified business loss carried in) are shared out against
    // the profitable businesses in proportion; a net loss carries forward.
    qbiBusinesses: {
      compute: (g) => {
        const year = g("taxYear");
        const ubiaOf = (key) => sum(g("assets").filter((a) => (a.activity || "business:0") === key), (a) => ubiaFor(a, year));
        const list = [];
        g("scheduleCs").forEach((c, i) => list.push({ key: c.key, name: c.b.name || `Business ${i + 1}`, profit: c.profit, wages: clamp0(c.b.wagesPaid), ubia: ubiaOf(c.key), sstb: Boolean(c.b.sstb), se: true }));
        const pay = g("farmPayroll");
        // A farm's share of income from co-op patronage (for the §199A(b)(7) patron reduction).
        g("scheduleFs").forEach((c, i) => list.push({ key: c.key, name: c.b.name || `Farm ${i + 1}`, profit: c.profit, wages: clamp0(pay[i]?.wages), ubia: ubiaOf(c.key), sstb: false, se: true, coopShare: c.gross > 0 ? Math.min(1, clamp0(c.b.qualifiedPayments ?? c.b.coop) / c.gross) : 0 }));
        g("k1s").forEach((k, i) => { if (Number(k.qbi)) list.push({ key: `k1:${i}`, name: k.entity || `K-1 ${i + 1}`, profit: Number(k.qbi) || 0, wages: clamp0(k.w2Wages), ubia: clamp0(k.ubia), sstb: Boolean(k.sstb), se: false }); });
        const saleOrd = g("qbiSaleOrdinary");
        for (const b of list) b.seProfit = b.profit;
        for (const b of list) if (saleOrd[b.key]) { b.saleOrdinary = saleOrd[b.key]; b.profit = round2(b.profit + saleOrd[b.key]); }
        // Half the SE tax, SE health insurance and SE retirement come off the businesses that earn SE income.
        const seLess = g("halfSeTax") + g("seHealth") + g("seRetirement");
        const sePos = sum(list.filter((b) => b.se && b.seProfit > 0), (b) => b.seProfit);
        for (const b of list) b.qbi = b.profit - (b.se && b.seProfit > 0 && sePos > 0 ? seLess * b.seProfit / sePos : 0);
        // A specified service business counts only in part inside the phase-in range and not
        // at all above it — its loss as well as its profit (§199A(d)(3)).
        const S = P.selfEmployment; const st = g("filingStatus");
        const th = st === "mfj" ? S.qbiThreshold.mfj : st === "mfs" ? S.qbiThreshold.mfs : S.qbiThreshold.other;
        const over = Math.min(1, clamp0(g("taxableBeforeQbi") - th) / (st === "mfj" ? S.qbiRange.mfj : S.qbiRange.other));
        for (const b of list) { b.share = b.sstb ? 1 - over : 1; b.qbi *= b.share; }
        const carriedLoss = clamp0((g("carryovers") || {}).qbiLoss);
        const losses = sum(list.filter((b) => b.qbi < 0), (b) => -b.qbi) + carriedLoss;
        const gains = sum(list.filter((b) => b.qbi > 0), (b) => b.qbi);
        for (const b of list) {
          if (b.qbi < 0) b.net = 0;
          else b.net = gains > 0 ? b.qbi - Math.min(losses, gains) * b.qbi / gains : 0;
          b.qbi = round2(b.qbi); b.net = round2(b.net); b.ubia = round2(b.ubia);
        }
        return { list, lossOut: round2(clamp0(losses - gains)) };
      },
    },
    // Qualified REIT dividends (1099-DIV box 5; held over 45 days — Liv assumes so).
    reitDividends: { compute: (g) => round2(sum(g("dividends"), (d) => d.section199A)) },
    qbiDeduction: {                                                                           // 13b (Form 8995 / 8995-A)
      compute: (g) => {
        const S = P.selfEmployment;
        const q = g("qbi");
        const reit = g("reitDividends");
        if (q <= 0 && !g("qbiBusinesses").list.some((b) => b.net > 0) && !sum(g("farms"), (f) => clamp0(f.coopDeduction)) && !reit) return 0;
        const ti = g("taxableBeforeQbi");
        const status = g("filingStatus");
        // §199A(e)(2): only a joint return gets the doubled amounts (not a surviving spouse).
        const th = status === "mfj" ? S.qbiThreshold.mfj : status === "mfs" ? S.qbiThreshold.mfs : S.qbiThreshold.other;
        const range = status === "mfj" ? S.qbiRange.mfj : S.qbiRange.other;
        const over = Math.min(1, clamp0(ti - th) / range);
        let combined = 0;
        let counted = 0;   // QBI still counted after the specified-service cut (for the $400 minimum)
        for (const b of g("qbiBusinesses").list) {
          if (!(b.net > 0)) continue;
          // A specified service business only counts in part inside the range, not at all above
          // it (its QBI was already cut in qbiBusinesses; the wages and UBIA are cut here).
          const share = b.share ?? 1;
          const qb = b.net; const w = b.wages * share; const u = b.ubia * share;
          counted += qb;
          const full = S.qbiRate * qb;
          const limit = Math.max(0.5 * w, 0.25 * w + 0.025 * u);
          let part = full;
          if (over >= 1) part = Math.min(full, limit);
          else if (over > 0 && full > limit) part = full - (full - limit) * over;
          // §199A(b)(7): a co-op patron's part is cut by the lesser of 9% of the QBI from co-op
          // payments or 50% of the wages that go with them.
          if (b.coopShare > 0) part = Math.max(0, part - Math.min(0.09 * qb * b.coopShare, 0.5 * w * b.coopShare));
          combined += part;
        }
        // REIT dividends (1099-DIV box 5): 20%, with no wage or property limit (Form 8995 line 6).
        combined += S.qbiRate * reit;
        const cap = S.qbiRate * clamp0(ti - g("preferentialIncome"));
        let d = Math.min(combined, cap);
        // §199A(i) (OBBBA): at least $400 with $1,000+ of QBI from active businesses — the
        // wage limits don't reduce it; a specified service business above the range has no QBI.
        if (Math.min(q, counted) >= S.qbiMinimumFloor) d = Math.max(d, Math.min(S.qbiMinimum, ti));
        // §199A(g) deduction a co-op passes through (1099-PATR box 6): Form 8995-A line 38 —
        // no more than taxable income before the deduction (line 33) less line 37 (not reduced
        // by net capital gain; checked against the 2024 form, 2026-12-06).
        const passed = sum(g("farms"), (f) => clamp0(f.coopDeduction));
        if (passed > 0) d += Math.min(passed, clamp0(ti - d));
        return round2(d);
      },
    },
    taxableIncome: { compute: (g) => round2(clamp0(g("taxableBeforeQbi") - g("qbiDeduction"))) },                                 // 15

    // Tax and credits (lines 16–24)
    incomeTax: { compute: (g) => qdcgTaxWith1250(g("taxableIncome"), g("preferentialIncome"), g("assetSales").unrecaptured1250, g("filingStatus")) },          // 16
    qualifyingChildren: { compute: (g) => g("dependents").filter((d) => d.qualifyingChild).length },
    otherDependents: { compute: (g) => g("dependents").filter((d) => !d.qualifyingChild).length },
    // Wages plus net self-employment earnings (profit less half the SE tax).
    earnedIncome: { compute: (g) => round2(g("wages") + Object.values(g("selfEmploymentByPerson")).reduce((t, p) => t + p.profit - p.halfSE, 0)) },
    earnedByPerson: {
      compute: (g) => {
        const m = g("w2s").reduce((acc, w) => { const o = w.owner === "spouse" ? "spouse" : "taxpayer"; acc[o] += Number(w.wages) || 0; return acc; }, { taxpayer: 0, spouse: 0 });
        for (const [o, p] of Object.entries(g("selfEmploymentByPerson"))) m[o] += p.profit - p.halfSE;
        return m;
      },
    },
    childCreditBeforeLimit: {
      compute: (g) => {
        const status = g("filingStatus");
        const t = g("taxpayer"); const s = g("spouse");
        const hasSsn = t.ssn !== false || ((status === "mfj") && s.ssn !== false);
        const kids = hasSsn ? g("qualifyingChildren") : 0;
        const full = kids * P.ctc.perChild + g("otherDependents") * P.ctc.otherDependent;
        const th = status === "mfj" || status === "qss" ? P.ctc.threshold.mfj : P.ctc.threshold.other;
        return clamp0(full - P.ctc.per1000 * per1000Ceil(g("magi") - th));
      },
    },
    dependentCareCredit: {                                                                    // Form 2441 → Schedule 3 line 2
      compute: (g) => {
        const status = g("filingStatus");
        const people = g("dependents").filter((d) => d.careQualifying).length;
        if (!people || status === "mfs" && !g("livedApartAllYear")) return 0;
        const benefits = sum(g("w2s"), (w) => w.dependentCareBenefits);
        const excluded = Math.min(clamp0(benefits), status === "mfs" ? P.dependentCare.benefitExclusion.mfs : P.dependentCare.benefitExclusion.other);
        const limit = clamp0((people >= 2 ? P.dependentCare.limitTwo : P.dependentCare.limitOne) - excluded);
        const earners = g("earnedByPerson");
        const lowestEarned = status === "mfj" ? Math.min(earners.taxpayer || 0, earners.spouse || 0) : (earners.taxpayer || 0);
        // Form 2441 line 3: the smaller of expenses, the limit less excluded benefits, and earned income.
        const expenses = Math.min(clamp0(g("dependentCareExpenses")), limit, lowestEarned);
        const agi = g("agi");
        const D = P.dependentCare;
        let rate = Math.max(D.mid, D.top - Math.ceil(clamp0(agi - D.firstThreshold) / D.step) / 100);
        const k = status === "mfj" ? "mfj" : "other";
        if (agi > D.secondThreshold[k]) rate = Math.max(D.low, D.mid - Math.ceil((agi - D.secondThreshold[k]) / D.secondStep[k]) / 100);
        return round2(clamp0(expenses) * rate);
      },
    },
    // Foreign tax (10 years) and adoption credit (5 years) carried in, by the year each
    // came from (`carryovers.foreignTaxYears` / `adoptionYears`, kept by taxes/carryovers.js).
    // What's past its last year is dropped. A typed total that doesn't match the years
    // counts as carried from last year.
    carryVintages: {
      compute: (g) => {
        const co = g("carryovers") || {};
        const year = g("taxYear");
        const one = (total, list, life) => {
          const t = clamp0(total);
          let rows = (list || []).filter((x) => Number(x?.year) && clamp0(x.amount) > 0).map((x) => ({ year: Number(x.year), amount: round2(clamp0(x.amount)) })).sort((a, b) => a.year - b.year);
          if (!rows.length || Math.abs(sum(rows, (x) => x.amount) - t) >= 1) rows = t > 0 ? [{ year: year - 1, amount: round2(t) }] : [];
          const live = rows.filter((x) => year <= x.year + life);
          return { list: live, total: round2(sum(live, (x) => x.amount)), expired: round2(sum(rows, (x) => x.amount) - sum(live, (x) => x.amount)) };
        };
        return { foreignTax: one(co.foreignTax, co.foreignTaxYears, 10), adoption: one(co.adoption, co.adoptionYears, 5) };
      },
    },
    foreignTaxCredit: {                                                                       // Schedule 3 line 1 (election, no 1116)
      compute: (g) => {
        const paid = clamp0(g("foreignTaxPaid"));
        const carry = g("carryVintages").foreignTax.total;
        const limit = P.foreignTaxElection[fs(g("filingStatus"))] ?? P.foreignTaxElection.single;
        // The election (no Form 1116) can't use a carryover.
        if (paid > 0 && paid <= limit && !carry) return round2(Math.min(paid, g("incomeTax")));
        // Form 1116 (one basket, simplified): US tax × foreign income ÷ taxable income; a
        // carryover from the last 10 years fills any room left.
        const fi = g("foreignIncome");
        if ((paid > 0 || carry > 0) && fi != null && g("taxableIncome") > 0) return round2(Math.min(paid + carry, g("incomeTax") * Math.min(1, clamp0(fi) / g("taxableIncome"))));
        return 0;
      },
    },
    // Form 8962.
    familySize: { compute: (g) => 1 + (g("filingStatus") === "mfj" ? 1 : 0) + g("dependents").length },
    householdIncome: { compute: (g) => round2(g("agi") + g("taxExemptInterest") + clamp0(g("ssBenefits") - g("ssTaxable"))) },
    premiumTaxCredit: {
      compute: (g) => {
        const m = g("marketplace");
        if (!m || !(m.premiums > 0)) return { ptc: 0, advance: 0, pct: null };
        const advance = clamp0(m.advance);
        if (g("filingStatus") === "mfs") return { ptc: 0, advance, pct: null };
        const T = P.ptc;
        const fpl = T.poverty.base + T.poverty.perPerson * (g("familySize") - 1);
        const pct = Math.floor((g("householdIncome") / fpl) * 100);
        // Through 2025 there was no 400% cliff: above it, 8.5% of income (T.above400).
        if (pct < 100 || (pct > 400 && T.above400 == null)) return { ptc: 0, advance, pct };
        const [lo, hi, a, b] = T.bands.find(([l, h]) => pct >= l && (pct < h || h === 400)) || T.bands[T.bands.length - 1];
        const figure = pct > 400 ? T.above400 : Math.round((a + (b - a) * ((pct - lo) / (hi - lo))) * 10000) / 10000;
        const contribution = g("householdIncome") * figure;
        return { ptc: round2(clamp0(Math.min(clamp0(m.premiums), clamp0(m.slcsp) - contribution))), advance, pct, figure };
      },
    },
    netPremiumTaxCredit: { compute: (g) => { const p = g("premiumTaxCredit"); return round2(clamp0(p.ptc - p.advance)); } },     // Sch 3 line 9
    // Paying back advance credit: capped by income band through 2025 (Form 8962 table 5);
    // no cap from 2026 (OBBBA).
    excessAdvancePtc: {                                                                                                         // Sch 2 line 1a
      compute: (g) => {
        const p = g("premiumTaxCredit");
        const excess = round2(clamp0(p.advance - p.ptc));
        const cap = P.ptc.repaymentCap;
        if (!cap || p.pct == null) return excess;
        const row = cap.find(([upTo]) => p.pct < upTo);
        if (!row) return excess;
        return round2(Math.min(excess, g("filingStatus") === "single" ? row[1] : row[2]));
      },
    },
    saversCredit: {                                                                           // Form 8880 → Sch 3 line 4
      compute: (g) => {
        const S = P.savers;
        if (g("taxpayer").aotcNoRefund) return 0;
        const status = g("filingStatus");
        const tiers = status === "mfj" ? S.tiers.mfj : status === "hoh" ? S.tiers.hoh : S.tiers.other;
        const agi = g("agi");
        const i = tiers.findIndex((t) => agi <= t);
        if (i < 0) return 0;
        const per = { taxpayer: 0, spouse: 0 };
        for (const c of g("iraContributions")) per[c.owner === "spouse" ? "spouse" : "taxpayer"] += clamp0(c.traditional) + clamp0(c.roth);
        const codes = ["D", "E", "F", "G", "H", "S", "AA", "BB", "EE"];
        for (const w of g("w2s")) per[w.owner === "spouse" ? "spouse" : "taxpayer"] += sum((w.box12 || []).filter((x) => codes.includes(x?.code)), (x) => x.amount);
        for (const b of g("businesses")) per[b.owner === "spouse" ? "spouse" : "taxpayer"] += clamp0(b.deferral);
        const people = status === "mfj" ? ["taxpayer", "spouse"] : ["taxpayer"];
        const base = people.reduce((t, k) => t + Math.min(per[k], S.perPerson), 0);
        return round2(base * S.rates[i]);
      },
    },
    adoptionCredit: {                                                                         // Form 8839
      compute: (g) => {
        const A = P.adoption;
        const kids = g("adoptions").filter((a) => clamp0(a.expenses) > 0);
        const carry = g("carryVintages").adoption.total;
        // Filing separately: no credit this year, but a carryforward isn't lost — it waits.
        if (g("filingStatus") === "mfs") return { refundable: 0, nonrefundable: 0, held: round2(carry) };
        if (!kids.length) return { refundable: 0, nonrefundable: round2(carry) };
        const [lo, hi] = A.phaseout;
        const factor = clamp0(1 - Math.round((clamp0(g("magi") - lo) / (hi - lo)) * 1000) / 1000);
        let refundable = 0; let total = 0;
        for (const k of kids) {
          const c = Math.min(clamp0(k.expenses), A.max) * factor;
          total += c; refundable += Math.min(c, A.refundable);
        }
        return { refundable: round2(refundable), nonrefundable: round2(total - refundable + carry) };
      },
    },
    adoptionRefundable: { compute: (g) => g("adoptionCredit").refundable },                   // 1040 line 30 (2026)
    // Form 8863: tentative credits before the income limit.
    educationTentative: {
      compute: (g) => {
        const E = P.education;
        let aotc = 0; let llcBase = 0;
        for (const st of g("students")) {
          const net = clamp0(clamp0(st.expenses) - clamp0(st.scholarships));
          if (st.aotc) aotc += Math.min(net, E.aotcFirst) + E.aotcSecondRate * Math.min(clamp0(net - E.aotcFirst), E.aotcSecond);
          else llcBase += net;
        }
        return { aotc: round2(aotc), llc: round2(E.llcRate * Math.min(llcBase, E.llcMax)) };
      },
    },
    educationFactor: {
      compute: (g) => {
        const status = g("filingStatus");
        if (status === "mfs") return 0;
        const [lo, hi] = status === "mfj" ? P.education.phaseout.mfj : P.education.phaseout.other;
        return Math.min(1, Math.round(clamp0((hi - g("magi")) / (hi - lo)) * 1000) / 1000);
      },
    },
    aotcAllowed: { compute: (g) => dollars(g("educationTentative").aotc * g("educationFactor")) },
    // Line 8: 40% refundable — not for a filer under 24 whose earned income is under half
    // their support (kiddie-tax rule), which Liv asks about.
    aotcRefundable: { compute: (g) => (g("taxpayer").aotcNoRefund ? 0 : dollars(g("aotcAllowed") * P.education.refundableRate)) },
    educationNonrefundableBeforeLimit: { compute: (g) => round2(g("aotcAllowed") - g("aotcRefundable") + dollars(g("educationTentative").llc * g("educationFactor"))) },
    // Schedule 3 order: foreign tax, dependent care, education, then (8812) the child credit.
    creditStack: {
      compute: (g) => {
        let room = g("taxBeforeCredits");
        const take = (x) => { const used = Math.min(clamp0(x), clamp0(room)); room -= used; return round2(used); };
        const ftc = take(g("foreignTaxCredit"));
        const care = take(g("dependentCareCredit"));
        const education = take(g("educationNonrefundableBeforeLimit"));
        const savers = take(g("saversCredit"));
        const ctc = take(g("childCreditBeforeLimit"));
        const adoption = take(g("adoptionCredit").nonrefundable);
        // Form 8801 line 25: regular tax less the credits above, less tentative minimum tax.
        const amtRoom = clamp0(g("incomeTax") + g("form8814").tax - (ftc + care + education + savers + ctc + adoption) - g("tentativeMinimumTax"));
        const amtCredit = take(Math.min(clamp0((g("carryovers") || {}).amtCredit), amtRoom));
        return { ftc, care, education, savers, ctc, adoption, amtCredit };
      },
    },
    educationCredit: { compute: (g) => g("creditStack").education },                          // Schedule 3 line 3
    saversCreditUsed: { compute: (g) => g("creditStack").savers },
    // Line 18: income tax plus Schedule 2 part I (excess advance premium credit).
    // Schedule J (farm income averaging): the best election, used only when it saves. The
    // minimum tax is figured on the regular tax without it (§55(c)(2)), so the saving comes
    // off after the AMT comparison.
    scheduleJ: {
      compute: (g) => {
        const fa = g("farmAveraging");
        const farm = g("farmIncome");   // elected farm income comes from Schedule F profit
        if (!fa?.base || !(farm > 0)) return null;
        const ti = g("taxableIncome"); const pref = g("preferentialIncome");
        const max = Math.min(farm, clamp0(ti - pref));
        const status = g("filingStatus");
        return bestElection({
          base: fa.base, status, year: g("taxYear"), max, normalTax: g("incomeTax"),
          currentTax: (e) => qdcgTaxWith1250(ti - e, pref, g("assetSales").unrecaptured1250, status),
        });
      },
    },
    // Line 16: tax, less any farm income averaging saving, plus Form 8814's tax on children's income.
    line16Tax: { compute: (g) => round2(g("incomeTax") - (g("scheduleJ")?.saving || 0) + g("form8814").tax) },                       // 16
    taxBeforeCredits: { compute: (g) => round2(g("line16Tax") + g("amt") + g("excessAdvancePtc")) },
    nonrefundableCredits: { compute: (g) => { const c = g("creditStack"); return round2(c.ftc + c.care + c.education + c.savers + c.ctc + c.adoption + c.amtCredit); } },
    // Form 8801: minimum tax paid in earlier years on timing items (stock options) comes
    // back as a credit, up to regular tax (less the other nonrefundable credits) over the tentative
    // minimum tax.
    amtCreditAllowed: { compute: (g) => g("creditStack").amtCredit },
    // This year's AMT from timing items becomes next year's credit (Liv credits the ISO
    // share of the AMT adjustments; SALT and other exclusion items never come back).
    amtCreditGenerated: {
      compute: (g) => {
        const amt = g("amt");
        if (!(amt > 0)) return 0;
        const a = g("amtItems") || {};
        const iso = clamp0(a.iso);
        const back = g("itemizing") ? g("saltDeduction") : g("deduction");
        const all = iso + clamp0(a.privateBonds) + clamp0(a.other) + back;
        return all > 0 ? round2(amt * iso / all) : 0;
      },
    },
    childCreditUsed: { compute: (g) => g("creditStack").ctc },
    additionalChildCredit: {                                                                  // Schedule 8812 → line 28
      compute: (g) => {
        const unused = clamp0(g("childCreditBeforeLimit") - g("childCreditUsed"));
        if (!unused) return 0;
        const kids = g("qualifyingChildren");
        const byEarned = clamp0(g("earnedIncome") - P.ctc.earnedFloor) * P.ctc.earnedRate;
        return dollars(Math.min(unused, kids * P.ctc.refundablePerChild, byEarned));
      },
    },
    investmentIncome: {                                                                      // EIC Worksheet / Pub 596
      compute: (g) => round2(g("taxableInterest") + g("taxExemptInterest") + g("ordinaryDividends") + clamp0(g("capitalGainLine"))),
    },
    eitcChildren: { compute: (g) => Math.min(3, g("dependents").filter((d) => d.eitcChild ?? d.qualifyingChild).length) },
    earnedIncomeCredit: {                                                                     // line 27
      compute: (g) => {
        const status = g("filingStatus");
        if (status === "mfs" && !g("livedApartAllYear")) return 0;
        if (g("investmentIncome") > P.eitc.investmentLimit) return 0;
        const earned = g("earnedIncome");
        if (earned <= 0) return 0;
        const n = g("eitcChildren");
        const t = g("taxpayer"); const s = g("spouse");
        // No qualifying child: someone on the return must be 25–64.
        if (n === 0) {
          const ok = (p) => p && !p.age65 && !p.under25;
          if (!(ok(t) || (status === "mfj" && ok(s)))) return 0;
        }
        const E = P.eitc;
        const mid = (x) => Math.floor(clamp0(x) / 50) * 50 + 25;
        const start = (status === "mfj" ? E.start.mfj : E.start.other)[n];
        const credit = (income) => Math.min(E.max[n], mid(earned) * E.phaseIn[n]) - E.phaseOut[n] * clamp0(mid(income) - start);
        // Both earned income and AGI are tested; the smaller credit counts.
        const c = Math.min(credit(earned), g("agi") > earned ? credit(g("agi")) : Infinity);
        return clamp0(Math.round(c));
      },
    },
    amti: {                                                                                   // Form 6251 line 4
      compute: (g) => {
        const a = g("amtItems") || {};
        const back = g("itemizing") ? g("saltDeduction") : g("deduction");
        // §68's 2/37 cut doesn't apply for the minimum tax (§56(b)(1)(F)): the full itemized
        // deductions count, so the cut (already in taxable income) comes off.
        return round2(g("taxableIncome") + back - (g("itemizing") ? g("itemizedReduction") : 0) + clamp0(a.iso) + clamp0(a.privateBonds) + (Number(a.other) || 0));
      },
    },
    amtExemption: {
      compute: (g) => {
        const k = g("filingStatus") === "mfj" || g("filingStatus") === "qss" ? "mfj" : g("filingStatus") === "mfs" ? "mfs" : "other";
        return round2(clamp0(P.amt.exemption[k] - P.amt.phaseRate * clamp0(g("amti") - P.amt.phaseStart[k])));
      },
    },
    tentativeMinimumTax: {
      compute: (g) => {
        const base = clamp0(g("amti") - g("amtExemption"));
        return qdcgTax(base, g("preferentialIncome"), g("filingStatus"), amtOrdinaryTax);
      },
    },
    // Form 6251 line 10: regular tax = Form 1040 line 16 — Form 8814's tax included, without
    // Schedule J (§55(c)(2)) — less the foreign tax credit.
    amt: { compute: (g) => round2(clamp0(g("tentativeMinimumTax") - (g("incomeTax") + g("form8814").tax - g("foreignTaxCredit")))) },          // Sch 2 line 1 (6251)
    niit: {                                                                                   // Form 8960
      compute: (g) => {
        const status = g("filingStatus");
        // Gains on selling things used in a business or farm you work in aren't investment income.
        // Rentals and passive K-1s are investment income (Form 8960 line 4a), and so is the
        // ordinary part of selling rental property (line 5a / 7) — not a business you work in.
        const nii = clamp0(g("taxableInterest") + g("ordinaryDividends") + clamp0(g("capitalGainLine")) - g("assetSales").activeGain + g("form8814").ordinaryPart + g("passiveResult").allowed + g("assetSales").rentalOrdinary);
        const over = clamp0(g("magi") - P.niit.threshold[status] );
        return round2(Math.min(nii, over) * P.niit.rate);
      },
    },
    additionalMedicare: {                                                                     // Form 8959 part I
      compute: (g) => {
        const status = g("filingStatus");
        // Form 8959 parts I and II together: wages plus SE earnings over the threshold.
        const medWages = sum(g("w2s"), (w) => w.medicareWages ?? w.wages);
        return round2(clamp0(medWages + g("seNetEarnings") - P.addlMedicare.threshold[fs(status)]) * P.addlMedicare.rate);
      },
    },
    additionalMedicareWithheld: {                                                             // Form 8959 part V
      compute: (g) => round2(sum(g("w2s").filter((w) => w.medicareWithheld != null), (w) => clamp0(w.medicareWithheld - P.addlMedicare.regularRate * (w.medicareWages ?? w.wages)))),
    },
    otherTaxes: { compute: (g) => round2(g("niit") + g("additionalMedicare") + g("earlyDistributionTax") + g("hsaExtraTax") + g("hsaExcessTax") + g("seTax") + g("householdTax").total) }, // 23
    totalTax: { compute: (g) => round2(clamp0(g("taxBeforeCredits") - g("nonrefundableCredits")) + g("otherTaxes")) }, // 24

    // Payments (lines 25–33)
    withholding: {
      compute: (g) => round2(
        sum(g("w2s"), (w) => w.fedWithheld) + sum(g("interest"), (i) => i.withheld) + sum(g("dividends"), (d) => d.withheld)
        + sum(g("retirement"), (r) => r.withheld) + sum(g("socialSecurity"), (s) => s.withheld) + sum(g("unemploymentForms"), (u) => u.withheld) + sum(g("gambling"), (w) => w.withheld) + sum(g("paidLeave"), (p) => p.withheld) + sum(g("farms"), (f) => f.withheld) + g("additionalMedicareWithheld")),
    },
    // 1040-X line 15: refundable credits other than the EITC.
    refundableOther: { compute: (g) => round2(g("additionalChildCredit") + g("aotcRefundable") + g("netPremiumTaxCredit") + g("adoptionRefundable")) },
    totalPayments: { compute: (g) => round2(g("withholding") + g("estimatedPayments") + g("additionalChildCredit") + g("earnedIncomeCredit") + g("aotcRefundable") + g("netPremiumTaxCredit") + g("adoptionRefundable")) },
    refund: { compute: (g) => round2(clamp0(g("totalPayments") - g("totalTax"))) },        // 34
    owed: { compute: (g) => round2(clamp0(g("totalTax") - g("totalPayments"))) },          // 37

    // What carries to next year (taxes/carryovers.js reads it back).
    // Capital Loss Carryover Worksheet (Schedule D instructions), lines 1–13.
    capitalLossCarryOut: {
      compute: (g) => {
        const st = g("netShortTerm"); const lt = g("netLongTerm");
        if (st + lt >= 0) return { shortTerm: 0, longTerm: 0 };
        const l1 = g("agi") - g("deduction") - g("nonItemizerCharity") - g("schedule1A") - g("qbiDeduction");
        const l2 = -g("capitalGainLine");
        const l4 = Math.min(l2, clamp0(l1 + l2));
        const l5 = clamp0(-st);
        const l8 = clamp0(l5 - (l4 + clamp0(lt)));
        const l9 = clamp0(-lt);
        const l13 = clamp0(l9 - (clamp0(st) + clamp0(l4 - l5)));
        return { shortTerm: round2(l8), longTerm: round2(l13) };
      },
    },
    // New net operating loss (simplified Form 172): a loss year where business losses
    // exceed all other income, plus any excess business loss.
    nolCarryOut: {
      compute: (g) => {
        const co = g("carryovers") || {};
        const left = clamp0(clamp0(co.nol) - g("nolDeduction"));
        const bizLoss = clamp0(-g("netBusinessIncome") - g("excessBusinessLoss"));
        const fresh = Math.min(clamp0(-g("agi")), bizLoss);
        // A farming loss carried back 2 years (Form 1045 / 1040-X for those years) leaves the carryforward.
        return round2(left + fresh + g("excessBusinessLoss") - (g("farmLossCarryback") ? g("farmingLoss") : 0));
      },
    },
    // §172(b)(1)(B): the part of this year's net operating loss that comes from farming can go
    // back 2 years (unless you choose to waive it). The smaller of the loss and the farm loss.
    farmingLoss: {
      compute: (g) => {
        const bizLoss = clamp0(-g("netBusinessIncome") - g("excessBusinessLoss"));
        const fresh = Math.min(clamp0(-g("agi")), bizLoss);
        return round2(Math.min(fresh, clamp0(-g("farmIncome"))));
      },
    },
    // Foreign tax and adoption credit carried out, by year. Foreign tax: this year's tax is
    // used before carryovers, the oldest carryover first (Form 1116); adoption: carryovers
    // first, oldest first, then this year's credit (Form 8839).
    vintagesOut: {
      compute: (g) => {
        const year = g("taxYear");
        const used = g("creditStack");
        const V = g("carryVintages");
        const take = (list, n) => { let left = clamp0(n); return list.map((x) => { const u = Math.min(left, x.amount); left -= u; return { ...x, amount: round2(x.amount - u) }; }).filter((x) => x.amount >= 0.005); };
        let ft = V.foreignTax.list;
        const paid = clamp0(g("foreignTaxPaid"));
        const elected = paid > 0 && paid <= (P.foreignTaxElection[fs(g("filingStatus"))] ?? P.foreignTaxElection.single) && !V.foreignTax.total;
        if (!elected && g("foreignIncome") != null) {
          ft = take(ft, clamp0(used.ftc - paid));
          const fresh = round2(clamp0(paid - used.ftc));
          if (fresh > 0) ft = [...ft, { year, amount: fresh }];
        } else if (elected) ft = [];
        const ac = g("adoptionCredit");
        let ad = take(V.adoption.list, used.adoption);
        const fromCarry = Math.min(V.adoption.total, clamp0(used.adoption));
        const freshAd = round2(clamp0(ac.nonrefundable - V.adoption.total - clamp0(used.adoption - fromCarry)));
        if (freshAd > 0) ad = [...ad, { year, amount: freshAd }];
        // Filing separately: the carry waits (the years still count).
        if (ac.held) ad = V.adoption.list;
        return {
          foreignTax: round2(sum(ft, (x) => x.amount)), foreignTaxYears: ft,
          adoption: round2(sum(ad, (x) => x.amount)), adoptionYears: ad,
        };
      },
    },
    carryoversOut: {
      compute: (g) => {
        const co = g("carryovers") || {};
        const used = g("creditStack");
        const basis = g("iraBasisUse");
        const deducted = g("iraDeductionByPerson");
        const iraBasis = {};
        for (const o of ["taxpayer", "spouse"]) {
          const contrib = sum(g("iraContributions").filter((c) => (c.owner || "taxpayer") === o), (c) => c.traditional);
          const nonded = Math.max(clamp0(contrib - deducted[o]), sum(g("iraContributions").filter((c) => (c.owner || "taxpayer") === o), (c) => c.nondeductible));
          const prior = clamp0(g("iraBasis")?.[o]?.prior);
          const left = round2(clamp0(prior + nonded - basis[o].nontaxable));
          if (left > 0) iraBasis[o] = left;
        }
        return {
          capitalLoss: g("capitalLossCarryOut"),
          passive: round2(g("passiveResult").suspended),
          charity: g("charityParts").cashOut,
          charityNonCash: g("charityParts").nonCashOut,
          nol: g("nolCarryOut"),
          amtCredit: round2(clamp0(clamp0(co.amtCredit) - used.amtCredit) + g("amtCreditGenerated")),
          ...g("vintagesOut"),
          section179: g("section179").carryOut,
          qbiLoss: g("qbiBusinesses").lossOut,
          section1231Losses: g("assetSales").lossesLeft,
          // HSA money over the limit still in the account (Form 5329 part VII): next year's
          // "over-the-limit money from earlier years", per person.
          hsaExcess: (() => { const o = {}; g("hsa").forEach((h, i) => { const k = g("hsaForms")[i]?.excessKept || 0; if (k > 0) { const w = h.owner === "spouse" ? "spouse" : "taxpayer"; o[w] = round2((o[w] || 0) + k); } }); return o; })(),
          cropInsurance: round2(sum(g("scheduleFs"), (c) => c.cropDeferred)),
          conservation: round2(sum(g("scheduleFs"), (c) => c.conservationOver)),
          iraBasis,
        };
      },
    },

    notCovered: {
      compute: (g) => {
        const u = g("unsupported") || {};
        const out = Object.entries(u).filter(([, v]) => v).map(([k]) => k);
        const co = g("carryovers") || {};
        if (clamp0(co.foreignTax) > 0 && g("foreignIncome") == null) out.push("foreignTaxCarryover");
        if (g("carryVintages").foreignTax.expired > 0 || g("carryVintages").adoption.expired > 0) out.push("carryoverExpired");
        if (g("excessBusinessLoss") > 0) out.push("excessBusinessLoss");
        const dep = g("depreciation");
        if (dep.section179OverDollarLimit > 0) out.push("section179DollarLimit");
        if (g("farmIncome") > 25000 && !g("farmAveraging")?.base) out.push("scheduleJ");
        if (g("farmIncome") < 0) out.push("farmLoss");
        const ftcLimit = P.foreignTaxElection[fs(g("filingStatus"))] ?? P.foreignTaxElection.single;
        if (clamp0(g("foreignTaxPaid")) > ftcLimit && g("foreignIncome") == null) out.push("form1116");
        if (g("retirement").some((r) => r.taxableNotDetermined && !/[GH]/.test(String(r.code || "").toUpperCase()) && !(/J/.test(String(r.code || "").toUpperCase()) && g("rothEarly")[(r.owner || "taxpayer") === "spouse" ? "spouse" : "taxpayer"]))) out.push("retirementTaxableNotDetermined");
        if (g("retirement").some((r) => /[J]/.test(String(r.code || "").toUpperCase()) && !g("rothEarly")[(r.owner || "taxpayer") === "spouse" ? "spouse" : "taxpayer"])) out.push("rothEarlyDistribution");
        if (g("w2s").some((w) => (w.dependentCareBenefits || 0) > (g("filingStatus") === "mfs" ? P.dependentCare.benefitExclusion.mfs : P.dependentCare.benefitExclusion.other))) out.push("dependentCareBenefitsOverLimit");
        if (g("hsaForms").some((h) => h.employerExcess > 0)) out.push("hsaExcess");
        if (g("farmingLoss") > 0) out.push(g("farmLossCarryback") ? "farmLossCarriedBack" : "farmLossCarryforward");
        if (Object.values(g("selfEmploymentByPerson")).some((p) => p.retirementOver > 0)) out.push("seRetirementOver");
        if (g("businessIncome") < 0) out.push("businessLoss");
        { const sure = g("iraSureNondeductible"); const c0 = g("iraContributions"); if (sure.some(Boolean)) { const st = g("filingStatus"); const anyC = c0.some((c) => c.covered); if (c0.some((c, i) => { if (!sure[i]) return false; const r = c.covered ? (st === "mfj" ? P.ira.covered.mfj : st === "mfs" ? P.ira.covered.mfs : P.ira.covered.other) : anyC && st === "mfj" ? P.ira.spouseCovered : null; return r && g("iraMagi") < r[1]; })) out.push("iraSameYearByWages"); } }
        if (g("iraContributions").some((c) => clamp0(c.traditional) > 0) && g("retirement").some((r) => r.ira) && !Object.values(g("iraBasisUse")).some((u) => u.hasBasis) && g("iraDeduction") < sum(g("iraContributions"), (c) => c.traditional)) out.push("iraNondeductibleSameYear");
        const h = g("homeSale");
        if (h && h.gain > 0 && !h.qualifies && !(["work", "health", "unforeseen"].includes(h.reason) && h.months > 0)) out.push("homeSalePartial");
        return out;
      },
    },
  };

  const WRITABLE = Object.keys(dictionary).filter((k) => dictionary[k].writable);
  return { dictionary, ordinaryTax, amtOrdinaryTax, qdcgTax, qdcgTaxWith1250, startupDeduction };
}

export const { dictionary, ordinaryTax, amtOrdinaryTax, qdcgTax, qdcgTaxWith1250, startupDeduction } = federalRules(P, TAX_YEAR);

// The same household as both joint and separate returns (TAX_DESIGN.md §2 #6), from one
// set of facts: `split(inputs, who)` gives each spouse's own inputs.
// Form 1040 line numbers, 2026 form (Cat. No. 11320B, created 11/17/26; checked
// 2026-12-15): capital gain moved to 7a, AGI to 11a, the deduction to 12e, Schedule 1-A
// to 13a and QBI to 13b, total tax to 24a (24c with Form 1062), refundable adoption
// credit to its own line 30. federal-2025.js keeps the 2025 numbers.
export const LINES = Object.freeze({
  "1z": "wages", "2a": "taxExemptInterest", "2b": "taxableInterest", "3a": "qualifiedDividends", "3b": "ordinaryDividends",
  "4b": "iraTaxable", "5b": "pensionTaxable", "6a": "ssBenefits", "6b": "ssTaxable", "7a": "capitalGainLine", "8": "schedule1Income",
  "9": "totalIncome", "10": "adjustmentsTotal", "11a": "agi", "12e": "deduction", "12f": "nonItemizerCharity", "13a": "schedule1A", "13b": "qbiDeduction", "15": "taxableIncome",
  "16": "line16Tax", "23": "otherTaxes", "24a": "totalTax", "25d": "withholding", "27a": "earnedIncomeCredit", "28": "additionalChildCredit", "29": "aotcRefundable",
  "30": "adoptionRefundable", "33": "totalPayments", "34": "refund", "37": "owed",
});
