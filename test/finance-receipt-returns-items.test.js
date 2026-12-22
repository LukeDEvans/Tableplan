import { describe, it, expect } from "vitest";
import { scoreReceiptTxn, matchReceipts, receiptAutoSplit } from "../receipt-matcher.js";
import { receiptOnlyPurchases } from "../finance-evidence.js";
import { returnLineOrigins, withReturnOrigins, receiptItemKey, upcomingReturns } from "../receipt-returns.js";
import { financeOwedLedger } from "../finance-settle.js";

// The Costco return of 2026-11-21: a +117.93 credit beside a −215.21 charge.
const credit = { id: "credit", amount: 117.93, posted: "2026-11-21T12:00:00Z", description: "COSTCO WHSE #0377 SAINT LOUIS PMN" };
const charge = { id: "charge", amount: -215.21, posted: "2026-11-21T12:00:00Z", description: "COSTCO WHSE #0377 SAINT LOUIS PMN" };
const ret = { id: "r1", merchant: "Costco Wholesale", date: "2026-11-21", total: 117.93, isReturn: true, source: "scan" };

describe("return receipts match refunds", () => {
  it("a return fits the credit, not a charge", () => {
    expect(scoreReceiptTxn(ret, credit)?.confidence).toBe("sure");
    expect(scoreReceiptTxn(ret, { ...charge, amount: -117.93 })).toBeNull();
  });
  it("a purchase receipt never fits a credit", () => {
    expect(scoreReceiptTxn({ ...ret, isReturn: false }, credit)).toBeNull();
  });
  it("matchReceipts pairs the return with the credit", () => {
    expect(matchReceipts([ret], [charge, credit]).get("r1")?.txn.id).toBe("credit");
  });
  it("a waiting return row is a credit, and a sure refund hides it", () => {
    const now = Date.parse("2026-11-22T12:00:00Z");
    const alone = receiptOnlyPurchases([ret], [charge], { now });
    expect(alone.waiting[0].amount).toBe(117.93);
    expect(alone.waiting[0].isReturn).toBe(true);
    const fits = receiptOnlyPurchases([ret], [charge, credit], { now });
    expect(fits.waiting).toHaveLength(0);
    expect(fits.sure.get("r1")).toBe("credit");
  });
  it("auto-split works on a refund", () => {
    const r = { ...ret, items: [{ category: "a" }, { category: "b" }], portions: [{ label: "a", amount: 100 }, { label: "b", amount: 17.93 }] };
    expect(receiptAutoSplit(r, credit)).toEqual([{ label: "a", amount: 100 }, { label: "b", amount: 17.93 }]);
    expect(receiptAutoSplit(r, { ...charge, amount: -117.93 })).toBeNull();
  });
});

describe("returns traced item by item", () => {
  const line = (id, rawText, price, extra = {}) => ({ id, rawText, normalizedName: rawText, totalPrice: price, ...extra });
  const buy = {
    id: "buy", storeName: "Costco Wholesale", purchaseDate: "2026-11-02",
    lineItems: [
      line("b1", "2009186 CK MR JEAN", 22.99, { budgetCategory: "cat:clothes", owedBy: "jamie" }),
      line("b2", "2009186 CK MR JEAN", 22.99, { budgetCategory: "cat:clothes", owedBy: "jamie" }),
      line("b3", "2007721 DNSKNLEGGING", 12.99, { budgetCategory: "cat:kids" }),
    ],
  };
  const back = {
    id: "back", isReturn: true, storeName: "COSTCO WHSE", purchaseDate: "2026-11-21",
    lineItems: [
      line("r1", "2009186 CK MR JEAN", 22.99, { budgetCategory: "cat:wants" }),
      line("r2", "2009186 CK MR JEAN", 22.99, { budgetCategory: "cat:wants" }),
      line("r3", "2007721 DNSKNLEGGING", 12.99, { budgetCategory: "cat:wants", userCorrected: true }),
      line("r4", "0000397283 /2014295", -4),
    ],
  };
  it("keys on the printed item number", () => {
    expect(receiptItemKey({ rawText: "2009186 CK MR JEAN" })).toBe("#2009186");
    expect(receiptItemKey({ normalizedName: "Bananas" })).toBe("n:bananas");
  });
  it("each returned line finds its own purchased line", () => {
    const o = returnLineOrigins(back, [buy, back]);
    expect(o.get("r1").lineId).toBe("b1");
    expect(o.get("r2").lineId).toBe("b2");
    expect(o.get("r3").lineId).toBe("b3");
    expect(o.has("r4")).toBe(false);
  });
  it("ignores purchases after the return or at other stores", () => {
    expect(returnLineOrigins(back, [{ ...buy, purchaseDate: "2026-11-25" }]).size).toBe(0);
    expect(returnLineOrigins(back, [{ ...buy, storeName: "Target" }]).size).toBe(0);
  });
  it("takes the purchase's category and owner; a hand correction wins", () => {
    const out = withReturnOrigins(back, [buy, back]);
    expect(out.lineItems[0]).toMatchObject({ budgetCategory: "cat:clothes", owedBy: "jamie", returnOf: { receiptId: "buy", lineId: "b1" } });
    expect(out.lineItems[2].budgetCategory).toBe("cat:wants");
  });
  it("a returned personal item comes off what that person owes", () => {
    const receipts = [
      { id: "buy", items: [{ name: "Jean", price: 22.99, owedBy: "jamie" }] },
      { id: "back", isReturn: true, items: [{ name: "Jean", price: 22.99, owedBy: "jamie" }] },
    ];
    expect(financeOwedLedger({ receipts }).get("jamie").net).toBe(0);
  });
  it("owe portions on a refund reduce the balance", () => {
    const txns = [{ id: "t", label: "owe:jamie", amount: 22.99 }];
    const portionsOf = (t) => [{ label: t.label, amount: -t.amount }];
    expect(financeOwedLedger({ txns, portionsOf }).get("jamie").net).toBe(-22.99);
  });
  it("a return has no return-by reminder of its own", () => {
    expect(upcomingReturns([{ id: "x", isReturn: true, returnBy: "2026-12-10" }], new Date("2026-12-03")).returns).toHaveLength(0);
  });
});

import { createRequire } from "node:module";
describe("the reader flags returns", () => {
  it("a negative total or ret flag becomes isReturn with positive amounts", async () => {
    const require = createRequire(import.meta.url);
    const { receiptFromModel } = require("../netlify/functions/_receipt-extract.js");
    const r = receiptFromModel(JSON.stringify({ receipt: { merchant: "Amazon", date: "2026-11-30", total: -25, items: [{ name: "Mug", price: -25 }] } }), []);
    expect(r).toMatchObject({ isReturn: true, total: 25 });
    expect(r.items[0].price).toBe(25);
  });
});
