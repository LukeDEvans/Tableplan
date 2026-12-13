// taxes/amend.js — PURE: amended returns (Form 1040-X and Minnesota M1X) from the return
// as it was filed (the "Mark as filed" snapshot, taxes/filing.js) and as it is now.
// Columns as on the forms: A = as filed, B = the change, C = corrected. The bottom lines
// follow 1040-X lines 16–22: what was paid with the original counts as paid; a refund
// already received is taken back out.

const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;

export const X_LINES = Object.freeze({
  federal: [
    ["1", "Adjusted gross income", "agi"],
    ["2", "Itemized or standard deduction", "deduction"],
    ["4a", "Qualified business income deduction", "qbiDeduction"],
    ["4b", "Tips, overtime, car loan and senior deductions (Schedule 1-A)", "schedule1A"],
    ["5", "Taxable income", "taxableIncome"],
    ["6", "Tax", "line16Tax"],
    ["7", "Nonrefundable credits", "nonrefundableCredits"],
    ["10", "Other taxes", "otherTaxes"],
    ["11", "Total tax", "totalTax"],
    ["12", "Federal income tax withheld", "withholding"],
    ["13", "Estimated tax payments", "estimatedPayments"],
    ["14", "Earned income credit", "earnedIncomeCredit"],
    ["15", "Refundable credits", "refundableOther"],
  ],
  minnesota: [
    ["1", "Federal adjusted gross income", "agi"],
    ["5", "Subtractions", "subtractions"],
    ["9", "Minnesota taxable income", "taxableIncome"],
    ["10", "Tax", "tax"],
    ["13", "Nonrefundable credits", "nonrefundableCredits"],
    ["16", "Total tax", "totalTax"],
    ["19", "Minnesota tax withheld", "mnWithholding"],
    ["20", "Estimated tax payments", "mnEstimatedPayments"],
    ["21", "Refundable credits", "refundableCredits"],
  ],
});

// The keys a filed snapshot keeps (beyond the totals), so an amendment can be shown.
export const SNAPSHOT_KEYS = Object.freeze({
  federal: X_LINES.federal.map(([, , k]) => k),
  minnesota: X_LINES.minnesota.map(([, , k]) => k),
});

// 1040-X lines 16–22 (and the M1X's equivalent): from the filed refund / balance due
// and the corrected tax and payments.
function bottom(filed, now, { taxKey, paymentKeys }) {
  const paidWithOriginal = r2(filed.owed);
  const refunded = r2(filed.refund);
  const payments = r2(paymentKeys.reduce((t, k) => t + (Number(now[k]) || 0), 0));
  const l17 = r2(payments + paidWithOriginal);
  const l19 = r2(l17 - refunded);
  const tax = r2(now[taxKey]);
  return { paidWithOriginal, refunded, payments, owe: r2(Math.max(0, tax - l19)), refund: r2(Math.max(0, l19 - tax)) };
}

// filed: the snapshot ({ federal: {…}, minnesota: {…} }); now: snapshotOf(the return now).
export function amendedReturns(filed, now) {
  if (!filed?.federal || !now?.federal) return null;
  const rows = (part) => X_LINES[part].map(([line, label, key]) => {
    const a = filed[part]?.[key]; const c = now[part]?.[key];
    const known = typeof a === "number" && typeof c === "number";
    return { line, label, key, a: typeof a === "number" ? a : null, b: known ? r2(c - a) : null, c: typeof c === "number" ? c : null };
  });
  const federal = rows("federal");
  const minnesota = rows("minnesota");
  const fedBottom = bottom(filed.federal, now.federal, { taxKey: "totalTax", paymentKeys: ["withholding", "estimatedPayments", "earnedIncomeCredit", "refundableOther"] });
  const mnBottom = bottom(filed.minnesota || {}, now.minnesota || {}, { taxKey: "totalTax", paymentKeys: ["mnWithholding", "mnEstimatedPayments", "refundableCredits"] });
  const changed = (list) => list.some((x) => x.b != null && Math.abs(x.b) >= 1);
  return {
    federal: { lines: federal, ...fedBottom, needed: changed(federal) || fedBottom.owe >= 1 || fedBottom.refund >= 1 },
    minnesota: { lines: minnesota, ...mnBottom, needed: changed(minnesota) || mnBottom.owe >= 1 || mnBottom.refund >= 1 },
    // Snapshots from before these lines were kept have only the totals.
    partial: federal.some((x) => x.a == null),
  };
}

// The window to claim a refund: 3 years from filing (or 2 from paying, if later).
export function amendBy(filedDate) {
  const d = new Date(`${filedDate}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear() + 3}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}
