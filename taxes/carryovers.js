// taxes/carryovers.js — PURE: what one year's return carries to the next, and the
import { midQuarter } from "./depreciation.js";
// next year picking it up (owner, 2026-12-05: "tracking carryovers year to year").
//
// Each year's federal result has `carryoversOut` (taxes/rules/federal-2026.js): capital
// losses (short / long), passive losses held back, charity over the AGI limits, a net
// operating loss, the minimum tax credit, foreign tax, and each person's nondeductible
// IRA basis (Form 8606). The Taxes screen saves it on the year's row as
// `facts.carryoversOut` (and in the filed snapshot); next year `carriedIn` fills the
// same fields from it unless someone typed them. Depreciation lives on the assets
// themselves (taxes/depreciation.js), which also carry forward.

const n = (v) => (v === "" || v == null || Number.isNaN(Number(v)) ? null : Number(v));
const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;


// The chosen return (computeReturns().chosen) → one carry-out for the household. A
// separate-returns pair adds up; each spouse's IRA basis stays theirs.
export function carryoversFrom(chosen) {
  if (!chosen) return null;
  const one = (c) => {
    const r = c?.federal?.result;
    if (!r || !r.known?.("carryoversOut")) return null;
    const out = r.value("carryoversOut");
    const mn = c?.minnesota?.result;
    let mnBonus = []; let mnAmtCredit = 0;
    try { if (mn?.known?.("bonusCarryOut")) mnBonus = mn.value("bonusCarryOut"); } catch { /* no Minnesota depreciation in this rule set */ }
    try { if (mn?.known?.("mnAmtCreditOut")) mnAmtCredit = mn.value("mnAmtCreditOut"); } catch { /* no M1MTC in this rule set */ }
    return { ...out, mnBonus, mnAmtCredit };
  };
  if (chosen.federal) return tidy(one(chosen));
  const a = one(chosen.taxpayer); const b = one(chosen.spouse);
  if (!a || !b) return null;
  const add = (k) => r2((a[k] || 0) + (b[k] || 0));
  return tidy({
    capitalLoss: { shortTerm: r2(a.capitalLoss.shortTerm + b.capitalLoss.shortTerm), longTerm: r2(a.capitalLoss.longTerm + b.capitalLoss.longTerm) },
    passive: add("passive"), charity: add("charity"), charityNonCash: add("charityNonCash"), nol: add("nol"), amtCredit: add("amtCredit"), foreignTax: add("foreignTax"), section179: add("section179"),
    cropInsurance: add("cropInsurance"), conservation: add("conservation"), qbiLoss: add("qbiLoss"), adoption: add("adoption"), mnAmtCredit: add("mnAmtCredit"),
    // On a separate return "taxpayer" is the person filing it.
    iraBasis: { ...(a.iraBasis?.taxpayer ? { taxpayer: a.iraBasis.taxpayer } : {}), ...(b.iraBasis?.taxpayer ? { spouse: b.iraBasis.taxpayer } : {}) },
    hsaExcess: { ...(a.hsaExcess?.taxpayer ? { taxpayer: a.hsaExcess.taxpayer } : {}), ...(b.hsaExcess?.taxpayer ? { spouse: b.hsaExcess.taxpayer } : {}) },
    mnBonus: mergeBonus([...(a.mnBonus || []), ...(b.mnBonus || [])]),
    foreignTaxYears: mergeList([...(a.foreignTaxYears || []), ...(b.foreignTaxYears || [])], "amount"),
    adoptionYears: mergeList([...(a.adoptionYears || []), ...(b.adoptionYears || [])], "amount"),
    section1231Losses: mergeList([...(a.section1231Losses || []), ...(b.section1231Losses || [])], "amount"),
  });
}

function mergeList(list, key) {
  const by = new Map();
  for (const x of list) by.set(x.year, r2((by.get(x.year) || 0) + (Number(x[key]) || 0)));
  return [...by].map(([year, v]) => ({ year, [key]: v })).sort((a, b) => a.year - b.year);
}

