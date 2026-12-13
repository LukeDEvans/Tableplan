// Money outside the U.S. (taxes/foreign.js): FBAR, Form 8938, Schedule B part III, Form 3520.
import { describe, it, expect } from "vitest";
import { foreignChecks, foreignLines } from "../taxes/foreign.js";
import { householdInputs } from "../taxes/facts.js";
import { computeOne } from "../taxes/return.js";

describe("FBAR", () => {
  it("over $10,000 at any time, adding each account's highest value", () => {
    const c = foreignChecks({ accounts: [{ owner: "taxpayer", maxValue: 6000, yearEndValue: 500 }, { owner: "taxpayer", maxValue: 4500 }], filingStatus: "single" });
    expect(c.fbar.required).toBe(true);
    expect(c.fbar.people[0].total).toBe(10500);
    expect(c.scheduleBPart3).toBe(true);
  });
  it("$10,000 exactly isn't over", () => {
    expect(foreignChecks({ accounts: [{ maxValue: 10000 }], filingStatus: "single" }).fbar.required).toBe(false);
  });
  it("each owner of a joint account counts all of it; all joint → one filing", () => {
    const c = foreignChecks({ accounts: [{ owner: "joint", maxValue: 12000 }], filingStatus: "mfj" });
    expect(c.fbar.people.map((p) => p.required)).toEqual([true, true]);
    expect(c.fbar.oneJointFiling).toBe(true);
    expect(foreignLines(c).join(" ")).toMatch(/file one FBAR together/);
  });
});

describe("Form 8938", () => {
  it("joint: over $100,000 on Dec 31 or $150,000 any time", () => {
    expect(foreignChecks({ accounts: [{ owner: "joint", maxValue: 120000, yearEndValue: 90000 }], filingStatus: "mfj" }).form8938.required).toBe(false);
    expect(foreignChecks({ accounts: [{ owner: "joint", maxValue: 160000, yearEndValue: 90000 }], filingStatus: "mfj" }).form8938.required).toBe(true);
  });
  it("single: $50,000 / $75,000, other assets count too", () => {
    expect(foreignChecks({ accounts: [{ maxValue: 30000, yearEndValue: 30000 }], otherAssets: [{ yearEndValue: 25000 }], filingStatus: "single" }).form8938.required).toBe(true);
  });
});

describe("Form 3520 and what Liv doesn't prepare", () => {
  it("a foreign gift over $100,000", () => {
    expect(foreignChecks({ foreignGifts: 150000, filingStatus: "mfj" }).form3520).toBe(true);
  });
  it("nonresident, an estate or trust, and pay earned abroad are listed as not worked out", () => {
    const { inputs } = householdInputs({ w2s: [{ wages: 50000 }], residency: { nonresident: true }, fiduciary: true, foreignEarned: true }, { filingStatus: "single" });
    const nc = computeOne({ ...inputs, filingStatus: "single" }).federal.notCovered;
    expect(nc).toEqual(expect.arrayContaining(["nonresident", "fiduciaryReturn", "foreignEarned"]));
  });
});
