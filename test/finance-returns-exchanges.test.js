import { describe, it, expect } from "vitest";
import { traceReturns, applyReturnTrace, isReturnedLine } from "../receipt-returns.js";
import { splitFromLines } from "../finance-guess.js";
import { financeOwedLedger } from "../finance-settle.js";
import { normalizeReceipt, receiptForFinance } from "../receipt-domain.js";

const line = (id, rawText, totalPrice, extra = {}) => ({ id, rawText, normalizedName: rawText, totalPrice, ...extra });
const bought = {
  id: "buy", storeName: "Costco Wholesale", purchaseDate: "2026-11-02",
  lineItems: [
    line("b1", "2009186 CK MR JEAN", 22.99, { budgetCategory: "cat:clothes", owedBy: "jamie" }),
    line("b2", "1111111 TOWELS", 19.99, { budgetCategory: "cat:home" }),
  ],
};
// An exchange: jeans handed back (negative), a sweater bought, $4 savings.
const exchange = {
  id: "ex", storeName: "COSTCO WHSE", purchaseDate: "2026-11-20",
  lineItems: [
    line("x1", "2009186 CK MR JEAN", -22.99, { budgetCategory: "cat:wants" }),
    line("x2", "2222222 SWEATER", 29.99, { budgetCategory: "cat:clothes" }),
    line("x3", "0000397283 /2222222", -4, { category: "Savings", budgetCategory: "cat:clothes" }),
  ],
};

describe("exchanges", () => {
  it("a negative item on a purchase is a returned item; savings are not", () => {
    expect(isReturnedLine(exchange, exchange.lineItems[0])).toBe(true);
    expect(isReturnedLine(exchange, exchange.lineItems[2])).toBe(false);
  });
  it("the handed-back item traces to its purchase and takes its category and owner", () => {
    const trace = traceReturns([bought, exchange]);
    const ex = applyReturnTrace(exchange, trace);
    expect(ex.lineItems[0]).toMatchObject({ budgetCategory: "cat:clothes", owedBy: "jamie", returnOf: { receiptId: "buy", lineId: "b1" } });
    const buy = applyReturnTrace(bought, trace);
    expect(buy.lineItems[0].returnedBy).toMatchObject({ receiptId: "ex", lineId: "x1", date: "2026-11-20" });
    expect(buy.lineItems[1].returnedBy).toBeUndefined();
  });
  it("two return receipts never claim the same bought line", () => {
    const again = { ...exchange, id: "ex2", purchaseDate: "2026-11-25" };
    const { origins } = traceReturns([bought, exchange, again]);
    expect(origins.has("ex/x1")).toBe(true);
    expect(origins.has("ex2/x1")).toBe(false);
  });
  it("a line marked returned by hand isn't claimed by a return receipt", () => {
    const marked = { ...bought, lineItems: [{ ...bought.lineItems[0], returnedIn: "TRN-1" }, bought.lineItems[1]] };
    const { origins, returned } = traceReturns([marked, exchange]);
    expect(origins.has("ex/x1")).toBe(false);
    expect(returned.get("buy/b1")).toEqual({ txnId: "TRN-1" });
  });
  it("the split nets per category", () => {
    // jeans back (−22.99, clothes) + sweater (29.99, clothes) + towels-free; net 3.00 charged
    const portions = splitFromLines([
      { price: 29.99, label: "cat:clothes" },
      { price: -22.99, label: "cat:kids", opposite: true },
    ], 7.00);
    const byLabel = Object.fromEntries(portions.map((p) => [p.label, p.amount]));
    expect(byLabel["cat:clothes"]).toBeGreaterThan(0);
    expect(byLabel["cat:kids"]).toBeLessThan(0);
    expect(Math.round(portions.reduce((s, p) => s + p.amount, 0) * 100) / 100).toBe(7);
  });
  it("discounts without opposite are still absorbed", () => {
    expect(splitFromLines([{ price: 10, label: "a" }, { price: -2, label: "a" }], 8)).toEqual([{ label: "a", amount: 8 }]);
  });
  it("an exchange's handed-back personal item comes off what's owed; savings don't", () => {
    const receipts = [
      { id: "buy", items: [{ name: "Jean", price: 22.99, owedBy: "jamie" }] },
      { id: "ex", items: [{ name: "Jean", price: -22.99, owedBy: "jamie" }, { name: "Savings", price: -4, owedBy: "jamie", notItem: true }] },
    ];
    expect(financeOwedLedger({ receipts }).get("jamie").net).toBe(0);
  });
});

describe("receipt shape", () => {
  it("returnedIn and isReturn only appear when set", () => {
    const r = normalizeReceipt({ id: "r", storeName: "S", purchaseDate: "2026-11-01", total: 5, lineItems: [{ id: "l", rawText: "x", totalPrice: 5 }] });
    expect("isReturn" in r).toBe(false);
    expect("returnedIn" in r.lineItems[0]).toBe(false);
    const m = normalizeReceipt({ ...r, isReturn: true, lineItems: [{ ...r.lineItems[0], returnedIn: "TRN-9" }] });
    expect(m.isReturn).toBe(true);
    expect(m.lineItems[0].returnedIn).toBe("TRN-9");
  });
  it("Finance sees savings as not-items and the trace fields", () => {
    const trace = traceReturns([bought, exchange]);
    const f = receiptForFinance(normalizeReceipt(exchange));
    expect(f.items.find((i) => i.name.includes("0000397283")).notItem).toBe(true);
    const traced = receiptForFinance({ ...normalizeReceipt(exchange), lineItems: applyReturnTrace(normalizeReceipt(exchange), trace).lineItems });
    expect(traced.items[0].returnOf.receiptId).toBe("buy");
  });
});
