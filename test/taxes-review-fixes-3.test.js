// Fixes from the review of PRs #417–#423 (ISSUES.md, 2026-12-05): the reviewer's probes.
import { describe, it, expect } from "vitest";
import { evaluate } from "../taxes/engine.js";
import { dictionary as fed } from "../taxes/rules/federal-2026.js";
import { computeReturns } from "../taxes/return.js";

describe("an IRA contribution is never both deducted and basis", () => {
  it("wages past the limit, business loss, conversion", () => {
    const r = evaluate(fed, { filingStatus: "mfj", taxpayer: { ssn: true }, spouse: { ssn: true }, dependents: [],
      w2s: [{ owner: "taxpayer", wages: 160000 }], businesses: [{ owner: "taxpayer", income: 0, expenses: 60000 }],
      iraContributions: [{ owner: "taxpayer", traditional: 7000, covered: true }],
      retirement: [{ owner: "taxpayer", ira: true, gross: 7000, taxable: 7000, code: "2" }], iraBasis: { taxpayer: { prior: 0, yearEndValue: 0 } } });
    const ded = r.value("iraDeduction");
    const basis = r.value("iraBasisUse").taxpayer.nontaxable;
    expect(ded + basis).toBeLessThanOrEqual(7000);
    expect(r.value("notCovered")).toContain("iraSameYearByWages");
  });
});

describe("equipment sale recapture counts as the farm's QBI", () => {
  it("adds the ordinary gain", () => {
    const i = (sold) => ({ filingStatus: "mfj", taxpayer: { ssn: true }, spouse: { ssn: true }, dependents: [], w2s: [],
      farms: [{ owner: "taxpayer", raised: 100000 }],
      assets: [{ kind: "equipment", cost: 100000, placed: "2024-03-01", method: "bonus", activity: "farm:0", ...(sold ? { sold: { date: "2026-06-01", price: 80000 } } : {}) }] });
    const a = evaluate(fed, i(false)); const b = evaluate(fed, i(true));
    const ord = b.value("otherGains");
    expect(ord).toBeGreaterThan(50000);
    expect(b.value("qbi") - a.value("qbi")).toBeGreaterThan(ord * 0.9);
  });
});

describe("separate returns: Form 8814 on one parent's return", () => {
  it("only the parent claiming the child", () => {
    const h = { filingStatus: "mfj", taxpayer: { ssn: true }, spouse: { ssn: true }, dependents: [{ name: "Kid", under17: true }],
      w2s: [{ owner: "taxpayer", wages: 50000 }, { owner: "spouse", wages: 50000 }],
      childInvestments: [{ name: "Kid", interest: 4000 }] };
    const r = computeReturns(h, { status: "mfs" });
    const t = r.separate.taxpayer;
    const s = r.separate.spouse;
    expect(t.federal.result.value("form8814").kids).toHaveLength(1);
    expect(s.federal.result.value("form8814").kids).toHaveLength(0);
  });
});

import { amendedDifference, snapshotOf } from "../taxes/filing.js";
describe("separate returns amend spouse by spouse", () => {
  it("a change that cancels out between spouses still needs amending", () => {
    const h = (a, b) => ({ filingStatus: "mfj", taxpayer: { ssn: true }, spouse: { ssn: true }, dependents: [],
      w2s: [{ owner: "taxpayer", wages: a, fedWithheld: 5000 }, { owner: "spouse", wages: b, fedWithheld: 5000 }] });
    const filed = snapshotOf(computeReturns(h(50000, 50000), { status: "mfs" }).separate, { status: "mfs" });
    const now = computeReturns(h(53000, 47000), { status: "mfs" }).separate;
    expect(amendedDifference(filed, now).changed).toBe(true);
  });
});

import { adoptFromLastYear } from "../taxes/carryovers.js";
import { depreciationFor } from "../taxes/depreciation.js";
describe("mid-quarter holds after an asset is sold", () => {
  it("next year keeps the decision", () => {
    const last = { assets: [
      { id: "a", kind: "equipment", cost: 10000, placed: "2025-02-01", activity: "business:0" },
      { id: "b", kind: "equipment", cost: 20000, placed: "2025-11-01", activity: "business:0", sold: { date: "2025-12-15", price: 15000 } },
      { id: "c", kind: "equipment", cost: 9000, placed: "2025-11-01", activity: "business:0", sold: { date: "2026-03-01", price: 5000 } },
    ], businesses: [{ name: "x" }] };
    const now = adoptFromLastYear({ businesses: [{ name: "x" }] }, last, 2027);
    // b (bought and sold in 2025) doesn't count: 9,000 of 19,000 in Q4 → mid-quarter.
    expect(now.assets.find((a) => a.id === "a").midQuarter).toBe(true);
    expect(depreciationFor(now.assets, 2027).rows.length).toBeGreaterThan(0);
  });
});

describe("QBI details", () => {
  const biz = (status, extra = {}) => evaluate(fed, { filingStatus: status, taxpayer: { ssn: true }, spouse: { ssn: true }, dependents: [{ name: "K", under17: true }], w2s: [{ owner: "taxpayer", wages: 400000 }], ...extra });
  it("a surviving spouse uses the single threshold", () => {
    const i = { businesses: [{ owner: "taxpayer", income: 100000, sstb: false }] };
    expect(biz("qss", i).value("qbiDeduction")).toBeLessThan(biz("mfj", i).value("qbiDeduction"));
  });
  it("a service business's loss above the range doesn't cut the others", () => {
    const one = biz("single", { businesses: [{ owner: "taxpayer", income: 100000, wagesPaid: 100000 }] }).value("qbiDeduction");
    const two = biz("single", { businesses: [{ owner: "taxpayer", income: 100000, wagesPaid: 100000 }, { owner: "taxpayer", income: 0, expenses: 50000, sstb: true }] });
    // The service loss still lowers income (and so the 20%-of-taxable-income cap may bite), but not the QBI.
    expect(two.value("qbiBusinesses").lossOut).toBe(0);
    expect(two.value("qbiBusinesses").list[0].net).toBeGreaterThan(90000);
    expect(one).toBeGreaterThan(0);
  });
});

describe("a carried adoption credit waits through a separate year", () => {
  it("carries on", () => {
    const r = evaluate(fed, { filingStatus: "mfs", taxpayer: { ssn: true }, dependents: [], w2s: [{ owner: "taxpayer", wages: 60000 }], carryovers: { adoption: 3000 } });
    expect(r.value("carryoversOut").adoption).toBe(3000);
  });
});