function mergeBonus(list) {
  const by = new Map();
  for (const x of list) by.set(x.year, r2((by.get(x.year) || 0) + (Number(x.addition) || 0)));
  return [...by].map(([year, addition]) => ({ year, addition })).sort((a, b) => a.year - b.year);
}

function tidy(c) {
  if (!c) return null;
  return {
    capitalLoss: { shortTerm: r2(c.capitalLoss?.shortTerm), longTerm: r2(c.capitalLoss?.longTerm) },
    passive: r2(c.passive), charity: r2(c.charity), charityNonCash: r2(c.charityNonCash), nol: r2(c.nol), amtCredit: r2(c.amtCredit), foreignTax: r2(c.foreignTax),
    section179: r2(c.section179), qbiLoss: r2(c.qbiLoss), adoption: r2(c.adoption), cropInsurance: r2(c.cropInsurance), conservation: r2(c.conservation), mnAmtCredit: r2(c.mnAmtCredit), iraBasis: c.iraBasis || {}, hsaExcess: c.hsaExcess || {}, foreignTaxYears: c.foreignTaxYears || [], adoptionYears: c.adoptionYears || [], mnBonus: c.mnBonus || [], section1231Losses: c.section1231Losses || [],
  };
}

export const anyCarryover = (c) => Boolean(c) && (c.capitalLoss?.shortTerm > 0 || c.capitalLoss?.longTerm > 0 || c.passive > 0 || c.charity > 0 || c.charityNonCash > 0 || c.nol > 0 || c.amtCredit > 0 || c.foreignTax > 0 || c.section179 > 0 || c.qbiLoss > 0 || c.adoption > 0 || c.cropInsurance > 0 || c.conservation > 0 || c.mnAmtCredit > 0 || Object.values(c.iraBasis || {}).some((v) => v > 0) || Object.values(c.hsaExcess || {}).some((v) => v > 0) || (c.mnBonus || []).some((b) => b.addition > 0) || (c.section1231Losses || []).some((b) => b.amount > 0));

// Last year's row → what it carried out: the filed snapshot first (what was actually
// filed), then the latest working figure, then what Liv read from an imported return.
export function lastYearCarryovers(lastFacts) {
  if (!lastFacts) return null;
  return lastFacts.filed?.carryovers || lastFacts.carryoversOut || lastFacts.filedReturn?.carryovers || null;
}

