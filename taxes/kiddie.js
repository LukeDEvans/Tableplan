// taxes/kiddie.js — PURE: a child's investment income (the "kiddie tax").
// Two ways, for a child under 19 (24 if a full-time student) with unearned income:
// - Form 8814, on the parents' return: allowed when the child's only income is interest
//   and dividends (incl. capital gain distributions) and it's under $13,500. The first
//   $1,350 is free; the next $1,350 costs 10% (at most $135, added to the parents' tax);
//   anything over $2,700 is added to the parents' income.
// - Form 8615, on the child's own return: unearned income over $2,700 is taxed at the
//   parents' rate (the larger of that or the child's own tax).
// 2026 amounts: Rev. Proc. 2025-32 (unchanged from 2025): $1,350 / $2,700 / $13,500; a
// dependent's standard deduction is the larger of $1,350 or earned income + $450, up to
// the regular $16,100.

import { bracketTax, round2, clamp0 } from "./engine.js";

export const KIDDIE = Object.freeze({ free: 1350, base: 2700, electionMax: 13500, earnedPlus: 450, stdMax: 16100 });

// One child's interest and dividends → what Form 8814 adds to the parents' return.
export function form8814({ interest = 0, ordinary = 0, qualified = 0, capGainDist = 0 } = {}) {
  const total = round2(clamp0(interest) + clamp0(ordinary) + clamp0(capGainDist));
  if (total <= KIDDIE.free) return { eligible: true, total, tax: 0, included: 0, qualifiedPart: 0, capGainPart: 0, ordinaryPart: 0 };
  if (total >= KIDDIE.electionMax) return { eligible: false, total, tax: 0, included: 0, qualifiedPart: 0, capGainPart: 0, ordinaryPart: 0 };
  const tax = round2(0.1 * Math.min(total - KIDDIE.free, KIDDIE.free));
  const included = round2(clamp0(total - KIDDIE.base));
  const qualifiedPart = round2(included * clamp0(qualified) / total);
  const capGainPart = round2(included * clamp0(capGainDist) / total);
  return { eligible: true, total, tax, included, qualifiedPart, capGainPart, ordinaryPart: round2(included - qualifiedPart - capGainPart) };
}

// Form 8615: the child's own tax. brackets: { single, parent } bracket tables
// ([[upTo, rate]…]); parentTaxable: the parents' taxable income.
// stdMax: that year's single standard deduction (a dependent's deduction can't pass it;
// $15,750 for 2025, $16,100 for 2026).
export function form8615({ unearned = 0, earned = 0, parentTaxable = 0, brackets, stdMax = KIDDIE.stdMax }) {
  const std = Math.min(Math.max(KIDDIE.free, clamp0(earned) + KIDDIE.earnedPlus), stdMax);
  const childTaxable = clamp0(clamp0(earned) + clamp0(unearned) - std);
  const nui = Math.min(clamp0(clamp0(unearned) - KIDDIE.base), childTaxable);   // net unearned income
  const own = bracketTax(childTaxable, brackets.single);
  if (!(nui > 0)) return { applies: false, childTaxable: round2(childTaxable), tax: round2(own), nui: 0 };
  const atParents = bracketTax(clamp0(parentTaxable) + nui, brackets.parent) - bracketTax(clamp0(parentTaxable), brackets.parent);
  const split = atParents + bracketTax(childTaxable - nui, brackets.single);
  return { applies: true, childTaxable: round2(childTaxable), nui: round2(nui), tax: round2(Math.max(split, own)), extra: round2(Math.max(split, own) - own) };
}
