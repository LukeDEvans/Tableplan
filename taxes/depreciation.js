// taxes/depreciation.js — PURE: depreciation of things a business, farm or rental uses
// (Form 4562), and selling them (Form 4797). The owner, 2026-12-05: a farm business is likely,
// so the asset classes include the common farm ones (Pub. 225 table 7-1).
//
// An asset: { id, name, owner, activity: "business:0" | "farm:0" | "rental:0", kind (a
// CLASSES key), cost, placed ("YYYY-MM-DD"), businessPct (default 100), method: "bonus"
// (default — the law's default) | "179" | "macrs" (elect out of bonus), section179 (the
// amount to expense, default all of it), sold: { date, price, costs } }.
//
// Rules (2026): MACRS GDS with the half-year convention (mid-month for buildings); farm
// property from 2018 may use 200% declining balance for 3–10 years (TCJA §13203), 15- and
// 20-year property 150%. Bonus 100% for property acquired after Jan 19, 2025 (OBBBA,
// permanent; Liv treats the placed-in-service date as the acquired date). §179 up to
// $2,560,000, less what placed-in-service cost goes over $4,090,000; heavy SUVs capped at
// $32,000 (Rev. Proc. 2025-32 §4.24); the business-income limit is applied on the return.
// Cars ≤ 6,000 lb: the §280F caps (Rev. Proc. 2026-15) — $20,300 first year with bonus
// ($12,300 without), then $19,800, $11,900, $7,160 — times business use; 50% business use
// or less → straight line over 5 years, no bonus or §179 (listed property).
// Mid-quarter convention: when more than 40% of a year's (non-building) basis after §179
// is placed in service in October–December, everything placed that year uses the
// mid-quarter percentages (Pub. 946 tables A-2–A-5), figured here the way those tables
// are built (declining balance switching to straight line, from the middle of the quarter).
// Not done (flagged): §179 recapture when business use drops, like-kind exchanges.

export const P = Object.freeze({
  section179: { limit: 2560000, phaseStart: 4090000, suvCap: 32000 },
  bonusFrom: "2025-01-20",
  // §168(k) for property acquired before Jan 20, 2025, by year placed in service.
  bonusOld: { 2018: 1, 2019: 1, 2020: 1, 2021: 1, 2022: 1, 2023: 0.8, 2024: 0.6, 2025: 0.4, 2026: 0.2 },
  auto: { firstBonus: 20300, firstNoBonus: 12300, second: 19800, third: 11900, later: 7160 },
  // §179 by tax year (2025: OBBBA $2,500,000 / $4,000,000, SUV $31,300 — Form 4562
  // instructions). Car caps by the year the car was placed in service (Rev. Procs. 2018-25,
  // 2019-26, 2020-37, 2021-31, 2022-17, 2023-14, 2024-13, 2025-16, 2026-15): a car keeps its
  // own year's caps for life; without bonus the first year is $8,000 less.
  section179ByYear: { 2025: { limit: 2500000, phaseStart: 4000000, suvCap: 31300 } },
  autoByYear: {
    2018: { firstBonus: 18000, firstNoBonus: 10000, second: 16000, third: 9600, later: 5760 },
    2019: { firstBonus: 18100, firstNoBonus: 10100, second: 16100, third: 9700, later: 5760 },
    2020: { firstBonus: 18100, firstNoBonus: 10100, second: 16100, third: 9700, later: 5760 },
    2021: { firstBonus: 18200, firstNoBonus: 10200, second: 16400, third: 9800, later: 5860 },
    2022: { firstBonus: 19200, firstNoBonus: 11200, second: 18000, third: 10800, later: 6460 },
    2023: { firstBonus: 20200, firstNoBonus: 12200, second: 19500, third: 11700, later: 6960 },
    2024: { firstBonus: 20400, firstNoBonus: 12400, second: 19800, third: 11900, later: 7160 },
    2025: { firstBonus: 20200, firstNoBonus: 12200, second: 19600, third: 11800, later: 7060 },
  },
});
const s179For = (year) => P.section179ByYear[year] || P.section179;
const autoFor = (year) => P.autoByYear[year] || (year > 2026 || !year ? P.auto : year === 2026 ? P.auto : P.autoByYear[2018]);

