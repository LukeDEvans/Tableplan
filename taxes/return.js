// taxes/return.js — PURE: one household's federal + Minnesota returns, joint and
// separate (TAX_DESIGN.md §2 #5–#6).
//
// Inputs are one set of household facts in the federal dictionary's shape, where each
// W-2 / 1099 / payment carries `owner: "taxpayer" | "spouse" | "joint"` (default
// "taxpayer"). For separate returns the shared items split by `allocation`:
//   { dependents: { [index]: "taxpayer" | "spouse" }, shares: { itemized: 0.5, … } }
// (owner, 2026-12-04: Liv asks how shared items split — who claims the child, the
// mortgage interest, the 529 — and changes stay possible until filing.)
//
// computeReturns(household, { status, allocation }) →
//   { joint, separate, chosen, difference }  each return: { federal, minnesota, total }

import { evaluate, UNKNOWN, round2 } from "./engine.js";
import * as Fed26 from "./rules/federal-2026.js";
import * as MN26 from "./rules/minnesota-2026.js";
import * as Fed25 from "./rules/federal-2025.js";
import * as MN25 from "./rules/minnesota-2025.js";

// The rule set for a tax year; a year past the newest uses the newest (TAX_DESIGN.md:
// the yearly update adds a file), one before the oldest the oldest.
export const RULE_YEARS = Object.freeze({ 2025: { Fed: Fed25, MN: MN25 }, 2026: { Fed: Fed26, MN: MN26 } });
export function rulesFor(year) {
  const ys = Object.keys(RULE_YEARS).map(Number).sort((a, b) => a - b);
  const y = Number(year) || ys[ys.length - 1];
  return RULE_YEARS[Math.min(ys[ys.length - 1], Math.max(ys[0], y))];
}

// Lists whose items carry an `owner`; each separate return keeps its own (a "joint" item splits by share).
const ARRAYS = ["farms", "householdEmployees", "studentLoans", "paidLeave", "w2s", "interest", "dividends", "retirement", "socialSecurity", "unemploymentForms", "hsa", "businesses", "gambling", "cancelledDebt", "rentals", "k1s", "iraContributions"];

function whose(item, who, share) {
  const o = item?.owner || "taxpayer";
  if (o === who) return 1;
  if (o === "joint") return share;
  return 0;
}

const scale = (obj, k) => Object.fromEntries(Object.entries(obj || {}).map(([key, v]) => [key, typeof v === "number" ? round2(v * k) : v]));

