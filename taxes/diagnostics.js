// taxes/diagnostics.js — PURE: the error check before filing (owner, 2026-12-05: "an error
// check like the commercial programs run"). Three levels:
//   fix   — the return isn't ready: something the IRS or Minnesota would reject, or a
//           number Liv can't finish without.
//   check — likely a mistake or a missing form; dismissible ("fine as is").
//   note  — things to have at hand when filing.
// Each item: { id, level, text, where } — `where` names the Taxes section to look in.
// It never sends anything anywhere; it reads the saved facts, the engine inputs and the
// computed return.

import { compareReturn } from "./compare.js";
import { checks as basicChecks } from "./filing.js";
import { CLASSES } from "./depreciation.js";

const n = (v) => Number(v) || 0;
const money = (x) => `$${Math.round(x).toLocaleString("en-US")}`;

// The chosen return → a value getter that adds up separate returns.
function valueOf(one) {
  const results = one?.federal?.result ? [one.federal.result] : one?.taxpayer?.federal?.result ? [one.taxpayer.federal.result, one.spouse.federal.result] : [];
  const mn = one?.minnesota?.result ? [one.minnesota.result] : one?.taxpayer?.minnesota?.result ? [one.taxpayer.minnesota.result, one.spouse.minnesota.result] : [];
  const get = (list) => (id) => {
    let total = 0;
    for (const r of list) {
      let v; try { v = r.value(id); } catch { return null; }
      if (typeof v !== "number") return list.length === 1 ? v : null;
      total += v;
    }
    return list.length ? Math.round(total * 100) / 100 : null;
  };
  // What the bottom lines are still waiting on.
  const missing = () => { const out = new Set(); for (const r of [...results, ...mn]) for (const id of ["totalTax", "totalPayments"]) { try { for (const m of r.missing?.(id) || []) out.add(m); } catch { /* not in this rule set */ } } return [...out]; };
  return { fed: get(results), mn: get(mn), results, missing };
}

