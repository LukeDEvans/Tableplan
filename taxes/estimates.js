// taxes/estimates.js — PURE: paying during the year (TAX_DESIGN.md item 3).
//
// - underpaymentPenalty: Form 2210 / Minnesota Schedule M15, regular method. Each of
//   the four installments is a quarter of the required annual payment — the smaller of
//   90% of this year's tax and 100% of last year's (110% when last year's AGI was over
//   $150,000, $75,000 married separately). Withholding counts as paid evenly on the four
//   due dates (the forms' default); estimated payments are taken as paid in equal parts
//   on the due dates unless dated. The penalty is the day-by-day shortfall times the
//   rate for that day, through the return's due date — which equals the forms' "apply
//   each payment to the earliest underpayment" rule because the rate is the same for
//   every dollar on a given day.
//   Farmers (two-thirds of gross income from farming — Form 2210-F, M15): one payment,
//   due January 15, of the smaller of 66⅔% of this year's tax and 100% of last year's;
//   filing and paying everything by March 1 means no penalty at all.
// - nextYearEstimates: quarterly payments that meet the 100% / 110% safe harbor.
// - w4Extra: extra withholding per paycheck to land near zero.
//
// Rates (to update each year with the rules task):
//   federal (§6621, per quarter): 2026 Q1 7%, Q2–Q4 6%; 2027 Q1 8% (Rev. Rul. 2026-25);
//   2027 Q2 not out yet — 8% assumed.
//   Minnesota (270C.40, per calendar year): 2026 7%; 2027 not out yet — 7% assumed.

export const ESTIMATE_RULES = Object.freeze({
  // 2025: IRS underpayment rate 7% all year (and Q1 2026); Minnesota 8% for 2025, 7% for
  // 2026. Second-quarter due date moved to Monday, June 16, 2025.
  2025: {
    due: ["2025-04-15", "2025-06-16", "2025-09-15", "2026-01-15"],
    returnDue: "2026-04-15",
    federal: { floor: 1000, rates: [["2025-01-01", 0.07], ["2026-01-01", 0.07], ["2026-04-01", 0.06]] },
    minnesota: { floor: 500, rates: [["2025-01-01", 0.08], ["2026-01-01", 0.07]] },
    highAgi: { other: 150000, mfs: 75000 },
    nextDue: ["2026-04-15", "2026-06-15", "2026-09-15", "2027-01-15"],
  },
  2026: {
    due: ["2026-04-15", "2026-06-15", "2026-09-15", "2027-01-15"],
    returnDue: "2027-04-15",
    // IRS underpayment rate (irs.gov Quarterly interest rates, checked 2026-12-15): 7% Q1,
    // 6% Q2, 7% Q3 (Rev. Rul. 2026-10) and Q4 2026, 8% Q1 2027; Q2 2027 isn't out yet
    // (8% assumed — the January task checks it).
    federal: { floor: 1000, rates: [["2026-01-01", 0.07], ["2026-04-01", 0.06], ["2026-07-01", 0.07], ["2027-01-01", 0.08], ["2027-04-01", 0.08]] },
    // Minnesota: 7% for 2026 and 2027 (Penalties and Interest for Individuals).
    minnesota: { floor: 500, rates: [["2026-01-01", 0.07], ["2027-01-01", 0.07]] },
    highAgi: { other: 150000, mfs: 75000 },
    nextDue: ["2027-04-15", "2027-06-15", "2027-09-15", "2028-01-18"],
  },
});

// Any year: its own entry, or one built from the calendar with the nearest year's rates
// (a weekend due date moves to Monday; the yearly rules task adds the real entry).
const weekday = (y, m, d) => {
  const dt = new Date(Date.UTC(y, m - 1, d)); const w = dt.getUTCDay();
  if (w === 6) dt.setUTCDate(d + 2); if (w === 0) dt.setUTCDate(d + 1);
  // Martin Luther King Jr. Day (the third Monday of January) isn't a business day.
  if (m === 1 && dt.getUTCDay() === 1 && dt.getUTCDate() >= 15 && dt.getUTCDate() <= 21) dt.setUTCDate(dt.getUTCDate() + 1);
  return dt.toISOString().slice(0, 10);
};
const quarters = (y) => [weekday(y, 4, 15), weekday(y, 6, 15), weekday(y, 9, 15), weekday(y + 1, 1, 15)];
export function estimateRules(year) {
  const y = Number(year) || 2026;
  if (ESTIMATE_RULES[y]) return ESTIMATE_RULES[y];
  const known = Object.keys(ESTIMATE_RULES).map(Number).sort((a, b) => a - b);
  const near = ESTIMATE_RULES[y > known[known.length - 1] ? known[known.length - 1] : known[0]];
  return { ...near, due: quarters(y), returnDue: weekday(y + 1, 4, 15), nextDue: quarters(y + 1) };
}