// One spouse's facts for a married-filing-separately return.
export function splitInputs(h, who, allocation = {}) {
  const shares = allocation.shares || {};
  const share = (k) => (who === "taxpayer" ? (shares[k] ?? 0.5) : 1 - (shares[k] ?? 0.5));
  const out = { ...h, filingStatus: "mfs" };
  for (const k of ARRAYS) {
    out[k] = (h[k] || []).map((x) => { const f = whose(x, who, share(k)); return f ? (f === 1 ? x : scale(x, f)) : null; }).filter(Boolean);
  }
  out.taxpayer = who === "taxpayer" ? h.taxpayer : h.spouse;
  out.spouse = who === "taxpayer" ? h.spouse : h.taxpayer;
  // Relabel so "taxpayer" means the person filing (earned-income tests, Schedule SE, IRA limits).
  for (const k of ARRAYS) out[k] = out[k].map((x) => ({ ...x, owner: "taxpayer" }));
  // Assets follow the business, farm or rental they're used in; indexes change once
  // the other spouse's are left out.
  const remap = {};
  for (const [kind, key] of [["business", "businesses"], ["farm", "farms"], ["rental", "rentals"]]) {
    let n = 0;
    (h[key] || []).forEach((x, i) => { if (whose(x, who, share(key))) remap[`${kind}:${i}`] = { key: `${kind}:${n++}`, f: whose(x, who, share(key)) }; });
  }
  out.assets = (h.assets || []).map((a) => {
    const m = remap[a.activity ?? "business:0"];
    if (!m) return null;
    return { ...a, activity: m.key, cost: round2((Number(a.cost) || 0) * m.f), sold: a.sold ? { ...a.sold, price: round2((Number(a.sold.price) || 0) * m.f), costs: round2((Number(a.sold.costs) || 0) * m.f) } : a.sold, ...(a.section179 != null && a.section179 !== "" ? { section179: round2(Number(a.section179) * m.f) } : {}) };
  }).filter(Boolean);
  const dep = allocation.dependents || {};
  out.dependents = (h.dependents || []).filter((_, i) => (dep[i] || "taxpayer") === who);
  // A child's Form 8814 goes on one parent's return only: the one claiming that child
  // (matched by name; otherwise the taxpayer). Strictly it's the parent with the higher
  // taxable income — the diagnostics flag a split where that's the other spouse.
  const claimedBy = (name) => { const i = (h.dependents || []).findIndex((d) => d.name && d.name === name); return i >= 0 ? dep[i] || "taxpayer" : "taxpayer"; };
  out.childInvestments = (h.childInvestments || []).filter((c) => claimedBy(c.name) === who);
  out.capitalGains = scale(h.capitalGains, share("capitalGains"));
  out.itemized = { ...scale(h.itemized, share("itemized")), stateIncomeTax: h.itemized?.stateIncomeTax == null ? null : round2(h.itemized.stateIncomeTax * share("itemized")) };
  out.adjustments = scale(h.adjustments, share("adjustments"));
  out.newDeductions = scale(h.newDeductions, share("newDeductions"));
  out.estimatedPayments = round2((h.estimatedPayments || 0) * share("estimatedPayments"));
  out.dependentCareExpenses = who === (allocation.dependentCare || "taxpayer") ? h.dependentCareExpenses || 0 : 0;
  out.unemployment = round2((h.unemployment || 0) * share("unemployment"));
  out.otherIncome = round2((h.otherIncome || 0) * share("otherIncome"));
  out.taxableStateRefund = round2((h.taxableStateRefund || 0) * share("taxableStateRefund"));
  // Household-level amounts with no owner split by share so neither return counts them twice.
  out.marketplace = h.marketplace ? scale(h.marketplace, share("marketplace")) : null;
  out.homeSale = h.homeSale ? { ...h.homeSale, gain: round2((h.homeSale.gain || 0) * share("homeSale")) } : null;
  out.gamblingLosses = round2((h.gamblingLosses || 0) * share("gamblingLosses"));
  out.passiveCarryover = round2((h.passiveCarryover || 0) * share("passiveCarryover"));
  out.amtItems = scale(h.amtItems, share("amtItems"));
  out.foreignIncome = h.foreignIncome == null ? null : round2(h.foreignIncome * share("foreignIncome"));
  out.carryovers = scale(h.carryovers, share("carryovers"));
  // Farm and business carry-ins go with whoever has the farm or business (an even split
  // would strand half on a return with none).
  const partOf = (lists) => {
    const items = lists.flatMap((k) => h[k] || []);
    if (!items.length) return null;
    return items.reduce((t, x) => t + whose(x, who, 0.5), 0) / items.length;
  };
  const farmPart = partOf(["farms"]);
  const workPart = partOf(["businesses", "farms"]);
  for (const [k, part] of [["cropInsurance", farmPart], ["conservation", farmPart], ["section179", workPart], ["qbiLoss", workPart]]) {
    if (part != null && h.carryovers?.[k]) out.carryovers[k] = round2(h.carryovers[k] * part);
  }
  // §1231 losses from earlier years go with the business or farm property too.
  for (const k of ["foreignTaxYears", "adoptionYears"]) if ((h.carryovers?.[k] || []).length) out.carryovers[k] = h.carryovers[k].map((x) => ({ ...x, amount: round2(x.amount * share("carryovers")) }));
  if ((h.carryovers?.section1231Losses || []).length) {
    const part = workPart ?? share("carryovers");
    out.carryovers.section1231Losses = h.carryovers.section1231Losses.map((x) => ({ ...x, amount: round2(x.amount * part) }));
  }
  // IRA basis belongs to one person.
  out.iraBasis = { taxpayer: h.iraBasis?.[who] || {} };
  out.rothBasis = h.rothBasis?.[who] ? { taxpayer: h.rothBasis[who] } : {};
  out.foreignTaxPaid = round2((h.foreignTaxPaid || 0) * share("foreignTaxPaid"));
  // Rent or the homestead goes on one spouse's return (the one named in allocation.housing).
  const homeOwner = allocation.housing || "taxpayer";
  out.mn = { ...(h.mn || {}), housing: who === homeOwner ? h.mn?.housing : { type: "none" }, contributions529: round2((h.mn?.contributions529 || 0) * share("contributions529")), mnEstimatedPayments: round2((h.mn?.mnEstimatedPayments || 0) * share("mnEstimatedPayments")),
    homeBuyerAccount: h.mn?.homeBuyerAccount ? scale(h.mn.homeBuyerAccount, share("homeBuyerAccount")) : { interest: 0, nonqualified: 0 },
    bonusHistory: (h.mn?.bonusHistory || []).map((b) => ({ ...b, addition: round2((b.addition || 0) * share("bonusHistory")) })),
    amtCreditCarry: round2((h.mn?.amtCreditCarry || 0) * share("amtCredit")),
    residency: h.mn?.residency?.fullYear === false ? { fullYear: false, mnIncome: round2((h.mn.residency.mnIncome || 0) * share("residency")), ...(h.mn.residency.notResident ? { notResident: true } : {}) } : { fullYear: true } };
  return out;
}

