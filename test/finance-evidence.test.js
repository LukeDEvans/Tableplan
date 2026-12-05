import { describe, it, expect } from "vitest";
import {
  receiptOnlyPurchases, carryReceiptRowAnnotations, receiptRowId, isReceiptRowId, receiptIdFromRow,
  RECEIPT_WAIT_DAYS, RECEIPT_WAIT_DAYS_ONLINE, RECEIPT_ROW_MAX_AGE_DAYS,
} from "../finance-evidence.js";
import { unreadReceiptFromQueueItem, unreadReceiptsToAdd, isUnreadReceipt, applyScanResults, addToQueue, emptyQueue } from "../receipt-scan-queue.js";
import { receiptStatus } from "../receipt-matcher.js";

// FINANCE_EVIDENCE_DESIGN.md: a purchase is listed from its first evidence.
const NOW = Date.parse("2026-11-29T20:00:00-06:00");
const day = (offset) => new Date(NOW + offset * 86400000).toISOString().slice(0, 10);
const tj = (id, over = {}) => ({ id, merchant: "Trader Joe's", date: day(-1), total: 42.17, source: "scan", items: [], ...over });
const charge = (id, amount, posted, description = "TRADER JOE S #710 MINNEAPOLIS") => ({ id, amount, posted: `${posted}T12:00:00Z`, description, account: "U.S. Bank" });

describe("receipt-only purchases", () => {
  it("a receipt with no bank charge yet is a purchase that counts", () => {
    const { waiting, stale } = receiptOnlyPurchases([tj("a")], [], { now: NOW });
    expect(stale).toEqual([]);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ id: "rcpt:a", receiptId: "a", isReceiptOnly: true, amount: -42.17, description: "Trader Joe's", accountId: "receipt" });
  });

  it("gives way to the bank's charge once it fits (and says so when certain)", () => {
    const out = receiptOnlyPurchases([tj("a")], [charge("t1", -42.17, day(0))], { now: NOW });
    expect(out.waiting).toEqual([]);
    expect(out.sure.get("a")).toBe("t1");
  });

  it("a likely fit hides the row too (never counted twice), but isn't 'sure'", () => {
    const out = receiptOnlyPurchases([tj("a")], [charge("t1", -48, day(0))], { now: NOW }); // a tip written in
    expect(out.waiting).toEqual([]);
    expect(out.sure.has("a")).toBe(false);
  });

  it("never matches a receipt to another receipt's row", () => {
    const rowLike = { id: "rcpt:b", amount: -42.17, posted: `${day(-1)}T12:00:00`, description: "Trader Joe's" };
    expect(receiptOnlyPurchases([tj("a")], [rowLike], { now: NOW }).waiting).toHaveLength(1);
  });

  it("skips linked receipts, duplicates, and receipts too old for the window", () => {
    const list = [tj("linked", { financeTxnId: "t9" }), tj("dup"), tj("old", { date: day(-(RECEIPT_ROW_MAX_AGE_DAYS + 1)) })];
    expect(receiptOnlyPurchases(list, [], { now: NOW, duplicates: new Set(["dup"]) }).waiting).toEqual([]);
  });

  it("past the wait with no charge, it stops counting and asks (stale)", () => {
    const scan = tj("s", { date: day(-(RECEIPT_WAIT_DAYS + 2)) });
    const online = tj("o", { source: "email", date: day(-(RECEIPT_WAIT_DAYS + 2)) });
    const out = receiptOnlyPurchases([scan, online], [], { now: NOW });
    expect(out.stale.map((r) => r.receiptId)).toEqual(["s"]);
    expect(out.waiting.map((r) => r.receiptId)).toEqual(["o"]); // online orders get RECEIPT_WAIT_DAYS_ONLINE
    expect(RECEIPT_WAIT_DAYS_ONLINE).toBeGreaterThan(RECEIPT_WAIT_DAYS);
  });

  it("a receipt not read yet is listed with no amount", () => {
    const out = receiptOnlyPurchases([tj("u", { merchant: "", total: 0, unread: true })], [], { now: NOW });
    expect(out.waiting[0]).toMatchObject({ unread: true, amount: 0 });
    expect(Object.is(out.waiting[0].amount, -0)).toBe(false);
  });

  it("row ids round-trip", () => {
    expect(receiptRowId("x")).toBe("rcpt:x");
    expect(isReceiptRowId("rcpt:x")).toBe(true);
    expect(isReceiptRowId("t1")).toBe(false);
    expect(receiptIdFromRow("rcpt:x")).toBe("x");
  });
});

