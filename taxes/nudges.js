// taxes/nudges.js — PURE: the few year-round tips (TAX_DESIGN.md §2 #7).
//
// The owner, 2026-12-04: a running estimate plus a few timely nudges — a mid-year
// withholding check and December's year-end moves — that can be turned off. Each tip
// is worked out by running the household's numbers again with one change, so it
// only appears when it's worth real money.
//
// nudges({ inputs, compute, today }) → [{ id, text }]
//   inputs:  engine inputs (taxes/facts.js householdInputs)
//   compute: (inputs) → total (refund positive, owed negative) — the chosen return
//   today:   Date

const money = (n) => `$${Math.round(Math.abs(n)).toLocaleString("en-US")}`;

export function nudges({ inputs, compute, today = new Date(), filingStatus = "mfj" }) {
  const out = [];
  const month = today.getMonth(); // 0 = January
  const base = compute(inputs);
  if (typeof base !== "number") return out;

  // December: the 529 before December 31 (Minnesota's subtraction or credit).
  if (month === 11) {
    const cap = filingStatus === "mfj" ? 3000 : 1500;
    const have = Number(inputs.mn?.contributions529) || 0;
    if (have < cap) {
      const more = cap - have;
      const after = compute({ ...inputs, mn: { ...(inputs.mn || {}), contributions529: cap } });
      const saved = typeof after === "number" ? after - base : 0;
      if (saved >= 25) out.push({ id: "529-december", text: `Putting ${money(more)} more into a 529 by December 31 would lower your Minnesota tax by about ${money(saved)}.` });
    }
  }

  // June–September: on track to owe a lot? Withholding can still catch up.
  if (month >= 5 && month <= 8 && base <= -1000) {
    const monthsLeft = 12 - month;
    out.push({ id: "withholding-midyear", text: `You're on track to owe about ${money(base)}. Raising withholding by about ${money(-base / monthsLeft)} a month (a new W-4) would cover it.` });
  }

  // January–April: a big refund means money held back all year.
  if (month <= 3 && base >= 3000) {
    out.push({ id: "refund-large", text: `A refund near ${money(base)} means about ${money(base / 12)} a month was withheld that you didn't need. A new W-4 could put it in your paychecks this year.` });
  }
  return out;
}
