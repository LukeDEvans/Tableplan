// Liv beside FreeTaxUSA (taxes/compare.js).
import { describe, it, expect } from "vitest";
import { compareForms, compareReturn, compareKey, compareSummaryText, compareTarget } from "../taxes/compare.js";
import { householdInputs } from "../taxes/facts.js";
import { computeOne, computeReturns } from "../taxes/return.js";
import { diagnose } from "../taxes/diagnostics.js";
import { setPath } from "../taxes/facts.js";

const forms = [{ form: "1040", title: "Form 1040", lines: [{ line: "11", label: "AGI", value: 60000 }, { line: "15", label: "Taxable", value: 43900.4 }, { line: "37", label: "Owed", value: null }] }];

describe("compareForms", () => {
  it("matches within a dollar, flags the rest, leaves the untyped open", () => {
    const k = (l) => compareKey("1040", l);
    const r = compareForms(forms, { [k("11")]: 60000, [k("15")]: 43800, [k("37")]: 12 });
    expect(r.rows.map((x) => x.status)).toEqual(["match", "differ", "differ"]);
    expect(r.rows[1].diff).toBeCloseTo(100.4, 2);
    expect(r.rows[2].diff).toBe(-12);                // Liv's blank counts as 0
    expect(r.summary).toEqual({ lines: 3, entered: 3, matched: 1, differing: 2 });
    expect(compareForms(forms, {}).summary.entered).toBe(0);
  });
  it("keys are safe to save", () => {
    expect(compareKey("Schedule 1", "8z")).toBe("kSchedule_1_8z");
    expect(compareKey("1040", "11", "t")).toBe("t_k1040_11");
    expect(compareKey("M1", "1")).toMatch(/^[A-Za-z0-9_]+$/);
  });
  it("summary words", () => {
    expect(compareSummaryText({ entered: 2, differing: 0 })).toMatch(/All 2 lines/);
    expect(compareSummaryText({ entered: 3, differing: 1 })).toMatch(/1 of 3/);
  });
});

describe("a real return", () => {
  const { inputs } = householdInputs({ w2s: [{ wages: 60000, fedWithheld: 5000 }] }, { filingStatus: "single" });
  const one = computeOne(inputs);
  it("every line of every form can be compared, and a typed match shows", () => {
    const empty = compareReturn(one, {});
    expect(empty.summary.lines).toBeGreaterThan(10);
    const agi = empty.parts[0].rows.find((r) => r.form === "1040" && r.line === "11a");
    const r = compareReturn(one, { [agi.key]: agi.liv });
    expect(r.summary.matched).toBe(1);
  });
  it("a difference is something to fix before filing", () => {
    const agi = compareReturn(one, {}).parts[0].rows.find((r) => r.form === "1040" && r.line === "11a");
    const facts = { w2s: [{ wages: 60000 }], freeTaxUsa: { [agi.key]: agi.liv + 50 } };
    expect(diagnose({ facts, inputs, one, status: "single" }).some((c) => c.id === "freetaxusa" && c.level === "fix")).toBe(true);
  });
  it("the saved path keeps keys as an object, not a list", () => {
    const f = setPath({}, `freeTaxUsa.${compareKey("1040", "11")}`, 5);
    expect(Array.isArray(f.freeTaxUsa)).toBe(false);
  });
  it("separate returns compare each spouse's lines", () => {
    const h = { ...householdInputs({ w2s: [{ wages: 60000 }, { owner: "spouse", wages: 40000 }] }, { filingStatus: "mfj" }).inputs, filingStatus: "mfj" };
    const sep = computeReturns(h, { status: "mfs" }).separate;
    const r = compareReturn(sep, {});
    expect(r.parts.map((p) => p.who)).toEqual(["t", "s"]);
  });
});

describe("repeated lines", () => {
  it("two sales on Form 4797 get their own boxes", () => {
    const f = [{ form: "4797", title: "Form 4797", lines: [{ line: "2", label: "Sale A", value: 100 }, { line: "2", label: "Sale B", value: 200 }] }];
    const r = compareForms(f, {});
    expect(new Set(r.rows.map((x) => x.key)).size).toBe(2);
    expect(r.rows[1].key).toBe("k4797_2_2");
  });
});

describe("lines that aren't dollars, and the undecided status", () => {
  it("a percent or rate line keeps its unit and is compared closely", () => {
    const f = [{ form: "8962", title: "Form 8962", lines: [{ line: "5", label: "% of poverty line", value: 250, unit: "pct" }, { line: "7", label: "Applicable figure", value: 0.0412, unit: "rate" }] }];
    const k = (l) => compareKey("8962", l);
    const r = compareForms(f, { [k("5")]: 250, [k("7")]: 0.0421 });
    expect(r.rows.map((x) => [x.unit, x.status])).toEqual([["pct", "match"], ["rate", "differ"]]);
  });
  it("while undecided, the comparison follows what has been typed", () => {
    const result = { joint: { tag: "joint" }, separate: { tag: "separate" }, chosen: { tag: "joint" } };
    expect(compareTarget(result, {}).tag).toBe("joint");                                   // cheaper, nothing typed
    expect(compareTarget(result, { t_k1040_11: 50000 }).tag).toBe("separate");             // typing separate returns
    expect(compareTarget({ ...result, chosen: result.separate }, { k1040_11: 90000 }).tag).toBe("joint");
    expect(compareTarget({ chosen: { tag: "one" } }, { t_k1040_11: 1 }).tag).toBe("one");  // status decided
  });
});
