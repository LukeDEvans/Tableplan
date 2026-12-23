// taxes/tax-forms.js — PURE: which tax form a document is (TAX_DESIGN.md §2 #4).
//
// Tax documents are filed into Household › Document › "Taxes <year>" on their own
// (owner, 2026-12-04: automatic, one notice, undo). This module only answers "is this
// a tax form, which one, for which year, from whom" from text the device already has:
// the words read from a scan, an email's subject / sender, an attachment's file name.
// No AI and nothing leaves the device here; a wrong guess costs one Undo.
//
// The tax year is the year the form reports on (a W-2 for 2026 arrives in January
// 2027). When the text names no year, a form seen January–April is for last year,
// otherwise this year.

// Federal information returns and Minnesota statements that feed a 1040 / M1.
// `strong` patterns are enough on their own; `weak` ones need the word "form",
// a tax year, or a second hint (they're short and easy to see in ordinary text).
export const TAX_FORMS = Object.freeze([
  { id: "W-2", label: "W-2 (wages)", strong: [/\bform\s*w-?2\b/i, /\bwage and tax statement\b/i, /\bw-?2\s*(?:form|statement)\b/i], weak: [/\bw-?2\b/i] },
  { id: "W-2G", label: "W-2G (gambling winnings)", strong: [/\bw-?2g\b/i, /\bcertain gambling winnings\b/i] },
  { id: "1099-INT", label: "1099-INT (interest)", strong: [/\b1099[\s-]*int\b/i, /\binterest income\b.{0,40}\b1099\b/i] },
  { id: "1099-DIV", label: "1099-DIV (dividends)", strong: [/\b1099[\s-]*div\b/i, /\bdividends and distributions\b/i] },
  { id: "1099-DA", label: "1099-DA (digital assets)", strong: [/\b1099[\s-]*da\b/i, /\bdigital asset proceeds\b/i] },
  { id: "1099-B", label: "1099-B (sales of investments)", strong: [/\b1099[\s-]*b\b/i, /\bproceeds from broker\b/i] },
  { id: "1099-R", label: "1099-R (retirement distributions)", strong: [/\b1099[\s-]*r\b/i, /\bdistributions from pensions\b/i] },
  { id: "1099-NEC", label: "1099-NEC (contract income)", strong: [/\b1099[\s-]*nec\b/i, /\bnonemployee compensation\b/i] },
  { id: "1099-PATR", label: "1099-PATR (co-op distributions)", strong: [/\b1099[\s-]*patr\b/i, /\bdistributions received from cooperatives\b/i] },
  { id: "1099-MISC", label: "1099-MISC", strong: [/\b1099[\s-]*misc\b/i] },
  { id: "1099-C", label: "1099-C (canceled debt)", strong: [/\b1099[\s-]*c\b/i, /\bcancellation of debt\b/i] },
  { id: "1099-K", label: "1099-K (payment apps)", strong: [/\b1099[\s-]*k\b/i, /\bpayment card and third party network\b/i] },
  { id: "1099-G", label: "1099-G (state refund / unemployment)", strong: [/\b1099[\s-]*g\b/i, /\bcertain government payments\b/i] },
  { id: "1099-SA", label: "1099-SA (HSA distributions)", strong: [/\b1099[\s-]*sa\b/i] },
  { id: "1099-Q", label: "1099-Q (529 / education distributions)", strong: [/\b1099[\s-]*q\b/i, /\bpayments from qualified education programs\b/i] },
  { id: "1099-SSA", label: "SSA-1099 (Social Security)", strong: [/\bssa[\s-]*1099\b/i, /\bsocial security benefit statement\b/i] },
  { id: "1099-composite", label: "Consolidated 1099", strong: [/\bconsolidated (?:form )?1099\b/i, /\bcomposite (?:form )?1099\b/i, /\b1099 composite\b/i] },
  { id: "1098", label: "1098 (mortgage interest)", strong: [/\bmortgage interest statement\b/i, /\bform\s*1098\b(?![\s-]*[te])/i], weak: [/\b1098\b(?![\s-]*[a-z])/i] },
  { id: "1098-T", label: "1098-T (tuition)", strong: [/\b1098[\s-]*t\b/i, /\btuition statement\b/i] },
  { id: "1098-E", label: "1098-E (student loan interest)", strong: [/\b1098[\s-]*e\b/i, /\bstudent loan interest statement\b/i] },
  { id: "5498", label: "5498 (IRA contributions)", strong: [/\bform\s*5498\b(?![\s-]*sa)/i, /\bira contribution information\b/i], weak: [/\b5498\b(?![\s-]*sa)/i] },
  { id: "5498-SA", label: "5498-SA (HSA contributions)", strong: [/\b5498[\s-]*sa\b/i] },
  { id: "1095-A", label: "1095-A (marketplace insurance)", strong: [/\b1095[\s-]*a\b/i, /\bhealth insurance marketplace statement\b/i] },
  { id: "1095-B", label: "1095-B/C (health coverage)", strong: [/\b1095[\s-]*[bc]\b/i] },
  { id: "K-1", label: "Schedule K-1", strong: [/\bschedule\s*k-?1\b/i, /\bpartner'?s share of income\b/i, /\bshareholder'?s share of income\b/i] },
  { id: "MN-CRP", label: "Minnesota CRP (rent paid)", strong: [/\bcertificate of rent paid\b/i, /\bform\s*crp\b/i] },
  { id: "MN-PTR", label: "Minnesota property tax statement", strong: [/\bproperty tax statement\b/i, /\bstatement of property taxes payable\b/i] },
  { id: "529-statement", label: "529 contribution statement", strong: [/\b529\b.{0,60}\b(?:annual|year-end|tax)\b.{0,30}\b(?:statement|summary)\b/i, /\bmnsaves\b|\bminnesota college savings plan\b/i] },
  { id: "childcare-statement", label: "Childcare statement", strong: [/\b(?:childcare|child care|daycare|day care|preschool)\b.{0,60}\b(?:tax|year-end|annual)\b.{0,30}\b(?:statement|receipt|summary)\b/i] },
  { id: "donation-statement", label: "Donation statement", strong: [/\b(?:contribution|giving|donation)s?\b.{0,40}\b(?:tax receipt|year-end statement|annual statement|giving statement)\b/i] },
  { id: "1040", label: "Filed return (1040)", strong: [/\bform\s*1040\b/i, /\bu\.?s\.? individual income tax return\b/i] },
  { id: "M1", label: "Filed return (Minnesota M1)", strong: [/\bform\s*m1\b/i, /\bminnesota individual income tax\b/i] },
]);

