// taxes/forms.js — PURE: the return line by line (TAX_DESIGN.md §4 step 8).
//
// returnForms(one) → [{ form, title, lines: [{ line, label, value }] }] for one return
// (computeOne's result): Form 1040 and the schedules and forms it needs, then the M1 and
// Minnesota's schedules. It is what the PDF packets will be filled from and what the
// FreeTaxUSA check compares, so each line carries the form's line number and a plain
// label. Form 1040 lines follow the final 2026 form (a 2025 return keeps 2025's numbers);
// M1 lines the 2026 M1 (unchanged from 2025). The PDF field maps hang off these keys.
//
// Only forms that apply are included; a form's lines with nothing on them are dropped,
// except the core 1040 / M1 lines, which always show.

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);

function builder(result) {
  const v = (id) => { try { return num(result.value(id)); } catch { return null; } };
  const raw = (id) => { try { return result.value(id); } catch { return null; } };
  return { v, raw };
}

function form(id, title, lines, { always = false } = {}) {
  const kept = lines.filter((l) => l && (always || l.keep || (l.value != null && l.value !== 0)));
  return kept.length ? { form: id, title, lines: kept.map(({ keep, ...l }) => l) } : null;
}

// `unit`: "pct" (a percent, e.g. 250 = 250%) or "rate" (a fraction) for lines that aren't dollars.
const L = (line, label, value, keep = false, unit) => ({ line, label, value, keep, ...(unit ? { unit } : {}) });