// One return (one filer or a joint couple): federal, then Minnesota from it.
export function computeOne(inputs) {
  const { Fed, MN } = rulesFor(inputs.taxYear);
  const fed = evaluate(Fed.dictionary, inputs);
  const v = (id) => fed.value(id);
  const fedReady = v("refund") !== UNKNOWN;
  const deps = inputs.dependents || [];
  const mnInputs = {
    filingStatus: inputs.filingStatus,
    taxpayer: inputs.taxpayer,
    spouse: inputs.spouse,
    mnWithholding: (inputs.w2s || []).reduce((s, w) => s + (Number(w.stateWithheld) || 0), 0) + (inputs.mn?.otherWithholding || 0) + (inputs.paidLeave || []).reduce((s, p) => s + (Number(p.stateWithheld) || 0), 0),
    mnEstimatedPayments: inputs.mn?.mnEstimatedPayments || 0,
    contributions529: inputs.mn?.contributions529 || 0,
    usBondInterest: inputs.mn?.usBondInterest || 0,
    k12Children: deps.filter((d) => d.k12Band).map((d) => ({ band: d.k12Band, expenses: d.k12Expenses || 0, tuition: d.k12Tuition || 0 })),
    mnUnsupported: inputs.mn?.unsupported || {},
    housing: inputs.mn?.housing || { type: "none" },
    residency: inputs.mn?.residency || { fullYear: true },
    studentLoans: inputs.studentLoans || [],
    homeBuyerAccount: inputs.mn?.homeBuyerAccount || { interest: 0, nonqualified: 0 },
    taxYear: inputs.taxYear || Fed.TAX_YEAR,
    bonusHistory: inputs.mn?.bonusHistory || [],
    amtCreditCarry: inputs.mn?.amtCreditCarry || 0,
    fromFederal: fedReady ? {
      agi: v("agi"), ssBenefits: v("ssBenefits"), itemizing: v("itemizing"), earnedIncome: v("earnedIncome"),
      dependents: deps.length, qualifyingChildrenMN: deps.filter((d) => d.mnChild ?? d.qualifyingChild).length,
      charityCash: inputs.itemized?.charityCash || 0,
      // Working family credit: federal EITC eligibility (investment income, filing status)
      // without the federal age rule; "older" children are EITC children 18 or over.
      eitcEligible: v("investmentIncome") <= Fed.P.eitc.investmentLimit && !(inputs.filingStatus === "mfs" && !inputs.livedApartAllYear),
      olderChildrenMN: deps.filter((d) => (d.eitcChild ?? d.qualifyingChild) && !(d.mnChild ?? d.qualifyingChild)).length,
      nontaxableSS: Math.max(0, v("ssBenefits") - v("ssTaxable")),
      taxExemptInterest: v("taxExemptInterest"),
      studentLoanDeduction: v("studentLoanDeduction"),
      bonusDepreciation: v("depreciation").bonus,
      federalAmt: v("amt"), isoSpread: (inputs.amtItems || {}).iso || 0,
      amtAdjustments: ((inputs.amtItems || {}).iso || 0) + ((inputs.amtItems || {}).privateBonds || 0) + ((inputs.amtItems || {}).other || 0),
      taxableStateRefund: v("taxableStateRefund"),
      // Schedule M1SA starts from the federal itemized amounts.
      itemized: inputs.itemized || {},
      mortgageInterestDeduction: v("mortgageInterestDeduction"),
      gamblingLosses: Math.min(Fed.P.gamblingLossRate * (inputs.gamblingLosses || 0), v("gamblingWinnings")),
      // Schedule M1CD.
      dependentCareExpenses: inputs.dependentCareExpenses || 0,
      careQualifying: deps.filter((d) => d.careQualifying).length,
      dependentCareBenefits: (inputs.w2s || []).reduce((t, w) => t + (Number(w.dependentCareBenefits) || 0), 0),
      earnedBySpouse: v("earnedByPerson"),
    } : undefined,
  };
  const mn = evaluate(MN.dictionary, mnInputs);
  const net = (r) => (r.value("refund") === UNKNOWN ? UNKNOWN : round2(r.value("refund") - r.value("owed")));
  const fedNet = net(fed);
  const mnNet = net(mn);
  return {
    federal: { result: fed, net: fedNet, lines: lines(fed, Fed.LINES), notCovered: fed.known("notCovered") ? fed.value("notCovered") : [] },
    minnesota: { result: mn, net: mnNet, lines: lines(mn, MN.LINES), notCovered: mn.known("notCovered") ? mn.value("notCovered") : [] },
    // Positive: money back; negative: owed.
    total: fedNet === UNKNOWN || mnNet === UNKNOWN ? UNKNOWN : round2(fedNet + mnNet),
    missing: [...new Set([...fed.missing(), ...mn.missing().filter((m) => m !== "fromFederal")])],
  };
}