export function diagnose({ facts = {}, inputs = {}, one = null, status = "mfj", lastYear = null, waiting = [], year = 2026, notCovered = [] } = {}) {
  const out = [];
  const push = (level, id, text, where = "") => out.push({ id, level, text, where });
  const v = valueOf(one);

  // ── Can't finish ───────────────────────────────────────────────────────────────
  if (!one) push("fix", "no-return", "Liv can't work out the return yet — fill in what the estimate is waiting on.", "Estimate");
  const missing = v.missing();
  if (missing.length) push("fix", "missing", `The return is still waiting on: ${missing.slice(0, 6).join(", ")}${missing.length > 6 ? "…" : ""}.`, "Estimate");
  if (!status || status === "undecided") push("fix", "status", "Choose jointly or separately before filing (Liv shows which costs less).", "Filing status");

  // A farm card started by reading a 1099-PATR, with nothing else on it: patronage from
  // personal (not farm or business) purchases isn't income.
  (facts.farms || []).forEach((fm, i) => {
    const owner = fm.owner || "taxpayer";
    const patr = Object.values(facts.farmForms || {}).some((x) => x.form === "1099-PATR" && (x.owner || "taxpayer") === owner);
    if (fm.fromForms && patr && !["raised", "resaleSales", "expenses", "customHire", "other", "agPayments"].some((k) => n(fm[k]) > 0) && !Object.values(facts.farmForms || {}).some((x) => x.form !== "1099-PATR" && (x.owner || "taxpayer") === owner)) push("check", `farm-from-coop-${i}`, "A farm was started from a co-op's 1099-PATR and has nothing else on it — patronage from personal purchases isn't income; remove the farm if the co-op isn't for a farm or business.", "Farm");
  });

  // Liv against FreeTaxUSA (decision 12: they must match before filing).
  if (one && facts.freeTaxUsa && Object.keys(facts.freeTaxUsa).length) {
    const cmp = compareReturn(one, facts.freeTaxUsa);
    const off = (cmp?.parts || []).flatMap((p) => p.rows.filter((r) => r.status === "differ"));
    if (off.length) push("fix", "freetaxusa", `Liv and FreeTaxUSA differ on ${off.length} line${off.length === 1 ? "" : "s"} (${off.slice(0, 3).map((r) => `${r.form} ${r.line}`).join(", ")}${off.length > 3 ? "…" : ""}) — find out why before filing either.`, "Check against FreeTaxUSA");
  }

  // ── People ─────────────────────────────────────────────────────────────────────
  // (A dependent with no name is in the basic checks below.)

  // ── Forms that must go together ────────────────────────────────────────────────
  const mk = facts.marketplace || inputs.marketplace;
  if (mk && n(mk.advance) > 0 && !(n(mk.premiums) > 0 && n(mk.slcsp) > 0)) push("fix", "8962", "Marketplace insurance paid in advance needs Form 8962 with the premiums and the benchmark plan (1095-A columns A and B) — the IRS rejects a return without it.", "Health insurance");
  for (const [i, h] of (inputs.hsa || []).entries()) {
    if (n(h.distributions) > 0 && !h.coverage) push("check", `hsa-cover-${i}`, "HSA money was taken out — say whether the plan covered just you or the family (Form 8889).", "HSA");
  }
  for (const [i, c] of (inputs.iraContributions || []).entries()) {
    const limit = (year === 2025 ? 7000 : 7500) + (c.age50 ? (year === 2025 ? 1000 : 1100) : 0);   // Notice 2024-80 / 2025-67
    if (n(c.traditional) + n(c.roth) > limit) push("fix", `ira-over-${i}`, `IRA contributions of ${money(n(c.traditional) + n(c.roth))} are over the ${money(limit)} limit — take the extra out by the filing date to avoid a 6% tax each year.`, "Retirement");
  }

  // ── Numbers that don't agree ───────────────────────────────────────────────────
  // Business forms vs the business: 1099-NEC / 1099-K total more than the income shown.
  const formsBy = {};
  for (const x of Object.values(facts.bizForms || {})) formsBy[x.owner || "taxpayer"] = (formsBy[x.owner || "taxpayer"] || 0) + n(x.amount);
  for (const [owner, total] of Object.entries(formsBy)) {
    const shown = (facts.businesses || []).filter((b) => (b.owner || "taxpayer") === owner).reduce((t, b) => t + n(b.income), 0);
    if (shown > 0 && total > shown + 1) push("check", `biz-forms-${owner}`, `${owner === "spouse" ? "Your spouse's" : "Your"} 1099-NEC / 1099-K forms add up to ${money(total)}, more than the ${money(shown)} of business income shown — the IRS matches these.`, "Self-employment");
  }
  // Two jobs: more Social Security withheld than one person owes.
  for (const who of ["taxpayer", "spouse"]) {
    const ws = (inputs.w2s || []).filter((w) => (w.owner || "taxpayer") === who);
    const wages = ws.reduce((t, w) => t + n(w.wages), 0);
    const wb = year === 2025 ? 176100 : 184500;   // the Social Security wage base (SSA)
    if (ws.length > 1 && wages > wb) push("check", `ss-excess-${who}`, `${who === "spouse" ? "Your spouse" : "You"} had more than one job and over ${money(wb)} of wages: Social Security withheld over ${money(Math.round(wb * 6.2) / 100)} comes back as a credit (Schedule 3 line 11) — check the W-2s' box 4.`, "W-2s");
  }
  // Interest from a bank with withholding but no interest.
  for (const [i, x] of (inputs.interest || []).entries()) if (n(x.withheld) > 0 && !n(x.amount)) push("check", `int-${i}`, `${x.payer || "A 1099-INT"} shows tax withheld but no interest.`, "Interest and dividends");
  // Qualified dividends can't be more than ordinary dividends.
  for (const [i, d] of (inputs.dividends || []).entries()) if (n(d.qualified) > n(d.ordinary) + 0.5) push("fix", `div-${i}`, `${d.payer || "A 1099-DIV"}: qualified dividends (1b) are more than total dividends (1a).`, "Interest and dividends");
  // Equipment not linked to anything isn't counted.
  const acts = { business: facts.businesses || [], farm: facts.farms || [], rental: facts.rentals || [] };
  for (const [i, a] of (facts.assets || []).entries()) {
    const [k, j] = String(a?.activity ?? "business:0").split(":");
    if (n(a?.cost) > 0 && !acts[k]?.[Number(j)]) push("fix", `asset-${i}`, `${a.name || CLASSES[a.kind]?.label || "A piece of equipment"} isn't linked to a business, farm or rental, so it isn't depreciated.`, "Equipment and property");
    if (n(a?.cost) > 0 && !a?.placed) push("fix", `asset-date-${i}`, `${a.name || "A piece of equipment"} needs the date you started using it.`, "Equipment and property");
  }
  // Farm workers with no wages, household workers with no wages.
  for (const [i, fm] of (facts.farms || []).entries()) for (const [j, w] of (fm.workers || []).entries()) if (w?.name && !n(w.wages)) push("check", `farm-w-${i}-${j}`, `${w.name}: no wages entered.`, "Farm");
  for (const [i, e] of (facts.householdEmployees || []).entries()) if (e?.name && !n(e.wages)) push("check", `hh-${i}`, `${e.name}: no wages entered.`, "Household workers");
  // Childcare: the dependent care credit needs each provider's name and tax number.
  if ((inputs.dependentCareExpenses || 0) > 0) push("note", "care-provider", "The dependent care credit needs each childcare provider's name, address and tax ID (Form 2441 part I) — have them ready.", "Dependents");

  // ── Not worked out ─────────────────────────────────────────────────────────────
  if (notCovered.length) push("check", "not-covered", `Liv didn't work out ${notCovered.length === 1 ? "one thing" : `${notCovered.length} things`} that apply (listed under the estimate) — check them with another program or a preparer.`, "Estimate");

  // ── Still waiting on forms ─────────────────────────────────────────────────────
  for (const w of waiting.filter((x) => !x.maybe)) push("check", `wait-${w.key}`, `Still waiting on ${w.form}${w.issuer ? ` from ${w.issuer}` : ""}${w.late ? " (it's late — check the payer's website)" : ""}.`, "Still waiting on");

  // ── The basic checks (W-2 boxes, filing status, big swings) ────────────────────
  for (const c of basicChecks({ facts, inputs, one: one?.federal ? one : null, status, lastYear })) push("check", c.id, c.text);

  // ── Before you file ────────────────────────────────────────────────────────────
  if (lastYear?.lines?.agi != null) push("note", "prior-agi", `To sign electronically you'll need last year's AGI: ${money(lastYear.lines.agi)}.`, "Filing");
  push("note", "ids", "Names, Social Security numbers and dates of birth go on the return when you file — Liv doesn't keep Social Security numbers.", "Filing");
  push("note", "ip-pin", "If either of you has an IRS Identity Protection PIN, it goes on the return.", "Filing");
  if (facts.deposit?.last4) push("note", "bank", `For a direct deposit, have the full account and routing numbers for the account ending ${facts.deposit.last4} (Liv keeps only the last four).`, "Filing");
  const refund = v.fed("refund"); const owed = v.fed("owed");
  if (typeof owed === "number" && owed > 0) push("note", "pay", `You'll owe about ${money(owed)} federal — pay by the filing date (IRS Direct Pay) even if you file later.`, "Filing");
  else if (typeof refund === "number" && refund > 0) push("note", "refund", `About ${money(refund)} federal comes back.`, "Filing");

  const order = { fix: 0, check: 1, note: 2 };
  return out.sort((a, b) => order[a.level] - order[b.level]);
}

export const readyToFile = (list) => !list.some((x) => x.level === "fix");