const BY_ID = new Map(TAX_FORMS.map((f) => [f.id, f]));
export const taxFormLabel = (id) => BY_ID.get(id)?.label || id || "";

// Words that mean the text is about taxes at all (the bar for a weak pattern).
const TAX_CONTEXT = /\b(?:tax(?:es)? (?:year|document|form|statement|return|information)|irs|internal revenue|form|copy [abc12]|recipient|payer|employer identification|federal income tax withheld)\b/i;
// Mail that only talks about a form ("your W-2 will be ready in January") isn't one.
const ANNOUNCE_ONLY = /\b(?:will be (?:available|ready|mailed)|coming soon|reminder to update|update your address|go paperless|elect electronic delivery)\b/i;
// A recipient copy ("this is important tax information") vs a blank form or instructions.
const INSTRUCTIONS = /\b(?:instructions for (?:form|recipient)|general instructions|future developments)\b/i;

const clean = (s) => String(s ?? "").replace(/[ \s]+/g, " ").trim();

// A tax year named in the text: "2026 Form W-2", "Tax year 2026", "W2_2026.pdf".
export function taxYearIn(text, { now = new Date() } = {}) {
  const t = String(text || "");
  const thisYear = (now instanceof Date ? now : new Date(now)).getFullYear();
  const ok = (y) => y >= 2000 && y <= thisYear + 1;
  const near = t.match(/\b(?:tax year|for (?:the )?year|year)\s*:?\s*(20\d{2})\b/i) || t.match(/\b(20\d{2})\s*(?:form\s*)?(?:w-?2|1099|1098|5498|1095|k-?1|crp|tax)/i) || t.match(/(?:w-?2|1099[a-z-]*|1098[a-z-]*|5498[a-z-]*)[\s_-]*(20\d{2})\b/i);
  if (near && ok(Number(near[1]))) return Number(near[1]);
  // Otherwise, the one plausible year the text names ("Wage and Tax Statement 2026").
  const years = [...new Set((t.match(/\b20\d{2}\b/g) || []).map(Number).filter(ok))];
  return years.length === 1 ? years[0] : null;
}

// The tax year when the text doesn't say: forms arrive January–April for the year
// before; anything else is this year's (a mid-year 1099-R, a closing statement).
export function defaultTaxYear(at = new Date()) {
  const d = at instanceof Date ? at : new Date(at);
  return d.getMonth() <= 3 ? d.getFullYear() - 1 : d.getFullYear();
}