const DAY = 86400000;
const t = (iso) => Date.parse(`${iso}T00:00:00Z`);
const r2 = (n) => Math.round(n * 100) / 100;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

// Required annual payment: the smaller of 90% now and 100%/110% of last year.
export function requiredAnnualPayment({ tax, priorTax, priorAgi, filingStatus, year = 2026, farmer = false }) {
  const R = estimateRules(year);
  const ninety = (farmer ? 2 / 3 : 0.9) * Math.max(0, tax);
  if (farmer) return r2(priorTax == null || !Number.isFinite(Number(priorTax)) ? ninety : Math.min(ninety, Math.max(0, priorTax)));
  if (priorTax == null || !Number.isFinite(Number(priorTax))) return r2(ninety);
  const high = Number(priorAgi) > (filingStatus === "mfs" ? R.highAgi.mfs : R.highAgi.other);
  return r2(Math.min(ninety, Math.max(0, priorTax) * (high ? 1.1 : 1)));
}

// { penalty, required, shortBy, reason } — reason when there's none: "under-floor",
// "safe-harbor", "no-tax".
export function underpaymentPenalty({ jurisdiction = "federal", tax, withholding = 0, estimated = 0, estimatedDated = null, priorTax = null, priorAgi = null, filingStatus = "mfj", year = 2026, farmer = false }) {
  const R = estimateRules(year);
  const J = R[jurisdiction];
  if (!J) throw new Error(`taxes: no ${jurisdiction} estimate rules for ${year}`);
  const paidAll = withholding + (estimatedDated ? estimatedDated.reduce((s, p) => s + (Number(p.amount) || 0), 0) : estimated);
  if (tax <= 0) return { penalty: 0, required: 0, shortBy: 0, reason: "no-tax" };
  if (tax - paidAll < J.floor) return { penalty: 0, required: 0, shortBy: 0, reason: "under-floor" };
  const required = requiredAnnualPayment({ tax, priorTax, priorAgi, filingStatus, year, farmer });
  if (paidAll >= required && required <= 0) return { penalty: 0, required, shortBy: 0, reason: "safe-harbor" };
  // Cumulative required and paid, by date (farmers: one installment, January 15).
  const events = [];
  const due = farmer ? [R.due[3]] : R.due;
  due.forEach((d) => { events.push({ at: t(d), req: required / due.length, paid: withholding / due.length }); });
  if (estimatedDated) for (const p of estimatedDated) events.push({ at: t(p.date), req: 0, paid: Number(p.amount) || 0 });
  else due.forEach((d) => events.push({ at: t(d), req: 0, paid: estimated / due.length }));
  events.sort((a, b) => a.at - b.at);
  const end = t(R.returnDue);
  const rateOn = (ms) => { let r = 0; for (const [from, rate] of J.rates) if (ms >= t(from)) r = rate; return r; };
  let req = 0; let paid = 0; let i = 0; let penalty = 0;
  for (let day = events[0].at; day < end; day += DAY) {
    while (i < events.length && events[i].at <= day) { req += events[i].req; paid += events[i].paid; i++; }
    const short = req - paid;
    if (short > 0) penalty += short * rateOn(day) / 365;
  }
  const shortBy = r2(Math.max(0, required - paidAll));
  if (penalty < 0.5) return { penalty: 0, required, shortBy, reason: "safe-harbor" };
  return { penalty: Math.round(penalty), required, shortBy, ...(farmer ? { farmer: true } : {}) };
}

// Next year's quarterly payments to be safe: 100% (110% over $150k AGI) of this year's
// tax, less the withholding expected (this year's, unless given).
export function nextYearEstimates({ tax, agi, withholding, filingStatus = "mfj", year = 2026 }) {
  const R = estimateRules(year);
  const high = agi > (filingStatus === "mfs" ? R.highAgi.mfs : R.highAgi.other);
  const target = Math.max(0, tax) * (high ? 1.1 : 1);
  const need = Math.max(0, target - withholding);
  const each = Math.ceil(need / 4);
  return { target: r2(target), each, dates: R.nextDue, rate: high ? 1.1 : 1 };
}

