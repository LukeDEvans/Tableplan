import { describe, it, expect } from "vitest";
import { planning } from "../taxes/planning.js";
import { householdInputs } from "../taxes/facts.js";
import { computeOne } from "../taxes/return.js";

describe("planning ahead", () => {
  const { inputs } = householdInputs({ w2s: [{ wages: 60000, fedWithheld: 5000 }, { owner: "spouse", wages: 70000, fedWithheld: 7000 }], dependents: [{ name: "A", under17: true }] }, { filingStatus: "mfj" });
  const compute = (i) => { const r = computeOne({ ...i, filingStatus: "mfj" }); return typeof r.total === "number" ? r.total : null; };
  const one = computeOne({ ...inputs, filingStatus: "mfj" });
  const list = planning({ inputs, compute, standardDeduction: one.federal.result.value("standardDeduction"), itemizedNow: one.federal.result.value("itemizedDeductions") });
  const by = (id) => list.find((x) => x.id === id);
  it("another child helps (federal $2,200 child credit + Minnesota)", () => {
    expect(by("another-child").delta).toBeGreaterThanOrEqual(2200);
  });
  it("business profit and a raise cost tax", () => {
    expect(by("business").delta).toBeLessThan(0);
    expect(by("raise").delta).toBeLessThan(0);
    // $10,000 of profit costs more than $10,000 of wages would in income tax (SE tax on top)
    expect(-by("business").delta).toBeGreaterThan(1413);
  });
  it("a home: the break-even to itemize", () => {
    expect(by("home").text).toMatch(/\$[\d,]+ a year/);
  });
});
