// taxes/schedule-j.js — PURE: farm income averaging (Schedule J, §1301). A farmer may
// tax part of this year's farm income ("elected farm income") as if a third of it had
// been earned in each of the three years before, at those years' rates. Liv tries the
// whole range and keeps the election that saves the most; it's used only if it saves.
//
// Base years' tax uses that year's tax rate schedules (Schedule J instructions), on the
// taxable income from that year's return (Form 1040 line 15, or as refigured by an
// earlier Schedule J). The regular tax for the minimum tax is figured without Schedule J
// (§55(c)(2)), so the federal rules subtract the saving after AMT.
//
// Rate schedules: 2023 Rev. Proc. 2022-38; 2024 Rev. Proc. 2023-34; 2025 Rev. Proc.
// 2024-40 (taxes/check-past.js). Base years' capital gain rates aren't used (elected
// farm income is ordinary).

import { bracketTax, round2, clamp0, taxTableIncome, dollars } from "./engine.js";
import { PAST_TABLES } from "./check-past.js";

const B = (tops) => [...tops.map((t, i) => [t, [0.10, 0.12, 0.22, 0.24, 0.32, 0.35][i]]), [Infinity, 0.37]];
export const BASE_BRACKETS = Object.freeze({
  // 2022: Rev. Proc. 2021-45 (for a 2025 return's base years).
  2022: {
    single: B([10275, 41775, 89075, 170050, 215950, 539900]),
    mfj: B([20550, 83550, 178150, 340100, 431900, 647850]),
    mfs: B([10275, 41775, 89075, 170050, 215950, 323925]),
    hoh: B([14650, 55900, 89050, 170050, 215950, 539900]),
  },
  2023: {
    single: B([11000, 44725, 95375, 182100, 231250, 578125]),
    mfj: B([22000, 89450, 190750, 364200, 462500, 693750]),
    mfs: B([11000, 44725, 95375, 182100, 231250, 346875]),
    hoh: B([15700, 59850, 95350, 182100, 231250, 578100]),
  },
  2024: {
    single: B([11600, 47150, 100525, 191950, 243725, 609350]),
    mfj: B([23200, 94300, 201050, 383900, 487450, 731200]),
    mfs: B([11600, 47150, 100525, 191950, 243725, 365600]),
    hoh: B([16550, 63100, 100500, 191950, 243700, 609350]),
  },
  2025: PAST_TABLES[2025].federal.brackets,
});

const fs = (s) => (s === "qss" ? "mfj" : s);

// Tax on a base year's taxable income (negative counts as zero tax but still absorbs
// elected income, as on Schedule J lines 4/8/12).
export function baseYearTax(year, taxable, status) {
  const t = BASE_BRACKETS[year]?.[fs(status)] || BASE_BRACKETS[year]?.single;
  if (!t) return null;
  // Schedule J line 4/8/12: that year's Tax Table under $100,000 (its $50 rows), the
  // Tax Computation Worksheet above. A base year's capital gains rates aren't used —
  // Liv treats base-year income as ordinary (to confirm when it matters).
  const x = clamp0(taxable);
  return x < 100000 ? dollars(bracketTax(taxTableIncome(x), t)) : round2(bracketTax(x, t));
}

// → { elected, extra (base years' added tax), base: [{ year, before, after }] } for one amount.
export function baseYearsExtra(base, elected, status, year) {
  const years = [year - 3, year - 2, year - 1];
  let extra = 0;
  const rows = [];
  for (const y of years) {
    const b = base?.[y];
    if (b == null || b === "" || Number.isNaN(Number(b))) return null;
    const ti = Number(b);
    const before = baseYearTax(y, ti, status);
    const after = baseYearTax(y, ti + elected / 3, status);
    if (before == null || after == null) return null;
    extra += after - before;
    rows.push({ year: y, before, after });
  }
  return { elected, extra: round2(extra), base: rows };
}

// Best election: currentTax(remaining taxable income) + base years' extra, over 0..max.
// currentTax is a function of the elected amount (the federal rules pass their own tax).
export function bestElection({ base, status, year, max, currentTax, normalTax }) {
  if (!(max > 0)) return null;
  if (!baseYearsExtra(base, 0, status, year)) return null;
  let best = { elected: 0, tax: normalTax };
  const steps = 40;
  for (let i = 1; i <= steps; i++) {
    const e = round2(max * i / steps);
    const x = baseYearsExtra(base, e, status, year);
    const tax = currentTax(e) + x.extra;
    if (tax < best.tax - 0.5) best = { elected: e, tax: round2(tax), extra: x.extra, rows: x.base };
  }
  if (best.elected === 0) return { elected: 0, saving: 0 };
  return { elected: best.elected, tax: best.tax, saving: round2(normalTax - best.tax), baseExtra: best.extra, base: best.rows };
}
