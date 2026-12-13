// taxes/taxes-ui.js — the Taxes screen (TAX_DESIGN.md §2 #5–#8; step 5).
//
// Opens from the Taxes button on Finance › Transactions. One window:
//   • How you're filing — Jointly · Separately · Not sure yet (· Other)
//   • The estimate — refund or owed, federal and Minnesota, and joint vs separate
//     side by side (always both; Luke 2026-12-04)
//   • What Liv still needs, and what it doesn't work out yet (behind an (i))
//   • Still waiting on — the tax forms this year should bring (taxes/checklist.js)
//   • Your numbers — W-2s, dependents, mortgage, property tax, gifts, 529, daycare;
//     values Liv took from Finance say so and can be typed over
//
// Data: the household's tax_years row (scope, year) through deps.store; nothing in
// tableplan_states. Saves are debounced; nothing polls.
//
// createTaxesModule(deps) → { openTaxes, buttonText, preload }
// deps: { escapeHtml, toast, store: { load(year), save(year, row) }, financeTotals(year),
//         taxDocs(year) → Promise<[{ id, form, issuer }]>, onChanged(),
//         readDoc(id) → { bytes, mime }, textOf({ bytes, mime }) → text (on the device),
//         readForm(kind, maskedText) → { reading, confidence, notes }, keepInSafe([File]) }
//
// Reading (steps 2 and 6): forms already filed in Document › Taxes <year> are read
// when the window opens (a few at a time; each once), and a past return can be
// imported. Text is read on the device and masked before it goes to tax-read.

import { computeReturns, computeOne, rulesFor } from "./return.js";
import { UNKNOWN } from "./engine.js";
import { householdInputs, capitalGainsFrom, openQuestions, setPath, getPath, NOT_COVERED_TEXT, FILING_CHOICES, OTHER_STATUSES, minnesotaFlags } from "./facts.js";
import { expectedDocuments, checklist } from "./checklist.js";
import { taxFormLabel } from "./tax-forms.js";
import { payingDuringYear } from "./estimates.js";
import { returnForms } from "./forms.js";
import { compareReturn, compareSummaryText, compareTarget } from "./compare.js";
import { paymentByStatus } from "./loans.js";
import { planning } from "./planning.js";
import { checkFiledReturn } from "./check-past.js";
import { carryoversFrom, carryoverLines, carriedIn, anyCarryover, lastYearCarryovers, adoptFromLastYear } from "./carryovers.js";
import { depreciationFor, CLASS_OPTIONS } from "./depreciation.js";
import { foreignChecks, foreignLines } from "./foreign.js";
import { diagnose, readyToFile } from "./diagnostics.js";
import { amendedReturns, amendBy } from "./amend.js";
import { form8814, form8615, KIDDIE } from "./kiddie.js";
import { deadlines, extensionAdvice, snapshotOf, amendedDifference, checks } from "./filing.js";
import { READ_KINDS, readingToFacts, pastReturnToFacts, pastReturnSummary, expectedFromReturn } from "./read.js";
import { maskText, hasUnmasked } from "./mask.js";
import { nudges } from "./nudges.js";

export const currentTaxYear = (at = new Date()) => (at.getMonth() <= 3 ? at.getFullYear() - 1 : at.getFullYear());
const money = (n) => `$${Math.round(Math.abs(Number(n) || 0)).toLocaleString("en-US")}`;
const signed = (n) => `${n < 0 ? "−" : ""}${money(n)}`;
const outcome = (n) => (n === UNKNOWN ? "—" : n >= 0 ? `${money(n)} back` : `${money(n)} owed`);