// Pub. 946 table A-1 (200% DB, half-year) and the 150% DB half-year tables (A-1 15/20 yr).
const TABLES = {
  "3": [33.33, 44.45, 14.81, 7.41],
  "5": [20.00, 32.00, 19.20, 11.52, 11.52, 5.76],
  "7": [14.29, 24.49, 17.49, 12.49, 8.93, 8.92, 8.93, 4.46],
  "10": [10.00, 18.00, 14.40, 11.52, 9.22, 7.37, 6.55, 6.55, 6.56, 6.55, 3.28],
  "15": [5.00, 9.50, 8.55, 7.70, 6.93, 6.23, 5.90, 5.90, 5.91, 5.90, 5.91, 5.90, 5.91, 5.90, 5.91, 2.95],
  "20": [3.750, 7.219, 6.677, 6.177, 5.713, 5.285, 4.888, 4.522, 4.462, 4.461, 4.462, 4.461, 4.462, 4.461, 4.462, 4.461, 4.462, 4.461, 4.462, 4.461, 2.231],
  // Straight line, half-year, 5 years (ADS for cars used 50% or less for business).
  "sl5": [10, 20, 20, 20, 20, 10],
};

// Declining balance (factor 2 or 1.5) switching to straight line, starting at the middle
// of quarter q (1–4) → percent of basis per year, as Pub. 946 tables A-2 to A-5.
export function midQuarterPercents(life, quarter) {
  const n = Number(life);
  const factor = n >= 15 ? 1.5 : 2;
  const rate = factor / n;
  const first = (12 - (quarter - 0.5) * 3) / 12;   // share of the first year in service
  const out = [];
  let left = 1; let used = 0;
  for (let i = 0; left > 1e-9 && i <= n; i++) {
    const portion = i === 0 ? first : 1;
    const remainingLife = n - used;
    const db = left * rate * portion;
    const sl = remainingLife > 0 ? left * Math.min(1, portion / remainingLife) : left;
    const amt = Math.min(left, Math.max(db, sl));
    out.push(Math.round(amt * 10000) / 100);
    left -= amt; used += portion;
  }
  return out;
}

// What a thing is → its recovery period. `real` = mid-month straight line, no bonus.
export const CLASSES = Object.freeze({
  computer: { label: "Computer or office electronics", life: "5" },
  car: { label: "Car, SUV or pickup up to 6,000 lb", life: "5", auto: true },
  heavyVehicle: { label: "Truck or SUV over 6,000 lb", life: "5" },
  heavySuv: { label: "SUV over 6,000 lb (not a pickup or van)", life: "5", suv: true },
  equipment: { label: "Furniture, tools or other equipment", life: "7" },
  farmMachinery: { label: "Farm machinery and equipment (tractor, combine)", life: "7", farm: true },
  grainBin: { label: "Grain bin or fence", life: "7", farm: true },
  breedingCattle: { label: "Breeding or dairy cattle", life: "5", farm: true, holdMonths: 24 },
  breedingSheep: { label: "Breeding sheep or goats", life: "5", farm: true },
  horses: { label: "Horses for breeding or work", life: "7", farm: true, holdMonths: 24 },
  breedingHogs: { label: "Breeding hogs", life: "3", farm: true },
  singlePurposeAg: { label: "Single-purpose farm structure (hog house, greenhouse)", life: "10", farm: true },
  orchard: { label: "Orchard trees or vines", life: "10", farm: true },
  landImprovement: { label: "Drainage tile, driveway, well, other land improvement", life: "15" },
  farmBuilding: { label: "General farm building (machine shed, barn)", life: "20", farm: true },
  residential: { label: "Rental house or apartment building", life: 27.5, real: true },
  commercial: { label: "Other building (store, office)", life: 39, real: true },
});
export const CLASS_OPTIONS = Object.entries(CLASSES).map(([id, c]) => [id, c.label]);

