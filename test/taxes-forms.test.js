import { describe, it, expect } from "vitest";
import { recognizeTaxForm, taxYearIn, defaultTaxYear, taxDocumentName, taxDocumentTags, taxFormFromTags, taxFolderName, yearOfTaxFolder, isFiledReturn } from "../taxes/tax-forms.js";
import { expectedDocuments, checklist, sameIssuer, allIn } from "../taxes/checklist.js";
import { maskText, unmaskText, maskDeep, hasUnmasked } from "../taxes/mask.js";

const JAN = new Date("2027-01-20T12:00:00");

describe("recognizeTaxForm", () => {
  it("reads a scanned W-2", () => {
    const text = "Form W-2 Wage and Tax Statement 2026\nEmployer's name, address\nAcme Corp\n1 Wages, tips, other compensation 84,000.00\n2 Federal income tax withheld 9,100.00\nCopy B";
    const f = recognizeTaxForm({ text }, { now: JAN });
    expect(f).toMatchObject({ form: "W-2", year: 2026, yearKnown: true });
  });
  it("tells 1099 kinds apart", () => {
    expect(recognizeTaxForm({ text: "2026 Form 1099-INT Interest Income Payer's name SoFi Bank" }, { now: JAN }).form).toBe("1099-INT");
    expect(recognizeTaxForm({ text: "Form 1099-DIV Dividends and Distributions 2026" }, { now: JAN }).form).toBe("1099-DIV");
    expect(recognizeTaxForm({ text: "2026 Consolidated Form 1099 Fidelity Investments 1099-DIV 1099-B" }, { now: JAN }).form).toBe("1099-composite");
    expect(recognizeTaxForm({ text: "Form 1098-T Tuition Statement 2026" }, { now: JAN }).form).toBe("1098-T");
    expect(recognizeTaxForm({ text: "Form 1098 Mortgage Interest Statement 2026 U.S. Bank" }, { now: JAN }).form).toBe("1098");
    expect(recognizeTaxForm({ text: "Form 5498-SA HSA, Archer MSA 2026" }, { now: JAN }).form).toBe("5498-SA");
  });
  it("uses an email attachment's file name and subject", () => {
    const f = recognizeTaxForm({ subject: "Your tax document is ready", from: "SoFi <no-reply@sofi.com>", filename: "1099-INT_2026.pdf" }, { now: JAN });
    expect(f).toMatchObject({ form: "1099-INT", year: 2026, issuer: "SoFi" });
  });
  it("ignores mail that only announces a form", () => {
    expect(recognizeTaxForm({ subject: "Your W-2 will be available in January" }, { now: JAN })).toBeNull();
  });
  it("needs tax context for a bare short number", () => {
    expect(recognizeTaxForm({ text: "Order 1098 shipped to you" }, { now: JAN })).toBeNull();
    expect(recognizeTaxForm({ text: "Grocery receipt total 12.40 thank you" }, { now: JAN })).toBeNull();
  });
  it("reads Minnesota statements", () => {
    expect(recognizeTaxForm({ text: "2026 Certificate of Rent Paid (CRP) Minnesota Department of Revenue" }, { now: JAN }).form).toBe("MN-CRP");
  });
  it("marks a filed return so it goes to the Safe", () => {
    const f = recognizeTaxForm({ text: "Form 1040 U.S. Individual Income Tax Return 2025 Filing status Married filing jointly" }, { now: JAN });
    expect(f.form).toBe("1040");
    expect(isFiledReturn(f)).toBe(true);
  });
  it("guesses the year from the season when the text has none", () => {
    expect(defaultTaxYear(new Date("2027-02-03"))).toBe(2026);
    expect(defaultTaxYear(new Date("2026-08-03"))).toBe(2026);
    expect(taxYearIn("W2_2026.pdf", { now: JAN })).toBe(2026);
    expect(taxYearIn("Tax year: 2026", { now: JAN })).toBe(2026);
    expect(taxYearIn("Call 2031 now", { now: JAN })).toBeNull();
  });
});