export function federalForms(result) {
  const { v, raw } = builder(result);
  const out = [];
  const stack = raw("creditStack") || {};
  const ptc = raw("premiumTaxCredit") || {};
  const adoption = raw("adoptionCredit") || {};
  const sch1Adj = (v("adjustmentsTotal") || 0);

  // 2026 renumbered the 1040 (final 2026 form, Cat. No. 11320B, checked 2026-12-15);
  // a 2025 return keeps the 2025 numbers.
  const y26 = (Number(raw("taxYear")) || 2026) >= 2026;
  const n = (l25, l26) => (y26 ? l26 : l25);
  out.push(form("1040", "Form 1040", [
    L("1z", "Wages", v("wages"), true),
    L("2a", "Tax-exempt interest", v("taxExemptInterest")),
    L("2b", "Taxable interest", v("taxableInterest"), true),
    L("3a", "Qualified dividends", v("qualifiedDividends")),
    L("3b", "Ordinary dividends", v("ordinaryDividends"), true),
    L("4b", "IRA distributions, taxable", v("iraTaxable")),
    L("5b", "Pensions and annuities, taxable", v("pensionTaxable")),
    L("6a", "Social Security benefits", v("ssBenefits")),
    L("6b", "Social Security, taxable", v("ssTaxable")),
    L(n("7", "7a"), "Capital gain or (loss)", v("capitalGainLine"), true),
    L("8", "Additional income (Schedule 1)", v("schedule1Income"), true),
    L("9", "Total income", v("totalIncome"), true),
    L("10", "Adjustments (Schedule 1)", sch1Adj, true),
    L(n("11", "11a"), "Adjusted gross income", v("agi"), true),
    L(n("12", "12e"), raw("itemizing") ? "Itemized deductions (Schedule A)" : "Standard deduction", v("deduction"), true),
    y26 ? L("12f", "Charitable deduction for non-itemizers", v("nonItemizerCharity")) : null,
    L(n("13a", "13b"), "Qualified business income deduction", v("qbiDeduction")),
    L(n("13b", "13a"), "Schedule 1-A deductions", v("schedule1A")),
    L("15", "Taxable income", v("taxableIncome"), true),
    L("16", "Tax", v("line16Tax"), true),
    L("17", "Schedule 2, line 3", num((v("amt") || 0) + (v("excessAdvancePtc") || 0))),
    L("19", "Child tax credit / credit for other dependents", num(stack.ctc)),
    L("20", "Schedule 3, line 8", num((stack.ftc || 0) + (stack.care || 0) + (stack.education || 0) + (stack.savers || 0) + (stack.adoption || 0))),
    L("22", "Tax after credits", num(Math.max(0, (v("taxBeforeCredits") || 0) - (v("nonrefundableCredits") || 0))), true),
    L("23", "Other taxes (Schedule 2)", v("otherTaxes")),
    L(n("24", "24a"), "Total tax", v("totalTax"), true),
    L("25d", "Federal income tax withheld", v("withholding"), true),
    L("26", "Estimated tax payments", v("estimatedPayments")),
    L(n("27", "27a"), "Earned income credit", v("earnedIncomeCredit")),
    L("28", "Additional child tax credit", v("additionalChildCredit")),
    L("29", "American opportunity credit (refundable)", v("aotcRefundable")),
    y26 ? L("30", "Refundable adoption credit (Form 8839)", v("adoptionRefundable")) : null,
    y26 ? L("31", "Schedule 3, line 15", v("netPremiumTaxCredit")) : L("31", "Schedule 3, line 15", num((v("netPremiumTaxCredit") || 0) + (v("adoptionRefundable") || 0))),
    L("33", "Total payments", v("totalPayments"), true),
    L("34", "Overpaid", v("refund"), true),
    L("37", "Amount you owe", v("owed"), true),
  ], { always: false }));

  out.push(form("Schedule 1", "Schedule 1 — Additional income and adjustments", [
    L("1", "Taxable state refund", v("taxableStateRefund")),
    L("3", "Business income (Schedule C)", v("businessIncome")),
    L("4", "Other gains or (losses) (Form 4797)", v("otherGains")),
    L("5", "Rental, partnerships, S corps (Schedule E)", v("scheduleEIncome")),
    L("6", "Farm income or (loss) (Schedule F)", v("farmIncome")),
    L("7", "Unemployment", v("unemploymentTotal")),
    L("8b", "Gambling winnings", v("gamblingWinnings")),
    L("8c", "Canceled debt", v("cancelledDebtIncome")),
    L("8a", "Net operating loss", v("nolDeduction") ? -v("nolDeduction") : null),
    L("8p", "Excess business loss (Form 461)", v("excessBusinessLoss")),
    L("8f", "HSA distributions not for medical care", v("hsaTaxable")),
    L("8z", "Other income (incl. paid family leave)", num((v("otherIncome") || 0) + (v("paidLeaveIncome") || 0))),
    L("13", "HSA deduction (Form 8889)", v("hsaDeduction")),
    L("15", "Deductible part of self-employment tax", v("halfSeTax")),
    L("16", "SEP / solo 401(k)", v("seRetirement")),
    L("17", "Self-employed health insurance", v("seHealth")),
    L("20", "IRA deduction", v("iraDeduction")),
    L("21", "Student loan interest deduction", v("studentLoanDeduction")),
    L("26", "Adjustments to income", sch1Adj),
  ]));

  out.push(form("Schedule 2", "Schedule 2 — Additional taxes", [
    L("1a", "Excess advance premium tax credit", v("excessAdvancePtc")),
    L("2", "Alternative minimum tax (Form 6251)", v("amt")),
    L("4", "Self-employment tax (Schedule SE)", v("seTax")),
    L("8", "Additional tax on IRAs and other tax-favored accounts (Form 5329)", num((v("earlyDistributionTax") || 0) + (v("hsaExcessTax") || 0))),
    L("9", "Household employment taxes (Schedule H)", num(raw("householdTax")?.total)),
    L("11", "Additional Medicare tax (Form 8959)", v("additionalMedicare")),
    L("12", "Net investment income tax (Form 8960)", v("niit")),
    L("17c", "HSA additional tax", v("hsaExtraTax")),
  ]));

  out.push(form("Schedule 3", "Schedule 3 — Additional credits and payments", [
    L("1", "Foreign tax credit", num(stack.ftc)),
    L("2", "Child and dependent care credit (Form 2441)", num(stack.care)),
    L("3", "Education credits (Form 8863)", num(stack.education)),
    L("4", "Retirement savings credit (Form 8880)", num(stack.savers)),
    L("6c", "Adoption credit (Form 8839)", num(stack.adoption)),
    L("9", "Net premium tax credit (Form 8962)", v("netPremiumTaxCredit")),
    L("13", "Refundable adoption credit", v("adoptionRefundable")),
  ]));

  if (raw("itemizing")) {
    out.push(form("Schedule A", "Schedule A — Itemized deductions", [
      L("5e", "State and local taxes (capped)", v("saltDeduction")),
      L("8", "Home mortgage interest and points", v("mortgageInterestDeduction")),
      L("8d", "Mortgage insurance premiums", v("mortgageInsuranceDeduction")),
      L("17", "Total itemized deductions", v("itemizedDeductions"), true),
    ]));
  }

  const interest = v("taxableInterest") || 0; const divs = v("ordinaryDividends") || 0;
  if (interest > 1500 || divs > 1500) {
    out.push(form("Schedule B", "Schedule B — Interest and dividends", [L("4", "Taxable interest", interest), L("6", "Ordinary dividends", divs)]));
  }

  out.push(form("Schedule D", "Schedule D — Capital gains and losses", [
    L("7", "Net short-term gain or (loss)", v("netShortTerm")),
    L("15", "Net long-term gain or (loss)", v("netLongTerm")),
    L("21", "Gain or allowed loss (to Form 1040 line 7)", v("capitalGainLine")),
  ]));

  for (const [i, c] of (raw("scheduleCs") || []).entries()) {
    out.push(form(`Schedule C${i ? ` (${i + 1})` : ""}`, `Schedule C — ${c.b?.name || "Business"}`, [
      L("1", "Gross receipts", num(c.b?.income), true),
      L("28", "Total expenses (incl. car)", num((c.b?.income || 0) - c.profit - c.homeOffice)),
      L("30", "Home office (simplified)", c.homeOffice),
      L("31", "Net profit or (loss)", c.profit, true),
    ]));
  }
  for (const [i, c] of (raw("scheduleFs") || []).entries()) {
    const pay = (raw("farmPayroll") || [])[i] || {};
    out.push(form(`Schedule F${i ? ` (${i + 1})` : ""}`, `Schedule F — ${c.b?.name || "Farm"}`, [
      L("9", "Gross income", c.gross, true),
      L("12", "Conservation expenses", c.conservation),
      L("22", "Employee benefit / labor hired (incl. workers)", num((c.b?.labor || 0) + (pay.wages || 0))),
      L("29", "Payroll taxes (employer share)", num((pay.employerFica || 0) + (pay.futa || 0))),
      L("34", "Net farm profit or (loss)", c.profit, true),
    ]));
    if (pay.wages) out.push(form(`943${i ? ` (${i + 1})` : ""}`, `Form 943 — Farm employees (${c.b?.name || "farm"}, filed by the business)`, [L("2", "Wages subject to Social Security and Medicare", pay.ficaWages, true), L("employer", "Employer share", pay.employerFica, true), L("withheld", "Withheld from workers", pay.withholdFica, true)]));
  }
  const sj = raw("scheduleJ");
  if (sj?.saving > 0) out.push(form("Schedule J", "Schedule J — Farm income averaging", [
    L("2a", "Elected farm income", sj.elected, true),
    ...(sj.base || []).map((b, i) => L(["5", "9", "13"][i], `${b.year}: tax with a third added`, b.after)),
    L("22", "Tax with averaging", sj.tax, true),
    L("saving", "Saving over the normal tax", sj.saving),
  ]));
  const k14 = raw("form8814");
  for (const k of k14?.kids || []) out.push(form(`8814${k.name ? ` (${k.name})` : ""}`, `Form 8814 — ${k.name || "Child"}'s interest and dividends`, [L("4", "Child's interest and dividends", k.total, true), L("12", "Added to your income", k.included), L("15", "Tax (10% of the second $1,350)", k.tax, true)]));
  const hh = raw("householdTax");
  if (hh?.total) out.push(form("Schedule H", "Schedule H — Household employment taxes", [L("1", "Cash wages subject to Social Security and Medicare", hh.ficaWages, true), L("8a", "Social Security and Medicare tax", hh.fica, true), L("7", "Federal income tax withheld", hh.withheld), L("16", "FUTA tax", hh.futa), L("26", "Total household employment taxes", hh.total, true)]));
  for (const [who, p] of Object.entries(raw("selfEmploymentByPerson") || {})) {
    if (!p.seTax) continue;
    out.push(form(`Schedule SE${who === "spouse" ? " (spouse)" : ""}`, "Schedule SE — Self-employment tax", [
      L("4a", "Net earnings (× 92.35%)", p.net, true), L("12", "Self-employment tax", p.seTax, true), L("13", "Deduction (half)", p.halfSE, true),
    ]));
  }
  const pr = raw("passiveResult");
  if ((raw("rentals") || []).length || (raw("k1s") || []).length) {
    out.push(form("Schedule E", "Schedule E — Rentals and K-1s", [
      L("26", "Rental real estate (after passive limits)", pr?.allowed),
      L("32", "Partnerships and S corps (nonpassive)", v("k1Nonpassive")),
      L("41", "Total", v("scheduleEIncome"), true),
    ]));
  }
  const dep = raw("depreciation");
  const s179 = raw("section179") || {};
  if (dep && (dep.rows || []).length) {
    out.push(form("4562", "Form 4562 — Depreciation", [
      L("9", "Section 179 elected (tentative)", dep.section179Elected),
      L("10", "Section 179 carried from last year", num(raw("carryovers")?.section179)),
      L("12", "Section 179 deduction", s179.allowed),
      L("13", "Section 179 carried to next year", s179.carryOut),
      L("14", "Bonus depreciation", dep.bonus),
      L("17+19", "MACRS depreciation", dep.regular),
      L("22", "Total", num((s179.allowed || 0) + dep.bonus + dep.regular), true),
    ]));
  }
  if (dep && (dep.sales || []).length) {
    const sa = raw("assetSales") || {};
    out.push(form("4797", "Form 4797 — Sales of business property", [
      ...dep.sales.map((x) => L("2", `${x.name}: sold for $${Math.round(x.amount).toLocaleString("en-US")}, basis left $${Math.round(x.adjusted).toLocaleString("en-US")} — gain`, x.gain, true)),
      L("7", "Net section 1231 gain (to Schedule D)", sa.longTerm),
      L("18", "Ordinary gain or (loss) (to Schedule 1 line 4)", sa.ordinary),
      L("U1250", "Unrecaptured section 1250 gain (25% at most)", sa.unrecaptured1250),
    ]));
  }
  const ib = raw("iraBasisUse") || {};
  for (const [who, u] of Object.entries(ib)) {
    if (!u?.hasBasis) continue;
    out.push(form(`8606${who === "spouse" ? " (spouse)" : ""}`, "Form 8606 — Nondeductible IRAs", [L("3", "Basis", u.basis, true), L("13", "Nontaxable part of what was taken out", u.nontaxable, true), L("14", "Basis carried forward", num((raw("carryoversOut")?.iraBasis || {})[who] || 0), true)]));
  }
  if (num(raw("creditStack")?.amtCredit)) out.push(form("8801", "Form 8801 — Minimum tax credit", [L("25", "Credit used", num(raw("creditStack").amtCredit), true)]));
  if (v("hsaDeduction") || v("hsaTaxable")) out.push(form("8889", "Form 8889 — HSA", [L("13", "HSA deduction", v("hsaDeduction"), true), L("16", "Taxable distributions", v("hsaTaxable")), L("17b", "Additional 20% tax", v("hsaExtraTax"))]));
  if (ptc.advance || ptc.ptc) out.push(form("8962", "Form 8962 — Premium tax credit", [L("5", "Household income, % of poverty line", ptc.pct, true, "pct"), L("7", "Applicable figure", ptc.figure ?? null, false, "rate"), L("24", "Premium tax credit", num(ptc.ptc), true), L("25", "Advance credit paid", num(ptc.advance), true), L("26", "Net premium tax credit", v("netPremiumTaxCredit")), L("29", "Excess advance credit to repay", v("excessAdvancePtc"))]));
  if (stack.education || v("aotcRefundable")) out.push(form("8863", "Form 8863 — Education credits", [L("8", "Refundable American opportunity credit", v("aotcRefundable")), L("19", "Nonrefundable education credits", num(stack.education))]));
  if (stack.savers) out.push(form("8880", "Form 8880 — Retirement savings credit", [L("12", "Credit", num(stack.savers), true)]));
  if (stack.care) out.push(form("2441", "Form 2441 — Child and dependent care", [L("11", "Credit", num(stack.care), true)]));
  if (stack.ctc || v("additionalChildCredit")) out.push(form("8812", "Schedule 8812 — Child tax credit", [L("14", "Nonrefundable child tax credit", num(stack.ctc)), L("27", "Additional child tax credit", v("additionalChildCredit"))]));
  if (adoption.refundable || adoption.nonrefundable) out.push(form("8839", "Form 8839 — Adoption", [L("17", "Refundable credit", num(adoption.refundable)), L("21", "Nonrefundable credit used", num(stack.adoption))]));
  if (v("amt")) out.push(form("6251", "Form 6251 — Alternative minimum tax", [L("4", "Alternative minimum taxable income", v("amti"), true), L("5", "Exemption", v("amtExemption"), true), L("9", "Tentative minimum tax", v("tentativeMinimumTax"), true), L("11", "AMT", v("amt"), true)]));
  if (v("additionalMedicare")) out.push(form("8959", "Form 8959 — Additional Medicare tax", [L("18", "Additional Medicare tax", v("additionalMedicare"), true)]));
  if (v("niit")) out.push(form("8960", "Form 8960 — Net investment income tax", [L("17", "Net investment income tax", v("niit"), true)]));
  if (v("qbiDeduction")) {
    const qb = raw("qbiBusinesses") || { list: [] };
    const th = { mfj: 403500, qss: 403500, mfs: 201775 }[raw("filingStatus")] ?? 201750;
    if (num(raw("taxableBeforeQbi")) > th) {
      out.push(form("8995-A", "Form 8995-A — Qualified business income (above the threshold)", [
        ...qb.list.flatMap((b, i) => [L(`2${"ABCDEFGH"[i] || ""}`, `${b.name}: qualified business income${b.sstb ? " (specified service)" : ""}`, b.net, true), L(`4${"ABCDEFGH"[i] || ""}`, `${b.name}: W-2 wages`, b.wages), L(`7${"ABCDEFGH"[i] || ""}`, `${b.name}: UBIA of qualified property`, b.ubia)]),
        L("39", "Deduction", v("qbiDeduction"), true),
      ]));
    } else out.push(form("8995", "Form 8995 — Qualified business income", [L("2", "Qualified business income", v("qbi"), true), L("6", "Qualified REIT dividends", v("reitDividends")), L("15", "Deduction", v("qbiDeduction"), true)]));
  }
  return out.filter(Boolean);
}

