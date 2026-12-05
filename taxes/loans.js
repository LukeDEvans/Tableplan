// taxes/loans.js — PURE: federal student loan payments by filing status
// (TAX_DESIGN.md, Luke 2026-12-04: "my wife is a resident pediatrician, so she has a
// lot of student loans").
//
// Filing separately can cost tax but lower an income-driven loan payment, because a
// separate return's AGI leaves the other spouse's income out. Liv shows both so the
// choice is made on the whole picture. Not tax law — Department of Education rules:
//
//  - RAP (Repayment Assistance Plan, OBBBA, from July 1, 2026): a share of AGI by tier —
//    $120 a year up to $10,000, then 1% for $10,000–$20,000 … 9% for $90,000–$100,000,
//    10% above (of the whole AGI); per month, less $50 for each dependent on the return,
//    never under $10. Joint filers use combined AGI (split by loan balance when both
//    spouses have loans); separate filers their own AGI and dependents.
//  - IBR (for loans from before July 2026): 10% of AGI over 150% of the poverty line for
//    the family size (15% for loans before July 2014), not more than the 10-year
//    standard payment (Liv doesn't know it unless typed). Poverty line: 2025 HHS
//    guideline ($15,650 + $5,500 a person, 48 states) — the one in use for 2026.

export const LOAN_RULES = Object.freeze({
  rap: { floorAgi: 10000, floorAnnual: 120, perDependent: 50, minMonthly: 10 },
  ibr: { povertyBase: 15650, povertyPerPerson: 5500, povertyMultiple: 1.5 },
});

export function rapMonthly({ agi, dependents = 0 }) {
  const R = LOAN_RULES.rap;
  const a = Math.max(0, Number(agi) || 0);
  let annual;
  if (a <= R.floorAgi) annual = R.floorAnnual;
  else annual = a * Math.min(10, Math.ceil(a / 10000) - 1 || 1) / 100;
  const monthly = annual / 12 - R.perDependent * Math.max(0, dependents);
  return Math.max(R.minMonthly, Math.round(monthly * 100) / 100);
}

export function ibrMonthly({ agi, familySize = 1, rate = 0.10, standardCap = null }) {
  const R = LOAN_RULES.ibr;
  const line = R.povertyMultiple * (R.povertyBase + R.povertyPerPerson * (Math.max(1, familySize) - 1));
  let m = Math.max(0, (Number(agi) || 0) - line) * rate / 12;
  if (standardCap != null && standardCap > 0) m = Math.min(m, standardCap);
  return Math.round(m * 100) / 100;
}

// The borrower's monthly payment on each filing choice.
//   loan: { owner, plan: "rap"|"ibr"|"ibrOld", balance, standardMonthly }
//   joint: { agi, dependents, familySize, balances: { taxpayer, spouse } }
//   separate: { agi, dependents, familySize } for the borrower's own return
export function paymentByStatus(loan, { joint, separate }) {
  const plan = loan.plan || "rap";
  const share = (() => {
    const b = joint.balances || {};
    const mine = Number(b[loan.owner]) || 0;
    const total = (Number(b.taxpayer) || 0) + (Number(b.spouse) || 0);
    return total > 0 && mine > 0 ? mine / total : 1;
  })();
  const pay = (inc) => (plan === "rap"
    ? rapMonthly({ agi: inc.agi * (inc.share ?? 1), dependents: inc.dependents })
    : ibrMonthly({ agi: inc.agi * (inc.share ?? 1), familySize: inc.familySize, rate: plan === "ibrOld" ? 0.15 : 0.10, standardCap: loan.standardMonthly }));
  return { joint: pay({ ...joint, share }), separate: pay({ ...separate, share: 1 }) };
}
