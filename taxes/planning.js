// taxes/planning.js — PURE: "what would change if…" (TAX_DESIGN.md; Luke 2026-12-04:
// "prepared to handle anything life throws at us" — more children, a home, his own
// business, his wife's raise once residency ends).
//
// Each scenario re-runs the household's numbers with one change, like the tips, and
// reports the difference in the refund (positive = more back / less owed). Nothing is
// invented: a scenario that needs a number the household hasn't given (a mortgage
// amount) is shown as a break-even instead.
//
// planning({ inputs, compute, filingStatus, standardDeduction, itemizedNow, kids })
//   compute(inputs) → total (refund positive) or null
//   → [{ id, text, delta? }]

const money = (n) => `$${Math.round(Math.abs(n)).toLocaleString("en-US")}`;

export function planning({ inputs, compute, standardDeduction = null, itemizedNow = null, newbornYearsWithAccount = [2025, 2026, 2027, 2028], year = 2026 }) {
  const out = [];
  const base = compute(inputs);
  if (typeof base !== "number") return out;
  const delta = (changed) => { const v = compute(changed); return typeof v === "number" ? Math.round(v - base) : null; };

  // Another child (under 17), then one in paid childcare too.
  const kid = { name: "New baby", qualifyingChild: true, mnChild: true, eitcChild: true, other: false };
  const more = delta({ ...inputs, dependents: [...(inputs.dependents || []), kid] });
  if (more != null) {
    const withCare = delta({ ...inputs, dependents: [...(inputs.dependents || []), { ...kid, careQualifying: true }], dependentCareExpenses: Math.max(Number(inputs.dependentCareExpenses) || 0, 0) + 6000 });
    out.push({ id: "another-child", delta: more, text: `Another child would change your taxes by about ${more >= 0 ? "+" : "−"}${money(more)}${withCare != null && withCare !== more ? ` (${withCare >= 0 ? "+" : "−"}${money(withCare)} with $6,000 of childcare)` : ""}. A baby born ${newbornYearsWithAccount[0]}–${newbornYearsWithAccount[newbornYearsWithAccount.length - 1]} can also get $1,000 from the government in a Trump account (Form 4547).` });
  }

  // Buying a home: itemizing starts to pay once mortgage interest + property tax
  // (with what's already itemizable) pass the standard deduction.
  if (inputs.mn?.housing?.type !== "own" && typeof standardDeduction === "number" && typeof itemizedNow === "number") {
    const gap = Math.max(0, standardDeduction - itemizedNow);
    out.push({ id: "home", text: `Once you own a home, itemizing beats the standard deduction when mortgage interest and property tax pass about ${money(gap)} a year (on top of what you can already itemize). Minnesota's Homestead Credit Refund replaces the renter's credit the year after.` });
  }

  // $10,000 of business profit (self-employment tax included).
  const biz = delta({ ...inputs, businesses: [...(inputs.businesses || []), { owner: "taxpayer", name: "New business", income: 10000, expenses: 0 }] });
  if (biz != null) out.push({ id: "business", delta: biz, text: `Each $10,000 of profit from a business of your own would cost about ${money(-biz)} in tax, self-employment tax included — about ${money(-biz / 4)} a quarter to set aside.` });

  // A raise for whoever earns more (or the spouse): $25,000 more wages.
  const w2s = inputs.w2s || [];
  if (w2s.length) {
    const top = w2s.reduce((a, w) => ((w.wages || 0) > (a.wages || 0) ? w : a), w2s[0]);
    const raised = w2s.map((w) => (w === top ? { ...w, wages: (w.wages || 0) + 25000, medicareWages: w.medicareWages != null ? w.medicareWages + 25000 : undefined } : w));
    const raise = delta({ ...inputs, w2s: raised });
    if (raise != null) out.push({ id: "raise", delta: raise, text: `$25,000 more pay${top.employer ? ` at ${top.employer}` : ""} would add about ${money(-raise)} in federal and Minnesota income tax (${Math.round((-raise / 25000) * 100)}% of it), before Social Security and Medicare.` });
  }
  return out;
}
