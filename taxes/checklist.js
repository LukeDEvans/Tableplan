// taxes/checklist.js — PURE: "Still waiting on" (TAX_DESIGN.md §2 #4).
//
// Many W-2s and 1099s never arrive as attachments; they wait on an employer's or a
// bank's website. So Liv keeps a list of what this year should bring, built from what
// came last year (the Taxes <year-1> folder) and from the facts read off last year's
// return (employers, banks, a mortgage lender), and ticks items off as documents are
// filed. Nothing here fetches anything.
//
// expected item: { key, form, issuer, why: "last-year" | "return" | "account" }
// filed doc:     { form, issuer, year }   (taxFormFromTags + the file's name)

// Usual latest arrival per form (IRS due dates to recipients, plus a few days' mail).
const DUE = {
  "W-2": "01-31", "W-2G": "01-31", "1099-INT": "01-31", "1099-DIV": "02-15", "1099-B": "02-15", "1099-R": "01-31",
  "1099-NEC": "01-31", "1099-PATR": "01-31", "1099-MISC": "01-31", "1099-K": "01-31", "1099-G": "01-31", "1099-SA": "01-31", "1099-Q": "01-31",
  "1099-SSA": "01-31", "1099-composite": "02-15", "1098": "01-31", "1098-T": "01-31", "1098-E": "01-31",
  "5498": "05-31", "5498-SA": "05-31", "1095-A": "01-31", "1095-B": "03-02", "K-1": "03-15", "MN-CRP": "01-31",
  "MN-PTR": "04-15", "529-statement": "01-31", "childcare-statement": "01-31", "donation-statement": "01-31",
};
export const expectedBy = (form, taxYear) => `${Number(taxYear) + 1}-${DUE[form] || "02-15"}`;

const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\b(inc|llc|corp|corporation|co|company|na|n a|bank|financial|services|the)\b/g, " ").replace(/\s+/g, " ").trim();
// Two issuer names are the same payer: one contains the other once the noise words go.
export function sameIssuer(a, b) {
  const x = norm(a); const y = norm(b);
  if (!x || !y) return !x && !y;
  return x === y || x.includes(y) || y.includes(x);
}

// A consolidated 1099 from a broker stands in for its INT / DIV / B.
const COVERED_BY = { "1099-INT": ["1099-composite"], "1099-DIV": ["1099-composite"], "1099-B": ["1099-composite"], "1099-MISC": ["1099-composite"] };
// Some forms only come in some years (a 1099-G only after a state refund; a 1099-R
// only with a distribution). They're listed but marked "maybe".
const MAYBE = new Set(["1099-G", "1099-R", "1099-SA", "1099-Q", "1099-B", "W-2G", "1099-K", "1099-MISC", "5498", "5498-SA"]);

const keyOf = (form, issuer) => `${form}|${norm(issuer)}`;

// What to expect this year: last year's filed papers plus what the return names.
// lastYearDocs: [{ form, issuer }]; fromReturn: [{ form, issuer }] (e.g. a W-2 per
// employer on last year's return); dismissed: keys the owner marked "not this year".
export function expectedDocuments({ lastYearDocs = [], fromReturn = [], dismissed = [] } = {}) {
  const out = new Map();
  const add = (d, why) => {
    if (!d?.form || d.form === "1040" || d.form === "M1") return;
    const k = keyOf(d.form, d.issuer);
    if (dismissed.includes(k)) return;
    const have = [...out.values()].find((e) => e.form === d.form && sameIssuer(e.issuer, d.issuer));
    if (have) { if (!have.issuer && d.issuer) have.issuer = d.issuer; return; }
    out.set(k, { key: k, form: d.form, issuer: d.issuer || "", why, maybe: MAYBE.has(d.form) });
  };
  for (const d of fromReturn) add(d, "return");
  for (const d of lastYearDocs) add(d, "last-year");
  return [...out.values()];
}

// expected × filed → { waiting: [...], arrived: [...], extra: [...] }.
// waiting items carry `late` once their usual date has passed (today: "YYYY-MM-DD").
export function checklist(expected, filed, { taxYear, today = "" } = {}) {
  const used = new Set();
  const arrived = [];
  const waiting = [];
  for (const e of expected) {
    const forms = [e.form, ...(COVERED_BY[e.form] || [])];
    const i = filed.findIndex((f, idx) => !used.has(idx) && forms.includes(f.form) && (!e.issuer || !f.issuer || sameIssuer(e.issuer, f.issuer)));
    if (i >= 0) {
      // A consolidated 1099 can cover several expected items from one broker.
      if (filed[i].form !== "1099-composite") used.add(i);
      arrived.push({ ...e, file: filed[i] });
    } else {
      const by = expectedBy(e.form, taxYear);
      waiting.push({ ...e, by, late: Boolean(today) && today > by });
    }
  }
  const extra = filed.filter((f, idx) => !used.has(idx) && !arrived.some((a) => a.file === f));
  waiting.sort((a, b) => Number(a.maybe) - Number(b.maybe) || a.by.localeCompare(b.by) || a.form.localeCompare(b.form));
  return { waiting, arrived, extra };
}

// Everything expected is in (the "maybe" forms don't hold it up).
export const allIn = (list) => list.waiting.every((w) => w.maybe);