// Fill this year's carry-in fields from last year's carry-out where nobody typed them.
// → { facts (a copy with the filled values), sources: { path: "lastYear" } }
export function carriedIn(facts = {}, lastFacts = null) {
  const last = lastYearCarryovers(lastFacts);
  const sources = {};
  if (!last) return { facts, sources };
  const f = { ...facts, carryovers: { ...(facts.carryovers || {}) }, iraBasis: { ...(facts.iraBasis || {}) } };
  const fill = (obj, key, value, path) => {
    if (n(obj[key]) != null || !(Number(value) > 0)) return;
    obj[key] = r2(value);
    sources[path] = "lastYear";
  };
  // Capital loss: the imported return or a typed value wins.
  const cl = facts.capitalLossCarryover || {};
  if (!cl.typed && !cl.fromReturn && (last.capitalLoss?.shortTerm > 0 || last.capitalLoss?.longTerm > 0)) {
    f.capitalLossCarryover = { shortTerm: r2(last.capitalLoss.shortTerm), longTerm: r2(last.capitalLoss.longTerm), fromLastYear: true };
    sources["capitalLossCarryover.shortTerm"] = "lastYear"; sources["capitalLossCarryover.longTerm"] = "lastYear";
  }
  for (const k of ["passive", "charity", "charityNonCash", "nol", "amtCredit", "foreignTax", "section179", "qbiLoss", "adoption", "cropInsurance", "conservation", "mnAmtCredit"]) fill(f.carryovers, k, last[k], `carryovers.${k}`);
  // The years each foreign tax / adoption amount came from (they expire after 10 / 5).
  for (const k of ["foreignTax", "adoption"]) if (sources[`carryovers.${k}`] === "lastYear" && (last[`${k}Years`] || []).length) f.carryovers[`${k}Years`] = last[`${k}Years`];
  for (const o of ["taxpayer", "spouse"]) {
    const v = last.iraBasis?.[o];
    if (!(Number(v) > 0)) continue;
    const cur = { ...(f.iraBasis[o] || {}) };
    if (n(cur.prior) == null) { cur.prior = r2(v); sources[`iraBasis.${o}.prior`] = "lastYear"; }
    f.iraBasis[o] = cur;
  }
  // HSA excess still in the account: onto that person's HSA card unless typed.
  for (const o of ["taxpayer", "spouse"]) {
    const v = last.hsaExcess?.[o];
    if (!(Number(v) > 0)) continue;
    const list = [...(f.hsa || facts.hsa || [])];
    const i = list.findIndex((h) => (h.owner || "taxpayer") === o);
    if (i < 0 || n(list[i].priorExcess) != null) continue;
    list[i] = { ...list[i], priorExcess: r2(v) };
    f.hsa = list; sources[`hsa.${i}.priorExcess`] = "lastYear";
  }
  if (!(facts.mnBonus || []).length && (last.mnBonus || []).length) { f.mnBonus = last.mnBonus; sources.mnBonus = "lastYear"; }
  if (!(facts.carryovers?.section1231Losses || []).length && (last.section1231Losses || []).length) { f.carryovers.section1231Losses = last.section1231Losses; sources["carryovers.section1231Losses"] = "lastYear"; }
  return { facts: f, sources };
}

// A new year starts from last year's setup: the businesses, farms and rentals (names and
// who owns them, start-up details — no amounts), household workers, and the assets still
// owned (taxes/depreciation.js recomputes their depreciation for the new year).
// → new facts, or null when there's nothing to bring.
export function adoptFromLastYear(facts = {}, lastFacts = null, year) {
  if (!lastFacts) return null;
  const out = { ...facts };
  let changed = false;
  const keep = (key, pick) => {
    if ((facts[key] || []).length || !(lastFacts[key] || []).length) return;
    out[key] = lastFacts[key].map(pick).filter(Boolean);
    if (out[key].length) changed = true; else delete out[key];
  };
  keep("businesses", (b) => ({ owner: b.owner || "taxpayer", name: b.name || "", startupCosts: b.startupCosts ?? null, startYear: b.startYear ?? null, startMonth: b.startMonth ?? null, employerPlan: Boolean(b.employerPlan), age50: Boolean(b.age50), fromLastYear: true }));
  keep("farms", (b) => ({ owner: b.owner || "taxpayer", name: b.name || "", accrual: false, fromLastYear: true }));
  keep("rentals", (r) => ({ owner: r.owner || "taxpayer", name: r.name || "", active: r.active !== false, fromLastYear: true }));
  keep("householdEmployees", (e) => ({ name: e.name || "", kind: e.kind || "household", fromLastYear: true }));
  // Assets point at their business, farm or rental by position: re-point each one at the
  // same-named one in this year's lists (unlinked if there isn't one).
  const where = (kind, key) => {
    const [k, i] = String(key || "").split(":");
    const lastList = lastFacts[{ business: "businesses", farm: "farms", rental: "rentals" }[k]] || [];
    const name = lastList[Number(i)]?.name;
    const nowList = out[{ business: "businesses", farm: "farms", rental: "rentals" }[k]] || [];
    const j = nowList.findIndex((x) => (x?.name || "") === (name || "") );
    return j >= 0 ? `${k}:${j}` : "";
  };
  // Each kept asset carries its year's mid-quarter decision, made while the whole list
  // (assets sold since included) was still there.
  const mqOf = (a) => (typeof a.midQuarter === "boolean" ? a.midQuarter : midQuarter(lastFacts.assets || [], Number(String(a.placed || "").slice(0, 4))));
  keep("assets", (a) => (a?.sold?.date && Number(String(a.sold.date).slice(0, 4)) < year ? null : { ...a, activity: where(null, a.activity), midQuarter: mqOf(a) }));
  return changed ? out : null;
}

