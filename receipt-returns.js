// receipt-returns.js — PURE: return windows and warranties on receipts.
//
// Store return windows for the suggestion button in the receipt editor. Only a
// suggestion: policies vary by item (electronics, opened items), so the date is
// always the person's to set. Stores with no fixed window aren't listed.
import { receiptStoreMatches } from "./receipt-matcher.js";

export const STORE_RETURN_DAYS = [
  ["target", 90], ["walmart", 90], ["amazon", 30], ["best buy", 15], ["bestbuy", 15],
  ["home depot", 90], ["lowe", 90], ["kohl", 180], ["ikea", 365], ["rei", 365],
  ["old navy", 30], ["gap", 30], ["nordstrom", 45], ["macy", 30], ["apple", 14],
  ["cub", 30], ["menards", 90], ["michaels", 60], ["dick", 60],
];
export function storeReturnDays(storeName) {
  const s = String(storeName || "").toLowerCase();
  return STORE_RETURN_DAYS.find(([k]) => s.includes(k))?.[1] || 0;
}
export function addDays(dateKey, days) {
  const d = new Date(`${dateKey}T12:00:00`);
  if (Number.isNaN(d.getTime())) return "";
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// What's coming up. receipts: { id, merchant|storeName, returnBy, warrantyUntil }.
// → { returns: [{ id, store, date, daysLeft }] (from today, next 45 days),
//     warranties: [{ id, store, date, daysLeft }] (still in force) }
export function upcomingReturns(receipts, today = new Date()) {
  const t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const left = (k) => Math.round((Date.parse(`${k}T00:00:00`) - t0) / 86400000);
  const returns = [], warranties = [];
  for (const r of receipts || []) {
    if (r?.isReturn) continue; // nothing to bring back
    const store = r?.merchant || r?.storeName || "Receipt";
    if (r?.returnBy) { const d = left(r.returnBy); if (d >= 0 && d <= 45) returns.push({ id: r.id, store, date: r.returnBy, daysLeft: d }); }
    if (r?.warrantyUntil) { const d = left(r.warrantyUntil); if (d >= 0) warranties.push({ id: r.id, store, date: r.warrantyUntil, daysLeft: d }); }
  }
  returns.sort((a, b) => a.daysLeft - b.daysLeft);
  warranties.sort((a, b) => a.daysLeft - b.daysLeft);
  return { returns, warranties };
}

// Phone reminders: 3 days before a return window closes (or the morning after
// it's set when that's already later), 09:00 local. → [{ id, fireAt, title, body, kind }]
export const RETURN_REMINDER_ID_BASE = 2100000000;
export function returnReminderInstances(receipts, now = Date.now()) {
  const out = [];
  for (const r of receipts || []) {
    if (!r?.returnBy || !r.id) continue;
    const at = new Date(`${r.returnBy}T09:00:00`);
    if (Number.isNaN(at.getTime())) continue;
    at.setDate(at.getDate() - 3);
    if (at.getTime() < now + 10 * 60000) { const close = new Date(`${r.returnBy}T09:00:00`).getTime(); if (close < now + 10 * 60000) continue; at.setTime(Math.max(now + 15 * 60000, at.getTime())); }
    let h = 0; for (const c of String(r.id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    out.push({ id: RETURN_REMINDER_ID_BASE + (h % 9000000), fireAt: at.getTime(), title: "Return window closing", body: `${r.merchant || r.storeName || "A purchase"}: return by ${new Date(`${r.returnBy}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`, kind: "finance" });
  }
  return out;
}

// ── Returns, item by item (owner, 2026-12-03) ────────────────────────────────
// A returned item is traced back to the line it was bought on, so it comes off
// the same budget category and the same person it was charged to. Warehouse and
// big-box receipts print an item number first ("2007721 DNSKNLEGGING"); that is
// the surest key, else the clean item name. Same store, up to 180 days back. Each
// bought line comes back once (two pairs of jeans bought, two returned → two
// different lines), most recent purchase first, earliest return first.
//
// Which lines are returned items:
//   • on a return receipt (isReturn): its items, printed as positive amounts;
//   • on a purchase receipt with items handed back too (an exchange): the items
//     with a negative price.
// Savings and fees ("Savings" / "Fee" lines) are never items. On a return receipt
// a negative item is the reverse — something bought in an exchange.
//
// A bought line can also be marked returned by hand: `returnedIn` = the bank
// refund it came back in (a refund with no return receipt, picked when linking).
//
// receipts: normalized receipts (receipt-domain normalizeReceipt shape).

export const RETURN_ORIGIN_DAYS = 180;
const NOT_ITEMS = new Set(["savings", "fee"]);
export const isItemLine = (line) => !NOT_ITEMS.has(String(line?.category || "").toLowerCase());
export function isReturnedLine(receipt, line) {
  const price = Number(line?.totalPrice) || 0;
  if (!price || !isItemLine(line)) return false;
  return receipt?.isReturn ? price > 0 : price < 0;
}
const isBoughtLine = (receipt, line) => {
  const price = Number(line?.totalPrice) || 0;
  if (!price || !isItemLine(line)) return false;
  return receipt?.isReturn ? price < 0 : price > 0;
};
export function receiptItemKey(line) {
  const raw = String(line?.rawText || "").trim();
  const code = raw.match(/^0*(\d{4,})\b/);
  if (code) return `#${code[1]}`;
  const name = String(line?.normalizedName || raw).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return name ? `n:${name}` : "";
}
const dayNum = (d) => { const t = Date.parse(`${String(d || "").slice(0, 10)}T12:00:00`); return Number.isFinite(t) ? t / 86400000 : null; };
const sameStore = (a, b) => (a.storeId && a.storeId === b.storeId) || receiptStoreMatches(a.storeName, b.storeName);
export const lineRef = (receiptId, lineId) => `${receiptId}/${lineId}`;

// Every return in the list at once, so two return receipts never claim the same
// bought line. → {
//   origins:  Map "retReceiptId/lineId" → { receiptId, lineId, budgetCategory, owedBy, date, store }
//   returned: Map "boughtReceiptId/lineId" → { receiptId, lineId, date, store } (a return receipt)
//             or { txnId } (marked by hand: returnedIn)
// }
export function traceReturns(receipts, { days = RETURN_ORIGIN_DAYS } = {}) {
  const list = (receipts || []).filter((r) => r && r.id);
  const origins = new Map();
  const returned = new Map();
  for (const r of list) {
    for (const l of r.lineItems || []) if (l?.returnedIn && isBoughtLine(r, l)) returned.set(lineRef(r.id, l.id), { txnId: String(l.returnedIn) });
  }
  const returns = list
    .filter((r) => (r.lineItems || []).some((l) => isReturnedLine(r, l)))
    .sort((a, b) => String(a.purchaseDate || "").localeCompare(String(b.purchaseDate || "")) || String(a.id).localeCompare(String(b.id)));
  for (const ret of returns) {
    const retDay = dayNum(ret.purchaseDate);
    const candidates = list
      .filter((r) => r.id !== ret.id && sameStore(ret, r))
      .filter((r) => { const d = dayNum(r.purchaseDate); return retDay == null || d == null || (d <= retDay && retDay - d <= days); })
      .sort((a, b) => String(b.purchaseDate || "").localeCompare(String(a.purchaseDate || "")));
    for (const line of ret.lineItems || []) {
      if (!isReturnedLine(ret, line)) continue;
      const key = receiptItemKey(line);
      if (!key) continue;
      for (const r of candidates) {
        const hit = (r.lineItems || []).find((l) => isBoughtLine(r, l) && !returned.has(lineRef(r.id, l.id)) && receiptItemKey(l) === key);
        if (!hit) continue;
        returned.set(lineRef(r.id, hit.id), { receiptId: ret.id, lineId: line.id, date: ret.purchaseDate || "", store: ret.storeName || "" });
        origins.set(lineRef(ret.id, line.id), { receiptId: r.id, lineId: hit.id, budgetCategory: hit.budgetCategory || "", owedBy: hit.owedBy || "", date: r.purchaseDate || "", store: r.storeName || "" });
        break;
      }
    }
  }
  return { origins, returned };
}

// One receipt with its trace applied: a returned line takes its purchase's budget
// category (unless corrected by hand) and owner (unless it says already), and is
// marked `returnOf`; a bought line that came back is marked `returnedBy`. Pure;
// the same object when nothing changes.
export function applyReturnTrace(receipt, trace) {
  if (!receipt || !trace) return receipt;
  let changed = false;
  const lineItems = (receipt.lineItems || []).map((line) => {
    const ref = lineRef(receipt.id, line.id);
    const o = trace.origins.get(ref);
    const back = trace.returned.get(ref);
    if (!o && !back) return line;
    const next = { ...line };
    if (o) {
      next.returnOf = { receiptId: o.receiptId, lineId: o.lineId, date: o.date, store: o.store };
      if (o.budgetCategory && !line.userCorrected) next.budgetCategory = o.budgetCategory;
      if (o.owedBy && !line.owedBy) next.owedBy = o.owedBy;
    }
    if (back) next.returnedBy = back;
    changed = true;
    return next;
  });
  return changed ? { ...receipt, lineItems } : receipt;
}

// Older names, kept for callers and tests: one return receipt against the list.
export function returnLineOrigins(ret, receipts, opts) {
  const { origins } = traceReturns([...(receipts || []).filter((r) => r?.id !== ret?.id), ret], opts);
  const out = new Map();
  for (const line of ret?.lineItems || []) { const o = origins.get(lineRef(ret.id, line.id)); if (o) out.set(line.id, o); }
  return out;
}
export function withReturnOrigins(ret, receipts) {
  return applyReturnTrace(ret, traceReturns([...(receipts || []).filter((r) => r?.id !== ret?.id), ret]));
}
