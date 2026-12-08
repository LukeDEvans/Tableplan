// taxes/facts.js — PURE: a household's saved tax facts + what Liv already knows →
// the engine's inputs (TAX_DESIGN.md §3 "Facts").
//
// Saved facts live in the tax_years row for (scope, year) — amounts and answers only,
// never SSNs (those stay in the Safe; TAX_DESIGN.md §2 #9). Finance's tax tags fill in
// what nobody typed: childcare spending, donations, 529 contributions, medical. A
// value someone entered always wins over one Liv worked out, and every filled value
// records where it came from so the Taxes screen can say "from Finance".
//
// saved facts shape:
//   { taxpayer: { name, age65, blind }, spouse: { … },
//     dependents: [{ name, under17, under18, daycare }],
//     w2s: [{ owner, employer, wages, fedWithheld, stateWithheld }],
//     interest: [{ owner, payer, amount }], dividends: [{ owner, payer, ordinary, qualified }],
//     itemized: { mortgageInterest, realEstateTax, charityCash, medical },
//     dependentCareExpenses, estimatedPayments, mn: { contributions529, mnEstimatedPayments },
//     housing: { type: "rent"|"own"|"none", rentPaid, crpLineA, propertyTax, priorPropertyTax,
//                iraContributions, nontaxableIncome, disabled } }

import { carriedIn } from "./carryovers.js";

// W-2 box 12 codes for Minnesota household income (M1PR): pre-tax deferrals are added
// back as nontaxable income; every retirement contribution (pre-tax and Roth) is then
// subtracted up to the cap.
const PRETAX_CODES = new Set(["D", "E", "F", "G", "H", "S"]);
const ROTH_CODES = new Set(["AA", "BB", "EE"]);
export function retirementFromW2s(w2s = []) {
  let pretax = 0; let roth = 0;
  for (const w of w2s) for (const b of w.box12 || []) {
    const amt = Number(b?.amount) || 0;
    if (PRETAX_CODES.has(b?.code)) pretax += amt; else if (ROTH_CODES.has(b?.code)) roth += amt;
  }
  return { pretax: Math.round(pretax * 100) / 100, roth: Math.round(roth * 100) / 100 };
}

