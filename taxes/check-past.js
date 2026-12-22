// taxes/check-past.js — PURE: check a filed past return against its own numbers
// (TAX_DESIGN.md; the owner 2026-12-04: Liv should be accurate enough to file with — this
// tests Liv's reading of a real return and the tax math together).
//
// From the imported return's taxable income (and its qualified dividends / capital
// gain), Liv refigures the regular federal tax (Form 1040 line 16) and the Minnesota tax
// (M1 line 10) with that year's tables and compares them with what was filed. A match
// says the reading is right; a gap says either the reading or something unusual on the
// return (Form 8814, a lump-sum distribution, AMT…) needs a look.
//
// Tables: 2025 federal (Rev. Proc. 2024-40; OBBBA left 2025 brackets alone) and 2025
// Minnesota (Department of Revenue's 2025 brackets).

import { bracketTax, taxTableIncome, round2, dollars, clamp0 } from "./engine.js";

export const PAST_TABLES = Object.freeze({
  2025: {
    federal: {
      brackets: {
        single: [[11925, 0.10], [48475, 0.12], [103350, 0.22], [197300, 0.24], [250525, 0.32], [626350, 0.35], [Infinity, 0.37]],
        mfj: [[23850, 0.10], [96950, 0.12], [206700, 0.22], [394600, 0.24], [501050, 0.32], [751600, 0.35], [Infinity, 0.37]],
        mfs: [[11925, 0.10], [48475, 0.12], [103350, 0.22], [197300, 0.24], [250525, 0.32], [375800, 0.35], [Infinity, 0.37]],
        hoh: [[17000, 0.10], [64850, 0.12], [103350, 0.22], [197300, 0.24], [250500, 0.32], [626350, 0.35], [Infinity, 0.37]],
      },
      capGains: { single: [48350, 533400], mfj: [96700, 600050], mfs: [48350, 300000], hoh: [64750, 566700] },
    },
    minnesota: {
      brackets: {
        mfj: [[47620, 0.0535], [189180, 0.068], [330410, 0.0785], [Infinity, 0.0985]],
        mfs: [[23810, 0.0535], [94590, 0.068], [165205, 0.0785], [Infinity, 0.0985]],
        single: [[32570, 0.0535], [106990, 0.068], [198630, 0.0785], [Infinity, 0.0985]],
        hoh: [[40100, 0.0535], [161130, 0.068], [264050, 0.0785], [Infinity, 0.0985]],
      },
    },
  },
});

const fs = (s) => (s === "qss" ? "mfj" : s);

function federalTax(T, taxable, preferential, status) {
  const table = T.brackets[fs(status)];
  const ord = (x) => (x < 100000 ? dollars(bracketTax(taxTableIncome(x), table)) : round2(bracketTax(x, table)));
  const ti = clamp0(taxable);
  const pref = Math.min(clamp0(preferential), ti);
  if (pref <= 0) return ord(ti);
  const [zeroTop, fifteenTop] = T.capGains[fs(status)];
  const ordinaryPart = ti - pref;
  const atZero = Math.min(ti, zeroTop) - Math.min(ordinaryPart, zeroTop);
  const room15 = Math.min(ti, fifteenTop) - ordinaryPart - atZero;
  const at15 = Math.max(0, Math.min(pref - atZero, room15));
  const at20 = pref - atZero - at15;
  return round2(Math.min(ord(ordinaryPart) + at15 * 0.15 + at20 * 0.2, ord(ti)));
}

function minnesotaTaxFor(T, taxable, status) {
  const table = T.brackets[fs(status)];
  const x = clamp0(taxable);
  if (x < 90000) {
    if (x < 20) return 0;
    return dollars(bracketTax(x < 100 ? 60 : Math.floor(x / 100) * 100 + 50, table));
  }
  return dollars(bracketTax(x, table));
}

// reading: a filed-return reading (taxes/read.js "return"). → null when the year has
// no tables or the reading lacks what's needed;
// else { year, federal: { expected, filed, gap }, minnesota: { expected, filed, gap } | null }
export function checkFiledReturn(reading) {
  const year = reading?.taxYear;
  const T = PAST_TABLES[year];
  const L = reading?.lines || {};
  if (!T || !reading.filingStatus || !(L.taxableIncome >= 0)) return null;
  const pref = clamp0(L.qualifiedDividends) + clamp0(L.capitalGain);
  const expected = federalTax(T.federal, L.taxableIncome, pref, reading.filingStatus);
  const fed = L.tax > 0 || L.tax === 0 ? { expected, filed: L.tax, gap: round2(L.tax - expected) } : { expected, filed: null, gap: null };
  const mn = reading.minnesota && reading.minnesota.taxableIncome >= 0 && reading.minnesota.tax != null
    ? (() => { const e = minnesotaTaxFor(T.minnesota, reading.minnesota.taxableIncome, reading.filingStatus); return { expected: e, filed: reading.minnesota.tax, gap: round2(reading.minnesota.tax - e) }; })()
    : null;
  return { year, federal: fed, minnesota: mn };
}