const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;
const yearOf = (d) => Number(String(d || "").slice(0, 4)) || null;
const monthOf = (d) => Math.min(12, Math.max(1, Number(String(d || "").slice(5, 7)) || 1));

export function bonusRate(placed) {
  if (!placed) return 0;
  if (String(placed) >= P.bonusFrom) return 1;
  return P.bonusOld[yearOf(placed)] ?? 0;
}

// The business share of an asset's cost.
export const businessBasis = (a) => r2((Number(a.cost) || 0) * Math.min(100, Math.max(0, a.businessPct ?? 100)) / 100);

// A whole schedule: { [year]: { s179, bonus, regular, total } } from the year placed to
// the last year (or the year sold).
export function schedule(a, { midQuarter = false } = {}) {
  const cls = CLASSES[a.kind] || CLASSES.equipment;
  const start = yearOf(a.placed);
  const basis = businessBasis(a);
  if (!start || !(basis > 0)) return {};
  const soldYear = a.sold?.date ? yearOf(a.sold.date) : null;
  const pct = a.businessPct ?? 100;
  const listedLow = cls.auto && pct <= 50;
  const out = {};
  const put = (y, k, v) => { out[y] ||= { s179: 0, bonus: 0, regular: 0, total: 0 }; out[y][k] = r2(out[y][k] + v); out[y].total = r2(out[y].total + v); };

  if (cls.real) {
    // Mid-month straight line: the month placed counts half; the year sold counts to mid-month.
    const annual = basis / cls.life;
    let left = basis;
    for (let y = start; left > 0.005; y++) {
      let months = 12;
      if (y === start) months = 12.5 - monthOf(a.placed);
      if (soldYear && y === soldYear) months = (y === start ? monthOf(a.sold.date) - monthOf(a.placed) : monthOf(a.sold.date) - 0.5);
      const amt = Math.min(left, annual * Math.max(0, months) / 12);
      put(y, "regular", amt); left -= amt;
      if (soldYear && y >= soldYear) break;
      if (y - start > 45) break;
    }
    return out;
  }

  // Bought and sold in the same year: no bonus or §179 (Treas. Reg. §1.168(k)-1(f)(1)) and
  // no regular depreciation in the year sold → nothing.
  const sameYear = soldYear && soldYear === start;
  const method = listedLow || sameYear ? "macrs" : a.method || "bonus";
  if (cls.auto) return autoSchedule(a, { start, basis, soldYear, pct, method, listedLow });

  // §179 first, then bonus, then MACRS on what's left.
  let rest = basis;
  if (method === "179") {
    const cap = cls.suv ? s179For(start).suvCap : Infinity;
    const s = Math.min(rest, cap, a.section179 == null || a.section179 === "" ? rest : Math.max(0, Number(a.section179) || 0));
    put(start, "s179", s); rest -= s;
  }
  if (method !== "macrs" && rest > 0) {
    const b = rest * bonusRate(a.placed);
    put(start, "bonus", b); rest -= b;
  }
  const quarter = Math.ceil(monthOf(a.placed) / 3);
  const table = midQuarter ? midQuarterPercents(cls.life, quarter) : TABLES[cls.life];
  for (let i = 0; i < table.length && rest > 0; i++) {
    const y = start + i;
    let amt = rest * table[i] / 100;
    // The year it's sold: half a year (half-year convention) or up to the middle of the
    // quarter it's sold in (mid-quarter); nothing if sold the year it was placed.
    if (soldYear && y === soldYear) amt = y === start ? 0 : midQuarter ? amt * (Math.ceil(monthOf(a.sold.date) / 3) - 0.5) * 3 / 12 : amt / 2;
    put(y, "regular", amt);
    if (soldYear && y >= soldYear) break;
  }
  if (!out[start]) put(start, "regular", 0);
  return out;
}

