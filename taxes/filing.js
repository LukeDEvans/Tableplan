// taxes/filing.js — PURE: filing time (TAX_DESIGN.md item 7).
//
// - deadlines(year): the dates that matter for a tax year's returns.
// - extensionAdvice: what to pay with Form 4868 (federal) / by April 15 (Minnesota,
//   whose extension to file is automatic) — an extension gives time to file, not to pay.
// - snapshotOf / amendedDifference: when a return is marked filed, Liv keeps its main
//   lines; if the numbers change afterwards, the difference is what a 1040-X / M1X
//   would show.
// - checks: things worth a second look before filing (never blocks anything).

export const DEADLINES = Object.freeze({
  2026: {
    file: "2027-04-15",            // Form 1040 / M1, and the payment for both
    extended: "2027-10-15",        // after Form 4868 (federal) / automatically (Minnesota)
    homestead: "2027-08-16",       // M1PR (Aug 15 is a Sunday)
    homesteadLast: "2028-08-15",   // M1PR accepted up to a year late
    amendFederal: "2030-04-15",    // 1040-X: 3 years from the due date for a refund
    amendMN: "2030-10-15",         // M1X: 3½ years
  },
});

export function deadlines(year) {
  return DEADLINES[year] || null;
}

// Pay now so little or nothing is owed later; `net` is refund-positive.
export function extensionAdvice({ federalNet, minnesotaNet, year = 2026 }) {
  const d = deadlines(year);
  if (!d) return null;
  const owe = (n) => (typeof n === "number" && n < 0 ? Math.ceil(-n) : 0);
  return { by: d.file, until: d.extended, federal: owe(federalNet), minnesota: owe(minnesotaNet) };
}

// The totals, plus the lines an amended return (taxes/amend.js) shows in column A.
import { SNAPSHOT_KEYS } from "./amend.js";

const LINE_KEYS = {
  federal: [...new Set(["agi", "taxableIncome", "totalTax", "totalPayments", "refund", "owed", ...SNAPSHOT_KEYS.federal])],
  minnesota: [...new Set(["agi", "taxableIncome", "totalTax", "payments", "refund", "owed", ...SNAPSHOT_KEYS.minnesota])],
};

// The lines kept when a return is marked filed. `one` is computeOne's result.
// Separate returns (computeSeparate's { taxpayer, spouse }) are kept as their sums.
export function snapshotOf(one, { status, date = new Date() } = {}) {
  const take = (r, keys) => Object.fromEntries(keys.map((k) => { let v; try { v = r.value(k); } catch { v = null; } return [k, typeof v === "number" ? v : null]; }));
  const base = { status, date: date.toISOString().slice(0, 10) };
  if (one?.taxpayer && one?.spouse) {
    const a = snapshotOf(one.taxpayer, { status, date }); const b = snapshotOf(one.spouse, { status, date });
    if (!a || !b) return null;
    const add = (x, y) => Object.fromEntries(Object.keys(x).map((k) => [k, x[k] == null || y[k] == null ? null : Math.round((x[k] + y[k]) * 100) / 100]));
    return { ...base, federal: add(a.federal, b.federal), minnesota: add(a.minnesota, b.minnesota), separate: { taxpayer: a, spouse: b } };
  }
  if (!one?.federal?.result || !one?.minnesota?.result) return null;
  return { ...base, federal: take(one.federal.result, LINE_KEYS.federal), minnesota: take(one.minnesota.result, LINE_KEYS.minnesota) };
}

// Change since filing, per return; positive = more back. Null when nothing filed.
export function amendedDifference(snapshot, one) {
  if (!snapshot || !(one?.federal?.result || one?.taxpayer?.federal?.result)) return null;
  const now = snapshotOf(one, { status: snapshot.status });
  if (!now) return null;
  const net = (x) => (x.refund ?? 0) - (x.owed ?? 0);
  const federal = Math.round((net(now.federal) - net(snapshot.federal)) * 100) / 100;
  const minnesota = Math.round((net(now.minnesota) - net(snapshot.minnesota)) * 100) / 100;
  // Filed separately: a change on either spouse's return counts, even when the two cancel out.
  const each = snapshot.separate && now.separate ? ["taxpayer", "spouse"].some((w) => ["federal", "minnesota"].some((p) => Math.abs(net(now.separate[w][p]) - net(snapshot.separate[w][p])) >= 1)) : false;
  return { federal, minnesota, changed: each || Math.abs(federal) >= 1 || Math.abs(minnesota) >= 1 };
}

// Things to look at. facts: the saved facts; inputs: engine inputs; one: computeOne.
export function checks({ facts = {}, inputs = {}, one = null, status, lastYear = null }) {
  const out = [];
  const push = (id, text) => out.push({ id, text });
  for (const [i, w] of (inputs.w2s || []).entries()) {
    const name = w.employer || `W-2 ${i + 1}`;
    if ((w.fedWithheld || 0) > (w.wages || 0) && w.wages > 0) push(`w2-withheld-${i}`, `${name}: federal tax withheld is more than the wages — check boxes 1 and 2.`);
    if (!w.wages) push(`w2-empty-${i}`, `${name}: no wages entered.`);
    if (w.wages > 0 && !w.stateWithheld && !(facts.residency && facts.residency.fullYear === false)) push(`w2-mn-${i}`, `${name}: no Minnesota tax withheld (box 17) — right if you worked in another state.`);
  }
  for (const [i, d] of (facts.dependents || []).entries()) {
    if (!d?.name) push(`dep-name-${i}`, `Dependent ${i + 1} has no name.`);
  }
  for (const [i, r] of (inputs.retirement || []).entries()) {
    if (String(r.code || "").includes("1")) push(`r-early-${i}`, `${r.payer || "A 1099-R"} is coded as an early distribution (code 1): a 10% extra tax applies unless an exception does (Form 5329).`);
  }
  if (status === "mfs" && facts.spouseItemizes) push("mfs-itemize", "Filing separately with a spouse who itemizes: you must itemize too.");
  if (status === "hoh" && !(facts.dependents || []).length) push("hoh-dependent", "Head of household needs a qualifying person who lived with you more than half the year.");
  if ((facts.businesses || []).some((b) => (Number(b.income) || 0) > 0 && !(Number(b.expenses) || 0))) push("biz-expenses", "A business shows income but no expenses — most have some.");
  if (one?.federal?.result && lastYear?.lines) {
    const agi = one.federal.result.value("agi");
    const before = lastYear.lines.agi;
    if (typeof agi === "number" && before > 0 && Math.abs(agi - before) / before > 0.4) push("agi-swing", `Income is ${agi > before ? "up" : "down"} more than 40% from last year — worth a look for a missing or doubled form.`);
  }
  const fedWith = one?.federal?.result?.value("withholding");
  if (typeof fedWith === "number" && fedWith === 0 && (inputs.w2s || []).some((w) => w.wages > 20000)) push("no-withholding", "No federal tax withheld on any W-2.");
  return out;
}
