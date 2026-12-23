// finance-evidence.js — PURE: a purchase is listed from the first evidence of it
// (FINANCE_EVIDENCE_DESIGN.md). Today the evidence is a bank charge or a receipt
// (scanned, emailed, shared, typed in). A receipt with no bank charge yet becomes
// a transaction-shaped row of its own; when the charge arrives the receipt fits it
// (receipt-matcher.js) and the row gives way to the charge, carrying with it
// whatever was decided on the row (category, note, trip, tax tag…).
//
// Counting (owner, 2026-11-29): a receipt-only purchase counts in the budget right
// away, while it's reasonable for the bank to still be catching up ("waiting").
// Past that window with no charge found it stops counting and asks (Paid cash /
// Not a purchase), because by then a missing match more likely means the charge
// came through looking different (an online order charged per shipment, say) and
// counting both would count it twice.
//
// No DOM, no network, no app state.
import { matchReceipts } from "./receipt-matcher.js";
import { FINANCE_TXN_ID_MAPS } from "./finance-transactions.js";

const DAY_MS = 86400000;
export const RECEIPT_ROW_PREFIX = "rcpt:";
// Days after the receipt's date that its purchase counts while waiting for the bank.
export const RECEIPT_WAIT_DAYS = 10;
export const RECEIPT_WAIT_DAYS_ONLINE = 21;
// Receipts older than this aren't turned into rows at all (they predate the
// bank window the app keeps on screen, or this feature).
export const RECEIPT_ROW_MAX_AGE_DAYS = 45;
const ONLINE = new Set(["email", "extension", "share"]);

// Per-transaction maps a receipt row's decisions live in, moved to the bank charge
// once the receipt is linked to it.
export const RECEIPT_ROW_CARRY_MAPS = [...FINANCE_TXN_ID_MAPS, "financeTxnTrip", "financeTxnTax"];

export const receiptRowId = (receiptId) => `${RECEIPT_ROW_PREFIX}${receiptId}`;
export const isReceiptRowId = (id) => String(id || "").startsWith(RECEIPT_ROW_PREFIX);
export const receiptIdFromRow = (id) => (isReceiptRowId(id) ? String(id).slice(RECEIPT_ROW_PREFIX.length) : "");

const dayMs = (d) => {
  const s = String(d || "").slice(0, 10);
  const t = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T12:00:00`) : NaN;
  return Number.isFinite(t) ? t : null;
};
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

export function receiptWaitDays(receipt) {
  return ONLINE.has(String(receipt?.source || "")) ? RECEIPT_WAIT_DAYS_ONLINE : RECEIPT_WAIT_DAYS;
}

// Receipts (receiptForFinance shape) + the loaded transactions → receipt rows.
//   txns: bank + manual transactions (never receipt rows themselves)
//   duplicates: receipt ids that look like a second copy of another receipt
// → { waiting, stale, sure }: waiting rows count; stale ones are shown, not
// counted; sure: Map receiptId → txnId for receipts that now fit a charge with
// certainty (the charge takes the row's place even before the link is saved).
export function receiptOnlyPurchases(receipts, txns, { now = Date.now(), duplicates = new Set() } = {}) {
  const waiting = [];
  const stale = [];
  // Charges and credits both: a return receipt fits the credit (receipt-matcher.js).
  const bank = (txns || []).filter((t) => t && !isReceiptRowId(t.id) && num(t.amount) !== 0);
  const fits = matchReceipts((receipts || []).filter((r) => r && r.id), bank);
  const sure = new Map();
  for (const [rid, fit] of fits) if (fit.confidence === "sure") sure.set(rid, fit.txn.id);
  for (const r of receipts || []) {
    if (!r?.id || r.financeTxnId || fits.has(r.id) || duplicates.has(r.id)) continue;
    const day = dayMs(r.date);
    if (day == null) continue;
    const age = Math.floor((now - day) / DAY_MS);
    if (age > RECEIPT_ROW_MAX_AGE_DAYS || age < -2) continue;
    const total = Math.max(0, num(r.total)) + Math.max(0, num(r.tip));
    const unread = Boolean(r.unread) && !(total > 0);
    const row = {
      id: receiptRowId(r.id),
      receiptId: r.id,
      isReceiptOnly: true,
      unread,
      posted: `${String(r.date).slice(0, 10)}T12:00:00`,
      description: r.merchant || "Receipt",
      // A return is money coming back: a credit that nets against its items'
      // categories, waiting for the bank's refund the same way a purchase waits
      // for its charge.
      amount: total > 0 ? (r.isReturn ? 1 : -1) * Math.round(total * 100) / 100 : 0,
      isReturn: Boolean(r.isReturn),
      account: "Waiting for the bank",
      accountId: "receipt",
      pending: false,
      items: Array.isArray(r.items) ? r.items : [],
      source: r.source || "scan",
      waitDays: receiptWaitDays(r),
      ageDays: Math.max(0, age),
    };
    if (age > row.waitDays) stale.push({ ...row, stale: true });
    else waiting.push(row);
  }
  return { waiting, stale, sure };
}

// Moves what was decided on a receipt's row to the charge it's now linked to.
// Mutates `state`; returns true if anything moved. The charge's own decisions win.
//   sure: optional Map receiptId → txnId of certain matches not yet linked.
export function carryReceiptRowAnnotations(state, receipts, sure = null) {
  if (!state) return false;
  const moves = new Map();
  for (const r of receipts || []) {
    if (r?.id && r.financeTxnId && !isReceiptRowId(r.financeTxnId)) moves.set(receiptRowId(r.id), String(r.financeTxnId));
  }
  for (const [rid, txnId] of sure || []) {
    if (rid && txnId && !isReceiptRowId(txnId) && !moves.has(receiptRowId(rid))) moves.set(receiptRowId(rid), String(txnId));
  }
  if (!moves.size) return false;
  let moved = false;
  for (const key of RECEIPT_ROW_CARRY_MAPS) {
    const map = state[key];
    if (!map || typeof map !== "object") continue;
    for (const [from, to] of moves) {
      if (!Object.prototype.hasOwnProperty.call(map, from)) continue;
      if (!Object.prototype.hasOwnProperty.call(map, to)) map[to] = map[from];
      delete map[from];
      moved = true;
    }
  }
  // A return linked to the receipt row as its purchase now points at the charge.
  const links = state.financeTxnLinks;
  if (links && typeof links === "object") {
    for (const [ret, purchase] of Object.entries(links)) {
      const to = moves.get(String(purchase));
      if (to) { links[ret] = to; moved = true; }
    }
  }
  return moved;
}