// Cars up to 6,000 lb (§280F). With 100% bonus or §179 (Rev. Proc. 2019-13 safe harbor):
// year one is the smaller of the cost and the cap; after that the 5-year table on what's
// left, each year capped. With partial bonus (2023's 80%, 2024's 60%…) year one is the
// bonus plus the table's first year on the rest, capped, and later years use the table on
// cost less bonus. Past the table, the rest at the later cap until it's all taken.
function autoSchedule(a, { start, basis, soldYear, pct, method, listedLow }) {
  const A = autoFor(start);
  const out = {};
  const put = (y, e) => { out[y] = { s179: r2(e.s179 || 0), bonus: r2(e.bonus || 0), regular: r2(e.regular || 0), total: r2((e.s179 || 0) + (e.bonus || 0) + (e.regular || 0)) }; };
  const share = pct / 100;
  const table = TABLES[listedLow ? "sl5" : "5"];
  const rate = listedLow ? 0 : method === "179" ? 1 : method === "bonus" ? bonusRate(a.placed) : 0;
  const fast = rate > 0;
  const full = rate >= 1;
  const capFor = (i) => ([fast ? A.firstBonus : A.firstNoBonus, A.second, A.third][i] ?? A.later) * share;
  let taken = 0;
  let after1 = basis;
  const bonusPart = basis * rate;
  for (let i = 0; i < 40 && taken < basis - 0.005; i++) {
    const y = start + i;
    let want;
    if (i === 0) want = full ? basis : bonusPart + (basis - bonusPart) * table[0] / 100;
    else if (i < table.length) want = (full ? after1 : basis - bonusPart) * table[i] / 100;
    else want = basis - taken;
    let allow = Math.min(want, capFor(i), basis - taken);
    if (soldYear && y === soldYear) allow = i === 0 ? 0 : allow / 2;
    if (i === 0 && fast) {
      const s179 = method === "179" ? allow : 0;
      const bonus = method === "179" ? 0 : Math.min(allow, bonusPart);
      put(y, { s179, bonus, regular: allow - s179 - bonus });
      after1 = basis - allow;
    } else put(y, { regular: allow });
    taken += allow;
    if (soldYear && y >= soldYear) break;
  }
  return out;
}

const sumThrough = (sch, year) => Object.entries(sch).filter(([y]) => Number(y) <= year).reduce((t, [, e]) => t + e.total, 0);