export function createTaxesModule(deps) {
  const { escapeHtml: esc, toast, store, financeTotals, taxDocs, onChanged, readDoc, textOf, readForm, keepInSafe, me, members } = deps;
  let reading = "";          // status line while Liv reads
  let imported = null;       // { reading, file } after a past-return import
  const year = currentTaxYear();
  let row = null;            // { filing_status, facts, allocation, dismissed }
  let lastEstimate = null;   // for the button
  let dialog = null;
  let saveTimer = 0;
  let docs = { now: [], last: [] };
  let lastYearFacts = null;
  let linesOpen = false;     // the line-by-line list stays open across redraws
  let showAllSections = false; // "Show every section" (not saved)

  async function load() {
    try { row = (await store.load(year)) || null; } catch { row = null; }
    row ||= { filing_status: "undecided", facts: {}, allocation: {}, dismissed: [] };
    return row;
  }

  // The returns for what's known now.
  function estimate() {
    const totals = (() => { try { return financeTotals(year) || {}; } catch { return {}; } })();
    // Once marked filed, the filed status holds (a 1040-X can't switch joint to separate
    // after the due date, and the amended figures must compare like with like).
    const status = row.facts?.filed?.status || row.filing_status;
    const { inputs, sources } = householdInputs(row.facts, { financeTotals: totals, filingStatus: status === "undecided" ? "mfj" : status, lastYear: lastYearFacts?.facts || null, taxYear: year });
    inputs.mn.unsupported = minnesotaFlags(inputs);
    let result;
    if (status === "single" || status === "hoh") {
      const one = computeOne({ ...inputs, filingStatus: status });
      result = { chosen: one, chosenStatus: status, joint: null, separate: null };
    } else {
      result = computeReturns({ ...inputs, filingStatus: "mfj" }, { status, allocation: row.allocation || {} });
    }
    lastEstimate = result.chosen?.total ?? UNKNOWN;
    lastInputs = inputs;
    lastResult = result.chosen?.federal ? result.chosen : result.chosen?.taxpayer || null;
    const statusFor = status === "undecided" ? (result.chosenStatus || "mfj") : status;
    lastStatus = statusFor;
    const compute = (inp) => {
      const r = statusFor === "mfs" ? computeReturns({ ...inp, filingStatus: "mfj" }, { status: "mfs", allocation: row.allocation || {} }).chosen : computeOne({ ...inp, filingStatus: statusFor });
      return r?.total === UNKNOWN ? null : r?.total;
    };
    return { result, sources, totals, inputs, compute, statusFor };
  }

  function buttonText() {
    if (!row) return `Taxes ${year}`;
    if (!(row.facts?.w2s || []).length || lastEstimate === null || lastEstimate === UNKNOWN) return `Taxes ${year}`;
    return `Taxes ${year} · ≈ ${outcome(lastEstimate)}`;
  }

  async function preload() {
    await load();
    estimate();
    onChanged?.();
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try { await store.save(year, row); } catch (e) { toast?.(`Couldn't save: ${e?.message || "error"}`); }
    }, 700);
  }

  // ---- rendering -------------------------------------------------------------------

  function filingHtml() {
    const s = row.filing_status;
    const btn = (c) => `<button type="button" class="tax-seg-btn${s === c.id ? " is-on" : ""}" data-tax-status="${c.id}">${esc(c.label)}</button>`;
    const other = OTHER_STATUSES.some((o) => o.id === s);
    return `<section class="tax-section">
      <h3 class="tax-h">How you're filing</h3>
      <div class="tax-seg" role="group" aria-label="Filing status">${FILING_CHOICES.map(btn).join("")}<button type="button" class="tax-seg-btn${other ? " is-on" : ""}" data-tax-status="other">${other ? esc(OTHER_STATUSES.find((o) => o.id === s).label) : "Other"}</button></div>
      ${other || s === "other" ? `<div class="tax-seg tax-seg-sub">${OTHER_STATUSES.map(btn).join("")}</div>` : ""}
    </section>`;
  }

  function estimateHtml({ result, inputs: inputsNow }) {
    const c = result.chosen;
    const q = openQuestions(row.facts, { filingStatus: row.filing_status, married: !["single", "hoh"].includes(row.filing_status) });
    const fedNet = c?.federal?.net ?? UNKNOWN;
    const mnNet = c?.minnesota?.net ?? UNKNOWN;
    const compare = result.joint && result.separate && result.difference !== UNKNOWN ? `
      <div class="tax-compare">
        <div class="tax-compare-cell${result.better === "mfj" ? " is-better" : ""}"><span>Jointly</span><b>${esc(outcome(result.joint.total))}</b></div>
        <div class="tax-compare-cell${result.better === "mfs" ? " is-better" : ""}"><span>Separately</span><b>${esc(outcome(result.separate.total))}</b></div>
      </div>
      <p class="tax-note">${result.difference === 0 ? "Both come out the same." : `Filing ${result.better === "mfj" ? "jointly" : "separately"} is ${esc(money(result.difference))} better.`}</p>${loanCompareHtml(result)}` : "";
    const notCovered = [...new Set([...(c?.federal?.notCovered || []), ...(c?.minnesota?.notCovered || [])])];
    const label = row.filing_status === "undecided" && result.better ? (result.better === "mfj" ? " (jointly)" : " (separately)") : "";
    return `<section class="tax-section tax-estimate">
      <h3 class="tax-h">Estimate${esc(label)}</h3>
      ${q.length && !(row.facts?.w2s || []).length
        ? `<p class="tax-big tax-big-empty">Add your W-2s below to see an estimate.</p>`
        : `<p class="tax-big">${esc(outcome(c?.total ?? UNKNOWN))}</p>
           <div class="tax-split"><span>Federal <b>${esc(outcome(fedNet))}</b></span><span>Minnesota <b>${esc(outcome(mnNet))}</b></span></div>`}
      ${compare}
      ${(() => {
        const mn = c?.minnesota?.result;
        if (!mn) return "";
        const rc = mn.value("rentersCredit");
        const hs = mn.value("homesteadRefund");
        const sp = mn.value("homesteadSpecialRefund");
        const parts = [];
        if (typeof rc === "number" && rc > 0) parts.push(`Renter's credit ${money(rc)} (in the Minnesota number)`);
        const eic = c?.federal?.result?.value("earnedIncomeCredit");
        if (typeof eic === "number" && eic > 0) parts.push(`Earned income credit ${money(eic)}`);
        const numOr0 = (x) => (typeof x === "number" ? x : 0);
        const edu = numOr0(c?.federal?.result?.value("educationCredit")) + numOr0(c?.federal?.result?.value("aotcRefundable"));
        if (edu > 0) parts.push(`Education credits ${money(edu)}`);
        const k12 = mn.value("k12Credit");
        if (typeof k12 === "number" && k12 > 0) parts.push(`Minnesota K-12 credit ${money(k12)}`);
        const fr = c?.federal?.result;
        const ptc = fr?.value("premiumTaxCredit");
        if (ptc && typeof ptc === "object" && ptc.advance + ptc.ptc > 0) parts.push(ptc.ptc >= ptc.advance ? `Marketplace credit ${money(ptc.ptc - ptc.advance)} more than the advance` : `${money(ptc.advance - ptc.ptc)} of advance marketplace credit to pay back`);
        const amt = numOr0(fr?.value("amt"));
        if (amt > 0) parts.push(`Alternative minimum tax ${money(amt)}`);
        const sv = numOr0(fr?.value("saversCreditUsed"));
        if (sv > 0) parts.push(`Saver's credit ${money(sv)}`);
        const mncd = numOr0(mn.value("dependentCareCredit"));
        if (mncd > 0) parts.push(`Minnesota dependent care credit ${money(mncd)}`);
        if (mn.value("mnItemizing") === true) parts.push(`Minnesota itemizes (${money(mn.value("itemizedDeductions"))})`);
        const wfc = mn.value("workingFamilyCredit");
        if (typeof wfc === "number" && wfc > 0) parts.push(`Minnesota working family credit ${money(wfc)}`);
        if (row.facts?.housing?.type === "own" && typeof hs === "number") parts.push(`Homestead Credit Refund ≈ ${money(hs + (typeof sp === "number" ? sp : 0))}, filed apart by August 16, ${year + 1}`);
        return parts.length ? `<p class="tax-note">${parts.map(esc).join(" · ")}</p>` : "";
      })()}
      ${reading ? `<p class="tax-note tax-reading">${esc(reading)}</p>` : ""}
      ${lastYearFacts?.facts?.filedReturn ? (() => { const r = lastYearFacts.facts.filedReturn; const L = r.lines || {}; return `<p class="tax-note">Last year (${esc(String(r.taxYear || year - 1))}): income ${esc(money(L.agi))} · federal ${esc(L.refund ? `${money(L.refund)} back` : L.owed ? `${money(L.owed)} owed` : "even")}${r.minnesota ? ` · Minnesota ${esc(r.minnesota.refund ? `${money(r.minnesota.refund)} back` : r.minnesota.owed ? `${money(r.minnesota.owed)} owed` : "even")}` : ""}</p>`; })() : ""}
      ${q.length ? `<div class="tax-needs"><span class="tax-needs-h">Liv still needs</span><ul>${q.map((x) => `<li>${esc(x.text)}</li>`).join("")}</ul></div>` : ""}
      ${payingHtml(c, inputsNow)}
      ${linesHtml(c)}
      ${notCovered.length ? `<details class="tax-not-covered"><summary>Not worked out yet (${notCovered.length})</summary><ul>${notCovered.map((k) => `<li>${esc(NOT_COVERED_TEXT[k] || k)}</li>`).join("")}</ul><p class="tax-note">These would change the estimate when they apply. Liv lists them instead of leaving them out.</p></details>` : ""}
    </section>`;
  }

  // Form 2210 / M15, next year's estimates and a W-4 check (taxes/estimates.js).
  function priorYear() {
    const typed = row.facts?.priorYear || {};
    const filed = lastYearFacts?.facts?.filedReturn;
    const pick = (k, fromFiled) => (typed[k] != null && typed[k] !== "" ? Number(typed[k]) : fromFiled ?? null);
    const p = { federalTax: pick("federalTax", filed?.lines?.totalTax), agi: pick("agi", filed?.lines?.agi), mnTax: pick("mnTax", filed?.minnesota?.tax) };
    return p.federalTax == null && p.mnTax == null ? null : p;
  }

  function payingHtml(c, inputsNow) {
    if (!c?.federal?.result || !(row.facts?.w2s || []).length) return "";
    const f = row.facts || {};
    const pay = payingDuringYear(c, {
      prior: priorYear(), filingStatus: row.filing_status === "undecided" ? "mfj" : row.filing_status, today: new Date(),
      frequency: f.payFrequency || "biweekly", estimatedFederal: Number(inputsNow?.estimatedPayments) || 0, estimatedMN: Number(inputsNow?.mn?.mnEstimatedPayments) || 0,
      datedFederal: inputsNow?.estimatedDated || null, datedMN: inputsNow?.mnEstimatedDated || null, year,
    });
    lastPaying = pay;
    if (!pay) return "";
    const lines = [];
    const pen = [pay.federal.penalty ? `federal ${money(pay.federal.penalty)}` : "", pay.minnesota.penalty ? `Minnesota ${money(pay.minnesota.penalty)}` : ""].filter(Boolean);
    if (pen.length) lines.push(`Underpayment penalty about ${pen.join(", ")} (not in the number above). Paid in time, ${money(pay.federal.required)} federal${pay.minnesota.required ? ` and ${money(pay.minnesota.required)} Minnesota` : ""} would have avoided it.`);
    if (pay.installment) lines.push(`${pay.installment.farmer ? "Farmer's estimated payment (the only one)" : "Next federal estimated payment"}: about ${money(pay.installment.amount)} by ${pay.installment.date.slice(5).replace("-", "/")}/${pay.installment.date.slice(0, 4)} (IRS Direct Pay or EFTPS)${pay.installment.farmer ? " — or file and pay by March 1" : ""}.`);
    const w = pay.w4;
    if (w) {
      const say = (amt, form, line) => (Math.abs(amt) < 10 ? "" : amt > 0 ? `add ${money(amt)} per paycheck on ${form} ${line}` : `you could withhold ${money(-amt)} less per paycheck (${form})`);
      const parts = [say(w.federal ?? 0, "W-4", "line 4(c)"), say(w.minnesota ?? 0, "W-4MN", "line 2")].filter(Boolean);
      if (parts.length) lines.push(`To come out near even with ${w.paychecks} paycheck${w.paychecks === 1 ? "" : "s"} left: ${parts.join("; ")}.`);
    }
    if (pay.federal.penalty || (typeof c.federal.net === "number" && c.federal.net <= -1000)) {
      const n = pay.next.federal;
      if (n.each > 0) lines.push(`For ${year + 1}, paying ${money(n.each)} federal on each of ${n.dates.map((d) => d.slice(5).replace("-", "/")).join(", ")} keeps you clear (${n.rate > 1 ? "110%" : "100%"} of this year's tax${pay.next.minnesota.each > 0 ? `; Minnesota ${money(pay.next.minnesota.each)} each` : ""}).`);
    }
    return lines.length ? `<div class="tax-paying">${lines.map((l) => `<p class="tax-note">${esc(l)}</p>`).join("")}</div>` : "";
  }

  // Income-driven student loan payments on each filing choice (taxes/loans.js): a
  // separate return can cost tax and still save more in loan payments.
  function loanCompareHtml(result) {
    const loans = (row.facts?.studentLoans || []).filter((l) => ["rap", "ibr", "ibrOld"].includes(l.plan || "rap") && (Number(l.balance) || Number(l.payments) || Number(l.interest)));
    if (!loans.length || !result.joint?.federal || !result.separate?.taxpayer) return "";
    const fv = (one, id) => { const x = one?.federal?.result?.value(id); return typeof x === "number" ? x : 0; };
    const balances = loans.reduce((m, l) => { m[l.owner || "taxpayer"] += Number(l.balance) || 0; return m; }, { taxpayer: 0, spouse: 0 });
    const deps = (one) => fv(one, "familySize") - (one === result.joint ? 2 : 1);
    const lines = loans.map((l) => {
      const who = l.owner || "taxpayer";
      const sep = result.separate[who];
      const p = paymentByStatus({ owner: who, plan: l.plan || "rap", standardMonthly: Number(l.standardMonthly) || null }, {
        joint: { agi: fv(result.joint, "agi"), dependents: deps(result.joint), familySize: fv(result.joint, "familySize"), balances },
        separate: { agi: fv(sep, "agi"), dependents: deps(sep), familySize: fv(sep, "familySize") },
      });
      const label = who === "spouse" ? `${row.facts?.spouse?.name || "Your spouse"}'s` : row.facts?.taxpayer?.name ? `${row.facts.taxpayer.name}'s` : "Your";
      const yearly = Math.round((p.joint - p.separate) * 12);
      const plan = (l.plan || "rap") === "rap" ? "RAP" : "IBR";
      return `${label} loan payment (${plan}): ${money(p.joint)}/mo jointly, ${money(p.separate)}/mo separately${yearly > 0 ? ` — ${money(yearly)} a year less filing separately` : ""}.`;
    });
    return `<p class="tax-note">${lines.map(esc).join(" ")} Weigh that against the tax difference above. Payments are estimates from this year's income; the servicer uses the return on file.</p>`;
  }

  // Every line of every form, for checking against other software (and the PDFs later).
  function linesHtml(c) {
    if (!c?.federal?.result || !(row.facts?.w2s || []).length) return "";
    const forms = returnForms(c);
    if (!forms.length) return "";
    const cell = (x) => (typeof x === "number" ? (Math.abs(x) < 1 && x !== 0 ? String(x) : `${x < 0 ? "−" : ""}$${Math.abs(Math.round(x)).toLocaleString("en-US")}`) : "—");
    return `<details class="tax-lines"${linesOpen ? " open" : ""}><summary>Line by line (${forms.length} forms)</summary>
      ${forms.map((f) => `<div class="tax-lines-form"><h4 class="tax-card-title">${esc(f.title)}</h4><table class="tax-lines-table">${f.lines.map((l) => `<tr><td class="tax-lines-no">${esc(String(l.line))}</td><td>${esc(l.label)}</td><td class="tax-lines-v">${esc(cell(l.value))}</td></tr>`).join("")}</table></div>`).join("")}
    </details>`;
  }

  // Inputs for the above, with the other numbers (typing doesn't redraw this part).
  function payingInputsHtml() {
    const filed = lastYearFacts?.facts?.filedReturn;
    return `<section class="tax-section">
      <h3 class="tax-h">Paying during the year</h3>
      ${select("payFrequency", "Paid", [["weekly", "Weekly"], ["biweekly", "Every two weeks"], ["semimonthly", "Twice a month"], ["monthly", "Monthly"]], "biweekly")}
      ${filed ? `<p class="tax-note">Last year's numbers come from your ${esc(String(filed.taxYear || year - 1))} return; type to change them.</p>` : ""}
      <div class="tax-two">${field("priorYear.federalTax", `${year - 1} federal total tax`)}${field("priorYear.mnTax", `${year - 1} Minnesota tax`)}</div>
      ${field("priorYear.agi", `${year - 1} income (AGI)`)}
    </section>`;
  }

  // Filing: deadlines, the extension, marking filed (and what changed since), checks.
  // The Filing section. The filed note, the amended returns' figures and the error check
  // are redrawn while typing (renderEstimate); the buttons and the reason box aren't.
  function filingCtx(est) {
    const one = est.result?.chosen;
    // Separate returns: { taxpayer, spouse }, each with its own federal and Minnesota.
    const ready = Boolean(one?.federal || (one?.taxpayer?.federal && one?.spouse?.federal));
    const netOf = (part) => (one?.[part] ? one[part].net : typeof one?.taxpayer?.[part]?.net === "number" && typeof one?.spouse?.[part]?.net === "number" ? one.taxpayer[part].net + one.spouse[part].net : undefined);
    const fmt = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
    return { one, ready, netOf, fmt, d: deadlines(year), snap: row.facts?.filed || null };
  }
  function filedNoteHtml(est) {
    const { one, ready, fmt, d, snap } = filingCtx(est);
    if (!snap) return "";
    const diff = ready ? amendedDifference(snap, one) : null;
    return `<p class="tax-note tax-filed-note"><b>Filed ${esc(fmt(snap.date))}.</b>${diff?.changed ? ` Numbers changed since: ${[diff.federal ? `federal ${diff.federal > 0 ? `${money(diff.federal)} more back` : `${money(diff.federal)} more owed`}` : "", diff.minnesota ? `Minnesota ${diff.minnesota > 0 ? `${money(diff.minnesota)} more back` : `${money(diff.minnesota)} more owed`}` : ""].filter(Boolean).map(esc).join(", ") || "on your separate returns (the changes cancel out between you)"} — that's an amended return (1040-X by ${esc(fmt(d.amendFederal))}${diff.minnesota ? `, M1X by ${esc(fmt(d.amendMN))}` : ""}).` : ready ? " Nothing has changed since." : " The return isn't complete right now, so Liv can't compare it with what was filed."}</p>`;
  }
  // The amended returns, column by column (taxes/amend.js).
  function amendBodyHtml(est) {
    const { one, ready, snap } = filingCtx(est);
    const now = snap && ready ? snapshotOf(one, { status: snap.status }) : null;
    // Filed separately: each spouse amends their own return.
    const pairs = snap?.separate && now?.separate
      ? [[" — you", amendedReturns(snap.separate.taxpayer, now.separate.taxpayer)], [" — your spouse", amendedReturns(snap.separate.spouse, now.separate.spouse)]]
      : [["", now ? amendedReturns(snap, now) : null]];
    if (snap && !ready) return `<div class="tax-amend-body"><p class="tax-note">Fill in what the estimate is waiting on to see the amended return.</p></div>`;
    const live = pairs.filter(([, a]) => a && (a.federal.needed || a.minnesota.needed));
    if (!live.length) return `<div class="tax-amend-body"><p class="tax-note">Nothing to amend — the return matches what was filed.</p></div>`;
    const cell = (x) => (x == null ? "—" : money(x));
    const table = (title, part) => `<h4 class="tax-card-title">${esc(title)}</h4><table class="tax-x-table"><thead><tr><th>Line</th><th></th><th>A · filed</th><th>B · change</th><th>C · correct</th></tr></thead><tbody>${part.lines.map((l) => `<tr${l.b ? ' class="is-changed"' : ""}><td>${esc(l.line)}</td><td>${esc(l.label)}</td><td>${esc(cell(l.a))}</td><td>${esc(l.b == null ? "—" : `${l.b > 0 ? "+" : ""}${money(l.b)}`)}</td><td>${esc(cell(l.c))}</td></tr>`).join("")}</tbody></table>
      <p class="tax-note">${part.owe >= 1 ? `You'd owe ${esc(money(part.owe))} more — pay it with the amended return.` : part.refund >= 1 ? `${esc(money(part.refund))} more comes back.` : "No money changes hands."}</p>`;
    return `<div class="tax-amend-body">
      ${live.map(([who, amend]) => `${amend.federal.needed ? table(`Form 1040-X${who}`, amend.federal) : ""}${amend.minnesota.needed ? table(`Minnesota M1X${who}`, amend.minnesota) : ""}`).join("")}
      ${live.some(([, a]) => a.partial) ? `<p class="tax-note">Marked filed before Liv kept every line — column A shows only the totals; fill the rest from the filed return.</p>` : ""}
    </div>`;
  }
  // The error check (taxes/diagnostics.js): must fix, worth a second look, have ready.
  function diagHtml(est) {
    const { one, ready } = filingCtx(est);
    const notCovered = [...new Set([...(one?.federal?.notCovered || []), ...(one?.taxpayer?.federal?.notCovered || []), ...(one?.spouse?.federal?.notCovered || [])])];
    const all = diagnose({ facts: row.facts || {}, inputs: est.inputs, one: ready ? one : null, status: row.filing_status === "undecided" ? "undecided" : est.statusFor, lastYear: lastYearFacts?.facts?.filedReturn || null, waiting: waitingList().list.waiting.map((w) => ({ ...w, form: taxFormLabel(w.form) })), year, notCovered });
    const shown = all.filter((c) => c.level !== "check" || !(row.dismissed || []).includes(`check:${c.id}`));
    const group = (level, title, dismiss) => {
      const items = shown.filter((c) => c.level === level);
      return items.length ? `<div class="tax-needs tax-diag-${level}"><span class="tax-needs-h">${esc(title)}</span><ul>${items.map((c) => `<li>${esc(c.text)}${c.where ? ` <em class="tax-src">${esc(c.where)}</em>` : ""}${dismiss ? ` <button type="button" class="tax-x" data-tax-dismiss="check:${esc(c.id)}" aria-label="Fine as is">×</button>` : ""}</li>`).join("")}</ul></div>` : "";
    };
    return `<div class="tax-diag"><p class="tax-note tax-ready">${readyToFile(all) ? "✓ Nothing stops you from filing." : "Not ready to file yet — fix the items below."}</p>${group("fix", "Fix before filing", false)}${group("check", "Worth a second look", true)}${group("note", "Have ready when you file", false)}</div>`;
  }
  // Liv beside FreeTaxUSA, line by line (decision 12). The amounts typed in aren't
  // redrawn; Liv's values, the marks and the summary follow the typing (renderEstimate).
  // A section title with the app's (i) button (same markup as app.js infoHeading; the
  // document-level bindInfoButtons opens it).
  const infoHeadingHtml = (title, id, text) => `<div class="info-head"><h3 class="tax-h">${esc(title)}</h3><button type="button" class="settings-info-btn" data-settings-info="${esc(id)}" aria-expanded="false" aria-controls="settings-info-${esc(id)}" aria-label="About ${esc(title)}">i</button></div><div class="settings-info-pop" id="settings-info-${esc(id)}" role="note" hidden>${esc(text)}</div>`;
  // Percents ("pct": 250 → 250%) and rates (0.0412) aren't dollars.
  const ftuCell = (x, unit) => (typeof x !== "number" ? "—"
    : unit === "pct" ? `${Math.round(x * 10) / 10}%`
    : unit === "rate" ? String(Math.round(x * 10000) / 10000)
    : `${x < 0 ? "−" : ""}$${Math.abs(Math.round(x)).toLocaleString("en-US")}`);
  const ftuMark = (r) => (r.status === "match" ? "✓" : r.status === "differ" ? `${r.diff > 0 ? "Liv +" : "Liv −"}${ftuCell(Math.abs(r.diff), r.unit)}` : "");
  const compareFor = (est) => compareReturn(compareTarget(est.result, row.facts?.freeTaxUsa || {}), row.facts?.freeTaxUsa || {});
  const compareRowKeys = (cmp) => (cmp ? cmp.parts.flatMap((p) => p.rows.map((r) => r.key)).join("|") : "");
  function compareHtml(est) {
    if (!(row.facts?.w2s || []).length) return "";
    const cmp = compareFor(est);
    if (!cmp || !cmp.summary.lines) return "";
    const whoName = { t: "Your return", s: "Your spouse's return" };
    const undecided = row.filing_status === "undecided" && est.result?.joint && est.result?.separate;
    const which = undecided ? `<p class="tax-note">Comparing ${cmp.parts.length > 1 ? "separate returns" : "a joint return"} — ${Object.values(row.facts?.freeTaxUsa || {}).some((x) => x !== "" && x != null) ? "the way you're entering it" : "the cheaper way for now"}.</p>` : "";
    return `<section class="tax-section" data-ftu-keys="${esc(compareRowKeys(cmp))}">
      ${infoHeadingHtml("Check against FreeTaxUSA", "ftu-info", "Always type FreeTaxUSA's Form 1040 lines 11, 16 and 24, and its refund or amount owed. Liv lists only the lines it has, so a tax FreeTaxUSA adds that Liv doesn't figure (the minimum tax or the investment income tax, say) shows up only as a difference on those totals.")}
      ${which}
      <p class="tax-note tax-ftu-sum">${esc(compareSummaryText(cmp.summary))}</p>
      ${cmp.parts.map((p) => {
        const forms = [...new Map(p.rows.map((r) => [r.form, r.title])).entries()];
        return `${p.who ? `<h4 class="tax-card-title">${esc(whoName[p.who])}</h4>` : ""}${forms.map(([form, title]) => {
          const rows = p.rows.filter((r) => r.form === form);
          const open = rows.some((r) => r.status === "differ");
          return `<details class="tax-ftu-form"${open ? " open" : ""}><summary>${esc(title)}</summary><table class="tax-ftu-table"><thead><tr><th></th><th></th><th class="tax-lines-v">Liv</th><th>FreeTaxUSA</th><th></th></tr></thead><tbody>${rows.map((r) => `<tr>
            <td class="tax-lines-no">${esc(String(r.line))}</td><td>${esc(r.label)}</td>
            <td class="tax-lines-v" data-ftu-liv="${esc(r.key)}">${esc(ftuCell(r.liv, r.unit))}</td>
            <td><input type="number" inputmode="decimal"${r.unit ? ' step="any"' : ""} class="tax-ftu-in" aria-label="FreeTaxUSA ${esc(String(r.line))}" data-tax-path="freeTaxUsa.${esc(r.key)}" value="${r.theirs == null ? "" : esc(String(r.theirs))}"></td>
            <td class="tax-ftu-st is-${r.status}" data-ftu-st="${esc(r.key)}">${esc(ftuMark(r))}</td></tr>`).join("")}</tbody></table></details>`;
        }).join("")}`;
      }).join("")}
    </section>`;
  }
  function renderCompare(est) {
    const cmp = compareFor(est);
    if (!cmp) return;
    // Rows came or went (a new form, the status flipped): redraw the section, keeping the
    // box being typed in focused.
    const section = dialog.querySelector("[data-ftu-keys]");
    if (section && section.dataset.ftuKeys !== compareRowKeys(cmp)) {
      const active = document.activeElement;
      const path = active?.dataset?.taxPath; const at = active?.selectionStart;
      const opened = [...section.querySelectorAll("details[open] > summary")].map((x) => x.textContent);
      const tmp = document.createElement("div"); tmp.innerHTML = compareHtml(est);
      const fresh = tmp.firstElementChild;
      if (!fresh) { section.remove(); return; }
      for (const d of fresh.querySelectorAll("details")) if (opened.includes(d.querySelector("summary")?.textContent)) d.open = true;
      section.replaceWith(fresh);
      if (path) { const box = fresh.querySelector(`[data-tax-path="${CSS.escape(path)}"]`); if (box) { box.focus(); try { if (at != null) box.setSelectionRange(at, at); } catch { /* number inputs have no selection */ } } }
      return;
    }
    const sum = dialog.querySelector(".tax-ftu-sum");
    if (sum) sum.textContent = compareSummaryText(cmp.summary);
    for (const p of cmp.parts) for (const r of p.rows) {
      const liv = dialog.querySelector(`[data-ftu-liv="${r.key}"]`);
      if (liv) liv.textContent = ftuCell(r.liv, r.unit);
      const st = dialog.querySelector(`[data-ftu-st="${r.key}"]`);
      if (st) { st.textContent = ftuMark(r); st.className = `tax-ftu-st is-${r.status}`; }
    }
  }

  function filingTimeHtml(est) {
    const { ready, netOf, fmt, d, snap } = filingCtx(est);
    if (!d || !(row.facts?.w2s || []).length) return "";
    const parts = [];
    if (snap) {
      parts.push(filedNoteHtml(est));
      parts.push(`<details class="tax-lines"${amendOpen ? " open" : ""} data-tax-amend><summary>The amended returns</summary>
        ${amendBodyHtml(est)}
        ${field("amendReason", "What changed and why (1040-X part II)", { type: "text" })}
        <p class="tax-note">File the 1040-X electronically with tax software or on paper; the M1X goes to Minnesota the same way. A refund claim has to be in by ${esc(fmt(amendBy(snap.date) || d.amendFederal))}.</p>
      </details>`);
      parts.push(`<button type="button" class="secondary-btn tax-add" data-tax-unfile>Not filed after all</button>`);
    } else {
      const ext = extensionAdvice({ federalNet: netOf("federal"), minnesotaNet: netOf("minnesota"), year });
      parts.push(`<p class="tax-note">Due ${esc(fmt(d.file))}${row.facts?.housing?.type === "own" ? `; Homestead Credit Refund by ${esc(fmt(d.homestead))}` : ""}.${ext && (ext.federal || ext.minnesota) ? ` Need more time? File Form 4868 by then and pay about ${esc(money(ext.federal))} federal; Minnesota extends to ${esc(fmt(ext.until))} on its own, but pay about ${esc(money(ext.minnesota))} by ${esc(fmt(ext.by))}.` : ` Need more time? Form 4868 moves filing to ${esc(fmt(d.extended))}; Minnesota extends on its own.`}</p>`);
      if (ready) parts.push(`<button type="button" class="secondary-btn tax-add" data-tax-filed>Mark as filed</button>`);
    }
    const fg = foreignNow();
    if (fg.fbar.required) parts.push(`<p class="tax-note">FBAR (FinCEN Form 114) is due ${esc(fmt(fg.fbar.due))} too — filed online with FinCEN, separately (extended on its own to ${esc(fmt(fg.fbar.extended))}).</p>`);
    parts.push(diagHtml(est));
    return `<section class="tax-section"><h3 class="tax-h">Filing</h3>${parts.join("")}</section>`;
  }

  function waitingList() {
    const lastFacts = lastYearFacts?.facts || {};
    const expected = expectedDocuments({
      lastYearDocs: docs.last,
      fromReturn: [...expectedFromReturn(lastFacts.filedReturn), ...(lastFacts.w2s || []).map((w) => ({ form: "W-2", issuer: w.employer || "" }))],
      dismissed: row.dismissed || [],
    });
    const today = new Date().toISOString().slice(0, 10);
    return { expected, list: checklist(expected, docs.now, { taxYear: year, today }) };
  }
  function waitingHtml() {
    const { expected, list } = waitingList();
    if (!expected.length && !docs.now.length) return `<section class="tax-section"><h3 class="tax-h">Tax forms</h3><p class="tax-note">Scan or email any W-2, 1099 or 1098 and Liv files it in Document › Taxes ${year}. Next year Liv will know what to expect from this year's forms.</p></section>`;
    return `<section class="tax-section">
      <h3 class="tax-h">Tax forms</h3>
      ${list.waiting.length ? `<ul class="tax-list">${list.waiting.map((w) => `<li class="tax-row${w.late ? " is-late" : ""}"><span>${esc(taxFormLabel(w.form))}${w.issuer ? ` · ${esc(w.issuer)}` : ""}</span><span class="tax-row-end">${w.maybe ? "maybe" : w.late ? "late" : `by ${esc(w.by.slice(5).replace("-", "/"))}`}<button type="button" class="tax-x" data-tax-dismiss="${esc(w.key)}" aria-label="Not this year">×</button></span></li>`).join("")}</ul>` : ""}
      ${list.arrived.length + list.extra.length ? `<ul class="tax-list is-done">${[...list.arrived.map((a) => a.file), ...list.extra].map((f) => `<li class="tax-row"><span>✓ ${esc(taxFormLabel(f.form))}${f.issuer ? ` · ${esc(f.issuer)}` : ""}</span></li>`).join("")}</ul>` : ""}
    </section>`;
  }

  const field = (path, label, { sources = {}, type = "money" } = {}) => {
    const v = getPath(row.facts, path);
    const fromFinance = sources[path] === "finance";
    // Carried from last year's return: shown as the placeholder until someone types.
    const fromLast = v == null && sources[path] === "lastYear";
    const fromForm = v == null && sources[path] === "read";
    const ph = fromFinance ? sourcesValue(path) : fromLast ? getPath(carriedCache, path) : fromForm ? getPath(lastInputs || {}, path) : "";
    return `<label class="tax-field"><span>${esc(label)}${fromFinance ? ` <em class="tax-src">from Finance</em>` : fromLast ? ` <em class="tax-src">from ${year - 1}</em>` : fromForm ? ` <em class="tax-src">read by Liv</em>` : ""}</span>
      <input type="${type === "text" ? "text" : type === "date" ? "date" : "number"}" inputmode="${type === "text" || type === "date" ? "text" : "decimal"}" data-tax-path="${esc(path)}" value="${v == null ? "" : esc(String(v))}" placeholder="${ph == null ? "" : esc(String(ph))}"></label>`;
  };
  let carriedCache = {};
  let lastInputs = null;
  let lastResult = null;   // the chosen return's first part (joint, or the taxpayer's separate)
  let lastPaying = null;
  let lastStatus = "mfj";
  let amendOpen = false;
  let financeCache = {};
  const sumOf = (list) => Math.round((list || []).reduce((t, p) => t + (Number(p.amount) || 0), 0) * 100) / 100;
  const sourcesValue = (path) => ({ "itemized.charityCash": financeCache.donation, "itemized.medical": financeCache.medical, dependentCareExpenses: financeCache.childcare, "mn.contributions529": financeCache["529"], "itemized.realEstateTax": financeCache.propertyTax, estimatedPayments: sumOf(financeCache.fedEstimates), "mn.mnEstimatedPayments": sumOf(financeCache.mnEstimates) }[path] ?? "");

  const select = (path, label, options, fallback = "") => `<label class="tax-field"><span>${esc(label)}</span><select data-tax-path="${esc(path)}">${options.map(([id, l]) => `<option value="${esc(id)}"${(getPath(row.facts, path) ?? fallback) === id ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></label>`;
  const check = (path, label) => `<label class="tax-check"><input type="checkbox" class="live-toggle" data-tax-path="${esc(path)}"${getPath(row.facts, path) ? " checked" : ""}><span>${esc(label)}</span></label>`;

  function numbersHtml({ sources }) {
    const f = row.facts || {};
    const married = !["single", "hoh"].includes(row.filing_status);
    const owners = married ? [["taxpayer", "You"], ["spouse", "Spouse"]] : [["taxpayer", "You"]];
    const w2s = f.w2s || [];
    const deps = f.dependents || [];
    return relevantOnly(`${thisYearHtml(f)}<section class="tax-section">
      <h3 class="tax-h">W-2s</h3>
      ${w2s.map((w, i) => `<div class="tax-card">
        <div class="tax-card-head"><select data-tax-path="w2s.${i}.owner">${owners.map(([id, l]) => `<option value="${id}"${(w.owner || "taxpayer") === id ? " selected" : ""}>${l}</option>`).join("")}</select>
          ${w.liv ? `<em class="tax-src">${w.confidence === "high" ? "Read by Liv" : "Read by Liv — check it"}</em>` : ""}
          <button type="button" class="tax-x" data-tax-remove="w2s.${i}" aria-label="Remove this W-2">×</button></div>
        ${field(`w2s.${i}.employer`, "Employer", { type: "text" })}
        ${field(`w2s.${i}.wages`, "Wages (box 1)")}
        ${field(`w2s.${i}.fedWithheld`, "Federal tax withheld (box 2)")}
        ${field(`w2s.${i}.stateWithheld`, "Minnesota tax withheld (box 17)")}
        ${field(`w2s.${i}.dependentCareBenefits`, "Dependent care benefits (box 10)")}
      </div>`).join("")}
      <button type="button" class="secondary-btn tax-add" data-tax-add="w2s">Add a W-2</button>
      ${married && !w2s.some((w) => w.owner === "spouse") ? check("spouseNoW2", "My spouse had no W-2") : ""}
    </section>
    <section class="tax-section">
      <h3 class="tax-h">Your home</h3>
      <div class="tax-seg" role="group" aria-label="Home">${[["rent", "Rent"], ["own", "Own"], ["none", "Neither"]].map(([id, l]) => `<button type="button" class="tax-seg-btn${(f.housing?.type || "none") === id ? " is-on" : ""}" data-tax-home="${id}">${l}</button>`).join("")}</div>
      ${f.housing?.type === "rent" ? `
        ${field("housing.rentPaid", "Rent paid in " + year + " (line 3 of your CRPs, added up)")}
        ${field("housing.crpLineA", "CRP line A, if filled in")}
        ${Object.keys(f.crps || {}).length ? `<p class="tax-note">From ${Object.keys(f.crps).length} Certificate${Object.keys(f.crps).length > 1 ? "s" : ""} of Rent Paid read by Liv.</p>` : `<p class="tax-note">Your landlord sends a Certificate of Rent Paid (CRP) by January 31. Scan it and Liv fills this in.</p>`}` : ""}
      ${f.housing?.type === "own" ? `
        ${field("housing.propertyTax", "Property tax payable in " + (year + 1) + " (statement line 1)")}
        ${field("housing.priorPropertyTax", "Property tax payable in " + year + " (for the special refund)")}
        ${field("housing.iraContributions", "IRA contributions (traditional or Roth)")}
        <p class="tax-note">The ${year + 1} property tax statement comes in March. The Homestead Credit Refund (Form M1PR) is filed apart from your return, by August 16, ${year + 1}.</p>` : ""}
    </section>
    <section class="tax-section">
      <h3 class="tax-h">Interest and dividends</h3>
      ${(f.interest || []).map((x, i) => `<div class="tax-card">
        <div class="tax-card-head">${field(`interest.${i}.payer`, "Bank (1099-INT)", { type: "text" })}<button type="button" class="tax-x" data-tax-remove="interest.${i}" aria-label="Remove">×</button></div>
        ${x.liv ? `<em class="tax-src">${x.confidence === "high" ? "Read by Liv" : "Read by Liv — check it"}</em>` : ""}
        ${field(`interest.${i}.amount`, "Interest (box 1)")}
      </div>`).join("")}
      ${(f.dividends || []).map((x, i) => `<div class="tax-card">
        <div class="tax-card-head">${field(`dividends.${i}.payer`, "Brokerage (1099-DIV)", { type: "text" })}<button type="button" class="tax-x" data-tax-remove="dividends.${i}" aria-label="Remove">×</button></div>
        ${x.liv ? `<em class="tax-src">${x.confidence === "high" ? "Read by Liv" : "Read by Liv — check it"}</em>` : ""}
        ${field(`dividends.${i}.ordinary`, "Ordinary dividends (box 1a)")}
        ${field(`dividends.${i}.qualified`, "Qualified dividends (box 1b)")}
        <div class="tax-two">${field(`dividends.${i}.capGainDist`, "Capital gain distributions (box 2a)")}${field(`dividends.${i}.section199A`, "Section 199A dividends (box 5)")}</div>
        ${field(`dividends.${i}.foreignTax`, "Foreign tax paid (box 7)")}
      </div>`).join("")}
      <div class="tax-two"><button type="button" class="secondary-btn tax-add" data-tax-add="interest">Add interest</button><button type="button" class="secondary-btn tax-add" data-tax-add="dividends">Add dividends</button></div>
    </section>
    <section class="tax-section">
      <h3 class="tax-h">Sales of stocks and funds</h3>
      ${(f.sales || []).map((doc) => {
        const one = capitalGainsFrom({ sales: [doc] });
        return `<div class="tax-card"><div class="tax-card-head"><span class="tax-card-title">${esc(doc.payer || "Brokerage")}</span>${doc.liv ? `<em class="tax-src">${doc.confidence === "high" ? "Read by Liv" : "Read by Liv — check it"}</em>` : ""}</div>
          <p class="tax-note">Short-term ${esc(signed(one.shortTerm))} · Long-term ${esc(signed(one.longTerm))} (${(doc.rows || []).length} Form 8949 ${(doc.rows || []).length === 1 ? "group" : "groups"})</p></div>`;
      }).join("")}
      ${field("capitalGains.shortTerm", "Other short-term gain or loss")}
      ${field("capitalGains.longTerm", "Other long-term gain or loss")}
      <div class="tax-two">${field("basisAdjustment.shortTerm", "Stock from work: basis left off, short-term")}${field("basisAdjustment.longTerm", "Stock from work: basis left off, long-term")}</div>
    </section>
    <section class="tax-section">
      <h3 class="tax-h">Rentals and K-1s</h3>
      ${(f.rentals || []).map((r, i) => `<div class="tax-card">
        <div class="tax-card-head">${field(`rentals.${i}.name`, "Rental (Schedule E)", { type: "text" })}<button type="button" class="tax-x" data-tax-remove="rentals.${i}" aria-label="Remove">×</button></div>
        <div class="tax-two">${field(`rentals.${i}.rents`, "Rent received")}${field(`rentals.${i}.expenses`, "Expenses (not depreciation — add the building below)")}</div>
      </div>`).join("")}
      ${(f.k1s || []).map((k, i) => `<div class="tax-card">
        <div class="tax-card-head">${field(`k1s.${i}.entity`, "K-1 from", { type: "text" })}<button type="button" class="tax-x" data-tax-remove="k1s.${i}" aria-label="Remove">×</button></div>
        ${married ? select(`k1s.${i}.owner`, "Whose", owners, "taxpayer") : ""}
        <div class="tax-two">${field(`k1s.${i}.ordinary`, "Ordinary business income")}${field(`k1s.${i}.rental`, "Rental income")}</div>
        <div class="tax-two">${field(`k1s.${i}.interest`, "Interest")}${field(`k1s.${i}.dividends`, "Dividends")}</div>
        <div class="tax-two">${field(`k1s.${i}.qualified`, "Qualified dividends")}${field(`k1s.${i}.guaranteed`, "Guaranteed payments")}</div>
        <div class="tax-two">${field(`k1s.${i}.shortTerm`, "Short-term gain")}${field(`k1s.${i}.longTerm`, "Long-term gain")}</div>
        <div class="tax-two">${field(`k1s.${i}.seEarnings`, "Self-employment earnings (box 14 A)")}${field(`k1s.${i}.qbi`, "Qualified business income")}</div>
        <div class="tax-two">${field(`k1s.${i}.w2Wages`, "W-2 wages for the deduction (§199A)")}${field(`k1s.${i}.ubia`, "UBIA of qualified property")}</div>
        ${check(`k1s.${i}.sstb`, "A specified service business (shown on the K-1)")}
        ${check(`k1s.${i}.passive`, "I don't work in this business (passive)")}
      </div>`).join("")}
      <div class="tax-two"><button type="button" class="secondary-btn tax-add" data-tax-add="rentals">Add a rental</button><button type="button" class="secondary-btn tax-add" data-tax-add="k1s">Add a K-1</button></div>
    </section>
    <section class="tax-section">
      <h3 class="tax-h">Less common</h3>
      <div class="tax-two">${field("amtItems.iso", "Stock options exercised and held (ISO spread)")}${field("amtItems.privateBonds", "Private activity bond interest")}</div>
      ${field("foreignIncome", "Foreign income (for the foreign tax credit, if over $300 / $600 of tax)")}
    </section>
    ${carriedHtml(f, sources, married)}
    <section class="tax-section">
      <h3 class="tax-h">Retirement</h3>
      ${(f.retirement || []).map((x, i) => `<div class="tax-card">
        <div class="tax-card-head">${field(`retirement.${i}.payer`, "Payer (1099-R)", { type: "text" })}<button type="button" class="tax-x" data-tax-remove="retirement.${i}" aria-label="Remove">×</button></div>
        ${x.liv ? `<em class="tax-src">${x.confidence === "high" ? "Read by Liv" : "Read by Liv — check it"}</em>` : ""}
        ${field(`retirement.${i}.gross`, "Gross distribution (box 1)")}
        ${field(`retirement.${i}.taxable`, "Taxable amount (box 2a)")}
        ${field(`retirement.${i}.withheld`, "Federal tax withheld (box 4)")}
        ${field(`retirement.${i}.code`, "Distribution code (box 7)", { type: "text" })}
        ${check(`retirement.${i}.ira`, "From an IRA, SEP or SIMPLE")}
        ${/[GH]/i.test(String(x.code || "")) ? `<p class="tax-note">Direct rollover: not taxed.</p>` : ""}
      </div>`).join("")}
      <button type="button" class="secondary-btn tax-add" data-tax-add="retirement">Add a 1099-R</button>
      ${(f.retirement || []).some((x) => /J/i.test(String(x.code || ""))) ? `<p class="tax-note">An early Roth IRA withdrawal (code J) comes out of what you put in first — tell Liv how much that is (Form 8606 part III).</p>${(married ? [["taxpayer", "You"], ["spouse", "Spouse"]] : [["taxpayer", "You"]]).filter(([o]) => (f.retirement || []).some((x) => /J/i.test(String(x.code || "")) && (x.owner || "taxpayer") === o)).map(([o, l]) => `<div class="tax-two">${field(`rothBasis.${o}.contributions`, `${l}: Roth contributions over the years`)}${field(`rothBasis.${o}.conversions`, `${l}: amounts converted to Roth`)}</div>${field(`rothBasis.${o}.recentConversions`, `${l}: of those, converted in the last 5 years`)}`).join("")}` : ""}
      ${(f.iraAccounts || []).length ? `<p class="tax-note">IRA contributions for ${year} (5498): ${(f.iraAccounts || []).map((a) => `${esc(a.trustee || "IRA")} — traditional ${esc(money(a.traditional || 0))}, Roth ${esc(money(a.roth || 0))}`).join("; ")}</p>` : ""}
    </section>
    <section class="tax-section">
      <h3 class="tax-h">Social Security, unemployment and paid leave</h3>
      ${(f.socialSecurity || []).map((x, i) => `<div class="tax-card">
        <div class="tax-card-head">${select(`socialSecurity.${i}.owner`, "SSA-1099 for", owners, "taxpayer")}<button type="button" class="tax-x" data-tax-remove="socialSecurity.${i}" aria-label="Remove">×</button></div>
        <div class="tax-two">${field(`socialSecurity.${i}.benefits`, "Net benefits (box 5)")}${field(`socialSecurity.${i}.withheld`, "Tax withheld (box 6)")}</div>
      </div>`).join("")}
      ${(f.unemploymentForms || []).map((x, i) => `<div class="tax-card">
        <div class="tax-card-head">${select(`unemploymentForms.${i}.owner`, "1099-G for", owners, "taxpayer")}<button type="button" class="tax-x" data-tax-remove="unemploymentForms.${i}" aria-label="Remove">×</button></div>
        <div class="tax-two">${field(`unemploymentForms.${i}.amount`, "Unemployment (box 1)")}${field(`unemploymentForms.${i}.withheld`, "Tax withheld (box 4)")}</div>
      </div>`).join("")}
      ${(f.paidLeave || []).map((x, i) => `<div class="tax-card">
        <div class="tax-card-head">${select(`paidLeave.${i}.owner`, "Paid leave (1099-G) for", owners, "taxpayer")}<button type="button" class="tax-x" data-tax-remove="paidLeave.${i}" aria-label="Remove">×</button></div>
        ${select(`paidLeave.${i}.kind`, "Kind of leave", [["family", "Family — a new child, caring for family"], ["medical", "Medical — your own health, incl. recovering from birth"]], "family")}
        <div class="tax-two">${field(`paidLeave.${i}.amount`, "Benefits paid")}${field(`paidLeave.${i}.withheld`, "Federal tax withheld")}</div>
        ${field(`paidLeave.${i}.stateWithheld`, "Minnesota tax withheld")}
        ${(f.paidLeave[i]?.kind || "family") === "medical" ? select(`paidLeave.${i}.amountIs`, "The amount is", [["form", "From the 1099-G (the taxable part)"], ["total", "All the benefits paid (employer paid half the premium)"], ["totalSmall", "All the benefits paid (a small employer, which paid a third of the premium)"]], "form") : ""}
        <p class="tax-note">${x.kind === "medical" ? "Medical leave: only the part paid for by your employer's premiums is taxed (Liv assumes half)." : "Family leave is taxed in full, as income that isn't wages."}</p>
      </div>`).join("")}
      <div class="tax-two"><button type="button" class="secondary-btn tax-add" data-tax-add="socialSecurity">Add an SSA-1099</button><button type="button" class="secondary-btn tax-add" data-tax-add="unemploymentForms">Add unemployment</button></div>
      <button type="button" class="secondary-btn tax-add" data-tax-add="paidLeave">Add Minnesota Paid Leave</button>
      ${field("taxableStateRefund", "Taxable state refund (1099-G box 2, if you itemized last year)")}
    </section>
    <section class="tax-section">
      <h3 class="tax-h">Self-employment</h3>
      ${(f.businesses || []).map((b, i) => `<div class="tax-card">
        <div class="tax-card-head">${field(`businesses.${i}.name`, "Business (Schedule C)", { type: "text" })}<button type="button" class="tax-x" data-tax-remove="businesses.${i}" aria-label="Remove">×</button></div>
        ${married ? select(`businesses.${i}.owner`, "Whose", owners, "taxpayer") : ""}
        <div class="tax-two">${field(`businesses.${i}.income`, "Income (1099-NEC, 1099-K, other)")}${field(`businesses.${i}.expenses`, "Expenses")}</div>
        <div class="tax-two">${field(`businesses.${i}.milesH1`, "Business miles, Jan–Jun")}${field(`businesses.${i}.milesH2`, "Business miles, Jul–Dec")}</div>
        ${field(`businesses.${i}.homeOfficeSqFt`, "Home office, square feet (used only for work)")}
        <div class="tax-two">${field(`businesses.${i}.healthPremiums`, "Health insurance you paid")}${field(`businesses.${i}.employerContribution`, "SEP or solo 401(k) employer part")}</div>
        ${field(`businesses.${i}.deferral`, "Solo 401(k) contributions from your pay")}
        <div class="tax-two">${field(`businesses.${i}.wagesPaid`, "Wages paid to employees (W-2s)")}${check(`businesses.${i}.sstb`, "Health, law, accounting, consulting, finance or performing work (a specified service business)")}</div>
        <div class="tax-two">${field(`businesses.${i}.startupCosts`, "Start-up costs before opening")}${field(`businesses.${i}.startMonth`, "Month it opened (1–12)")}</div>
        ${field(`businesses.${i}.startYear`, "Year it opened", { type: "text" })}
        ${check(`businesses.${i}.employerPlan`, "Could have joined a job's health plan (yours or your spouse's)")}
        ${check(`businesses.${i}.age50`, "50 or older")}
      </div>`).join("")}
      <button type="button" class="secondary-btn tax-add" data-tax-add="businesses">Add a business</button>
    </section>
    ${farmsHtml(f, married, owners, sources)}
    ${assetsHtml(f, married)}
    ${householdHtml(f)}
    ${foreignHtml(f, married)}
    <section class="tax-section">
      <h3 class="tax-h">Student loans</h3>
      ${(f.studentLoans || []).map((l, i) => `<div class="tax-card">
        <div class="tax-card-head">${select(`studentLoans.${i}.owner`, "Whose loans", owners, "taxpayer")}<button type="button" class="tax-x" data-tax-remove="studentLoans.${i}" aria-label="Remove">×</button></div>
        ${select(`studentLoans.${i}.plan`, "Repayment plan", [["rap", "RAP (income-based, from July 2026)"], ["ibr", "IBR (10%)"], ["ibrOld", "IBR (15%, older loans)"], ["standard", "Standard / fixed"], ["none", "Deferred or in forbearance"]], "rap")}
        <div class="tax-two">${field(`studentLoans.${i}.payments`, "Paid this year (principal + interest)")}${field(`studentLoans.${i}.interest`, "Interest paid (1098-E)")}</div>
        <div class="tax-two">${field(`studentLoans.${i}.balance`, "Balance owed")}${field(`studentLoans.${i}.originalAmount`, "Original amount borrowed")}</div>
        <div class="tax-two">${field(`studentLoans.${i}.forgiven`, "Forgiven this year")}${check(`studentLoans.${i}.forgivenTaxFree`, "Through PSLF, or for death or disability (not taxed)")}</div>
      </div>`).join("")}
      <button type="button" class="secondary-btn tax-add" data-tax-add="studentLoans">Add student loans</button>
      <p class="tax-note">An employer's payments toward your loans are tax-free up to $5,250 a year (with any other education help) and already left off the W-2.</p>
    </section>
    <section class="tax-section">
      <h3 class="tax-h">IRAs</h3>
      ${(married ? ["taxpayer", "spouse"] : ["taxpayer"]).map((o) => `<div class="tax-card">
        ${married ? `<h4 class="tax-card-title">${o === "spouse" ? "Spouse" : "You"}</h4>` : ""}
        <div class="tax-two">${field(`ira.${o}.traditional`, `Traditional IRA for ${year}`)}${field(`ira.${o}.roth`, `Roth IRA for ${year}`)}</div>
        ${check(`ira.${o}.covered`, "Had a retirement plan at work (W-2 box 13)")}
        ${check(`ira.${o}.backdoor`, "The traditional IRA money is after-tax (not deducted — a backdoor Roth)")}
        ${check(`ira.${o}.age50`, "50 or older")}
      </div>`).join("")}
      ${(f.iraAccounts || []).length ? `<p class="tax-note">From 5498s: ${(f.iraAccounts || []).map((a) => `${esc(a.trustee || "IRA")} — traditional ${esc(money(a.traditional || 0))}, Roth ${esc(money(a.roth || 0))}`).join("; ")}. Typed amounts above replace them.</p>` : ""}
    </section>
    <section class="tax-section">
      <h3 class="tax-h">Marketplace insurance (1095-A)</h3>
      <div class="tax-two">${field("marketplace.premiums", "Premiums for the year (column A)")}${field("marketplace.slcsp", "Benchmark plan (column B)")}</div>
      ${field("marketplace.advance", "Advance credit paid (column C)")}
    </section>
    <section class="tax-section">
      <h3 class="tax-h">Other income and events</h3>
      ${(f.gambling || []).map((x, i) => `<div class="tax-card">
        <div class="tax-card-head">${select(`gambling.${i}.owner`, "W-2G for", owners, "taxpayer")}<button type="button" class="tax-x" data-tax-remove="gambling.${i}" aria-label="Remove">×</button></div>
        <div class="tax-two">${field(`gambling.${i}.winnings`, "Winnings (box 1)")}${field(`gambling.${i}.withheld`, "Tax withheld (box 4)")}</div>
      </div>`).join("")}
      ${(f.gambling || []).length ? field("gamblingLosses", "Gambling losses for the year (90% counts if you itemize)") : ""}
      ${(f.cancelledDebt || []).map((x, i) => `<div class="tax-card">
        <div class="tax-card-head">${select(`cancelledDebt.${i}.owner`, "1099-C for", owners, "taxpayer")}<button type="button" class="tax-x" data-tax-remove="cancelledDebt.${i}" aria-label="Remove">×</button></div>
        <div class="tax-two">${field(`cancelledDebt.${i}.amount`, "Debt canceled (box 2)")}${field(`cancelledDebt.${i}.excluded`, "Excluded (insolvent, etc. — Form 982)")}</div>
      </div>`).join("")}
      ${(f.adoptions || []).map((x, i) => `<div class="tax-card"><div class="tax-card-head">${field(`adoptions.${i}.expenses`, "Adoption expenses for one child")}<button type="button" class="tax-x" data-tax-remove="adoptions.${i}" aria-label="Remove">×</button></div></div>`).join("")}
      <div class="tax-two"><button type="button" class="secondary-btn tax-add" data-tax-add="gambling">Add a W-2G</button><button type="button" class="secondary-btn tax-add" data-tax-add="cancelledDebt">Add a 1099-C</button></div>
      <button type="button" class="secondary-btn tax-add" data-tax-add="adoptions">Add an adoption</button>
      <div class="tax-two">${field("homeSale.gain", "Gain on selling your home")}${check("homeSale.qualifies", "Owned and lived there 2 of the last 5 years")}</div>
      ${f.homeSale?.gain && !f.homeSale?.qualifies ? `<div class="tax-two">${select("homeSale.reason", "Sold early because of", [["", "None of these"], ["work", "A new job farther away"], ["health", "Health"], ["unforeseen", "Something unforeseen (birth of twins, divorce, …)"]], "")}${field("homeSale.months", "Months you owned and lived there (of the last 5 years)")}</div>` : ""}
    </section>
    <section class="tax-section">
      <h3 class="tax-h">Health savings account</h3>
      ${(f.hsa || []).map((h, i) => `<div class="tax-card">
        <div class="tax-card-head">${select(`hsa.${i}.owner`, "HSA for", owners, "taxpayer")}<button type="button" class="tax-x" data-tax-remove="hsa.${i}" aria-label="Remove">×</button></div>
        ${select(`hsa.${i}.coverage`, "High-deductible plan", [["self", "Just me"], ["family", "Family"], ["none", "None this year"]], "self")}
        <div class="tax-two">${field(`hsa.${i}.personal`, "You put in yourself (not by payroll)")}${field(`hsa.${i}.employer`, "Through work (W-2 box 12 W)")}</div>
        <div class="tax-two">${field(`hsa.${i}.distributions`, "Taken out (1099-SA box 1)")}${field(`hsa.${i}.qualified`, "Of that, spent on medical care")}</div>
        ${check(`hsa.${i}.age55`, "55 or older")}
        ${field(`hsa.${i}.priorExcess`, "Over-the-limit money from earlier years still in the account")}
        ${check(`hsa.${i}.excessWithdrawn`, "Took out anything over this year's limit (with its earnings) before the due date")}
      </div>`).join("")}
      <button type="button" class="secondary-btn tax-add" data-tax-add="hsa">Add an HSA</button>
    </section>
    <section class="tax-section">
      <h3 class="tax-h">Dependents</h3>
      ${deps.map((d, i) => `<div class="tax-card">
        <div class="tax-card-head">${field(`dependents.${i}.name`, "Name", { type: "text" })}<button type="button" class="tax-x" data-tax-remove="dependents.${i}" aria-label="Remove">×</button></div>
        ${check(`dependents.${i}.under17`, "Under 17 at the end of the year")}
        ${!d.under17 ? check(`dependents.${i}.eitcChild`, "Under 19, or a full-time student under 24, and lived with you over half the year") : ""}
        ${check(`dependents.${i}.daycare`, "Paid for daycare or childcare")}
        ${check(`dependents.${i}.newborn`, "Born in 2025 or later")}
        ${d.newborn ? check(`dependents.${i}.trumpElected`, "Trump account elected (Form 4547)") : ""}
        ${select(`dependents.${i}.k12Band`, "In school (Minnesota K-12 credit)", [["", "Not in K–12"], ["k6", "Kindergarten–grade 6"], ["7-12", "Grades 7–12"]])}
        ${d.k12Band ? `<div class="tax-two">${field(`dependents.${i}.k12Expenses`, "School supplies, fees, tutoring, lessons")}${field(`dependents.${i}.k12Tuition`, "Private school tuition")}</div>` : ""}
        ${check(`dependents.${i}.kidInvest.on`, "Has investment income in their own name (not a 529)")}
        ${d.kidInvest?.on ? `<div class="tax-two">${field(`dependents.${i}.kidInvest.interest`, "Interest")}${field(`dependents.${i}.kidInvest.ordinary`, "Dividends (1a)")}</div>
          <div class="tax-two">${field(`dependents.${i}.kidInvest.qualified`, "Qualified dividends (1b)")}${field(`dependents.${i}.kidInvest.capGainDist`, "Capital gain distributions")}</div>
          ${field(`dependents.${i}.kidInvest.earned`, "Their own pay from work")}
          ${check(`dependents.${i}.kidInvest.report8814`, "Report it on our return (Form 8814)")}
          ${kidHtml(d)}` : ""}
      </div>`).join("")}
      <button type="button" class="secondary-btn tax-add" data-tax-add="dependents">Add a dependent</button>
      ${!deps.length ? check("dependentsConfirmed", "No dependents this year") : ""}
    </section>
    <section class="tax-section">
      <h3 class="tax-h">College (1098-T)</h3>
      ${(f.students || []).map((st, i) => `<div class="tax-card">
        <div class="tax-card-head">${select(`students.${i}.who`, "Student", [...owners, ...deps.filter((d) => d.name).map((d) => [`dep:${d.name}`, d.name])], "taxpayer")}<button type="button" class="tax-x" data-tax-remove="students.${i}" aria-label="Remove">×</button></div>
        <div class="tax-two">${field(`students.${i}.expenses`, "Tuition and required books (box 1)")}${field(`students.${i}.scholarships`, "Scholarships and grants (box 5)")}</div>
        ${check(`students.${i}.aotc`, "In the first four years of college, at least half-time")}
      </div>`).join("")}
      <button type="button" class="secondary-btn tax-add" data-tax-add="students">Add a student</button>
    </section>
    <section class="tax-section">
      <h3 class="tax-h">Home, gifts and savings</h3>
      ${field("itemized.mortgageInterest", "Mortgage interest (1098 box 1)", { sources })}
      ${row.facts?.housing?.type === "own" ? `<div class="tax-two">${field("itemized.mortgagePoints", "Points paid buying the home (1098 box 6)")}${field("itemized.mortgageInsurance", "Mortgage insurance (1098 box 5)")}</div>` : ""}
      ${field("itemized.realEstateTax", "Property tax paid", { sources })}
      ${field("itemized.charityCash", "Charitable gifts", { sources })}
      ${field("itemized.medical", "Medical costs not covered by insurance", { sources })}
      ${deps.some((d) => d.daycare) ? field("dependentCareExpenses", "Daycare and childcare paid", { sources }) : ""}
      ${field("mn.contributions529", "529 contributions", { sources })}
      ${row.facts?.housing?.type !== "own" || f.homeBuyerAccount ? `<div class="tax-two">${field("homeBuyerAccount.interest", "Interest earned, Minnesota first-time homebuyer account")}${field("homeBuyerAccount.nonqualified", "Taken out of it, not for a first home")}</div>` : ""}
      ${!(f.studentLoans || []).length && getPath(row.facts, "adjustments.studentLoanInterest") != null ? field("adjustments.studentLoanInterest", "Student loan interest paid (1098-E)") : ""}
      ${field("adjustments.educator", "Classroom supplies paid by a K–12 teacher")}
      ${field("estimatedPayments", "Federal estimated payments", { sources })}
      ${field("mn.mnEstimatedPayments", "Minnesota estimated payments", { sources })}
    </section>
    ${payingInputsHtml()}
    <section class="tax-section">
      <h3 class="tax-h">Refund deposit</h3>
      <p class="tax-note">Liv keeps only the bank's name and the last four digits here. The full routing and account numbers go in when you file — or keep them in the Safe.</p>
      <div class="tax-two">${field("deposit.bank", "Bank", { type: "text" })}${field("deposit.last4", "Account ends in", { type: "text" })}</div>
      ${select("deposit.type", "Account", [["checking", "Checking"], ["savings", "Savings"]], "checking")}
    </section>
    <section class="tax-section">
      <h3 class="tax-h">Past returns</h3>
      ${imported ? `<div class="tax-card"><p class="tax-note"><b>${esc(String(imported.reading.taxYear || "Past"))} return read.</b> Income ${esc(money(imported.reading.lines.agi))}; federal ${esc(imported.reading.lines.refund ? `${money(imported.reading.lines.refund)} back` : `${money(imported.reading.lines.owed)} owed`)}. Liv will expect forms from ${esc(String(expectedFromReturn(imported.reading).length))} payers.</p>
        ${(() => {
          const chk = checkFiledReturn(imported.reading);
          if (!chk) return "";
          const say = (part, label) => (!part || part.gap == null ? "" : Math.abs(part.gap) <= 2 ? `${label} tax matches (${money(part.filed)})` : `${label} tax: filed ${money(part.filed)}, Liv figures ${money(part.expected)} — check the reading or something unusual on the return`);
          const bits = [say(chk.federal, "Federal"), say(chk.minnesota, "Minnesota")].filter(Boolean);
          return bits.length ? `<p class="tax-note">Liv's check of the ${esc(String(chk.year))} return: ${esc(bits.join("; "))}.</p>` : "";
        })()}
        ${keepInSafe ? `<button type="button" class="secondary-btn tax-add" data-tax-safe>Keep the PDF in the Safe</button>` : ""}</div>` : ""}
      <label class="secondary-btn tax-add tax-file">Import a past return<input type="file" accept="application/pdf,image/*" data-tax-import hidden></label>
    </section>
    <section class="tax-section">
      <h3 class="tax-h">About you</h3>
      ${check("taxpayer.age65", "I'm 65 or older")}
      ${check("taxpayer.under25", "I'm under 25")}
      ${check("residency.partYear", "Lived in Minnesota only part of the year (or not at all)")}
      ${check("residency.nonresident", married ? "One of us wasn't a U.S. citizen or resident for all of the year" : "I wasn't a U.S. citizen or resident for all of the year")}
      ${check("fiduciary", "I'm settling an estate or running a trust (its own return)")}
      ${f.residency?.partYear ? field("residency.mnIncome", "Income earned while living in Minnesota, or from Minnesota work") : ""}
      ${f.residency?.partYear ? check("residency.mnNever", "Didn't live in Minnesota at all this year — only earned income here") : ""}
      ${(f.students || []).some((st) => (st.who || "taxpayer") === "taxpayer") && row.facts?.taxpayer?.under25 ? check("taxpayer.aotcNoRefund", "I'm a student whose parents provide over half my support") : ""}
      ${married ? check("spouse.age65", "My spouse is 65 or older") : ""}
    </section>`, f);
  }

  // Carried between years: last year's carry-outs fill these (taxes/carryovers.js);
  // typing replaces them. Below, what this year carries to next.
  function carriedHtml(f, sources, married) {
    const people = married ? [["taxpayer", "You"], ["spouse", "Spouse"]] : [["taxpayer", "You"]];
    return `<section class="tax-section">
      <h3 class="tax-h">Carried between years</h3>
      <div class="tax-two">${field("capitalLossCarryover.shortTerm", "Short-term capital loss carried in", { sources })}${field("capitalLossCarryover.longTerm", "Long-term capital loss carried in", { sources })}</div>
      ${f.capitalLossCarryover?.fromReturn ? `<p class="tax-note">From your imported return.</p>` : ""}
      <div class="tax-two">${field("carryovers.charity", "Cash gifts over the limit, carried in", { sources })}${field("carryovers.charityNonCash", "Non-cash gifts over the limit, carried in", { sources })}</div>
      <div class="tax-two">${field("carryovers.passive", "Rental / passive losses held back", { sources })}</div>
      <div class="tax-two">${field("carryovers.nol", "Net operating loss", { sources })}${field("carryovers.amtCredit", "Minimum tax credit (Form 8801)", { sources })}</div>
      <div class="tax-two">${field("carryovers.foreignTax", "Foreign tax credit", { sources })}${field("carryovers.section179", "Equipment write-off over the limit (§179)", { sources })}</div>
      <div class="tax-two">${field("carryovers.qbiLoss", "Business loss for the business income deduction (QBI)", { sources })}${field("carryovers.mnAmtCredit", "Minnesota minimum tax credit (M1MTC)", { sources })}</div>
      ${people.map(([o, l]) => `<div class="tax-two">${field(`iraBasis.${o}.prior`, `${l}: after-tax money in IRAs (Form 8606 line 14)`, { sources })}${field(`iraBasis.${o}.yearEndValue`, `${l}: all traditional IRAs on Dec 31`)}</div>`).join("")}
      ${carriesHtml()}
    </section>`;
  }
  // A child's investment income: Form 8814 on this return, or Form 8615 on theirs.
  function kidHtml(d) {
    const k = d.kidInvest || {};
    const num = (v) => Number(v) || 0;
    const f14 = form8814(k);
    const unearned = num(k.interest) + num(k.ordinary) + num(k.capGainDist);
    if (unearned <= KIDDIE.free && !num(k.earned)) return `<p class="tax-note">Under $1,350 of investment income: no tax and no return needed for it.</p>`;
    const lines = [];
    if (k.report8814) {
      if (!f14.eligible || num(k.earned) > 0) lines.push("This can't go on your return (Form 8814 is only for a child whose income is interest and dividends under $13,500) — they file their own.");
      else lines.push(`On your return: ${money(f14.tax)} of tax${f14.included ? ` plus ${money(f14.included)} added to your income` : ""}.`);
    }
    if (!k.report8814 || !f14.eligible || num(k.earned) > 0) {
      const parentTaxable = safe(() => lastResult?.federal?.result?.value("taxableIncome"), 0) || 0;
      const FED_P = rulesFor(year).Fed.P; const FED_BRACKETS = FED_P.brackets;
      const own = form8615({ unearned, earned: num(k.earned), parentTaxable, stdMax: FED_P.standard.single, brackets: { single: FED_BRACKETS.single, parent: FED_BRACKETS[lastStatus === "mfs" ? "mfs" : lastStatus === "hoh" ? "hoh" : lastStatus === "single" ? "single" : "mfj"] } });
      lines.push(`Their own return: about ${money(own.tax)} of tax${own.applies ? ` — ${money(own.nui)} of it taxed at your rate (Form 8615)` : ""}.`);
    }
    return lines.map((x) => `<p class="tax-note">${esc(x)}</p>`).join("");
  }

  // Farming (Schedule F), with the people paid to work on the farm (Form 943).
  function farmsHtml(f, married, owners, sources = {}) {
    const rel = [["", "Not family"], ["spouse", "Your spouse"], ["child18", "Your child under 18"], ["child21", "Your child 18–20"]];
    return `<section class="tax-section">
      <h3 class="tax-h">Farm</h3>
      ${(f.farms || []).map((fm, i) => `<div class="tax-card">
        <div class="tax-card-head">${field(`farms.${i}.name`, "Farm (Schedule F)", { type: "text" })}<button type="button" class="tax-x" data-tax-remove="farms.${i}" aria-label="Remove">×</button></div>
        ${fm.fromLastYear ? `<em class="tax-src">from ${year - 1}</em>` : ""}
        ${married ? select(`farms.${i}.owner`, "Whose", owners, "taxpayer") : ""}
        <div class="tax-two">${field(`farms.${i}.raised`, "Sales of crops and livestock you raised", { sources })}${field(`farms.${i}.coop`, "Co-op distributions (1099-PATR)", { sources })}</div>
        <div class="tax-two">${field(`farms.${i}.agPayments`, "Government program payments (CCC-1099-G)", { sources })}${field(`farms.${i}.coopDeduction`, "Co-op's §199A(g) deduction (1099-PATR box 6)", { sources })}</div>
        ${field(`farms.${i}.qualifiedPayments`, "Qualified payments (1099-PATR box 7)", { sources })}
        ${field(`farms.${i}.customHire`, "Custom hire and machine work")}
        <div class="tax-two">${field(`farms.${i}.resaleSales`, "Sales of livestock bought to resell")}${field(`farms.${i}.resaleCost`, "What that livestock cost")}</div>
        <div class="tax-two">${field(`farms.${i}.cropInsurance`, "Crop insurance received")}${field(`farms.${i}.cropDeferred`, "Of that, put off to next year")}</div>
        <div class="tax-two">${field(`farms.${i}.ccc`, "CCC loans counted as income")}${field(`farms.${i}.other`, "Other farm income (incl. fuel tax credit)")}</div>
        <div class="tax-two">${field(`farms.${i}.expenses`, "Expenses: feed, seed, fertilizer, fuel, rent, repairs, insurance…")}${field(`farms.${i}.conservation`, "Soil and water conservation")}</div>
        <div class="tax-two">${field(`farms.${i}.labor`, "Labor paid outside the list below")}${field(`farms.${i}.healthPremiums`, "Health insurance you paid")}</div>
        <div class="tax-two">${field(`farms.${i}.milesH1`, "Farm miles, Jan–Jun")}${field(`farms.${i}.milesH2`, "Farm miles, Jul–Dec")}</div>
        ${check(`farms.${i}.optionalSE`, "Use the farm optional method in a low-profit year (keeps Social Security credits)")}
        ${check(`farms.${i}.employerPlan`, "Could have joined a job's health plan (yours or your spouse's)")}
        <h4 class="tax-card-title">People paid to work on the farm</h4>
        ${(fm.workers || []).map((w, j) => `<div class="tax-two">${field(`farms.${i}.workers.${j}.name`, "Name", { type: "text" })}${field(`farms.${i}.workers.${j}.wages`, "Cash wages")}</div>
          <div class="tax-two">${select(`farms.${i}.workers.${j}.relation`, "Family?", rel, "")}<button type="button" class="tax-link" data-tax-remove="farms.${i}.workers.${j}">Remove</button></div>`).join("")}
        <button type="button" class="secondary-btn tax-add" data-tax-add="farms.${i}.workers">Add a worker</button>
        ${(fm.workers || []).length ? check(`farms.${i}.futa`, "Paid $20,000+ in farm wages in a calendar quarter") : ""}
      </div>`).join("")}
      ${(f.farms || []).length ? check("farmLossCarryback", "If the farm ends with a loss, carry it back 2 years (Form 1045) instead of forward") : ""}
      <button type="button" class="secondary-btn tax-add" data-tax-add="farms">Add a farm</button>
      ${(f.farms || []).length ? `<h4 class="tax-card-title">Farm income averaging (Schedule J)</h4>
        <div class="tax-two">${[year - 3, year - 2, year - 1].map((y) => field(`farmAveraging.y${y}`, `Taxable income on your ${y} return (line 15)`)).join("")}</div>` : ""}
      ${farmSumHtml()}
    </section>`;
  }
  function farmSumHtml() {
    const c = lastResult?.federal?.result;
    const fs = c ? safe(() => c.value("scheduleFs"), []) : [];
    const pay = c ? safe(() => c.value("farmPayroll"), []) : [];
    const se = c ? safe(() => c.value("selfEmploymentByPerson"), {}) : {};
    const parts = [];
    fs.forEach((x, i) => {
      parts.push(`${x.b?.name || `Farm ${i + 1}`}: gross income ${money(x.gross)}, ${x.profit >= 0 ? `profit ${money(x.profit)}` : `loss ${money(x.profit)}`}${x.conservationOver > 0 ? `; ${money(x.conservationOver)} of conservation carries to next year` : ""}.`);
      const p = pay[i];
      if (p?.wages) parts.push(`Form 943 for ${x.b?.name || "the farm"}: wages ${money(p.wages)}; Social Security and Medicare ${money(p.employerFica)} from you and ${money(p.withholdFica)} withheld from the workers${p.futa ? `; FUTA (Form 940) ${money(p.futa)}` : ""}. W-2s and Form 943 by January 31.`);
    });
    for (const [o, p] of Object.entries(se)) if (p.optionalUsed) parts.push(`${o === "spouse" ? "Spouse" : "You"}: the farm optional method counts ${money(p.optional)} for Social Security (self-employment tax ${money(p.seTax)}).`);
    const sj = c ? safe(() => c.value("scheduleJ"), null) : null;
    if (sj?.saving > 0) parts.push(`Farm income averaging (Schedule J): spreading ${money(sj.elected)} of farm income over ${year - 3}–${year - 1} saves ${money(sj.saving)}. It's in the federal number above.`);
    else if (sj && fs.some((x) => x.profit > 0)) parts.push("Farm income averaging doesn't save anything this year.");
    const pays = lastPaying;
    if (pays?.farmer) parts.push(`Two-thirds of your income is from farming: one estimated payment by January 15 covers the year — or file and pay everything by March 1 and owe no penalty.`);
    return `<div class="tax-farm-sum">${parts.map((x) => `<p class="tax-note">${esc(x)}</p>`).join("")}</div>`;
  }
  // Household workers (Schedule H): a nanny, housekeeper, caregiver, gardener.
  function householdHtml(f) {
    const ex = [["", "None of these"], ["spouse", "My spouse"], ["child", "My child under 21"], ["parent", "My parent"], ["under18", "Under 18 and it isn't their main job"]];
    const total = (f.householdEmployees || []).reduce((t, e) => t + (Number(e.wages) || 0), 0);
    const q = f.householdFutaQuarter ?? total >= 1000;
    return `<section class="tax-section">
      <h3 class="tax-h">Household workers</h3>
      ${(f.householdEmployees || []).map((e, i) => `<div class="tax-card">
        <div class="tax-card-head">${field(`householdEmployees.${i}.name`, "Name", { type: "text" })}<button type="button" class="tax-x" data-tax-remove="householdEmployees.${i}" aria-label="Remove">×</button></div>
        <div class="tax-two">${field(`householdEmployees.${i}.wages`, "Cash wages for the year")}${field(`householdEmployees.${i}.withheld`, "Federal income tax you withheld")}</div>
        ${select(`householdEmployees.${i}.exempt`, "Is this person…", ex, "")}
      </div>`).join("")}
      <button type="button" class="secondary-btn tax-add" data-tax-add="householdEmployees">Add a household worker</button>
      ${(f.householdEmployees || []).length ? `<label class="tax-check"><input type="checkbox" class="live-toggle" data-tax-path="householdFutaQuarter"${q ? " checked" : ""}><span>Paid $1,000+ in household wages in a calendar quarter</span></label>` : ""}
      ${hhSumHtml()}
    </section>`;
  }
  function hhSumHtml() {
    const c = lastResult?.federal?.result;
    const h = c ? safe(() => c.value("householdTax"), null) : null;
    if (!h || !h.total) return `<div class="tax-hh-sum"></div>`;
    const lines = [`Schedule H: Social Security and Medicare ${money(h.fica)} (both halves — withhold 7.65% from their pay or pay it for them)${h.futa ? `, federal unemployment ${money(h.futa)}` : ""}${h.withheld ? `, plus the ${money(h.withheld)} you withheld` : ""}. It's in the federal number above.`];
    lines.push(`Give each worker a W-2 by January 31 and send Copy A to Social Security. ${h.futaApplies ? "Minnesota: register for unemployment insurance (paid $1,000+ in a quarter). " : ""}Wages for someone who looks after your children also count toward the dependent care credit.`);
    return `<div class="tax-hh-sum">${lines.map((x) => `<p class="tax-note">${esc(x)}</p>`).join("")}</div>`;
  }
  // Money outside the U.S.: FBAR, Form 8938, Schedule B part III, Form 3520 (taxes/foreign.js).
  function foreignHtml(f, married) {
    const owners = married ? [["taxpayer", "You"], ["spouse", "Spouse"], ["joint", "Both of you"]] : [["taxpayer", "You"]];
    return `<section class="tax-section">
      <h3 class="tax-h">Money outside the U.S.</h3>
      ${(f.foreignAccounts || []).map((a, i) => `<div class="tax-card">
        <div class="tax-card-head">${field(`foreignAccounts.${i}.institution`, "Bank or brokerage abroad", { type: "text" })}<button type="button" class="tax-x" data-tax-remove="foreignAccounts.${i}" aria-label="Remove">×</button></div>
        <div class="tax-two">${select(`foreignAccounts.${i}.owner`, "Whose", owners, "taxpayer")}${field(`foreignAccounts.${i}.country`, "Country", { type: "text" })}</div>
        <div class="tax-two">${field(`foreignAccounts.${i}.maxValue`, "Highest value in the year, in dollars")}${field(`foreignAccounts.${i}.yearEndValue`, "Value on Dec 31, in dollars")}</div>
      </div>`).join("")}
      ${(f.foreignAssets || []).map((a, i) => `<div class="tax-card">
        <div class="tax-card-head">${field(`foreignAssets.${i}.name`, "Other foreign asset (stock held directly, a share of a foreign business)", { type: "text" })}<button type="button" class="tax-x" data-tax-remove="foreignAssets.${i}" aria-label="Remove">×</button></div>
        <div class="tax-two">${select(`foreignAssets.${i}.owner`, "Whose", owners, "taxpayer")}${field(`foreignAssets.${i}.yearEndValue`, "Value on Dec 31, in dollars")}</div>
        ${field(`foreignAssets.${i}.maxValue`, "Highest value in the year, in dollars")}
      </div>`).join("")}
      <div class="tax-two"><button type="button" class="secondary-btn tax-add" data-tax-add="foreignAccounts">Add a foreign account</button><button type="button" class="secondary-btn tax-add" data-tax-add="foreignAssets">Add another foreign asset</button></div>
      ${field("foreignGifts", "Gifts or inheritances from a person abroad")}
      ${check("foreignEarned", "Worked abroad (pay earned outside the U.S.)")}
      <p class="tax-note">Interest and dividends from foreign accounts go with the others under Interest and dividends; foreign tax paid there counts toward the foreign tax credit.</p>
      ${foreignSumHtml()}
    </section>`;
  }
  function foreignNow() {
    const f = row.facts || {};
    return foreignChecks({ accounts: f.foreignAccounts || [], otherAssets: f.foreignAssets || [], filingStatus: lastStatus || "mfj", foreignGifts: f.foreignGifts, year });
  }
  function foreignSumHtml() {
    const lines = foreignLines(foreignNow(), { money, names: { taxpayer: row.facts?.taxpayer?.name, spouse: row.facts?.spouse?.name } });
    return `<div class="tax-foreign-sum">${lines.map((x) => `<p class="tax-note">${esc(x)}</p>`).join("")}</div>`;
  }
  const safe = (f, d) => { try { const x = f(); return x == null || typeof x === "symbol" ? d : x; } catch { return d; } };

  // Equipment and property: what a business, farm or rental depreciates (Form 4562), and
  // selling it (Form 4797). Classes include the common farm ones.
  function activityOptions(f) {
    const opts = [];
    (f.businesses || []).forEach((b, i) => opts.push([`business:${i}`, b.name ? `${b.name} (business)` : `Business ${i + 1}`]));
    (f.farms || []).forEach((b, i) => opts.push([`farm:${i}`, b.name ? `${b.name} (farm)` : `Farm ${i + 1}`]));
    (f.rentals || []).forEach((r, i) => opts.push([`rental:${i}`, r.name ? `${r.name} (rental)` : `Rental ${i + 1}`]));
    return opts;
  }
  function assetsHtml(f) {
    const acts = activityOptions(f);
    return `<section class="tax-section">
      <h3 class="tax-h">Equipment and property</h3>
      ${!acts.length ? `<p class="tax-note">Add a business, farm or rental first; then the things it uses.</p>` : ""}
      ${(f.assets || []).map((a, i) => `<div class="tax-card">
        <div class="tax-card-head">${field(`assets.${i}.name`, "What it is", { type: "text" })}<button type="button" class="tax-x" data-tax-remove="assets.${i}" aria-label="Remove">×</button></div>
        ${a.fromLastYear ? `<em class="tax-src">from ${year - 1}</em>` : ""}
        ${acts.length ? select(`assets.${i}.activity`, "Used in", acts.some(([k]) => k === a.activity) ? acts : [["", "Choose which one…"], ...acts], "") : ""}
        ${acts.length && !acts.some(([k]) => k === a.activity) ? `<p class="tax-note">Not counted until you choose what it's used in.</p>` : ""}
        ${select(`assets.${i}.kind`, "Kind", CLASS_OPTIONS, "equipment")}
        <div class="tax-two">${field(`assets.${i}.cost`, "Cost")}${field(`assets.${i}.placed`, "Started using it", { type: "date" })}</div>
        <div class="tax-two">${field(`assets.${i}.businessPct`, "Business use, %")}${select(`assets.${i}.method`, "Write it off", [["bonus", "All the first year (bonus)"], ["179", "Section 179"], ["macrs", "Over its life"]], "bonus")}</div>
        ${a.method === "179" ? field(`assets.${i}.section179`, "Section 179 amount (blank = all)") : ""}
        ${check(`assets.${i}.sold.on`, "Sold or traded it in this year")}
        ${a.sold?.on ? `<div class="tax-two">${field(`assets.${i}.sold.date`, "Date sold", { type: "date" })}${field(`assets.${i}.sold.price`, "Sale price")}</div>${field(`assets.${i}.sold.costs`, "Selling costs")}` : ""}
      </div>`).join("")}
      ${acts.length ? `<button type="button" class="secondary-btn tax-add" data-tax-add="assets">Add equipment or property</button>` : ""}
      ${depHtml()}
    </section>`;
  }
  // Redrawn while typing: this year's depreciation and sales.
  function depHtml() {
    const linked = new Set(activityOptions(row.facts || {}).map(([k]) => k));
    const list = (lastInputs?.assets || []).filter((a) => linked.has(a.activity));
    if (!list.length) return `<div class="tax-dep"></div>`;
    const d = depreciationFor(list, year);
    const parts = [];
    const total = d.section179Elected + d.bonus + d.regular;
    const kinds = [d.bonus ? `${money(d.bonus)} bonus` : "", d.section179Elected ? `${money(d.section179Elected)} section 179` : "", d.regular ? `${money(d.regular)} regular` : ""].filter(Boolean);
    if (total > 0) parts.push(`Depreciation for ${year}: ${money(total)}${kinds.length > 1 ? ` (${kinds.join(", ")})` : ""}.`);
    for (const x of d.sales) parts.push(`${x.name}: sold for ${money(x.amount)}, ${x.gain >= 0 ? `gain ${money(x.gain)}` : `loss ${money(x.gain)}`}${x.ordinary > 0 ? ` — ${money(x.ordinary)} taxed as ordinary income (depreciation recapture)` : ""}${x.unrecaptured1250 > 0 ? ` — ${money(x.unrecaptured1250)} taxed at no more than 25%` : ""}.`);
    if (d.bonus > 0) parts.push(`Minnesota adds back 80% of bonus depreciation (${money(0.8 * d.bonus)}) and gives it back over the next five years.`);
    return `<div class="tax-dep">${parts.filter(Boolean).map((p) => `<p class="tax-note">${esc(p)}</p>`).join("")}</div>`;
  }

  // Redrawn with the estimate while typing (no inputs inside).
  function carriesHtml() {
    const lines = carryoverLines(row.facts?.carryoversOut, { year, money });
    return `<div class="tax-carries">${lines.length ? `<div class="tax-needs"><span class="tax-needs-h">Carries to ${year + 1}</span><ul>${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>` : `<p class="tax-note">Nothing carries to ${year + 1} so far. When something does, Liv brings it into next year's return.</p>`}</div>`;
  }

  // "This year": what happened decides which sections show (Luke, 2026-12-05 —
  // "prepared to handle anything" without a wall of empty forms). A section shows when
  // its event is checked, or Liv already has something for it (typed, read from a form,
  // or seen on last year's return); "Show every section" shows all of them.
  const LIFE_EVENTS = [
    ["investments", "Bank interest, investments or crypto", ["Interest and dividends", "Sales of stocks and funds"]],
    ["benefits", "Paid leave, unemployment or Social Security", ["Social Security, unemployment and paid leave"]],
    ["loans", "Student loans", ["Student loans"]],
    ["business", "Self-employed, freelance or a business", ["Self-employment", "Equipment and property"]],
    ["farm", "Farming or ranching", ["Farm", "Equipment and property"]],
    ["household", "Paid a nanny, housekeeper or other household worker", ["Household workers"]],
    ["foreign", "Accounts or money outside the U.S.", ["Money outside the U.S."]],
    ["retirement", "Took money out of a retirement plan", ["Retirement"]],
    ["ira", "Put money in an IRA", ["IRAs"]],
    ["hsa", "Health savings account", ["Health savings account"]],
    ["marketplace", "Insurance from MNsure or HealthCare.gov", ["Marketplace insurance (1095-A)"]],
    ["college", "College tuition", ["College (1098-T)"]],
    ["rentals", "Rental property or a K-1", ["Rentals and K-1s", "Equipment and property"]],
    ["other", "Gambling, canceled debt, adoption or a home sale", ["Other income and events"]],
    ["carried", "Losses, credits or after-tax IRA money from earlier years", ["Carried between years"]],
  ];
  const has = (v) => (Array.isArray(v) ? v.length > 0 : v && typeof v === "object" ? Object.values(v).some((x) => x != null && x !== "" && x !== 0 && x !== false) : v != null && v !== "" && v !== 0);
  function eventAuto(key, f) {
    const last = lastYearFacts?.facts?.filedReturn;
    const payers = (last?.payers || []).map((p) => p.form);
    switch (key) {
      case "investments": return has(f.interest) || has(f.dividends) || has(f.sales) || has(f.capitalGains) || payers.some((x) => /INT|DIV|1099-B/.test(x));
      case "benefits": return has(f.paidLeave) || has(f.unemploymentForms) || has(f.socialSecurity) || payers.some((x) => /1099-G|SSA/.test(x));
      case "loans": return has(f.studentLoans) || Number(f.adjustments?.studentLoanInterest) > 0;
      case "business": return has(f.businesses) || payers.includes("1099-NEC");
      case "farm": return has(f.farms) || payers.some((x) => /PATR|CCC/.test(x));
      case "household": return has(f.householdEmployees);
      case "foreign": return has(f.foreignAccounts) || has(f.foreignAssets) || Number(f.foreignGifts) > 0 || Boolean(f.foreignEarned);
      case "retirement": return has(f.retirement) || payers.includes("1099-R");
      case "ira": return has(f.ira) || has(f.iraAccounts);
      case "hsa": return has(f.hsa);
      case "marketplace": return has(f.marketplace);
      case "college": return has(f.students);
      case "rentals": return has(f.rentals) || has(f.k1s);
      case "other": return has(f.gambling) || has(f.cancelledDebt) || has(f.adoptions) || has(f.homeSale);
      case "carried": return anyCarryover(lastYearCarryovers(lastYearFacts?.facts)) || anyCarryover(f.carryoversOut) || has(f.carryovers) || has(f.capitalLossCarryover) || has(f.iraBasis) || Object.values(f.ira || {}).some((x) => x?.backdoor);
      default: return false;
    }
  }
  const eventOn = (key, f) => (f.events?.[key] === true || (f.events?.[key] !== false && eventAuto(key, f)));
  function thisYearHtml(f) {
    return `<section class="tax-section">
      <h3 class="tax-h">This year</h3>
      <p class="tax-note">Check what happened; the sections for it appear below. Forms Liv reads turn them on too.</p>
      <div class="tax-events">${LIFE_EVENTS.map(([key, label]) => `<label class="tax-check"><input type="checkbox" class="live-toggle" data-tax-event="${key}"${eventOn(key, f) ? " checked" : ""}> <span>${esc(label)}</span></label>`).join("")}</div>
      <button type="button" class="tax-link" data-tax-show-all>${showAllSections ? "Show only what applies" : "Show every section"}</button>
    </section>`;
  }
  // Drop sections whose event is off (and the "Less common" one unless it has something).
  function relevantOnly(html, f) {
    if (showAllSections) return html;
    const hiddenTitles = new Set();
    const shown = new Set();
    for (const [key, , titles] of LIFE_EVENTS) titles.forEach((t) => (eventOn(key, f) ? shown : hiddenTitles).add(t));
    for (const t of shown) hiddenTitles.delete(t);
    if (!(has(f.amtItems) || has(f.foreignIncome) || has(f.basisAdjustment))) hiddenTitles.add("Less common");
    return html.replace(/<section class="tax-section">\s*<h3 class="tax-h">([^<]+)<\/h3>[\s\S]*?<\/section>/g, (m, title) => (hiddenTitles.has(title.replace(/&amp;/g, "&")) ? "" : m));
  }

  function ipPinHtml() {
    if ((row.dismissed || []).includes("ippin")) return "";
    return `<section class="tax-section tax-tip"><p>Get an IRS Identity Protection PIN for each of you: without it, no one else can e-file a return with your Social Security number. <a href="https://www.irs.gov/ippin" target="_blank" rel="noopener">irs.gov/ippin</a></p><button type="button" class="tax-x" data-tax-dismiss="ippin" aria-label="Done">×</button></section>`;
  }

  function tipsHtml(est) {
    const off = row.dismissed || [];
    if (off.includes("tips") || !(row.facts?.w2s || []).length) return "";
    const list = nudges({ inputs: est.inputs, compute: est.compute, today: new Date(), filingStatus: est.statusFor })
      .filter((t) => !off.includes(`tip:${t.id}:${year}`));
    if (!list.length) return "";
    return `<section class="tax-section tax-tips">
      <h3 class="tax-h">Worth doing</h3>
      ${list.map((t) => `<div class="tax-tip"><p>${esc(t.text)}</p><button type="button" class="tax-x" data-tax-dismiss="tip:${esc(t.id)}:${year}" aria-label="Hide this">×</button></div>`).join("")}
      <button type="button" class="tax-link" data-tax-dismiss="tips">Turn off tips</button>
    </section>`;
  }

  // "What would change if…": another child, a home, a business, a raise (taxes/planning.js).
  function planningHtml(est) {
    const off = row.dismissed || [];
    if (off.includes("planning") || !(row.facts?.w2s || []).length) return "";
    const c = est.result?.chosen;
    const fv = (id) => { const x = c?.federal?.result?.value(id); return typeof x === "number" ? x : null; };
    const list = planning({ inputs: est.inputs, compute: est.compute, standardDeduction: fv("standardDeduction"), itemizedNow: fv("itemizedDeductions"), year });
    const deps = row.facts?.dependents || [];
    const newborns = deps.filter((d) => d.newborn && !d.trumpElected && d.name);
    const items = [
      ...newborns.map((d) => ({ id: `trump-${d.name}`, text: `${d.name} can get $1,000 from the government in a Trump account: elect it on Form 4547 (with the return or online). Family and employers can add up to $5,000 a year from July 2026; it isn't deductible.` })),
      ...list,
    ];
    if (!items.length) return "";
    return `<section class="tax-section">
      <h3 class="tax-h">Planning ahead</h3>
      <ul class="tax-list tax-plan">${items.map((t) => `<li class="tax-row"><span>${esc(t.text)}</span></li>`).join("")}</ul>
      <button type="button" class="tax-link" data-tax-dismiss="planning">Hide planning</button>
    </section>`;
  }

  // Each person checks their own part (Luke, 2026-12-04: Marijane reviews her W-2s and details).
  function reviewHtml() {
    const who = me?.();
    const people = (members?.() || []).filter((m) => m?.id);
    if (!who?.id || people.length < 2 || !(row.facts?.w2s || []).length) return "";
    const reviews = row.facts?.reviews || {};
    const mine = reviews[who.id];
    return `<section class="tax-section">
      <h3 class="tax-h">Checked by</h3>
      <ul class="tax-list">${people.map((p) => `<li class="tax-row"><span>${esc(p.name || "Someone")}</span><span class="tax-row-end">${reviews[p.id] ? `✓ ${esc(new Date(reviews[p.id].at).toLocaleDateString("en-US", { month: "short", day: "numeric" }))}` : "not yet"}</span></li>`).join("")}</ul>
      <button type="button" class="${mine ? "secondary-btn" : "primary-btn"} tax-add" data-tax-review>${mine ? "Mark my part unchecked" : "I've checked my part"}</button>
    </section>`;
  }

  function render() {
    if (!dialog) return;
    const est = estimate();
    financeCache = est.totals;
    carriedCache = carriedIn(row.facts || {}, lastYearFacts?.facts || null).facts;
    keepCarryovers(est);
    dialog.querySelector(".tax-body").innerHTML = `${filingHtml()}${estimateHtml(est)}${tipsHtml(est)}${planningHtml(est)}${reviewHtml()}${filingTimeHtml(est)}${compareHtml(est)}${ipPinHtml()}${waitingHtml()}${numbersHtml(est)}
      <p class="tax-foot">An estimate from what's here, for ${year}. Liv prepares returns; it isn't tax advice.</p>`;
    onChanged?.();
  }

  // What this year carries to next, saved on the row so next year can read it.
  function keepCarryovers(est) {
    const out = carryoversFrom(est.result?.chosen);
    if (!out || JSON.stringify(out) === JSON.stringify(row.facts?.carryoversOut || null)) return;
    row = { ...row, facts: { ...(row.facts || {}), carryoversOut: out } };
    scheduleSave();
  }

  // Only the estimate redraws while typing, so the box being typed in keeps its focus.
  function renderEstimate() {
    const el = dialog?.querySelector(".tax-estimate");
    if (!el) return;
    const est = estimate();
    keepCarryovers(est);
    el.outerHTML = estimateHtml(est);
    // Tips follow the numbers too (they sit right under the estimate, no inputs inside).
    dialog.querySelector(".tax-tips")?.remove();
    const carries = dialog.querySelector(".tax-carries");
    if (carries) carries.outerHTML = carriesHtml();
    const dep = dialog.querySelector(".tax-dep");
    if (dep) dep.outerHTML = depHtml();
    const fsum = dialog.querySelector(".tax-farm-sum");
    if (fsum) fsum.outerHTML = farmSumHtml();
    const hsum = dialog.querySelector(".tax-hh-sum");
    if (hsum) hsum.outerHTML = hhSumHtml();
    const fgn = dialog.querySelector(".tax-foreign-sum");
    if (fgn) fgn.outerHTML = foreignSumHtml();
    // The Filing section's figures follow the typing too.
    const filedNote = dialog.querySelector(".tax-filed-note");
    if (filedNote) filedNote.outerHTML = filedNoteHtml(est);
    const amendBody = dialog.querySelector(".tax-amend-body");
    if (amendBody) amendBody.outerHTML = amendBodyHtml(est);
    const diag = dialog.querySelector(".tax-diag");
    if (diag) diag.outerHTML = diagHtml(est);
    renderCompare(est);
    dialog.querySelector(".tax-estimate")?.insertAdjacentHTML("afterend", tipsHtml(est));
    onChanged?.();
  }

  function update(path, value, { full = false } = {}) {
    row = { ...row, facts: setPath(row.facts || {}, path, value) };
    // A typed mortgage amount isn't replaced by a later 1098 reading.
    if (path === "housing.rentPaid") row = { ...row, facts: setPath(row.facts, "housing.rentTyped", value != null && value !== "") };
    if (path === "housing.propertyTax") row = { ...row, facts: setPath(row.facts, "housing.taxTyped", value != null && value !== "") };
    if (path.startsWith("capitalLossCarryover.")) row = { ...row, facts: setPath(row.facts, "capitalLossCarryover.typed", true) };
    if (path.startsWith("capitalLossCarryover.") && row.facts.capitalLossCarryover?.fromReturn) row = { ...row, facts: setPath(row.facts, "capitalLossCarryover.fromReturn", false) };
    if (/^businesses\.\d+\.income$/.test(path)) row = { ...row, facts: setPath(row.facts, path.replace(/income$/, "incomeTyped"), value != null && value !== "") };
    if (path === "deposit.last4") row = { ...row, facts: setPath(row.facts, path, String(value || "").replace(/\D/g, "").slice(-4)) };
    if (path === "residency.partYear") row = { ...row, facts: setPath(row.facts, "residency.fullYear", !value) };
    if (/^studentLoans\.\d+\.interest$/.test(path)) row = { ...row, facts: setPath(row.facts, path.replace(/interest$/, "interestTyped"), value != null && value !== "") };
    if (path === "adjustments.studentLoanInterest") row = { ...row, facts: setPath(row.facts, "adjustments.studentLoanTyped", value != null && value !== "") };
    if (path === "itemized.mortgagePoints") row = { ...row, facts: setPath(row.facts, "itemized.pointsTyped", value != null && value !== "") };
    if (path === "itemized.mortgageInsurance") row = { ...row, facts: setPath(row.facts, "itemized.pmiTyped", value != null && value !== "") };
    if (path === "itemized.mortgageInterest") row = { ...row, facts: setPath(row.facts, "itemized.mortgageInterestTyped", value != null && value !== "") };
    scheduleSave();
    full ? render() : renderEstimate();
  }

  function onInput(e) {
    const ev = e.target.closest?.("[data-tax-event]");
    if (ev) return update(`events.${ev.dataset.taxEvent}`, ev.checked, { full: true });
    const el = e.target.closest?.("[data-tax-path]");
    if (!el) return;
    const path = el.dataset.taxPath;
    if (el.type === "checkbox") return update(path, el.checked, { full: true });
    if (el.tagName === "SELECT") return update(path, el.value, { full: true });
    const v = el.type === "number" ? (el.value === "" ? null : Number(el.value)) : el.value;
    update(path, v);
  }

  function onClick(e) {
    const t = e.target;
    if (t.closest(".tax-close")) { dialog.close(); return; }
    const status = t.closest("[data-tax-status]")?.dataset.taxStatus;
    if (status) {
      row = { ...row, filing_status: status === "other" ? (OTHER_STATUSES.some((o) => o.id === row.filing_status) ? row.filing_status : "single") : status };
      scheduleSave(); render(); return;
    }
    const home = t.closest("[data-tax-home]")?.dataset.taxHome;
    if (home) { row = { ...row, facts: setPath(row.facts || {}, "housing.type", home) }; scheduleSave(); render(); return; }
    const add = t.closest("[data-tax-add]")?.dataset.taxAdd;
    if (add && add.includes(".")) {
      // A list inside a card (a farm's workers): "farms.0.workers".
      const list = [...(getPath(row.facts || {}, add) || []), { name: "", wages: null, relation: "" }];
      row = { ...row, facts: setPath(row.facts || {}, add, list) };
      scheduleSave(); render(); return;
    }
    if (add) {
      const list = [...(row.facts?.[add] || [])];
      list.push(add === "w2s" ? { owner: list.some((w) => (w.owner || "taxpayer") === "taxpayer") ? "spouse" : "taxpayer" } : add === "dependents" ? { name: "", under17: true } : add === "students" ? { who: "taxpayer", aotc: true } : add === "hsa" ? { owner: "taxpayer", coverage: "self" } : add === "paidLeave" ? { owner: "taxpayer", kind: "family" } : add === "studentLoans" ? { owner: (row.facts?.studentLoans || []).some((l) => (l.owner || "taxpayer") === "taxpayer") ? "spouse" : "taxpayer", plan: "rap" } : add === "businesses" ? { owner: "taxpayer", name: "" } : add === "adoptions" ? { expenses: null } : add === "rentals" ? { owner: "taxpayer", name: "", active: true } : add === "k1s" ? { owner: "taxpayer", entity: "" } : add === "farms" ? { owner: "taxpayer", name: "", workers: [] } : add === "householdEmployees" ? { name: "", wages: null, exempt: "" } : add === "foreignAccounts" || add === "foreignAssets" ? { owner: "taxpayer" } : add === "assets" ? { id: `a${Date.now().toString(36)}`, kind: "equipment", activity: activityOptions(row.facts || {})[0]?.[0] || "business:0", method: "bonus", businessPct: 100 } : { owner: "taxpayer" });
      row = { ...row, facts: { ...(row.facts || {}), [add]: list } };
      scheduleSave(); render(); return;
    }
    const remove = t.closest("[data-tax-remove]")?.dataset.taxRemove;
    if (remove) {
      const parts = remove.split(".");
      const idx = Number(parts.pop());
      const at = parts.join(".");
      const list = [...(getPath(row.facts || {}, at) || [])];
      list.splice(idx, 1);
      let facts = setPath(row.facts || {}, at, list);
      // Equipment is linked to its business, farm or rental by position: keep the links
      // right when one is removed (its own equipment waits to be linked again).
      const kind = { businesses: "business", farms: "farm", rentals: "rental" }[at];
      if (kind && (facts.assets || []).length) {
        facts = { ...facts, assets: facts.assets.map((a) => {
          const [k, j] = String(a.activity || "").split(":");
          if (k !== kind) return a;
          const n = Number(j);
          return n === idx ? { ...a, activity: "" } : n > idx ? { ...a, activity: `${kind}:${n - 1}` } : a;
        }) };
      }
      row = { ...row, facts };
      scheduleSave(); render(); return;
    }
    if (t.closest("[data-tax-show-all]")) { showAllSections = !showAllSections; render(); return; }
    if (t.closest("[data-tax-filed]")) {
      const one = estimate().result?.chosen;
      const snap = snapshotOf(one, { status: row.filing_status === "undecided" ? estimate().statusFor : row.filing_status });
      if (snap) snap.carryovers = carryoversFrom(one);
      if (snap) { row = { ...row, facts: { ...(row.facts || {}), filed: snap } }; scheduleSave(); render(); }
      return;
    }
    if (t.closest("[data-tax-unfile]")) {
      const { filed, ...rest } = row.facts || {};
      row = { ...row, facts: rest };
      scheduleSave(); render(); return;
    }
    if (t.closest("[data-tax-review]")) {
      const who = me?.();
      if (!who?.id) return;
      const reviews = { ...(row.facts?.reviews || {}) };
      if (reviews[who.id]) delete reviews[who.id]; else reviews[who.id] = { at: new Date().toISOString(), name: who.name || "" };
      row = { ...row, facts: { ...(row.facts || {}), reviews } };
      scheduleSave(); render(); return;
    }
    if (t.closest("[data-tax-safe]") && imported?.file) { const f = imported.file; imported = null; dialog.close(); keepInSafe?.([f]); return; }
    const dismiss = t.closest("[data-tax-dismiss]")?.dataset.taxDismiss;
    if (dismiss) {
      row = { ...row, dismissed: [...new Set([...(row.dismissed || []), dismiss])] };
      scheduleSave(); render();
    }
  }

  // Text on the device → masked → tax-read. Refuses to send anything still SSN-shaped.
  async function readText(kind, text) {
    const { text: masked } = maskText(text);
    if (hasUnmasked(masked)) throw new Error("an ID number couldn't be hidden");
    return readForm(kind, masked);
  }

  // Forms already filed for this year that Liv hasn't read: a few per opening, each once.
  async function autoRead() {
    if (!readDoc || !textOf || !readForm) return;
    const done = new Set(row.facts?.readDocs || []);
    const today = new Date().toISOString().slice(0, 10);
    const todo = docs.now.filter((d) => d.id && READ_KINDS.includes(d.form) && !done.has(d.id) && row.facts?.readTries?.[d.id] !== today).slice(0, 5);
    if (!todo.length) return;
    let ok = 0;
    for (const [i, d] of todo.entries()) {
      reading = `Liv is reading ${todo.length > 1 ? `${i + 1} of ${todo.length} forms` : `your ${d.form}`}…`;
      renderEstimate();
      try {
        const text = await textOf(await readDoc(d.id));
        const out = await readText(d.form, text);
        row = { ...row, facts: { ...readingToFacts(row.facts || {}, d.form, out, { docId: d.id }), readDocs: [...done, d.id] } };
        done.add(d.id);
        ok++;
      } catch (e) {
        // Couldn't read this one now (no text on a laptop, offline): try next time,
        // but never more than once a day for the same file.
        row = { ...row, facts: { ...(row.facts || {}), readTries: { ...(row.facts?.readTries || {}), [d.id]: new Date().toISOString().slice(0, 10) } } };
        if (todo.length === 1) toast?.(`Liv couldn't read the ${d.form}: ${e?.message || "error"}`);
      }
    }
    reading = "";
    scheduleSave();
    render();
    if (ok) toast?.(ok === 1 ? "Liv read a tax form into your numbers. Check it." : `Liv read ${ok} tax forms into your numbers. Check them.`);
  }

  async function importPastReturn(file) {
    if (!textOf || !readForm) return;
    reading = "Liv is reading the return…";
    renderEstimate();
    try {
      const text = await textOf({ bytes: new Uint8Array(await file.arrayBuffer()), mime: file.type || (/\.pdf$/i.test(file.name) ? "application/pdf" : "") });
      const out = await readText("return", text);
      const y = out.reading.taxYear;
      if (y && y < year) {
        const prior = (await store.load(y).catch(() => null)) || { filing_status: out.reading.filingStatus || "undecided", facts: {}, allocation: {}, dismissed: [] };
        const summary = pastReturnSummary(out);
        await store.save(y, { ...prior, filing_status: prior.filing_status === "undecided" && out.reading.filingStatus ? out.reading.filingStatus : prior.filing_status, facts: { ...(prior.facts || {}), ...summary } });
        if (y === year - 1) lastYearFacts = { ...(prior || {}), facts: { ...(prior.facts || {}), ...summary } };
      }
      row = { ...row, facts: pastReturnToFacts(row.facts || {}, out) };
      if (row.filing_status === "undecided" && (out.reading.filingStatus === "single" || out.reading.filingStatus === "hoh")) row = { ...row, filing_status: out.reading.filingStatus };
      imported = { reading: out.reading, file };
      scheduleSave();
    } catch (e) {
      toast?.(`Liv couldn't read that return: ${e?.message || "error"}`);
    }
    reading = "";
    render();
  }

  async function openTaxes() {
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.className = "taxes-dialog settings-window";
      dialog.setAttribute("aria-label", `Taxes ${year}`);
      dialog.innerHTML = `<header class="tax-top"><h2>Taxes ${year}</h2><button type="button" class="icon-btn tax-close" aria-label="Close">✕</button></header><div class="tax-body"><p class="tax-note">Loading…</p></div>`;
      dialog.addEventListener("input", (e) => { if (!e.target.matches?.("select, input[type=checkbox]")) onInput(e); });
      dialog.addEventListener("change", (e) => {
        if (e.target.matches?.("[data-tax-import]")) { const f = e.target.files?.[0]; e.target.value = ""; if (f) importPastReturn(f); return; }
        if (e.target.matches?.("select, input[type=checkbox]")) onInput(e);
      });
      dialog.addEventListener("click", onClick);
      dialog.addEventListener("toggle", (e) => { if (e.target.matches?.("[data-tax-amend]")) amendOpen = e.target.open; else if (e.target.matches?.(".tax-lines")) linesOpen = e.target.open; }, true);
      dialog.addEventListener("close", () => { clearTimeout(saveTimer); if (row) store.save(year, row).catch(() => {}); onChanged?.(); });
      document.body.appendChild(dialog);
    }
    dialog.showModal();
    await load();
    render();
    // The forms already filed and last year's, for the checklist (one read each).
    try {
      const [now, last, prior] = await Promise.all([taxDocs(year), taxDocs(year - 1), store.load(year - 1).catch(() => null)]);
      docs = { now: now || [], last: last || [] };
      lastYearFacts = prior;
      const adopted = adoptFromLastYear(row.facts || {}, prior?.facts || null, year);
      if (adopted) { row = { ...row, facts: adopted }; scheduleSave(); }
      render();
      autoRead();
    } catch { /* the checklist waits for next time */ }
  }

  return { openTaxes, buttonText, preload, year };
}