// Who issued it, when the text makes that easy: "From: ADP <...>", "PAYER'S name".
export function issuerIn({ text = "", from = "" } = {}) {
  const sender = clean(from).replace(/<[^>]*>/g, "").replace(/["']/g, "").trim();
  if (sender && !/@/.test(sender) && !/\b(?:no-?reply|do not reply|notifications?)\b/i.test(sender)) return sender.slice(0, 60);
  const m = String(text || "").match(/\b(?:payer'?s|employer'?s|filer'?s|lender'?s|recipient\/lender'?s)\s+name[^\n]*\n\s*([^\n]{3,60})/i);
  return m ? clean(m[1]).slice(0, 60) : "";
}

// → { form, label, year, yearKnown, issuer, score } or null.
// text: words read from the pages; subject / from / filename: an email and its attachment.
export function recognizeTaxForm({ text = "", subject = "", from = "", filename = "" } = {}, { now = new Date() } = {}) {
  const body = String(text || "");
  const name = String(filename || "").replace(/[_]+/g, " ").replace(/\.[a-z0-9]{2,4}$/i, "");
  const all = `${subject}\n${name}\n${body}`;
  if (!clean(all)) return null;
  if (INSTRUCTIONS.test(body) && body.length < 4000 && !/\bcopy [bc12]\b/i.test(body)) return null;
  const context = TAX_CONTEXT.test(all) || taxYearIn(all, { now }) !== null;
  let best = null;
  for (const f of TAX_FORMS) {
    let score = 0;
    for (const re of f.strong) if (re.test(all)) score += 3;
    for (const re of f.weak || []) if (re.test(all) && context) score += 2;
    // The file name or the subject naming the form counts double: that's how
    // employers and banks send them.
    for (const re of [...f.strong, ...(f.weak || [])]) if (re.test(`${subject}\n${name}`)) { score += 2; break; }
    if (score > (best?.score || 0)) best = { form: f.id, score };
  }
  // A broker's consolidated 1099 names its parts (1099-DIV, 1099-B…); it's one document.
  if (best && TAX_FORMS.find((f) => f.id === "1099-composite").strong.some((re) => re.test(all))) best = { form: "1099-composite", score: Math.max(best.score, 3) };
  if (!best || best.score < 3) return null;
  // An email with no attachment text that only announces a form isn't the form.
  if (!body && !filename && ANNOUNCE_ONLY.test(subject)) return null;
  let year = taxYearIn(all, { now });
  // A Statement of Property Taxes Payable in 2027 goes with the 2026 return (Form
  // M1PR uses next year's statement), so it files under the year before the latest
  // year it names.
  if (best.form === "MN-PTR") {
    const thisYear = now.getFullYear();
    const years = (all.match(/\b20\d{2}\b/g) || []).map(Number).filter((y) => y >= 2000 && y <= thisYear + 1);
    year = years.length ? Math.max(...years) - 1 : null;
  }
  return {
    form: best.form,
    label: taxFormLabel(best.form),
    year: year ?? defaultTaxYear(now),
    yearKnown: year !== null,
    issuer: issuerIn({ text: body, from }),
    score: best.score,
  };
}

// Folders in Document are one level (no nesting), so a year's tax papers live in
// "Taxes <year>" in Household. Past filed returns go in the Safe, never here.
export const taxFolderName = (year) => `Taxes ${Number(year)}`;
export const isTaxFolderName = (name) => /^Taxes 20\d{2}$/.test(String(name || "").trim());
export const yearOfTaxFolder = (name) => (isTaxFolderName(name) ? Number(String(name).trim().slice(6)) : null);

// "W-2 · Acme Corp · 2026", "1099-INT · SoFi · 2026".
export function taxDocumentName(found) {
  if (!found) return "Tax document";
  const short = found.form === "1099-SSA" ? "SSA-1099" : found.form.replace(/-(statement)$/, "").replace(/^MN-/, "MN ");
  return [short, found.issuer, String(found.year)].filter(Boolean).join(" · ").slice(0, 120);
}

// Tags kept on the Document file so the Taxes page can find the year's papers by
// form without reading them again: ["tax", "tax:W-2", "tax-year:2026"].
export const taxDocumentTags = (found) => (found ? ["tax", `tax:${found.form}`, `tax-year:${found.year}`] : []);

// The other way: a Document file's tags → { form, year } or null.
export function taxFormFromTags(tags) {
  const list = Array.isArray(tags) ? tags : [];
  const form = list.find((t) => /^tax:/.test(t))?.slice(4);
  const year = Number(list.find((t) => /^tax-year:/.test(t))?.slice(9));
  return form ? { form, year: Number.isFinite(year) && year > 1999 ? year : null } : null;
}

// Filed returns (1040 / M1) are past returns: they hold SSNs for the whole family,
// so they go to the Safe through the past-return import, not into a Taxes folder.
export const isFiledReturn = (found) => found?.form === "1040" || found?.form === "M1";
