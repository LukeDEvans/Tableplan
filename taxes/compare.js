// taxes/compare.js — PURE: Liv's return beside FreeTaxUSA's, line by line (TAX_DESIGN.md
// decision 12: Liv's return must match FreeTaxUSA before it's filed; the owner, 2026-12-06:
// "build the comparison screen").
//
// The lines are taxes/forms.js's (returnForms). What FreeTaxUSA shows is typed per line
// and kept in the year's facts as `freeTaxUsa: { <key>: amount }`, where the key comes
// from compareKey (letters, digits and "_" only — a saved path can't hold dots, and a
// key of digits alone would turn into an array). Separate returns keep each spouse's
// lines under their own prefix.

import { returnForms } from "./forms.js";

export const TOLERANCE = 1;   // forms are whole dollars; Liv keeps cents

export const compareKey = (form, line, who = "") => `${who ? `${who}_` : ""}k${String(form)}_${String(line)}`.replace(/[^A-Za-z0-9_]/g, "_");

const amount = (v) => (v === "" || v == null || Number.isNaN(Number(v)) ? null : Number(v));

// One return's forms (returnForms) and the typed amounts → rows and a summary.
export function compareForms(forms = [], entered = {}, { who = "", tolerance = TOLERANCE } = {}) {
  const rows = [];
  for (const f of forms || []) {
    const seen = {};
    for (const l of f.lines || []) {
      if (typeof l.value !== "number" && l.value != null) continue;      // text lines (names, choices) aren't compared
      // A line that repeats on a form (Form 4797 line 2, one per sale) gets _2, _3…
      seen[l.line] = (seen[l.line] || 0) + 1;
      const key = compareKey(f.form, seen[l.line] > 1 ? `${l.line}_${seen[l.line]}` : l.line, who);
      const liv = typeof l.value === "number" ? l.value : null;
      const theirs = amount(entered?.[key]);
      // A line Liv leaves blank counts as zero against a number typed for it.
      const diff = theirs == null ? null : Math.round(((liv ?? 0) - theirs) * 1e6) / 1e6;
      // Percents and rates are compared closely, not to the dollar.
      const tol = l.unit === "rate" ? 0.0001 : l.unit === "pct" ? 0.5 : tolerance;
      const st = theirs == null ? "open" : Math.abs(diff) < tol ? "match" : "differ";
      rows.push({ key, form: f.form, title: f.title, line: l.line, label: l.label, liv, theirs, diff, status: st, ...(l.unit ? { unit: l.unit } : {}) });
    }
  }
  const count = (s) => rows.filter((r) => r.status === s).length;
  return { rows, summary: { lines: rows.length, entered: rows.length - count("open"), matched: count("match"), differing: count("differ") } };
}

// The chosen return (computeReturns().chosen): one return, or a separate pair.
export function compareReturn(chosen, entered = {}, opts = {}) {
  if (!chosen) return null;
  const parts = chosen.federal ? [["", chosen]] : chosen.taxpayer && chosen.spouse ? [["t", chosen.taxpayer], ["s", chosen.spouse]] : [];
  if (!parts.length) return null;
  const out = parts.map(([who, one]) => ({ who, ...compareForms(returnForms(one), entered, { ...opts, who }) }));
  const add = (k) => out.reduce((t, p) => t + p.summary[k], 0);
  return { parts: out, summary: { lines: add("lines"), entered: add("entered"), matched: add("matched"), differing: add("differing") } };
}

// Short words for the summary line.
export function compareSummaryText(s) {
  if (!s || !s.entered) return "Type FreeTaxUSA's amounts next to Liv's to compare.";
  if (!s.differing) return `✓ All ${s.entered} line${s.entered === 1 ? "" : "s"} typed in match.`;
  return `${s.differing} of ${s.entered} line${s.entered === 1 ? "" : "s"} typed in differ from FreeTaxUSA.`;
}

// While the filing status is undecided, the comparison follows what has been typed:
// amounts under t_/s_ keys mean the owner is entering separate returns in FreeTaxUSA, other
// keys a joint one. Before anything is typed it follows the cheaper choice. Without this
// the rows switched (and typed amounts vanished) whenever the cheaper choice flipped.
export function compareTarget(result, entered = {}) {
  if (!result) return null;
  if (!(result.joint && result.separate)) return result.chosen || null;
  const typed = Object.keys(entered || {}).filter((k) => amount(entered[k]) != null);
  if (typed.some((k) => /^[ts]_/.test(k))) return result.separate;
  if (typed.length) return result.joint;
  return result.chosen;
}
