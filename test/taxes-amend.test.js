// Amended returns (taxes/amend.js): 1040-X / M1X columns from the filed snapshot.
import { describe, it, expect } from "vitest";
import { amendedReturns, amendBy } from "../taxes/amend.js";
import { snapshotOf } from "../taxes/filing.js";
import { computeOne } from "../taxes/return.js";

const base = (extra = {}) => ({ filingStatus: "mfj", taxpayer: { ssn: true }, spouse: { ssn: true }, dependents: [], w2s: [{ owner: "taxpayer", wages: 80000, fedWithheld: 7000, stateWithheld: 3500 }], ...extra });

describe("1040-X and M1X", () => {
  const filed = snapshotOf(computeOne(base()), { status: "mfj", date: new Date("2027-03-01T12:00:00Z") });
  it("the snapshot keeps every line the 1040-X shows", () => {
    expect(filed.federal).toMatchObject({ agi: 80000, withholding: 7000 });
    expect(typeof filed.federal.line16Tax).toBe("number");
    expect(typeof filed.minnesota.tax).toBe("number");
  });
  it("a forgotten 1099-INT: columns A, B, C and what's owed", () => {
    const now = snapshotOf(computeOne(base({ interest: [{ owner: "taxpayer", amount: 2000 }] })), { status: "mfj" });
    const x = amendedReturns(filed, now);
    const agi = x.federal.lines.find((l) => l.key === "agi");
    expect(agi).toMatchObject({ a: 80000, b: 2000, c: 82000 });
    expect(x.federal.needed).toBe(true);
    // 12% bracket: 2,000 × 12% = 240 more owed (the refund received comes back out)
    expect(x.federal.owe).toBeCloseTo(240, 0);
    expect(x.federal.refund).toBe(0);
    expect(x.minnesota.owe).toBeGreaterThan(0);
  });
  it("a missed credit: money comes back", () => {
    const now = snapshotOf(computeOne(base({ dependents: [{ name: "S", qualifyingChild: true, mnChild: true }] })), { status: "mfj" });
    const x = amendedReturns(filed, now);
    expect(x.federal.refund).toBeGreaterThan(1000);
  });
  it("an old snapshot with only the totals still works, marked partial", () => {
    const old = { status: "mfj", date: "2027-03-01", federal: { agi: 80000, taxableIncome: 47800, totalTax: filed.federal.totalTax, totalPayments: 7000, refund: filed.federal.refund, owed: filed.federal.owed }, minnesota: { ...filed.minnesota } };
    const now = snapshotOf(computeOne(base({ interest: [{ owner: "taxpayer", amount: 2000 }] })), { status: "mfj" });
    const x = amendedReturns(old, now);
    expect(x.partial).toBe(true);
    expect(x.federal.owe).toBeCloseTo(240, 0);
  });
  it("refund claims: 3 years from filing", () => {
    expect(amendBy("2027-03-01")).toBe("2030-03-01");
  });
});