const num = (v) => (v === "" || v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
const has = (v) => num(v) !== null;

export const FILING_CHOICES = Object.freeze([
  { id: "mfj", label: "Jointly" },
  { id: "mfs", label: "Separately" },
  { id: "undecided", label: "Not sure yet" },
]);
export const OTHER_STATUSES = Object.freeze([
  { id: "single", label: "Single" },
  { id: "hoh", label: "Head of household" },
]);

// → { inputs, sources } — inputs in the federal dictionary's shape (taxes/return.js).
// Form 8949 / Schedule D: each sales row's gain is proceeds − basis + the wash sale
// loss disallowed (column g); short-term A/B/C, long-term D/E/F. Typed totals
// (capitalGains.shortTerm / longTerm) are added to what Liv read.
export function capitalGainsFrom(f = {}) {
  let st = 0; let lt = 0; let marketDiscount = 0;
  for (const doc of f.sales || []) for (const r of doc.rows || []) {
    const gain = (num(r.proceeds) || 0) - (num(r.basis) || 0) + (num(r.washSale) || 0);
    // 8949 boxes D–F (and digital-asset J–L) are long-term.
    if (["D", "E", "F", "J", "K", "L"].includes(r.category)) lt += gain; else st += gain;
    marketDiscount += num(r.marketDiscount) || 0;
  }
  st += num(f.capitalGains?.shortTerm) || 0;
  lt += num(f.capitalGains?.longTerm) || 0;
  // Stock from work (RSU / ESPP): basis the 1099-B left out (column (g) code B) — already
  // taxed as wages, so it lowers the gain.
  st -= num(f.basisAdjustment?.shortTerm) || 0;
  lt -= num(f.basisAdjustment?.longTerm) || 0;
  const co = f.capitalLossCarryover || {};
  const r2 = (n) => Math.round(n * 100) / 100;
  return { shortTerm: r2(st), longTerm: r2(lt), carryoverShort: num(co.shortTerm) || 0, carryoverLong: num(co.longTerm) || 0, marketDiscount: r2(marketDiscount) };
}

// A farm's co-op distributions, §199A(g) deduction and program payments: typed, or the
// forms Liv read for that person (on their first farm).
function farmFormTotals(f, fm, i, all, sources) {
  const owner = fm.owner || "taxpayer";
  const first = all.findIndex((x) => (x.owner || "taxpayer") === owner) === i;
  const forms = first ? Object.values(f.farmForms || {}).filter((x) => (x.owner || "taxpayer") === owner) : [];
  const out = {};
  for (const k of ["coop", "coopDeduction", "agPayments", "withheld", "qualifiedPayments"]) {
    if (has(fm[k])) { out[k] = num(fm[k]) || 0; continue; }
    const total = Math.round(forms.reduce((t, x) => t + (Number(x[k]) || 0), 0) * 100) / 100;
    // Box 7 unknown (no form gave it, none typed): null, so the rules estimate it from
    // the co-op distributions.
    if (k === "qualifiedPayments" && !forms.some((x) => x[k] != null)) { out[k] = null; continue; }
    out[k] = total;
    if (total) sources[`farms.${i}.${k}`] = "read";
  }
  return out;
}

// Whose an asset is: the business, farm or rental it's used in.
function activityOwner(f, activity) {
  const [kind, i] = String(activity || "business:0").split(":");
  const list = { business: f.businesses, farm: f.farms, rental: f.rentals }[kind] || [];
  return list?.[Number(i)]?.owner || "taxpayer";
}

const yearsList = (l) => (Array.isArray(l) ? l : []).filter((x) => Number(x?.year) && Number(x?.amount) > 0).map((x) => ({ year: Number(x.year), amount: Number(x.amount) }));

export function householdInputs(saved = {}, { financeTotals = {}, filingStatus = "undecided", lastYear = null, taxYear = null } = {}) {
  // Last year's carryovers fill this year's carry-in fields nobody typed (taxes/carryovers.js).
  const carried = carriedIn(saved || {}, lastYear);
  const f = carried.facts || {};
  const sources = { ...carried.sources };
  const pick = (path, entered, fromFinance) => {
    if (has(entered)) { sources[path] = "entered"; return num(entered); }
    if (has(fromFinance) && Number(fromFinance) > 0) { sources[path] = "finance"; return Math.round(Number(fromFinance) * 100) / 100; }
    return 0;
  };
  const deps = (f.dependents || []).filter((d) => d && (d.name || d.under17 !== undefined));
  const anyDaycare = deps.some((d) => d.daycare);
  const inputs = {
    filingStatus: filingStatus === "undecided" ? undefined : filingStatus,
    taxpayer: { age65: Boolean(f.taxpayer?.age65), blind: Boolean(f.taxpayer?.blind), under25: Boolean(f.taxpayer?.under25), aotcNoRefund: Boolean(f.taxpayer?.aotcNoRefund), ssn: true },
    spouse: { age65: Boolean(f.spouse?.age65), blind: Boolean(f.spouse?.blind), under25: Boolean(f.spouse?.under25), ssn: true },
    dependents: deps.map((d) => ({
      name: d.name || "", qualifyingChild: Boolean(d.under17), mnChild: Boolean(d.under18 ?? d.under17),
      // EITC: under 19, or under 24 and a full-time student, or disabled (and lived with
      // you more than half the year). Defaults to the under-17 answer.
      eitcChild: Boolean(d.eitcChild ?? d.under17),
      careQualifying: Boolean(d.daycare), other: !d.under17,
      ...(d.k12Band === "k6" || d.k12Band === "7-12" ? { k12Band: d.k12Band, k12Expenses: num(d.k12Expenses) || 0, k12Tuition: num(d.k12Tuition) || 0 } : {}),
    })),
    w2s: (f.w2s || []).map((w) => ({
      owner: w.owner || "taxpayer", wages: num(w.wages) || 0, fedWithheld: num(w.fedWithheld) || 0,
      stateWithheld: num(w.stateWithheld) || 0, employer: w.employer || "",
      box12: Array.isArray(w.box12) ? w.box12 : [],
      ...(has(w.medicareWages) ? { medicareWages: num(w.medicareWages) } : {}), ...(has(w.medicareWithheld) ? { medicareWithheld: num(w.medicareWithheld) } : {}),
      ...(has(w.dependentCareBenefits) ? { dependentCareBenefits: num(w.dependentCareBenefits) } : {}),
      ...(has(w.paidLeavePremium) ? { paidLeavePremium: num(w.paidLeavePremium) } : {}),
    })),
    interest: (f.interest || []).map((i) => ({ owner: i.owner || "taxpayer", amount: num(i.amount) || 0, withheld: num(i.withheld) || 0, taxExempt: num(i.taxExempt) || 0, payer: i.payer || "" })),
    dividends: (f.dividends || []).map((d) => ({ owner: d.owner || "taxpayer", ordinary: num(d.ordinary) || 0, qualified: num(d.qualified) || 0, capGainDist: num(d.capGainDist) || 0, section199A: num(d.section199A) || 0, withheld: num(d.withheld) || 0, payer: d.payer || "" })),
    itemized: {
      mortgageInterest: pick("itemized.mortgageInterest", f.itemized?.mortgageInterest, null),
      mortgageBalance: num(f.itemized?.mortgageBalance) || 0,
      mortgagePoints: num(f.itemized?.mortgagePoints) || 0,
      mortgageInsurance: num(f.itemized?.mortgageInsurance) || 0,
      realEstateTax: pick("itemized.realEstateTax", f.itemized?.realEstateTax, financeTotals.propertyTax),
      charityCash: pick("itemized.charityCash", f.itemized?.charityCash, financeTotals.donation),
      medical: pick("itemized.medical", f.itemized?.medical, financeTotals.medical),
      stateIncomeTax: null,
    },
    capitalGains: (() => { const c = capitalGainsFrom(f); return { shortTerm: c.shortTerm, longTerm: c.longTerm, carryoverShort: c.carryoverShort, carryoverLong: c.carryoverLong }; })(),
    retirement: (f.retirement || []).map((r) => ({
      owner: r.owner || "taxpayer", payer: r.payer || "", gross: num(r.gross) || 0, taxable: has(r.taxable) ? num(r.taxable) : null,
      taxableNotDetermined: Boolean(r.taxableNotDetermined), withheld: num(r.withheld) || 0, code: r.code || "", ira: Boolean(r.ira),
      stateWithheld: num(r.stateWithheld) || 0,
    })),
    foreignTaxPaid: [...(f.interest || []), ...(f.dividends || [])].reduce((s, x) => s + (num(x.foreignTax) || 0), 0),
    dependentCareExpenses: anyDaycare ? pick("dependentCareExpenses", f.dependentCareExpenses, financeTotals.childcare) : 0,
    estimatedPayments: pick("estimatedPayments", f.estimatedPayments, (financeTotals.fedEstimates || []).reduce((t, p) => t + (Number(p.amount) || 0), 0)),
    // Dated payments from Finance (for the penalty's timing) unless a total was typed.
    estimatedDated: has(f.estimatedPayments) ? null : (financeTotals.fedEstimates || []).length ? financeTotals.fedEstimates : null,
    mnEstimatedDated: has(f.mn?.mnEstimatedPayments) ? null : (financeTotals.mnEstimates || []).length ? financeTotals.mnEstimates : null,
    socialSecurity: (f.socialSecurity || []).map((x) => ({ owner: x.owner || "taxpayer", benefits: num(x.benefits) || 0, withheld: num(x.withheld) || 0 })),
    paidLeave: (f.paidLeave || []).map((x) => ({ owner: x.owner || "taxpayer", amount: num(x.amount) || 0, withheld: num(x.withheld) || 0, stateWithheld: num(x.stateWithheld) || 0, kind: x.kind === "medical" ? "medical" : "family",
      // Medical leave: the Paid Leave 1099-G reports only the part paid for by the employer's
      // premium (DEED / MN Revenue guidance, Feb 2026), so a 1099-G amount is taxed as is.
      // Typed as the total benefits: half is the employee's (a third taxable at a small employer).
      employeeShare: has(x.employeeShare) ? num(x.employeeShare) : x.amountIs === "total" ? 0.5 : x.amountIs === "totalSmall" ? 2 / 3 : 0 })),
    unemploymentForms: (f.unemploymentForms || []).map((x) => ({ owner: x.owner || "taxpayer", amount: num(x.amount) || 0, withheld: num(x.withheld) || 0 })),
    // A state refund is taxable only to the extent last year's itemized state tax lowered
    // last year's federal tax; Liv takes the typed taxable amount.
    taxableStateRefund: num(f.taxableStateRefund) || 0,
    hsa: (f.hsa || []).map((h) => {
      const owner = h.owner || "taxpayer";
      // Employer contributions (incl. through payroll) are W-2 box 12 code W.
      const fromW2 = (f.w2s || []).filter((w) => (w.owner || "taxpayer") === owner).reduce((t, w) => t + (w.box12 || []).filter((b) => b?.code === "W").reduce((u, b) => u + (Number(b.amount) || 0), 0), 0);
      const person = owner === "spouse" ? f.spouse : f.taxpayer;
      return {
        owner, coverage: h.coverage === "family" || h.coverage === "self" ? h.coverage : "none", age55: Boolean(h.age55),
        personal: num(h.personal) || 0, employer: has(h.employer) ? num(h.employer) : Math.round(fromW2 * 100) / 100,
        distributions: num(h.distributions) || 0, qualified: has(h.qualified) ? num(h.qualified) : num(h.distributions) || 0,
        priorExcess: num(h.priorExcess) || 0, excessWithdrawn: Boolean(h.excessWithdrawn),
        age65: Boolean(person?.age65),
      };
    }),
    businesses: (f.businesses || []).map((b) => ({
      owner: b.owner || "taxpayer", name: b.name || "",
      income: num(b.income) || 0, expenses: num(b.expenses) || 0, milesH1: num(b.milesH1) || 0, milesH2: num(b.milesH2) || 0,
      homeOfficeSqFt: num(b.homeOfficeSqFt) || 0, healthPremiums: num(b.healthPremiums) || 0, employerPlan: Boolean(b.employerPlan),
      employerContribution: num(b.employerContribution) || 0, deferral: num(b.deferral) || 0, age50: Boolean(b.age50),
      startupCosts: num(b.startupCosts) || 0, startYear: num(b.startYear) || null, startMonth: num(b.startMonth) || null,
      wagesPaid: num(b.wagesPaid) || 0, sstb: Boolean(b.sstb),
    })),
    // Schedule F (taxes/rules/federal-2026.js has the shape).
    farms: (f.farms || []).map((fm, i, all) => ({
      owner: fm.owner || "taxpayer", name: fm.name || "",
      // 1099-PATR / CCC-1099-G read by Liv land on that person's first farm unless typed.
      ...farmFormTotals(f, fm, i, all, sources),
      ...Object.fromEntries(["resaleSales", "resaleCost", "raised", "ccc", "cropInsurance", "cropDeferred", "customHire", "other", "expenses", "conservation", "labor", "milesH1", "milesH2", "healthPremiums"].map((k) => [k, num(fm[k]) || 0])),
      employerPlan: Boolean(fm.employerPlan), optionalSE: Boolean(fm.optionalSE), futa: Boolean(fm.futa),
      workers: (fm.workers || []).map((w) => ({ name: w.name || "", wages: num(w.wages) || 0, ownChildUnder18: w.relation === "child18", ownChildUnder21: w.relation === "child18" || w.relation === "child21", spouse: w.relation === "spouse" })),
    })),
    // Children's interest and dividends reported on this return (Form 8814), from the
    // dependent cards that chose it.
    childInvestments: deps.filter((d) => d.kidInvest?.on && d.kidInvest.report8814 && !(num(d.kidInvest.earned) > 0)).map((d) => ({ name: d.name || "", interest: num(d.kidInvest.interest) || 0, ordinary: num(d.kidInvest.ordinary) || 0, qualified: num(d.kidInvest.qualified) || 0, capGainDist: num(d.kidInvest.capGainDist) || 0 })),
    // Schedule J base years (taxable income from the 2023–2025 returns), all three or none.
    // (saved as y2023… — a number as a key would make the saved path an array)
    farmAveraging: (() => {
      const base = Object.fromEntries(Object.entries(f.farmAveraging || {}).filter(([k, v]) => /^y\d{4}$/.test(k) && has(v)).map(([k, v]) => [Number(k.slice(1)), num(v)]));
      return Object.keys(base).length >= 3 ? { base } : null;
    })(),
    householdEmployees: (f.householdEmployees || []).map((e) => ({ name: e.name || "", wages: num(e.wages) || 0, withheld: num(e.withheld) || 0, exempt: ["spouse", "child", "parent", "under18"].includes(e.exempt) ? e.exempt : "" })),
    householdFutaQuarter: f.householdFutaQuarter == null ? null : Boolean(f.householdFutaQuarter),
    // Things a business, farm or rental depreciates (taxes/depreciation.js).
    assets: (f.assets || []).filter((a) => a && (num(a.cost) || 0) > 0 && a.placed).map((a) => ({
      id: a.id || "", name: a.name || "", activity: a.activity ?? "business:0", kind: a.kind || "equipment", cost: num(a.cost) || 0, placed: String(a.placed),
      businessPct: has(a.businessPct) ? Math.min(100, Math.max(0, num(a.businessPct))) : 100, method: ["bonus", "179", "macrs"].includes(a.method) ? a.method : "bonus",
      ...(has(a.section179) ? { section179: num(a.section179) } : {}),
      ...(a.sold?.date && a.sold.on !== false ? { sold: { date: String(a.sold.date), price: num(a.sold.price) || 0, costs: num(a.sold.costs) || 0 } } : {}),
      owner: activityOwner(f, a.activity ?? "business:0"),
      // The mid-quarter decision carried from the year it was placed (carryovers.js).
      ...(typeof a.midQuarter === "boolean" ? { midQuarter: a.midQuarter } : {}),
    })),
    marketplace: f.marketplace && (num(f.marketplace.premiums) || 0) > 0 ? { premiums: num(f.marketplace.premiums) || 0, slcsp: num(f.marketplace.slcsp) || 0, advance: num(f.marketplace.advance) || 0 } : null,
    // IRA contributions for the year: typed per person, else the 5498s read.
    iraContributions: ["taxpayer", "spouse"].map((owner) => {
      const typed = f.ira?.[owner] || {};
      const read = (f.iraAccounts || []).filter((a) => (a.owner || "taxpayer") === owner);
      const pick = (k) => (has(typed[k]) ? num(typed[k]) : read.reduce((t, a) => t + (num(a[k]) || 0), 0));
      // Covered by a plan at work: typed, else any W-2 retirement deferral (box 12 D/E/F/G/H/S/AA/BB/EE).
      const fromW2 = (f.w2s || []).some((w) => (w.owner || "taxpayer") === owner && (w.box12 || []).some((b) => ["D", "E", "F", "G", "H", "S", "AA", "BB", "EE"].includes(b?.code)));
      return { owner, traditional: pick("traditional"), roth: pick("roth"), covered: typed.covered ?? fromW2, age50: Boolean(typed.age50), nondeductible: typed.backdoor ? pick("traditional") : num(typed.nondeductible) || 0 };
    }).filter((c) => c.traditional > 0 || c.roth > 0),
    adoptions: (f.adoptions || []).map((a) => ({ expenses: num(a.expenses) || 0 })),
    gambling: (f.gambling || []).map((x) => ({ owner: x.owner || "taxpayer", winnings: num(x.winnings) || 0, withheld: num(x.withheld) || 0 })),
    gamblingLosses: num(f.gamblingLosses) || 0,
    // Forgiven student loans: PSLF and death/disability discharges aren't income; other
    // forgiveness (income-driven plans) is, from 2026 (the 2021–2025 exclusion ended).
    cancelledDebt: [
      ...(f.cancelledDebt || []).map((x) => ({ owner: x.owner || "taxpayer", amount: num(x.amount) || 0, excluded: num(x.excluded) || 0 })),
      ...(f.studentLoans || []).filter((l) => (num(l.forgiven) || 0) > 0).map((l) => ({ owner: l.owner || "taxpayer", amount: num(l.forgiven), excluded: l.forgivenTaxFree ? num(l.forgiven) : 0, studentLoan: true })),
    ],
    // One loans card: Finance's student loan payments fill its "paid this year".
    studentLoans: (f.studentLoans || []).map((l, i, all) => ({
      owner: l.owner || "taxpayer", payments: has(l.payments) ? num(l.payments) : all.length === 1 ? Number(financeTotals.studentLoan) || 0 : 0, interest: num(l.interest) || 0, originalAmount: num(l.originalAmount) || 0,
      balance: num(l.balance) || 0, plan: ["rap", "ibr", "ibrOld", "standard", "none"].includes(l.plan) ? l.plan : "rap", standardMonthly: num(l.standardMonthly) || null,
    })),
    homeSale: (num(f.homeSale?.gain) || 0) > 0 ? { gain: num(f.homeSale.gain), qualifies: Boolean(f.homeSale.qualifies), reason: ["work", "health", "unforeseen"].includes(f.homeSale.reason) ? f.homeSale.reason : "", months: num(f.homeSale.months) || 0 } : null,
    // Roth IRA money in (Form 8606 part III), for an early Roth distribution (1099-R code J).
    rothBasis: Object.fromEntries(["taxpayer", "spouse"].filter((o) => has(f.rothBasis?.[o]?.contributions) || has(f.rothBasis?.[o]?.conversions)).map((o) => [o, { contributions: num(f.rothBasis[o].contributions) || 0, conversions: num(f.rothBasis[o].conversions) || 0, recentConversions: num(f.rothBasis[o].recentConversions) || 0 }])),
    farmLossCarryback: Boolean(f.farmLossCarryback),
    rentals: (f.rentals || []).map((r) => ({ owner: r.owner || "taxpayer", rents: num(r.rents) || 0, expenses: num(r.expenses) || 0, active: r.active !== false })),
    passiveCarryover: num(f.carryovers?.passive) || 0,
    k1s: (f.k1s || []).map((k) => ({
      owner: k.owner || "taxpayer", ordinary: num(k.ordinary) || 0, rental: num(k.rental) || 0, interest: num(k.interest) || 0,
      dividends: num(k.dividends) || 0, qualified: num(k.qualified) || 0, shortTerm: num(k.shortTerm) || 0, longTerm: num(k.longTerm) || 0,
      guaranteed: num(k.guaranteed) || 0, seEarnings: num(k.seEarnings) || 0, qbi: num(k.qbi) || 0, passive: Boolean(k.passive),
      entity: k.entity || "", w2Wages: num(k.w2Wages) || 0, ubia: num(k.ubia) || 0, sstb: Boolean(k.sstb),
    })),
    amtItems: { iso: num(f.amtItems?.iso) || 0, privateBonds: num(f.amtItems?.privateBonds) || 0, other: num(f.amtItems?.other) || 0 },
    foreignIncome: has(f.foreignIncome) ? num(f.foreignIncome) : null,
    carryovers: { charity: num(f.carryovers?.charity) || 0, nol: num(f.carryovers?.nol) || 0, amtCredit: num(f.carryovers?.amtCredit) || 0, foreignTax: num(f.carryovers?.foreignTax) || 0, foreignTaxYears: yearsList(f.carryovers?.foreignTaxYears), adoptionYears: yearsList(f.carryovers?.adoptionYears), section179: num(f.carryovers?.section179) || 0, qbiLoss: num(f.carryovers?.qbiLoss) || 0, adoption: num(f.carryovers?.adoption) || 0, section1231Losses: (f.carryovers?.section1231Losses || []).filter((x) => Number(x?.year) && Number(x?.amount) > 0).map((x) => ({ year: Number(x.year), amount: Number(x.amount) })), cropInsurance: num(f.carryovers?.cropInsurance) || 0, conservation: num(f.carryovers?.conservation) || 0 },
    // Form 8606: after-tax money already in traditional IRAs, and their Dec 31 value.
    iraBasis: Object.fromEntries(["taxpayer", "spouse"].map((o) => [o, { prior: num(f.iraBasis?.[o]?.prior) || 0, yearEndValue: num(f.iraBasis?.[o]?.yearEndValue) || 0 }])),
    students: (f.students || []).filter((x) => x && (num(x.expenses) || 0) > 0).map((x) => ({
      who: x.who || "taxpayer", name: x.name || "", expenses: num(x.expenses) || 0, scholarships: num(x.scholarships) || 0, aotc: Boolean(x.aotc),
    })),
    adjustments: {
      // The loans list (one card per person) wins over the single field it replaced.
      studentLoanInterest: (f.studentLoans || []).length ? (f.studentLoans || []).reduce((t, l) => t + (num(l.interest) || 0), 0) : num(f.adjustments?.studentLoanInterest) || 0,
      educator: num(f.adjustments?.educator) || 0,
      hsa: num(f.adjustments?.hsa) || 0,
      ira: num(f.adjustments?.ira) || 0,
    },
    mn: {
      contributions529: pick("mn.contributions529", f.mn?.contributions529, financeTotals["529"]),
      mnEstimatedPayments: pick("mn.mnEstimatedPayments", f.mn?.mnEstimatedPayments, (financeTotals.mnEstimates || []).reduce((t, p) => t + (Number(p.amount) || 0), 0)),
      residency: f.residency?.fullYear === false ? { fullYear: false, mnIncome: num(f.residency.mnIncome) || 0, ...(f.residency.mnNever ? { notResident: true } : {}) } : { fullYear: true },
      // Minnesota first-time homebuyer savings account (Schedule M1HOME): the interest it
      // earned is subtracted; earnings taken out not for a first home are added back + 10%.
      homeBuyerAccount: { interest: num(f.homeBuyerAccount?.interest) || 0, nonqualified: num(f.homeBuyerAccount?.nonqualified) || 0 },
      // Minnesota bonus depreciation added back in earlier years (subtracted a fifth a year).
      amtCreditCarry: num(f.carryovers?.mnAmtCredit) || 0,
      bonusHistory: (f.mnBonus || []).filter((b) => Number(b?.year) && Number(b?.addition) > 0).map((b) => ({ year: Number(b.year), addition: Number(b.addition) })),
      usBondInterest: (num(f.mn?.usBondInterest) || 0) + (f.interest || []).reduce((s, i) => s + (num(i.usBondInterest) || 0), 0),
      otherWithholding: (f.retirement || []).reduce((s, r) => s + (num(r.stateWithheld) || 0), 0),
      housing: (() => {
        const h = f.housing || {};
        const type = ["rent", "own"].includes(h.type) ? h.type : "none";
        const { pretax, roth } = retirementFromW2s(f.w2s || []);
        return {
          type, rentPaid: num(h.rentPaid) || 0, crpLineA: num(h.crpLineA) || 0,
          propertyTax: num(h.propertyTax) || 0, priorPropertyTax: num(h.priorPropertyTax) || 0,
          nontaxableIncome: num(h.nontaxableIncome) || 0, disabled: Boolean(h.disabled),
          pretaxRetirement: pretax,
          retirementContributions: pretax + roth + (has(h.iraContributions) ? num(h.iraContributions) : (f.iraAccounts || []).reduce((s, a) => s + (num(a.traditional) || 0) + (num(a.roth) || 0), 0)),
        };
      })(),
    },
  };
  const unsupported = {};
  // Business money seen in Finance but no Schedule C entered yet.
  if (financeTotals.business > 0 && !(f.businesses || []).length) unsupported.selfEmployment = true;
  // A traditional IRA contribution may be deductible (it depends on workplace plan
  // coverage and income); Liv doesn't work that out yet.
  // Situations Liv recognizes but doesn't prepare (TAX_DESIGN.md: "rarer situations").
  if (f.residency?.nonresident) unsupported.nonresident = true;
  if (f.fiduciary) unsupported.fiduciaryReturn = true;
  if (f.foreignEarned) unsupported.foreignEarned = true;
  if (capitalGainsFrom(f).marketDiscount > 0) unsupported.marketDiscount = true;
  if (Object.keys(unsupported).length) inputs.unsupported = unsupported;
  // Which year's rules (taxes/return.js rulesFor) and which year's depreciation.
  if (taxYear) inputs.taxYear = Number(taxYear);
  return { inputs, sources };
}

// What the screen should ask first: the facts every return needs and nobody gave.
export function openQuestions(saved = {}, { filingStatus = "undecided", married = true } = {}) {
  const q = [];
  if (!(saved.w2s || []).length) q.push({ id: "w2s", text: "Wages and withholding from your W-2s" });
  if (married && filingStatus !== "single" && filingStatus !== "hoh" && !(saved.w2s || []).some((w) => w.owner === "spouse") && !saved.spouseNoW2) q.push({ id: "spouseW2", text: "Your spouse's W-2 (or that they had none)" });
  if (!saved.dependentsConfirmed && !(saved.dependents || []).length) q.push({ id: "dependents", text: "Who you're claiming as dependents" });
  return q;
}

// Set a value at "a.b.0.c" on a copy (the screen's inputs carry their path).
export function setPath(obj, path, value) {
  const keys = String(path).split(".");
  const root = Array.isArray(obj) ? [...obj] : { ...(obj || {}) };
  let cur = root;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = /^\d+$/.test(keys[i]) ? Number(keys[i]) : keys[i];
    const nextIsIndex = /^\d+$/.test(keys[i + 1]);
    const child = cur[k];
    cur[k] = Array.isArray(child) ? [...child] : child && typeof child === "object" ? { ...child } : nextIsIndex ? [] : {};
    cur = cur[k];
  }
  const last = /^\d+$/.test(keys.at(-1)) ? Number(keys.at(-1)) : keys.at(-1);
  cur[last] = value;
  return root;
}
export const getPath = (obj, path) => String(path).split(".").reduce((o, k) => (o == null ? undefined : o[/^\d+$/.test(k) ? Number(k) : k]), obj);

