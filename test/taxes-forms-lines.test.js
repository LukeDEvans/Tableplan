import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { returnForms } from "../taxes/forms.js";
import { householdInputs } from "../taxes/facts.js";
import { computeOne } from "../taxes/return.js";
import { dictionary as fed } from "../taxes/rules/federal-2026.js";
import { dictionary as mn } from "../taxes/rules/minnesota-2026.js";

describe("the return line by line", () => {
  it("names only facts that exist", () => {
    const src = readFileSync(new URL("../taxes/forms.js", import.meta.url), "utf8");
    const fedPart = src.slice(src.indexOf("export function federalForms"), src.indexOf("export function minnesotaForms"));
    const mnPart = src.slice(src.indexOf("export function minnesotaForms"));
    const ids = (part) => [...part.matchAll(/\b(?:v|raw)\("([A-Za-z0-9]+)"\)/g)].map((m) => m[1]);
    for (const id of ids(fedPart)) expect(fed, id).toHaveProperty(id);
    for (const id of ids(mnPart)) expect(mn, id).toHaveProperty(id);
  });
  it("matches the engine and lists the forms that apply", () => {
    const one = computeOne(householdInputs({
      w2s: [{ wages: 90000, fedWithheld: 9000, stateWithheld: 4000 }],
      businesses: [{ name: "Photos", income: 20000, expenses: 5000 }],
      interest: [{ amount: 2000 }],
    }, { filingStatus: "single" }).inputs);
    const forms = returnForms(one);
    const names = forms.map((f) => f.form);
    expect(names).toEqual(expect.arrayContaining(["1040", "Schedule 1", "Schedule 2", "Schedule B", "Schedule C", "Schedule SE", "M1"]));
    const line = (form, no) => forms.find((f) => f.form === form).lines.find((l) => l.line === no).value;
    expect(line("1040", "11a")).toBe(one.federal.result.value("agi"));
    expect(line("1040", "24a")).toBe(one.federal.result.value("totalTax"));
    expect(line("Schedule C", "31")).toBe(15000);
    expect(line("M1", "9")).toBe(one.minnesota.result.value("taxableIncome"));
  });
});
