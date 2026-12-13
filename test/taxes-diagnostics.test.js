// The error check before filing (taxes/diagnostics.js).
import { describe, it, expect } from "vitest";
import { diagnose, readyToFile } from "../taxes/diagnostics.js";
import { householdInputs } from "../taxes/facts.js";
import { computeOne } from "../taxes/return.js";

const run = (facts, extra = {}) => {
  const { inputs } = householdInputs(facts, { filingStatus: "mfj" });
  const one = computeOne({ ...inputs, filingStatus: "mfj" });
  return diagnose({ facts, inputs, one, status: "mfj", ...extra });
};
const ids = (list, level) => list.filter((x) => !level || x.level === level).map((x) => x.id);

describe("error check", () => {
  const ok = { w2s: [{ owner: "taxpayer", wages: 60000, fedWithheld: 5000, stateWithheld: 2500, employer: "Hennepin Healthcare" }] };
  it("a plain return is ready, with notes for filing day", () => {
    const list = run(ok);
    expect(readyToFile(list)).toBe(true);
    expect(ids(list, "note")).toEqual(expect.arrayContaining(["ids", "ip-pin"]));
  });
  it("not choosing jointly or separately stops filing", () => {
    expect(ids(run(ok, { status: "undecided" }), "fix")).toContain("status");
  });
  it("advance premium credit without the 1095-A numbers", () => {
    const list = run({ ...ok, marketplace: { advance: 3000 } });
    expect(ids(list, "fix")).toContain("8962");
  });
  it("IRA contributions over the limit", () => {
    expect(ids(run({ ...ok, ira: { taxpayer: { traditional: 6000, roth: 3000 } } }), "fix")).toContain("ira-over-0");
  });
  it("qualified dividends over total dividends", () => {
    expect(ids(run({ ...ok, dividends: [{ payer: "Vanguard", ordinary: 100, qualified: 500 }] }), "fix")).toContain("div-0");
  });
  it("1099-NEC forms more than the business shows", () => {
    const list = run({ ...ok, businesses: [{ owner: "taxpayer", income: 5000, expenses: 100 }], bizForms: { a: { owner: "taxpayer", amount: 8000 } } });
    expect(ids(list, "check")).toContain("biz-forms-taxpayer");
  });
  it("two jobs over the Social Security wage base", () => {
    const list = run({ w2s: [{ owner: "spouse", wages: 120000, employer: "A" }, { owner: "spouse", wages: 90000, employer: "B" }] });
    expect(ids(list, "check")).toContain("ss-excess-spouse");
  });
  it("equipment not linked to anything", () => {
    const list = run({ ...ok, assets: [{ name: "Tractor", kind: "farmMachinery", cost: 50000, placed: "2026-04-01", activity: "" }] });
    expect(ids(list, "fix")).toContain("asset-0");
  });
  it("forms still expected, and last year's AGI for signing", () => {
    const list = run(ok, { waiting: [{ key: "w2:acme", form: "W-2", issuer: "Acme", late: true }], lastYear: { lines: { agi: 98765 } } });
    expect(ids(list, "check")).toContain("wait-w2:acme");
    expect(list.find((x) => x.id === "prior-agi").text).toMatch(/\$98,765/);
  });
  it("fix comes first", () => {
    const list = run(ok, { status: "undecided" });
    expect(list[0].level).toBe("fix");
  });
});