// Plain lines for the screen: "Capital loss: $3,200 short-term".
export function carryoverLines(c, { year, money = (x) => `$${Math.round(x).toLocaleString("en-US")}` } = {}) {
  if (!c) return [];
  const out = [];
  if (c.capitalLoss?.shortTerm > 0 || c.capitalLoss?.longTerm > 0) out.push(`Capital losses: ${[c.capitalLoss.shortTerm > 0 ? `${money(c.capitalLoss.shortTerm)} short-term` : "", c.capitalLoss.longTerm > 0 ? `${money(c.capitalLoss.longTerm)} long-term` : ""].filter(Boolean).join(", ")}`);
  if (c.passive > 0) out.push(`Rental and passive losses held back: ${money(c.passive)}`);
  if (c.charity > 0) out.push(`Gifts over the limit: ${money(c.charity)} (good for 5 years)`);
  if (c.charityNonCash > 0) out.push(`Non-cash gifts over the limit: ${money(c.charityNonCash)} (good for 5 years)`);
  if (c.nol > 0) out.push(`Net operating loss: ${money(c.nol)}`);
  if (c.amtCredit > 0) out.push(`Minimum tax credit: ${money(c.amtCredit)}`);
  const lastYearOf = (list, life) => { const ys = (list || []).filter((x) => x.amount > 0).map((x) => x.year + life); return ys.length ? Math.min(...ys) : null; };
  const ftEnd = lastYearOf(c.foreignTaxYears, 10); const adEnd = lastYearOf(c.adoptionYears, 5);
  if (c.foreignTax > 0) out.push(`Foreign tax credit: ${money(c.foreignTax)}${ftEnd ? ` (the oldest is good through ${ftEnd})` : " (good for 10 years)"}`);
  if (c.adoption > 0) out.push(`Adoption credit not used yet: ${money(c.adoption)}${adEnd ? ` (the oldest is good through ${adEnd})` : " (good for 5 years)"}`);
  if (c.qbiLoss > 0) out.push(`Business loss for the business income deduction (QBI): ${money(c.qbiLoss)}`);
  if (c.cropInsurance > 0) out.push(`Crop insurance put off to next year: ${money(c.cropInsurance)}`);
  if (c.conservation > 0) out.push(`Soil and water conservation over the 25% limit: ${money(c.conservation)}`);
  if (c.mnAmtCredit > 0) out.push(`Minnesota minimum tax credit (Schedule M1MTC): ${money(c.mnAmtCredit)}`);
  if (c.section179 > 0) out.push(`Equipment write-off over the income limit (§179): ${money(c.section179)}`);
  for (const [o, v] of Object.entries(c.hsaExcess || {})) if (v > 0) out.push(`${o === "spouse" ? "Spouse's" : "Your"} HSA money over the limit, still in the account: ${money(v)} (6% a year until used or taken out)`);
  for (const [o, v] of Object.entries(c.iraBasis || {})) if (v > 0) out.push(`${o === "spouse" ? "Spouse's" : "Your"} after-tax IRA money (basis): ${money(v)}`);
  const l1231 = (c.section1231Losses || []).reduce((t, b) => t + (Number(b.amount) || 0), 0);
  if (l1231 > 0) out.push(`Business-property losses from the last 5 years (a later gain is ordinary up to this): ${money(l1231)}`);
  // Each Minnesota bonus addition comes back a fifth a year for the five years after it.
  const left = (c.mnBonus || []).reduce((t, b) => t + (Number(b.addition) || 0) * Math.max(0, Math.min(5, b.year + 5 - (year ?? b.year))) / 5, 0);
  if (left > 0) out.push(`Minnesota depreciation still to subtract: ${money(left)}`);
  return out;
}