// Extra (positive) or less (negative) withholding per paycheck to end near zero.
export function w4Extra({ net, paychecksLeft }) {
  const n = Math.max(1, Math.floor(paychecksLeft || 0));
  if (!Number.isFinite(net)) return null;
  return Math.round(-net / n);
}

// Paychecks left in the year from today, by pay frequency.
export function paychecksLeft(today, frequency = "biweekly") {
  const per = { weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12 }[frequency] || 26;
  const end = Date.UTC(today.getUTCFullYear(), 11, 31);
  const start = Date.UTC(today.getUTCFullYear(), 0, 1);
  const left = (end - Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())) / (end - start);
  return Math.max(0, Math.floor(per * left));
}

export { iso as isoDate };

// Everything the "Paying during the year" card shows, for one return (computeOne's
// shape). prior: { federalTax, agi, mnTax } from last year's return or typed; null
// leaves only the 90% test.
export function payingDuringYear(one, { prior = null, filingStatus = "mfj", today = new Date(), frequency = "biweekly", estimatedFederal = 0, estimatedMN = 0, datedFederal = null, datedMN = null, year = 2026 } = {}) {
  const f = one?.federal?.result; const m = one?.minnesota?.result;
  if (!f || !m) return null;
  const v = (r, id) => { const x = r.value(id); return typeof x === "number" ? x : 0; };
  // Form 2210 line 1–3: tax after credits plus other taxes, less refundable credits.
  const fedTax = v(f, "totalTax") - v(f, "earnedIncomeCredit") - v(f, "additionalChildCredit") - v(f, "aotcRefundable") - v(f, "netPremiumTaxCredit") - v(f, "adoptionRefundable");
  const fedWith = v(f, "withholding");
  // M15 line 1–2: M1 tax, less refundable credits.
  const mnTax = v(m, "totalTax") - v(m, "refundableCredits");
  const mnWith = v(m, "mnWithholding");
  const farmer = (() => { try { return v(f, "farmGrossShare") >= 2 / 3; } catch { return false; } })();
  const federal = underpaymentPenalty({ jurisdiction: "federal", tax: fedTax, withholding: fedWith, estimated: estimatedFederal, estimatedDated: datedFederal, priorTax: prior?.federalTax ?? null, priorAgi: prior?.agi ?? null, filingStatus, year, farmer });
  const minnesota = underpaymentPenalty({ jurisdiction: "minnesota", tax: mnTax, withholding: mnWith, estimated: estimatedMN, estimatedDated: datedMN, priorTax: prior?.mnTax ?? null, priorAgi: prior?.agi ?? null, filingStatus, year, farmer });
  const paychecks = paychecksLeft(today, frequency);
  const fedNet = typeof one.federal.net === "number" ? one.federal.net : null;
  const mnNet = typeof one.minnesota.net === "number" ? one.minnesota.net : null;
  const w4 = today.getUTCFullYear() === year && paychecks >= 1
    ? { paychecks, federal: fedNet == null ? null : w4Extra({ net: fedNet, paychecksLeft: paychecks }), minnesota: mnNet == null ? null : w4Extra({ net: mnNet, paychecksLeft: paychecks }) }
    : null;
  const agi = v(f, "agi");
  const next = {
    federal: nextYearEstimates({ tax: fedTax, agi, withholding: fedWith, filingStatus, year }),
    minnesota: nextYearEstimates({ tax: mnTax, agi, withholding: mnWith, filingStatus, year }),
  };
  // Self-employed (no withholding on that income): the next quarterly payment due, so
  // the screen can say what to send and when.
  const R = estimateRules(year);
  const upcoming = (farmer ? [R?.due?.[3]].filter(Boolean) : R?.due || []).filter((d) => Date.parse(`${d}T23:59:59Z`) >= today.getTime());
  let installment = null;
  if (upcoming.length && (v(f, "seTax") > 0 || v(f, "businessIncome") > 0 || farmer)) {
    const estPaid = datedFederal ? datedFederal.reduce((t, p) => t + (Number(p.amount) || 0), 0) : estimatedFederal;
    const need = requiredAnnualPayment({ tax: fedTax, priorTax: prior?.federalTax ?? null, priorAgi: prior?.agi ?? null, filingStatus, year, farmer });
    // Withholding counts as spread over the year; the remaining installments cover the rest.
    const each = Math.max(0, Math.ceil((need - fedWith - estPaid) / upcoming.length));
    if (each > 0) installment = { date: upcoming[0], amount: each, ...(farmer ? { farmer: true } : {}) };
  }
  return { federal, minnesota, w4, next, installment, farmer, fedTax: r2(fedTax), mnTax: r2(mnTax) };
}
