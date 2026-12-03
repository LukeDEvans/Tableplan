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

// ── Returns, item by item (Luke, 2026-12-03) ────────────────────────────────
// A return receipt's lines are traced back to the purchase they came from, so a
// returned item comes off the same budget category and the same person it was
// charged to when it was bought. Warehouse and big-box receipts print an item
// number first ("2007721 DNSKNLEGGING"); that is the surest key. Otherwise the
// clean item name. Each purchased line is used once (two pairs of jeans bought,
// two returned → two different lines), most recent purchase first.
//
// receipts: normalized receipts (receipt-domain normalizeReceipt shape).
// → Map returnLineId → { receiptId, lineId, budgetCategory, owedBy, date }

export const RETURN_ORIGIN_DAYS = 180;
export function receiptItemKey(line) {
  const raw = String(line?.rawText || "").trim();
  const code = raw.match(/^0*(\d{4,})\b/);
  if (code) return `#${code[1]}`;
  const name = String(line?.normalizedName || raw).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return name ? `n:${name}` : "";
}
const dayNum = (d) => { const t = Date.parse(`${String(d || "").slice(0, 10)}T12:00:00`); return Number.isFinite(t) ? t / 86400000 : null; };

export function returnLineOrigins(ret, receipts, { days = RETURN_ORIGIN_DAYS } = {}) {
  const out = new Map();
  if (!ret?.isReturn) return out;
  const retDay = dayNum(ret.purchaseDate);
  const candidates = (receipts || [])
    .filter((r) => r && r.id !== ret.id && !r.isReturn)
    .filter((r) => (ret.storeId && r.storeId === ret.storeId) || receiptStoreMatches(ret.storeName, r.storeName))
    .filter((r) => { const d = dayNum(r.purchaseDate); return retDay == null || d == null || (d <= retDay && retDay - d <= days); })
    .sort((a, b) => String(b.purchaseDate || "").localeCompare(String(a.purchaseDate || "")));
  const used = new Set();
  for (const line of ret.lineItems || []) {
    if (!(Number(line?.totalPrice) > 0)) continue; // savings taken back follow their item via the receipt's own split
    const key = receiptItemKey(line);
    if (!key) continue;
    for (const r of candidates) {
      const hit = (r.lineItems || []).find((l) => !used.has(`${r.id}/${l.id}`) && Number(l.totalPrice) > 0 && receiptItemKey(l) === key);
      if (!hit) continue;
      used.add(`${r.id}/${hit.id}`);
      out.set(line.id, { receiptId: r.id, lineId: hit.id, budgetCategory: hit.budgetCategory || "", owedBy: hit.owedBy || "", date: r.purchaseDate || "" });
      break;
    }
  }
  return out;
}

// The return receipt with each traced line taking its purchase's decisions: the
// purchase's budget category (unless the return line was corrected by hand) and
// whose item it was (unless the return line already says). Pure; returns the
// same object when nothing changes.
export function withReturnOrigins(ret, receipts) {
  const origins = returnLineOrigins(ret, receipts);
  if (!origins.size) return ret;
  let changed = false;
  const lineItems = (ret.lineItems || []).map((line) => {
    const o = origins.get(line.id);
    if (!o) return line;
    const next = { ...line, returnOf: { receiptId: o.receiptId, lineId: o.lineId } };
    if (o.budgetCategory && !line.userCorrected) next.budgetCategory = o.budgetCategory;
    if (o.owedBy && !line.owedBy) next.owedBy = o.owedBy;
    changed = true;
    return next;
  });
  return changed ? { ...ret, lineItems } : ret;
}