// Plain words for the engine's notCovered keys (shown behind the screen's (i)).
export const NOT_COVERED_TEXT = Object.freeze({
  selfEmployment: "Business income seen in Finance — add it under Self-employment",
  rental: "Rental income", k1: "Schedule K-1 income", foreign: "Foreign income or taxes",
  eitcClaim: "Earned income credit",
  educationCredits: "Education credits", premiumTaxCredit: "Marketplace health insurance credit",
  amtCheck: "Alternative minimum tax check",
  form1116: "Foreign tax over $300 ($600 joint) — needs Form 1116",
  retirementTaxableNotDetermined: "A 1099-R whose taxable amount wasn't determined — Liv used the full amount",
  rothEarlyDistribution: "An early Roth distribution (code J) — Form 8606",
  amtCreditNextYear: "AMT from stock options becomes a credit in later years (Form 8801)", passiveSuspended: "Rental or passive losses held back for later years (Form 8582)",
  nolCarryover: "A net operating loss carried over", nolItemizedLimit: "Net operating loss limit when itemizing (Liv uses the standard deduction for the 80% limit)",
  nonresident: "Someone on the return wasn't a U.S. citizen or resident all year — a dual-status or nonresident return (1040-NR) has different rules",
  fiduciaryReturn: "An estate or trust files its own return (Form 1041) — Liv prepares yours, and reads the K-1 it gives you",
  foreignEarned: "Pay for work done abroad — the foreign earned income exclusion (Form 2555) or credit",
  scheduleJ: "Farm income averaging (Schedule J) may lower tax in a strong farm year — needs your 2023–2025 taxable incomes",
  farmLoss: "A farm loss can be carried back 2 years instead of forward (farming loss election)",
  section179DollarLimit: "Equipment expensing (§179) over the $2,560,000 limit",
  excessBusinessLoss: "Business losses over $256,000 ($512,000 jointly) — the rest carries as a net operating loss",
  iraSameYearByWages: "An IRA contribution counted as after-tax because wages are past the deduction limit, with money taken out the same year — if business losses bring income under the limit, mark how much was deducted (Pub. 590-A worksheet 1-1)",
  iraNondeductibleSameYear: "An IRA contribution that isn't fully deductible and money taken out the same year — mark the after-tax part (Form 8606)", amtCreditCarryover: "Minimum tax credit carried over (Form 8801)", foreignTaxCarryover: "Foreign tax credit carried over",
  homesteadTableYear: "Homestead Credit Refund figured with the newest refund table — check it against that year's M1PR",
  mnAmtCredit: "Minnesota minimum tax credit (Schedule M1MTC) — Liv carries the whole AMT forward; only the part from timing items (depreciation and the like) really counts",
  mnPartYear: "Minnesota part of the year — credits taken by the same share (check Schedule M1NR's rules)",
  kiddieTax: "A child's investment income over $2,700 (Form 8615)", householdEmployee: "Household employee taxes (Schedule H)",
  carryoverExpired: "Part of a foreign tax or adoption credit carryover is past its last year (10 / 5 years) and was dropped",
  adoptionCarryforward: "Adoption credit carried to next year", homeSalePartial: "Home sale without the full exclusion (partial exclusion rules)",
  marketDiscount: "Accrued market discount on a bond sale (ordinary income)", itemizedLimit37: "Itemized deduction limit in the top bracket",
  dependentCareBenefitsOverLimit: "Dependent care benefits over the tax-free limit",
  mnDeductionLimit: "Minnesota's deduction limit at higher incomes", mnExemptionLimit: "Minnesota's dependent exemption limit",
  hsaExcess: "Employer HSA contributions over the limit — the extra is taxable income (W-2) and should come out of the account",
  farmLossCarryforward: "A farming loss — kept going forward here; it could instead go back 2 years for a refund of those years' tax (Form 1045). Keeping it forward needs the waiver statement with the return",
  farmLossCarriedBack: "A farming loss carried back 2 years — file Form 1045 (within a year) or amend those years; Liv doesn't figure that refund", seRetirementOver: "Business retirement contributions over the limit", businessLoss: "A business loss (at-risk and excess-loss rules)", mnItemized: "Minnesota itemized deductions",
  mnCharitableSubtraction: "Minnesota's charitable subtraction for people who don't itemize",
  mn529CreditCheck: "Minnesota 529 credit — it may beat the subtraction Liv used",
  marriageCredit: "Minnesota marriage credit",
  dependentCare: "Minnesota dependent care credit", k12: "Minnesota K-12 education credit", rentersCredit: "Minnesota renter's credit",
});

// Minnesota credits that may apply but aren't computed yet (the marriage credit and the
// 529 credit are computed in taxes/rules/minnesota-2026.js).
export function minnesotaFlags() {
  return {};
}