describe("names, tags, folders", () => {
  const f = { form: "W-2", issuer: "Acme Corp", year: 2026 };
  it("names and tags a file", () => {
    expect(taxDocumentName(f)).toBe("W-2 · Acme Corp · 2026");
    expect(taxDocumentTags(f)).toEqual(["tax", "tax:W-2", "tax-year:2026"]);
    expect(taxFormFromTags(taxDocumentTags(f))).toEqual({ form: "W-2", year: 2026 });
    expect(taxFormFromTags(["scan"])).toBeNull();
  });
  it("one folder per year", () => {
    expect(taxFolderName(2026)).toBe("Taxes 2026");
    expect(yearOfTaxFolder("Taxes 2026")).toBe(2026);
    expect(yearOfTaxFolder("Taxes")).toBeNull();
  });
});

describe("checklist", () => {
  const expected = expectedDocuments({
    fromReturn: [{ form: "W-2", issuer: "Acme Corp" }, { form: "W-2", issuer: "Hennepin Healthcare" }, { form: "1098", issuer: "U.S. Bank" }],
    lastYearDocs: [{ form: "1099-INT", issuer: "SoFi Bank" }, { form: "W-2", issuer: "ACME CORPORATION" }, { form: "1099-DIV", issuer: "Fidelity" }],
  });
  it("merges last year's papers with the return's", () => {
    expect(expected.filter((e) => e.form === "W-2")).toHaveLength(2);
    expect(sameIssuer("Acme Corp", "ACME CORPORATION")).toBe(true);
    expect(sameIssuer("SoFi Bank", "Ally")).toBe(false);
  });
  it("ticks off what arrived and flags what's late", () => {
    const list = checklist(expected, [{ form: "W-2", issuer: "Acme Corp" }, { form: "1099-composite", issuer: "Fidelity Investments" }, { form: "1095-B", issuer: "HealthPartners" }], { taxYear: 2026, today: "2027-02-05" });
    expect(list.arrived.map((a) => a.form).sort()).toEqual(["1099-DIV", "W-2"]);
    const w2 = list.waiting.find((w) => w.form === "W-2");
    expect(w2.issuer).toBe("Hennepin Healthcare");
    expect(w2.late).toBe(true);
    expect(list.extra.map((e) => e.form)).toEqual(["1095-B"]);
    expect(allIn(list)).toBe(false);
  });
  it("drops dismissed items", () => {
    const k = expected.find((e) => e.form === "1098").key;
    expect(expectedDocuments({ fromReturn: [{ form: "1098", issuer: "U.S. Bank" }], dismissed: [k] })).toHaveLength(0);
  });
});

describe("mask", () => {
  it("swaps SSNs and labelled account numbers, consistently", () => {
    const { text, map } = maskText("Employee SSN 123-45-6789. Spouse 987 65 4321. Again 123 45 6789.\nRouting number: 091000022 Account number 1234-5678-90");
    expect(text).not.toMatch(/6789|4321|091000022|5678/);
    expect(text).toMatch(/SSN-1.*SSN-2.*SSN-1/s);
    expect(text).toMatch(/ROUTING-1/);
    expect(text).toMatch(/ACCOUNT-1/);
    expect(hasUnmasked(text)).toBe(false);
    expect(unmaskText(text, map)).toContain("123-45-6789");
    expect(unmaskText("ROUTING-1", map)).toBe("091000022");
  });
  it("keeps partly hidden numbers and ordinary amounts", () => {
    const { text } = maskText("SSN: XXX-XX-6789 Wages 84,000.00 Box 2 9100.00");
    expect(text).toBe("SSN: XXX-XX-6789 Wages 84,000.00 Box 2 9100.00");
  });
  it("labelled nine digits and nested objects", () => {
    const { value, map } = maskDeep({ a: "Recipient's TIN 123456789", b: ["ssn 123-45-6789"] });
    expect(value.a).toBe("Recipient's TIN SSN-1");
    expect(value.b[0]).toBe("ssn SSN-1");
    expect(Object.keys(map)).toEqual(["SSN-1"]);
  });
});