const lines = (r, map) => Object.fromEntries(Object.entries(map).map(([line, id]) => [line, r.value(id)]));

// Separate returns: if one spouse itemizes, both must. Each spouse's natural choice
// is tried first; when they disagree, both-itemize and both-standard are compared.
export function computeSeparate(h, allocation = {}) {
  const t = splitInputs(h, "taxpayer", allocation);
  const s = splitInputs(h, "spouse", allocation);
  const run = (extra) => {
    const a = computeOne({ ...t, ...extra });
    const b = computeOne({ ...s, ...extra });
    const total = a.total === UNKNOWN || b.total === UNKNOWN ? UNKNOWN : round2(a.total + b.total);
    return { taxpayer: a, spouse: b, total };
  };
  const natural = run({});
  const ti = natural.taxpayer.federal.result.value("itemizing");
  const si = natural.spouse.federal.result.value("itemizing");
  if (ti === si) return { ...natural, bothItemize: ti === true };
  const item = { ...run({ forceItemize: true }), bothItemize: true };
  const std = { ...run({ forceStandard: true }), bothItemize: false };
  if (item.total === UNKNOWN || std.total === UNKNOWN) return item;
  return item.total >= std.total ? item : std;
}

// The household both ways (TAX_DESIGN.md §2 #6: always compare).
// status: "mfj" | "mfs" | "undecided" (single/hoh households have one return).
export function computeReturns(h, { status = "undecided", allocation = {} } = {}) {
  if (h.filingStatus && !["mfj", "mfs"].includes(h.filingStatus)) {
    const one = computeOne(h);
    return { joint: null, separate: null, chosen: one, chosenStatus: h.filingStatus, difference: null };
  }
  const joint = computeOne({ ...h, filingStatus: "mfj" });
  const separate = computeSeparate(h, allocation);
  const diff = joint.total === UNKNOWN || separate.total === UNKNOWN ? UNKNOWN : round2(joint.total - separate.total);
  const better = diff === UNKNOWN ? null : diff >= 0 ? "mfj" : "mfs";
  const pick = status === "mfj" || status === "mfs" ? status : better;
  return { joint, separate, chosen: pick === "mfs" ? separate : joint, chosenStatus: pick, better, difference: diff };
}