// One year for every asset → what the return needs.
export function depreciationFor(assets = [], year) {
  const byActivity = {};
  // Years where the mid-quarter convention applies (decided by everything placed that year).
  const mqYears = new Set();
  for (const a of assets || []) { const y = yearOf(a?.placed); if (y && !mqYears.has(y) && midQuarter(assets, y)) mqYears.add(y); }
  let s179 = 0; let bonus = 0; let regular = 0; let placedCost = 0;
  const sales = [];
  const rows = [];
  for (const a of assets || []) {
    if (!a || !a.placed || !(Number(a.cost) > 0)) continue;
    const start = yearOf(a.placed);
    const soldYear = a.sold?.date ? yearOf(a.sold.date) : null;
    if (start > year || (soldYear && soldYear < year)) continue;
    // §179 isn't allowed for rental buildings or property used in a rental (lodging):
    // there it falls back to bonus.
    const sch = schedule(String(a.activity || "").startsWith("rental:") && a.method === "179" ? { ...a, method: "bonus" } : a, { midQuarter: typeof a.midQuarter === "boolean" ? a.midQuarter : mqYears.has(start) });
    const e = sch[year] || { s179: 0, bonus: 0, regular: 0, total: 0 };
    const cls = CLASSES[a.kind] || CLASSES.equipment;
    if (start === year && !cls.real) placedCost += businessBasis(a);
    const act = a.activity || "business:0";
    byActivity[act] ||= { s179: 0, other: 0 };
    byActivity[act].s179 = r2(byActivity[act].s179 + e.s179);
    byActivity[act].other = r2(byActivity[act].other + e.bonus + e.regular);
    s179 += e.s179; bonus += e.bonus; regular += e.regular;
    rows.push({ id: a.id, name: a.name || cls.label, activity: act, owner: a.owner || "taxpayer", ...e });
    if (soldYear === year) {
      const basis = businessBasis(a);
      const taken = sumThrough(sch, year);
      const share = Math.min(100, Math.max(0, a.businessPct ?? 100)) / 100;
      const amount = r2(((Number(a.sold.price) || 0) - (Number(a.sold.costs) || 0)) * share);
      const adjusted = r2(basis - taken);
      const gain = r2(amount - adjusted);
      // §1231(b)(3): cattle and horses held for breeding, draft, dairy or sport need 24
      // months; everything else more than a year.
      const months = cls.holdMonths || 12;
      const sold = new Date(`${a.sold.date}T12:00:00Z`); const placed = new Date(`${a.placed}T12:00:00Z`);
      const longHeld = sold > new Date(Date.UTC(placed.getUTCFullYear(), placed.getUTCMonth() + months, placed.getUTCDate(), 12));
      // §1245 (equipment, vehicles, livestock): gain up to the depreciation taken is
      // ordinary. §1250 buildings (straight line): that part is "unrecaptured" gain,
      // taxed at no more than 25%; the rest is §1231.
      let ordinary = 0; let s1231 = 0; let unrecaptured1250 = 0;
      if (!longHeld) ordinary = gain;
      else if (gain <= 0) s1231 = gain;
      else if (cls.real) { unrecaptured1250 = Math.min(gain, taken); s1231 = gain; }
      else { ordinary = Math.min(gain, taken); s1231 = gain - ordinary; }
      sales.push({ id: a.id, name: a.name || cls.label, activity: act, owner: a.owner || "taxpayer", amount, adjusted, gain, ordinary: r2(ordinary), section1231: r2(s1231), unrecaptured1250: r2(unrecaptured1250), rental: act.startsWith("rental:") });
    }
  }
  const S = s179For(year);
  const dollarLimit = Math.max(0, S.limit - Math.max(0, placedCost - S.phaseStart));
  return {
    byActivity, rows, sales,
    section179Elected: r2(Math.min(s179, dollarLimit)), section179OverDollarLimit: r2(Math.max(0, s179 - dollarLimit)),
    bonus: r2(bonus), regular: r2(regular),
    midQuarter: mqYears.has(year),
  };
}

// More than 40% of the year's (non-building) cost placed in Oct–Dec → mid-quarter convention.
// Property placed in service and disposed of the same year is left out (Reg. §1.168(d)-1(b)(3)).
export function midQuarter(assets, year) {
  let all = 0; let q4 = 0;
  for (const a of assets || []) {
    const cls = CLASSES[a.kind] || CLASSES.equipment;
    if (cls.real || yearOf(a.placed) !== year) continue;
    if (a.sold?.date && yearOf(a.sold.date) === year) continue;
    const b = businessBasis(a) - (a.method === "179" ? Math.min(businessBasis(a), Number(a.section179 ?? businessBasis(a)) || 0) : 0);
    all += b; if (monthOf(a.placed) >= 10) q4 += b;
  }
  return all > 0 && q4 / all > 0.4;
}