export function minnesotaForms(result) {
  const { v, raw } = builder(result);
  const out = [];
  const cw = raw("childAndWorkingFamily") || {};
  const k12 = raw("k12") || {};
  out.push(form("M1", "Form M1", [
    L("1", "Federal adjusted gross income", v("agi"), true),
    L("4", raw("mnItemizing") ? "Itemized deductions (M1SA)" : "Standard deduction", v("deduction"), true),
    L("5", "Exemptions", v("exemptions")),
    L("7", "Subtractions (M1M)", v("subtractions")),
    L("9", "Minnesota taxable income", v("taxableIncome"), true),
    L("10", "Tax", v("tax"), true),
    L("11", "Alternative minimum tax (Schedule M1MT)", v("mnAmt")),
    L("16", "Nonrefundable credits (M1C)", v("nonrefundableCredits")),
    L("19", "Total tax", v("totalTax"), true),
    L("20", "Minnesota tax withheld", v("mnWithholding"), true),
    L("21", "Estimated payments", v("mnEstimatedPayments")),
    L("22", "Refundable credits (M1REF)", v("refundableCredits")),
    L("23", "Total payments", v("payments"), true),
    L("24", "Refund", v("refund"), true),
    L("26", "Amount you owe", v("owed"), true),
  ]));
  out.push(form("M1M", "Schedule M1M — Subtractions", [
    L("13", "Charitable subtraction", raw("mnItemizing") ? 0 : v("charitySubtraction")),
    L("14", "Social Security subtraction", v("socialSecuritySubtraction")),
    L("17", "529 subtraction", v("subtraction529")),
    L("18", "U.S. bond interest", v("usBondInterest")),
    L("19", "K-12 education subtraction", num(k12.subtraction)),
    L("MB", "Bonus depreciation subtraction (M1MB)", v("bonusSubtraction")),
  ]));
  if (v("bonusAddition") || v("bonusSubtraction")) out.push(form("M1MB", "Schedule M1MB — Business income additions and subtractions", [L("1", "Bonus depreciation addition (80%)", v("bonusAddition")), L("10", "Bonus depreciation subtraction (a fifth of earlier years')", v("bonusSubtraction"))]));
  if (raw("mnItemizing")) out.push(form("M1SA", "Schedule M1SA — Itemized deductions", [L("total", "Minnesota itemized deductions", v("itemizedDeductions"), true)]));
  out.push(form("M1C", "Schedule M1C — Nonrefundable credits", [L("1", "Marriage credit", v("marriageCredit")), L("7", "529 credit", v("credit529")), L("SLC", "Student loan credit (M1SLC)", v("studentLoanCredit"))]));
  out.push(form("M1CWFC", "Schedule M1CWFC — Child and working family credits", [L("child", "Child tax credit", v("childCredit")), L("wfc", "Working family credit", v("workingFamilyCredit")), L("total", "Total", num(cw.total))]));
  out.push(form("M1REF", "Schedule M1REF — Refundable credits", [L("K-12", "K-12 education credit (M1ED)", v("k12Credit")), L("care", "Dependent care credit (M1CD)", v("dependentCareCredit")), L("rent", "Renter's credit (M1RENT)", v("rentersCredit"))]));
  if ((v("residencyRatio") ?? 1) < 1) out.push(form("M1NR", "Schedule M1NR — Part-year", [L("ratio", "Minnesota share", v("residencyRatio"), true, "rate")]));
  if (v("homesteadRefund")) out.push(form("M1PR", "Form M1PR — Homestead Credit Refund (filed apart)", [L("refund", "Refund", v("homesteadRefund"), true), L("special", "Special refund (M1PR-SR)", v("homesteadSpecialRefund"))]));
  return out.filter(Boolean);
}

export function returnForms(one) {
  if (!one?.federal?.result || !one?.minnesota?.result) return [];
  return [...federalForms(one.federal.result), ...minnesotaForms(one.minnesota.result)];
}
