import { describe, it, expect } from "vitest";
import { reconcileReceipt, receiptLineProblems } from "../receipt-reconcile.js";

// The 2026-12-12 Target scan: a department heading took the first price and
// every price after it slid a row, ending with the LEGO set carrying the subtotal.
const slipped = {
  storeName: "Target", subtotal: 59.86, total: 58.93, tax: 2.06, discounts: 2.99,
  lineItems: [
    { rawText: "GROCERY NF $2.98", normalizedName: "Grocery", totalPrice: 2.98 },
    { rawText: "203600098 GG WATER 2 @ $1.49 ea $2.98", normalizedName: "GG Water", totalPrice: 2.98 },
    { rawText: "Bag Fee $23.99", normalizedName: "Bag Fee", totalPrice: 23.99 },
    { rawText: "204004711 LEGO 10913 T $59.86", normalizedName: "Lego 10913", totalPrice: 59.86 },
  ],
};
const correct = {
  storeName: "Target", subtotal: 59.86, total: 58.93, tax: 2.06, discounts: 2.99,
  lineItems: [2.98, 12, 4.99, 2.49, 3.39, 3.39, 3.79, 2.79, 0.05, 23.99]
    .map((p, i) => ({ rawText: `26102117${i} ITEM $${p}`, normalizedName: `Item ${i}`, totalPrice: p })),
};

describe("receiptLineProblems", () => {
  it("flags a department heading and an item priced at the subtotal", () => {
    const problems = receiptLineProblems(slipped);
    expect(problems.some((p) => p.includes("Grocery") && p.includes("heading"))).toBe(true);
    expect(problems.some((p) => p.includes("Lego") && p.includes("subtotal"))).toBe(true);
    expect(reconcileReceipt(slipped).ok).toBe(false);
  });
  it("passes the correctly paired receipt", () => {
    expect(receiptLineProblems(correct)).toEqual([]);
    expect(reconcileReceipt(correct).ok).toBe(true);
  });
  it("doesn't flag a lone item equal to the subtotal beside a free bag", () => {
    const r = { storeName: "Target", subtotal: 20, total: 21.8, tax: 1.8, lineItems: [
      { rawText: "204004711 LEGO $20.00", normalizedName: "Lego", totalPrice: 20 },
      { rawText: "004100019 TARGET BAG $0.00", normalizedName: "Bag", totalPrice: 0 },
    ] };
    expect(receiptLineProblems(r)).toEqual([]);
  });
  it("checks headings only on Target receipts", () => {
    const r = { storeName: "Corner Market", subtotal: 5, total: 5, lineItems: [{ rawText: "GROCERY $5.00", normalizedName: "Grocery", totalPrice: 5 }] };
    expect(receiptLineProblems(r)).toEqual([]);
  });
});