// Net §1231 and the 4797 split: a net §1231 gain is long-term capital gain; a net loss is ordinary.
// lookback: [{ year, amount }] — net §1231 losses from the 5 years before `year` not yet
// "recaptured"; a net §1231 gain is ordinary up to them (Form 4797 line 8), oldest first.
export function salesSummary(sales = [], { year = null, lookback = [] } = {}) {
  const ordinary = sales.reduce((t, s) => t + s.ordinary, 0);
  const net1231 = sales.reduce((t, s) => t + s.section1231, 0);
  const prior = (lookback || []).filter((l) => year == null || (l.year >= year - 5 && l.year < year)).sort((a, b) => a.year - b.year);
  let recaptured = 0;
  const lossesLeft = [];
  let gainLeft = Math.max(0, net1231);
  for (const l of prior) {
    const use = Math.min(gainLeft, Math.max(0, Number(l.amount) || 0));
    recaptured += use; gainLeft -= use;
    const rest = r2((Number(l.amount) || 0) - use);
    if (rest > 0 && (year == null || l.year >= year - 4)) lossesLeft.push({ year: l.year, amount: rest });
  }
  if (net1231 < 0 && year != null) lossesLeft.push({ year, amount: r2(-net1231) });
  const longTerm = Math.max(0, net1231) - recaptured;
  // Unrecaptured §1250 gain can't be more than what stays long-term.
  const unrecaptured1250 = longTerm > 0 ? Math.min(longTerm, sales.reduce((t, s) => t + s.unrecaptured1250, 0)) : 0;
  // Gains from a business or farm you work in aren't investment income (NIIT); rentals are.
  // Only the long-term (§1231) part reaches investment income through Schedule D; take
  // back the share of it that came from a business or farm you work in.
  const pos = sales.reduce((t, s) => t + Math.max(0, s.section1231), 0);
  const activePos = sales.filter((s) => !s.rental).reduce((t, s) => t + Math.max(0, s.section1231), 0);
  const active = longTerm > 0 && pos > 0 ? longTerm * activePos / pos : 0;
  // The ordinary part from rental property (recapture, a §1231 loss, its share of the
  // look-back amount) — investment income for the NIIT.
  const rentalPos = sales.filter((s) => s.rental).reduce((t, s) => t + Math.max(0, s.section1231), 0);
  const rentalOrdinary = sales.filter((s) => s.rental).reduce((t, s) => t + s.ordinary + (net1231 < 0 ? s.section1231 : 0), 0) + (net1231 >= 0 && pos > 0 ? recaptured * rentalPos / pos : 0);
  return {
    ordinary: r2(ordinary + (net1231 < 0 ? net1231 : 0) + recaptured),   // Form 4797 line 18 → Schedule 1 line 4
    longTerm: r2(longTerm),                                               // → Schedule D line 11
    recaptured1231: r2(recaptured),                                       // Form 4797 line 8
    unrecaptured1250: r2(unrecaptured1250),
    activeGain: r2(active),
    rentalOrdinary: r2(rentalOrdinary),
    lossesLeft,
  };
}

// Next year's asset list: anything sold before `year` drops off.
export const assetsForYear = (assets = [], year) => (assets || []).filter((a) => !(a?.sold?.date && yearOf(a.sold.date) < year));

// §199A UBIA: the cost (business share) of property held at year end and still in its
// "depreciable period" — the later of 10 years or the last full year of its recovery
// period (Treas. Reg. §1.199A-2(c)). Sold during the year → not held at year end.
export function ubiaFor(a, year) {
  const start = yearOf(a?.placed);
  if (!start || start > year) return 0;
  const soldYear = a.sold?.date && a.sold.on !== false ? yearOf(a.sold.date) : null;
  if (soldYear && soldYear <= year) return 0;
  const cls = CLASSES[a.kind] || CLASSES.equipment;
  const life = Math.ceil(Number(cls.life) || 7);
  // The period ends 10 years after placed in service, or at the last full year of recovery —
  // by the end of either year it is over.
  if (year - start >= Math.max(10, life)) return 0;
  return businessBasis(a);
}