describe("decisions move from the receipt's row to its charge", () => {
  it("carries category, note, trip and tax tag once linked; the charge's own wins", () => {
    const state = {
      financeTxnLabels: { "rcpt:a": "cat:food:groceries", "rcpt:b": "cat:fun:booze", t2: "cat:home:stuff" },
      financeTxnNoteOverrides: { "rcpt:a": "Thanksgiving" },
      financeTxnTrip: { "rcpt:a": "trip-1" },
      financeTxnTax: { "rcpt:a": "medical" },
    };
    const moved = carryReceiptRowAnnotations(state, [{ id: "a", financeTxnId: "t1" }, { id: "b", financeTxnId: "t2" }]);
    expect(moved).toBe(true);
    expect(state.financeTxnLabels).toEqual({ t1: "cat:food:groceries", t2: "cat:home:stuff" });
    expect(state.financeTxnNoteOverrides).toEqual({ t1: "Thanksgiving" });
    expect(state.financeTxnTrip).toEqual({ t1: "trip-1" });
    expect(state.financeTxnTax).toEqual({ t1: "medical" });
  });

  it("carries on a certain match before the link is saved; never to another receipt row", () => {
    const state = { financeTxnLabels: { "rcpt:a": "cat:food:groceries" } };
    expect(carryReceiptRowAnnotations(state, [{ id: "a", financeTxnId: "rcpt:z" }])).toBe(false);
    expect(carryReceiptRowAnnotations(state, [{ id: "a" }], new Map([["a", "t1"]]))).toBe(true);
    expect(state.financeTxnLabels).toEqual({ t1: "cat:food:groceries" });
  });

  it("a return linked to the receipt's row points at the charge", () => {
    const state = { financeTxnLinks: { ret1: "rcpt:a" } };
    carryReceiptRowAnnotations(state, [{ id: "a", financeTxnId: "t1" }]);
    expect(state.financeTxnLinks).toEqual({ ret1: "t1" });
  });
});

describe("a failed read still makes a receipt", () => {
  const failed = { id: "3bbf761d-bfda-4159-a383-e03980d8fe20", state: "failed", at: "2026-11-29T05:08:28.000Z", error: "Could not process image", refs: [{ index: 0, hash: "h", cloud: { bucket: "reading-content", path: "u/h" } }], fileRef: "IMG_1.jpg" };

  it("an unread receipt dated the day it was scanned, with its photos", () => {
    const r = unreadReceiptFromQueueItem(failed, { scannedBy: "luke" });
    expect(r).toMatchObject({ id: failed.id, source: "scan", total: 0, scannedBy: "luke", imageRefs: failed.refs, extraction: { status: "unread" } });
    expect(r.purchaseDate).toMatch(/^2026-11-2[89]$/); // the scan's local day
    expect(isUnreadReceipt(r)).toBe(true);
    expect(receiptStatus({ unread: true, total: 0 })).toBe("unread");
  });

  it("only for failed items not already in the list or deleted", () => {
    let q = addToQueue(emptyQueue(), failed);
    q = addToQueue(q, { id: "b", state: "failed" });
    q = addToQueue(q, { id: "c", state: "sent" });
    q = addToQueue(q, { id: "d", state: "failed" });
    expect(unreadReceiptsToAdd(q, new Set(["b"]), new Set(["d"])).map((r) => r.id)).toEqual([failed.id]);
  });

  it("a finished read replaces the unread receipt", () => {
    const q = addToQueue(emptyQueue(), { ...failed, state: "sent" });
    const done = { id: failed.id, status: "done", receipt: { storeName: "Trader Joe's", total: 42.17 } };
    const out = applyScanResults(q, [done], { existingIds: new Set([failed.id]), unreadIds: new Set([failed.id]) });
    expect(out.imports).toEqual([{ scan: done, refs: failed.refs, replace: true }]);
    // …but a receipt someone already typed in by hand (no longer unread) is left alone.
    const kept = applyScanResults(q, [done], { existingIds: new Set([failed.id]) });
    expect(kept.imports).toEqual([]);
  });
});
describe("the page picked at Scan (Luke, 2026-12-05)", () => {
  it("an unread receipt from a scan sorted into Personal is a Personal purchase", () => {
    const at = "2026-12-05T18:00:00.000Z";
    expect(unreadReceiptFromQueueItem({ id: "r1", at, state: "failed", view: "personal" }).view).toBe("personal");
    expect(unreadReceiptFromQueueItem({ id: "r2", at, state: "failed" }).view).toBeUndefined();
    expect(unreadReceiptFromQueueItem({ id: "r3", at, state: "failed", view: "business" }).view).toBeUndefined();
  });
});
