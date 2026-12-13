import { describe, it, expect } from "vitest";
import { deadlines, extensionAdvice, snapshotOf, amendedDifference, checks } from "../taxes/filing.js";
import { householdInputs } from "../taxes/facts.js";
import { computeOne } from "../taxes/return.js";

const run = (saved, status = "single") => { const { inputs } = householdInputs(saved, { filingStatus: status }); return { inputs, one: computeOne(inputs) }; };

describe("filing time", () => {
  it("deadlines and the extension payment", () => {
    expect(deadlines(2026).file).toBe("2027-04-15");
    expect(extensionAdvice({ federalNet: -1234.2, minnesotaNet: 300 })).toMatchObject({ federal: 1235, minnesota: 0, until: "2027-10-15" });
  });
  it("an amended return is the change since filing", () => {
    const before = run({ w2s: [{ wages: 60000, fedWithheld: 7000, stateWithheld: 3000 }] }).one;
    const snap = snapshotOf(before, { status: "single", date: new Date("2027-03-01T12:00:00Z") });
    expect(amendedDifference(snap, before).changed).toBe(false);
    // a forgotten $1,000 charity gift doesn't change a standard-deduction return much;
    // a forgotten W-2 does
    const after = run({ w2s: [{ wages: 60000, fedWithheld: 7000, stateWithheld: 3000 }, { wages: 5000, fedWithheld: 0 }] }).one;
    const d = amendedDifference(snap, after);
    expect(d.changed).toBe(true);
    expect(d.federal).toBeLessThan(0);
    expect(d.minnesota).toBeLessThan(0);
  });
  it("checks find the usual slips", () => {
    const { inputs, one } = run({ w2s: [{ employer: "Acme", wages: 1000, fedWithheld: 2000 }], dependents: [{ under17: true }] }, "hoh");
    const ids = checks({ facts: { dependents: [{ under17: true }] }, inputs, one, status: "hoh" }).map((c) => c.id);
    expect(ids).toContain("w2-withheld-0");
    expect(ids).toContain("dep-name-0");
    expect(ids).toContain("w2-mn-0");
  });
});

describe("Minnesota part of the year (M1NR)", () => {
  it("takes Minnesota's share of the tax", () => {
    const full = run({ w2s: [{ wages: 80000 }] }).one.minnesota.result;
    const part = run({ w2s: [{ wages: 80000 }], residency: { fullYear: false, mnIncome: 40000 } }).one.minnesota.result;
    expect(part.value("residencyRatio")).toBe(0.5);
    expect(part.value("tax")).toBe(Math.round(full.value("taxFullYear") / 2));
    expect(part.value("notCovered")).toContain("mnPartYear");
  });
});
