// taxes/engine.js — PURE: the tax engine (TAX_DESIGN.md §3).
//
// The same idea as the IRS Fact Graph (github.com/IRS-Public/fact-graph), written in
// plain JS so it runs in the app and in a function with no JVM: a return is a graph
// of facts. A fact is either *writable* (something Liv read or the owner answered: a W-2's
// box 1, the filing status) or *derived* (computed from other facts: AGI, the tax).
// A tax year's law is a *dictionary* of facts (taxes/rules/*.js); the engine knows no
// tax law at all, so a new year is a new dictionary plus its tests.
//
// Incomplete information is normal (Liv fills what it knows, the owner the rest). A derived
// fact whose inputs aren't all known is UNKNOWN, and the engine reports which writable
// facts it was waiting on, so the review screen can ask exactly those questions.
//
// dictionary: { [id]: { writable: true, default?, describe? } |
//                      { compute: (get, ctx) => value, describe? } }
// evaluate(dictionary, inputs, { ctx }) → { value(id), known(id), missing(id?), all() }
//
// Every derived value is computed at most once per evaluate; cycles throw.

export const UNKNOWN = Symbol("unknown");

class Missing extends Error {
  constructor(ids) { super("missing"); this.ids = ids; }
}

export function evaluate(dictionary, inputs = {}, { ctx = {} } = {}) {
  const cache = new Map(); // id → { value } | { missing: Set }
  const stack = new Set();

  function resolve(id) {
    if (cache.has(id)) return cache.get(id);
    const def = dictionary[id];
    if (!def) throw new Error(`taxes: unknown fact "${id}"`);
    let out;
    if (def.writable) {
      if (Object.prototype.hasOwnProperty.call(inputs, id) && inputs[id] !== undefined && inputs[id] !== null) out = { value: inputs[id] };
      else if (Object.prototype.hasOwnProperty.call(def, "default")) out = { value: typeof def.default === "function" ? def.default(inputs) : def.default };
      else out = { missing: new Set([id]) };
    } else {
      if (stack.has(id)) throw new Error(`taxes: cycle at "${id}"`);
      stack.add(id);
      const waiting = new Set();
      const get = (dep) => {
        const r = resolve(dep);
        if (r.missing) { for (const m of r.missing) waiting.add(m); throw new Missing(r.missing); }
        return r.value;
      };
      // `maybe(dep, fallback)`: read a fact when it's known, else the fallback, without
      // making this fact unknown (for optional amounts such as "other income").
      const maybe = (dep, fallback = 0) => { const r = resolve(dep); return r.missing ? fallback : r.value; };
      try {
        out = { value: def.compute(get, { ...ctx, maybe }) };
      } catch (e) {
        if (!(e instanceof Missing)) throw e;
        out = { missing: waiting };
      } finally {
        stack.delete(id);
      }
    }
    cache.set(id, out);
    return out;
  }

  return {
    value: (id) => { const r = resolve(id); return r.missing ? UNKNOWN : r.value; },
    known: (id) => !resolve(id).missing,
    missing: (id) => {
      if (id) return [...(resolve(id).missing || [])];
      const all = new Set();
      for (const k of Object.keys(dictionary)) for (const m of resolve(k).missing || []) all.add(m);
      return [...all];
    },
    all: () => Object.fromEntries(Object.keys(dictionary).map((k) => [k, (() => { const r = resolve(k); return r.missing ? UNKNOWN : r.value; })()])),
  };
}

// ---- helpers shared by rule sets ------------------------------------------------------

export const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
export const dollars = (n) => Math.round(Number(n) || 0); // forms are whole dollars
export const sum = (list, f = (x) => x) => (list || []).reduce((s, x) => s + (Number(f(x)) || 0), 0);
export const clamp0 = (n) => Math.max(0, Number(n) || 0);

// Tax on `income` from a bracket table [[upTo, rate], …, [Infinity, rate]].
export function bracketTax(income, table) {
  let tax = 0;
  let lower = 0;
  const x = clamp0(income);
  for (const [upTo, rate] of table) {
    if (x <= lower) break;
    tax += (Math.min(x, upTo) - lower) * rate;
    lower = upTo;
  }
  return tax;
}

// The IRS Tax Table: under $100,000 of taxable income the tax is figured on the
// midpoint of a $50 band ($25 under $25; $5 bands under $3,000), then rounded.
export function taxTableIncome(taxable) {
  const x = clamp0(taxable);
  if (x >= 100000) return x;
  if (x < 5) return 0;
  if (x < 15) return 10; // $5–$15 band
  if (x < 25) return 20;
  if (x < 3000) return Math.floor(x / 25) * 25 + 12.5;
  return Math.floor(x / 50) * 50 + 25;
}

export const FILING_STATUSES = Object.freeze(["single", "mfj", "mfs", "hoh", "qss"]);
