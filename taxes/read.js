// taxes/read.js — PURE: reading a tax form or a past return into facts
// (TAX_DESIGN.md §2 #2 and #9; step 2 and 6).
//
// The text comes from the device (a PDF's text layer, or the phone's own text
// recognition for a scan) and is masked (taxes/mask.js) before it leaves: the model
// sees amounts and names, never SSNs or account numbers. The tax-read Supabase
// function sends it to Claude with the prompt below and returns JSON; parseReading()
// checks every value before anything is saved, and readingToFacts() merges it into
// the year's facts, marking each value "read by Liv" for review.
//
// Used by the client (prompt-free: parse + merge) and bundled into
// supabase/functions/tax-read (prompt + parse) — keep it dependency-free.

export const READ_KINDS = Object.freeze(["W-2", "1099-INT", "1099-DIV", "1099-composite", "1099-B", "1099-R", "5498", "1098", "1098-T", "1098-E", "1099-SSA", "1099-G", "1099-SA", "1099-NEC", "1099-K", "1095-A", "W-2G", "1099-C", "1099-DA", "1099-PATR", "K-1", "MN-CRP", "MN-PTR", "return"]);

// Form 8949 boxes: A/B/C short-term (basis reported / not reported / no 1099-B),
// D/E/F long-term likewise. Most brokers' 1099-B summaries group sales this way.
export const SALE_CATEGORIES = Object.freeze(["A", "B", "C", "D", "E", "F"]);
export const isLongTerm = (c) => c === "D" || c === "E" || c === "F";

const SALES = `"sales": [{"category": "A|B|C|D|E|F", "proceeds": 0, "basis": 0, "washSale": 0, "marketDiscount": 0}]`;
const FORM_FIELDS = {
  "W-2": `{"employer": "...", "employeeName": "first and last name as printed", "wages": 0, "fedWithheld": 0, "ssWages": 0, "medicareWages": 0, "medicareWithheld": 0, "dependentCareBenefits": 0, "state": "MN", "stateWages": 0, "stateWithheld": 0, "box12": [{"code": "DD", "amount": 0}], "paidLeavePremium": 0}  (paidLeavePremium = a box 14 amount labeled MN PFL, MN Paid Leave or similar (the employee's paid leave premium), else 0; wages = box 1, fedWithheld = box 2, ssWages = box 3, medicareWages = box 5, medicareWithheld = box 6, dependentCareBenefits = box 10, state = box 15, stateWages = box 16, stateWithheld = box 17)`,
  "1099-INT": `{"payer": "...", "recipientName": "...", "amount": 0, "usBondInterest": 0, "withheld": 0, "taxExempt": 0}  (amount = box 1, usBondInterest = box 3, withheld = box 4, taxExempt = box 8)`,
  "1099-DIV": `{"payer": "...", "recipientName": "...", "ordinary": 0, "qualified": 0, "capGainDist": 0, "section199A": 0, "withheld": 0}  (ordinary = box 1a, qualified = box 1b, capGainDist = box 2a, section199A = box 5 section 199A dividends, withheld = box 4)`,
  "1099-composite": `{"payer": "...", "recipientName": "...", "interest": {"amount": 0, "usBondInterest": 0, "withheld": 0, "taxExempt": 0, "foreignTax": 0}, "dividends": {"ordinary": 0, "qualified": 0, "capGainDist": 0, "section199A": 0, "withheld": 0, "foreignTax": 0, "foreignCountry": "..."}, ${SALES}, "withheld": 0}  (a broker's consolidated 1099. interest = 1099-INT boxes 1, 3, 4, 8, 6; dividends = 1099-DIV boxes 1a, 1b, 2a, 5, 4, 7, 8. sales = the 1099-B summary, one row per Form 8949 category: A short-term basis reported, B short-term basis not reported, D long-term basis reported, E long-term basis not reported, C/F when no 1099-B; proceeds, cost basis, wash sale loss disallowed (box 1g), accrued market discount (box 1f). Leave a section with zeros when the document doesn't have it.)`,
  "1099-B": `{"payer": "...", "recipientName": "...", ${SALES}, "withheld": 0}  (one row per Form 8949 category summarizing the sales: A/B short-term basis reported/not reported, D/E long-term basis reported/not reported; washSale = box 1g, marketDiscount = box 1f)`,
  "1099-R": `{"payer": "...", "recipientName": "...", "gross": 0, "taxable": 0, "taxableNotDetermined": false, "withheld": 0, "distributionCode": "7", "iraSepSimple": false, "stateWithheld": 0, "state": "MN"}  (gross = box 1, taxable = box 2a, taxableNotDetermined = box 2b first checkbox, withheld = box 4, distributionCode = box 7 code(s), iraSepSimple = the IRA/SEP/SIMPLE box, stateWithheld = box 14, state = box 15)`,
  "5498": `{"trustee": "...", "participantName": "...", "iraContributions": 0, "rothContributions": 0, "rolloverContributions": 0, "rothConversion": 0, "taxYear": 2026}  (iraContributions = box 1, rolloverContributions = box 2, rothConversion = box 3, rothContributions = box 10; taxYear = the year the contributions are for)`,
  "1098": `{"lender": "...", "borrowerName": "...", "mortgageInterest": 0, "balance": 0, "points": 0, "mortgageInsurance": 0, "realEstateTax": 0, "originationDate": "YYYY-MM-DD"}  (mortgageInterest = box 1, balance = box 2 outstanding principal, originationDate = box 3, points = box 6 points paid on purchase of principal residence, mortgageInsurance = box 5 mortgage insurance premiums, realEstateTax = box 10 when it says property tax; else 0)`,
  "1098-T": `{"school": "...", "studentName": "...", "paymentsReceived": 0, "scholarships": 0, "atLeastHalfTime": true, "graduate": false}  (paymentsReceived = box 1, scholarships = box 5, atLeastHalfTime = box 8 checked, graduate = box 9 checked)`,
  "1098-E": `{"lender": "...", "borrowerName": "...", "interest": 0}  (interest = box 1 student loan interest received by lender)`,
  "1099-SSA": `{"beneficiaryName": "...", "netBenefits": 0, "withheld": 0}  (Form SSA-1099: netBenefits = box 5 net benefits, negative if repaid; withheld = box 6 voluntary federal tax withheld)`,
  "1099-G": `{"payer": "...", "recipientName": "...", "unemployment": 0, "stateRefund": 0, "refundYear": 2025, "withheld": 0, "paidLeave": 0, "paidLeaveKind": "family|medical|", "stateWithheld": 0, "agricultural": 0}  (agricultural = box 7 agricultural payments — on a CCC-1099-G from the USDA / Commodity Credit Corporation, the program payments; unemployment = box 1, stateRefund = box 2 state or local income tax refund, refundYear = box 3, withheld = box 4, stateWithheld = box 11. If the payer is a state paid family and medical leave program — e.g. Minnesota Paid Leave / DEED Paid Leave — put the benefits in paidLeave (not unemployment) and paidLeaveKind "family" for family leave (bonding with a new child, caring for family) or "medical" for the person's own serious health condition or pregnancy recovery, or "" if the form doesn't say)`,
  "1099-SA": `{"trustee": "...", "recipientName": "...", "distribution": 0, "code": "1", "accountType": "HSA"}  (distribution = box 1 gross distribution, code = box 3 distribution code, accountType = box 5: HSA, Archer MSA or MA MSA)`,
  "1099-NEC": `{"payer": "...", "recipientName": "...", "amount": 0, "withheld": 0, "stateWithheld": 0}  (amount = box 1 nonemployee compensation, withheld = box 4, stateWithheld = box 5)`,
  "1099-K": `{"payer": "...", "recipientName": "...", "amount": 0, "withheld": 0}  (amount = box 1a gross amount of payment transactions, withheld = box 4)`,
  "1095-A": `{"marketplace": "...", "premiums": 0, "slcsp": 0, "advance": 0}  (annual totals, line 33: premiums = column A, slcsp = column B second lowest cost silver plan, advance = column C advance payment of premium tax credit)`,
  "W-2G": `{"payer": "...", "winnerName": "...", "winnings": 0, "withheld": 0}  (winnings = box 1, withheld = box 4)`,
  "1099-C": `{"creditor": "...", "debtorName": "...", "amount": 0}  (amount = box 2 amount of debt discharged)`,
  "1099-DA": `{"broker": "...", "recipientName": "...", ${SALES.replace("A|B|C|D|E|F", "G|H|I|J|K|L")}, "withheld": 0}  (digital assets. One row per Form 8949 box: G short-term basis reported, H short-term basis not reported, I short-term no 1099-DA, J long-term basis reported, K long-term basis not reported, L long-term no 1099-DA; proceeds, cost basis, wash sale 0, market discount 0)`,
  "1099-PATR": `{"payer": "...", "recipientName": "...", "patronage": 0, "nonpatronage": 0, "perUnit": 0, "withheld": 0, "deduction199Ag": 0, "qualifiedPayments": 0}  (patronage = box 1 patronage dividends, nonpatronage = box 2, perUnit = box 3 per-unit retain allocations, withheld = box 4 federal income tax withheld, deduction199Ag = the section 199A(g) deduction passed through to the patron, box 6, qualifiedPayments = box 7 qualified payments (section 199A(b)(7)))`,
  "K-1": `{"entity": "...", "partnerName": "...", "kind": "1065|1120S|1041", "ordinary": 0, "rental": 0, "interest": 0, "dividends": 0, "qualified": 0, "shortTerm": 0, "longTerm": 0, "guaranteed": 0, "seEarnings": 0, "qbi": 0, "w2Wages": 0, "ubia": 0, "sstb": false}  (w2Wages, ubia and sstb come from the §199A statement attached to box 20 code Z / box 17 code V: W-2 wages, unadjusted basis of qualified property, and whether it's a specified service trade or business. 1065: ordinary = box 1, rental = box 2 + 3, guaranteed = box 4c, interest = box 5, dividends = box 6a, qualified = 6b, shortTerm = box 8, longTerm = box 9a, seEarnings = box 14 code A, qbi = box 20 code Z amount. 1120-S: ordinary = box 1, rental = 2 + 3, interest = 4, dividends = 5a, qualified = 5b, shortTerm = 7, longTerm = 8a, qbi = box 17 code V. 1041: interest = 1, dividends = 2a, qualified = 2b, shortTerm = 3, longTerm = 4a, ordinary = 6.)`,
  "MN-CRP": `{"landlord": "...", "renterName": "...", "rentYear": 2026, "rentPaid": 0, "lineA": 0}  (Minnesota Certificate of Rent Paid: rentPaid = line 3, the rent paid for occupancy; lineA = line A if filled in, else 0)`,
  "MN-PTR": `{"payableYear": 2027, "propertyTax": 0, "priorYearTax": 0}  (Minnesota Statement of Property Taxes Payable: payableYear = the year the taxes are payable; propertyTax = line 1, property tax to use for your homestead credit refund, for that year; priorYearTax = the same line for the previous year's column if shown, else 0)`,
  "return": `{"taxYear": 2025, "filingStatus": "mfj|mfs|single|hoh|qss", "taxpayerFirstName": "...", "spouseFirstName": "..." or null, "dependents": [{"firstName": "...", "relationship": "...", "childTaxCredit": true}], "employers": ["..."], "payers": [{"form": "1099-INT|1099-DIV|1099-R|1099-B|SSA-1099", "name": "..."}], "lines": {"wages": 0, "taxableInterest": 0, "ordinaryDividends": 0, "qualifiedDividends": 0, "capitalGain": 0, "agi": 0, "deduction": 0, "itemized": false, "taxableIncome": 0, "tax": 0, "totalTax": 0, "withholding": 0, "refund": 0, "owed": 0}, "itemizedDetail": {"mortgageInterest": 0, "realEstateTax": 0, "charity": 0, "medical": 0} or null, "minnesota": {"taxableIncome": 0, "tax": 0 (M1 line 10, before credits), "subtraction529": 0, "refund": 0, "owed": 0} or null, "estimatedPayments": 0, "appliedToNextYear": 0, "capitalLossCarryover": {"shortTerm": 0, "longTerm": 0}, "carryovers": {"iraBasisTaxpayer": 0, "iraBasisSpouse": 0, "passive": 0, "nol": 0, "amtCredit": 0, "charity": 0, "section179": 0}}  (lines.tax = Form 1040 line 16, the tax before credits; lines.totalTax = line 24. capitalLossCarryover = the Capital Loss Carryover Worksheet's amounts carried to next year, as positive numbers; 0 when there's none. carryovers, each 0 when the form isn't there: iraBasis* = Form 8606 line 14 (total basis in traditional IRAs) for each person; passive = Form 8582 unallowed losses carried forward; nol = net operating loss carried to next year; amtCredit = Form 8801 line 26 (credit carryforward); charity = contributions carried to next year; section179 = Form 4562 line 13 (carryover of disallowed deduction))`,
};

// The system prompt for one reading. `kind` is a READ_KINDS value.
export function readPrompt(kind) {
  if (!FORM_FIELDS[kind]) throw new Error(`tax-read: unknown kind ${kind}`);
  const what = kind === "return"
    ? "a filed US individual income tax return (Form 1040 and schedules, possibly with the Minnesota M1 and schedules)"
    : `a tax form ${kind}`;
  return [
    `You read ${what} for a household's tax app. The text was read from a PDF or a photo, so columns may be out of order; use the box labels and numbers.`,
    "Identification numbers were replaced with placeholders like SSN-1 or ACCOUNT-1; leave them out entirely.",
    'Reply with ONLY valid JSON, no markdown: {"reading": {...}, "confidence": "high|medium|low", "notes": "short note about anything unclear, or empty"}',
    `Shape: ${FORM_FIELDS[kind]}`,
    "Amounts are plain numbers in dollars (no $ or commas). Use 0 when a box is blank. Use null for a name you can't find. Never guess an amount you can't see; mark confidence low instead.",
  ].join("\n");
}

const MONEY_MAX = 50_000_000;
const money = (v) => {
  const n = typeof v === "string" ? Number(v.replace(/[$,\s]/g, "")) : Number(v);
  return Number.isFinite(n) && Math.abs(n) <= MONEY_MAX ? Math.round(n * 100) / 100 : 0;
};
const text = (v, max = 80) => (typeof v === "string" ? v.replace(/\b(?:SSN|ROUTING|ACCOUNT)-\d+\b/g, "").replace(/\s+/g, " ").trim().slice(0, max) : "");
const STATUSES = new Set(["mfj", "mfs", "single", "hoh", "qss"]);

// The model's reply → { reading, confidence, notes } with every value checked, or null.
export function parseReading(kind, reply) {
  const m = String(reply || "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  let j;
  try { j = JSON.parse(m[0]); } catch { return null; }
  const r = j?.reading;
  if (!r || typeof r !== "object") return null;
  const confidence = ["high", "medium", "low"].includes(j.confidence) ? j.confidence : "low";
  const notes = text(j.notes, 300);
  let reading;
  if (kind === "W-2") {
    reading = {
      employer: text(r.employer), employeeName: text(r.employeeName),
      wages: money(r.wages), fedWithheld: money(r.fedWithheld), ssWages: money(r.ssWages),
      medicareWages: money(r.medicareWages), medicareWithheld: money(r.medicareWithheld),
      dependentCareBenefits: money(r.dependentCareBenefits), state: text(r.state, 2).toUpperCase(),
      stateWages: money(r.stateWages), stateWithheld: money(r.stateWithheld),
      paidLeavePremium: money(r.paidLeavePremium),
      box12: (Array.isArray(r.box12) ? r.box12 : []).slice(0, 8).map((b) => ({ code: text(b?.code, 2).toUpperCase(), amount: money(b?.amount) })).filter((b) => /^[A-Z]{1,2}$/.test(b.code)),
    };
  } else if (kind === "1099-INT") {
    reading = { payer: text(r.payer), recipientName: text(r.recipientName), amount: money(r.amount), usBondInterest: money(r.usBondInterest), withheld: money(r.withheld), taxExempt: money(r.taxExempt) };
  } else if (kind === "1099-DIV") {
    reading = { payer: text(r.payer), recipientName: text(r.recipientName), ordinary: money(r.ordinary), qualified: money(r.qualified), capGainDist: money(r.capGainDist), section199A: money(r.section199A), withheld: money(r.withheld) };
  } else if (kind === "1099-composite" || kind === "1099-B") {
    const sales = (Array.isArray(r.sales) ? r.sales : []).slice(0, 12).map((x) => ({
      category: SALE_CATEGORIES.includes(String(x?.category || "").toUpperCase()) ? String(x.category).toUpperCase() : "",
      proceeds: money(x?.proceeds), basis: money(x?.basis), washSale: money(x?.washSale), marketDiscount: money(x?.marketDiscount),
    })).filter((x) => x.category && (x.proceeds || x.basis));
    reading = { payer: text(r.payer), recipientName: text(r.recipientName), sales, withheld: money(r.withheld) };
    if (kind === "1099-composite") {
      const i = r.interest || {}; const d = r.dividends || {};
      reading.interest = { amount: money(i.amount), usBondInterest: money(i.usBondInterest), withheld: money(i.withheld), taxExempt: money(i.taxExempt), foreignTax: money(i.foreignTax) };
      reading.dividends = { ordinary: money(d.ordinary), qualified: money(d.qualified), capGainDist: money(d.capGainDist), section199A: money(d.section199A), withheld: money(d.withheld), foreignTax: money(d.foreignTax), foreignCountry: text(d.foreignCountry, 40) };
    }
  } else if (kind === "1099-R") {
    reading = {
      payer: text(r.payer), recipientName: text(r.recipientName), gross: money(r.gross), taxable: money(r.taxable),
      taxableNotDetermined: r.taxableNotDetermined === true, withheld: money(r.withheld),
      distributionCode: text(r.distributionCode, 4).toUpperCase().replace(/[^0-9A-Z]/g, ""), iraSepSimple: r.iraSepSimple === true,
      stateWithheld: money(r.stateWithheld), state: text(r.state, 2).toUpperCase(),
    };
  } else if (kind === "5498") {
    const y = Number(r.taxYear);
    reading = { trustee: text(r.trustee), participantName: text(r.participantName), iraContributions: money(r.iraContributions), rothContributions: money(r.rothContributions), rolloverContributions: money(r.rolloverContributions), rothConversion: money(r.rothConversion), taxYear: Number.isInteger(y) ? y : null };
  } else if (kind === "1098") {
    reading = { lender: text(r.lender), borrowerName: text(r.borrowerName), mortgageInterest: money(r.mortgageInterest), balance: money(r.balance), points: money(r.points), mortgageInsurance: money(r.mortgageInsurance), realEstateTax: money(r.realEstateTax), originationDate: /^\d{4}-\d{2}-\d{2}$/.test(String(r.originationDate || "")) ? r.originationDate : "" };
  } else if (kind === "1098-T") {
    reading = { school: text(r.school), studentName: text(r.studentName), paymentsReceived: money(r.paymentsReceived), scholarships: money(r.scholarships), atLeastHalfTime: Boolean(r.atLeastHalfTime), graduate: Boolean(r.graduate) };
  } else if (kind === "1098-E") {
    reading = { lender: text(r.lender), borrowerName: text(r.borrowerName), interest: money(r.interest) };
  } else if (kind === "1099-SSA") {
    reading = { beneficiaryName: text(r.beneficiaryName), netBenefits: Number(r.netBenefits) || 0, withheld: money(r.withheld) };
  } else if (kind === "1099-G") {
    const y = Number(r.refundYear);
    reading = { payer: text(r.payer), recipientName: text(r.recipientName), unemployment: money(r.unemployment), stateRefund: money(r.stateRefund), refundYear: Number.isInteger(y) ? y : null, withheld: money(r.withheld), paidLeave: money(r.paidLeave), paidLeaveKind: r.paidLeaveKind === "medical" ? "medical" : r.paidLeaveKind === "family" ? "family" : "", stateWithheld: money(r.stateWithheld), agricultural: money(r.agricultural) };
  } else if (kind === "1099-PATR") {
    reading = { payer: text(r.payer), recipientName: text(r.recipientName), patronage: money(r.patronage), nonpatronage: money(r.nonpatronage), perUnit: money(r.perUnit), withheld: money(r.withheld), deduction199Ag: money(r.deduction199Ag), qualifiedPayments: money(r.qualifiedPayments) };
  } else if (kind === "1099-SA") {
    reading = { trustee: text(r.trustee), recipientName: text(r.recipientName), distribution: money(r.distribution), code: text(r.code), accountType: text(r.accountType) };
  } else if (kind === "1099-NEC" || kind === "1099-K") {
    reading = { payer: text(r.payer), recipientName: text(r.recipientName), amount: money(r.amount), withheld: money(r.withheld), stateWithheld: money(r.stateWithheld) };
  } else if (kind === "1099-DA") {
    const rows = Array.isArray(r.sales) ? r.sales : [];
    reading = { payer: text(r.broker), recipientName: text(r.recipientName), sales: rows.filter((x) => "GHIJKL".includes(String(x?.category || "").toUpperCase()) && x.category).map((x) => ({ category: String(x.category).toUpperCase(), proceeds: money(x.proceeds), basis: money(x.basis), washSale: money(x.washSale), marketDiscount: money(x.marketDiscount) })), withheld: money(r.withheld) };
  } else if (kind === "K-1") {
    const n = (v) => Number(v) || 0;
    reading = { entity: text(r.entity), partnerName: text(r.partnerName), kind: ["1065", "1120S", "1041"].includes(r.kind) ? r.kind : "1065", ordinary: n(r.ordinary), rental: n(r.rental), interest: money(r.interest), dividends: money(r.dividends), qualified: money(r.qualified), shortTerm: n(r.shortTerm), longTerm: n(r.longTerm), guaranteed: money(r.guaranteed), seEarnings: n(r.seEarnings), qbi: n(r.qbi), w2Wages: money(r.w2Wages), ubia: money(r.ubia), sstb: r.sstb === true };
  } else if (kind === "1095-A") {
    reading = { marketplace: text(r.marketplace), premiums: money(r.premiums), slcsp: money(r.slcsp), advance: money(r.advance) };
  } else if (kind === "W-2G") {
    reading = { payer: text(r.payer), winnerName: text(r.winnerName), winnings: money(r.winnings), withheld: money(r.withheld) };
  } else if (kind === "1099-C") {
    reading = { creditor: text(r.creditor), debtorName: text(r.debtorName), amount: money(r.amount) };
  } else if (kind === "MN-CRP") {
    const y = Number(r.rentYear);
    reading = { landlord: text(r.landlord), renterName: text(r.renterName), rentYear: Number.isInteger(y) ? y : null, rentPaid: money(r.rentPaid), lineA: money(r.lineA) };
  } else if (kind === "MN-PTR") {
    const y = Number(r.payableYear);
    reading = { payableYear: Number.isInteger(y) ? y : null, propertyTax: money(r.propertyTax), priorYearTax: money(r.priorYearTax) };
  } else if (kind === "return") {
    const year = Number(r.taxYear);
    const L = r.lines || {};
    reading = {
      taxYear: Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : null,
      filingStatus: STATUSES.has(r.filingStatus) ? r.filingStatus : null,
      taxpayerFirstName: text(r.taxpayerFirstName, 40), spouseFirstName: text(r.spouseFirstName, 40),
      dependents: (Array.isArray(r.dependents) ? r.dependents : []).slice(0, 12).map((d) => ({ firstName: text(d?.firstName, 40), relationship: text(d?.relationship, 30), childTaxCredit: d?.childTaxCredit === true })).filter((d) => d.firstName),
      employers: (Array.isArray(r.employers) ? r.employers : []).map((e) => text(e)).filter(Boolean).slice(0, 10),
      payers: (Array.isArray(r.payers) ? r.payers : []).map((p) => ({ form: text(p?.form, 10), name: text(p?.name) })).filter((p) => p.name && /^(1099-(INT|DIV|R|B|G|NEC)|SSA-1099)$/.test(p.form)).slice(0, 20),
      lines: Object.fromEntries(["wages", "taxableInterest", "ordinaryDividends", "qualifiedDividends", "capitalGain", "agi", "deduction", "taxableIncome", "tax", "totalTax", "withholding", "refund", "owed"].map((k) => [k, money(L[k])])),
      itemized: L.itemized === true,
      itemizedDetail: r.itemizedDetail && typeof r.itemizedDetail === "object" ? { mortgageInterest: money(r.itemizedDetail.mortgageInterest), realEstateTax: money(r.itemizedDetail.realEstateTax), charity: money(r.itemizedDetail.charity), medical: money(r.itemizedDetail.medical) } : null,
      minnesota: r.minnesota && typeof r.minnesota === "object" ? { taxableIncome: money(r.minnesota.taxableIncome), tax: money(r.minnesota.tax), subtraction529: money(r.minnesota.subtraction529), refund: money(r.minnesota.refund), owed: money(r.minnesota.owed) } : null,
      estimatedPayments: money(r.estimatedPayments), appliedToNextYear: money(r.appliedToNextYear),
      capitalLossCarryover: { shortTerm: Math.abs(money(r.capitalLossCarryover?.shortTerm)), longTerm: Math.abs(money(r.capitalLossCarryover?.longTerm)) },
    };
    // What the return carried to the next year, in taxes/carryovers.js's shape.
    const c = r.carryovers && typeof r.carryovers === "object" ? r.carryovers : {};
    const pos = (v) => Math.abs(money(v));
    reading.carryovers = {
      capitalLoss: reading.capitalLossCarryover, passive: pos(c.passive), charity: pos(c.charity), nol: pos(c.nol), amtCredit: pos(c.amtCredit), foreignTax: 0, section179: pos(c.section179),
      iraBasis: { ...(pos(c.iraBasisTaxpayer) ? { taxpayer: pos(c.iraBasisTaxpayer) } : {}), ...(pos(c.iraBasisSpouse) ? { spouse: pos(c.iraBasisSpouse) } : {}) },
      mnBonus: [],
    };
  } else return null;
  return { reading, confidence, notes };
}

// Whose form is it? Match the printed name to the first names on file.
export function ownerFor(name, facts = {}) {
  const n = String(name || "").toLowerCase();
  const first = (x) => String(x || "").trim().toLowerCase().split(/\s+/)[0];
  const t = first(facts.taxpayer?.name);
  const s = first(facts.spouse?.name);
  if (s && n.split(/\s+/).includes(s) && !(t && n.split(/\s+/).includes(t))) return "spouse";
  return "taxpayer";
}

// Merge one reading of a filed document into the year's facts. Each item carries
// `doc` (the Document file id) so a re-read replaces it instead of adding a copy, and
// `liv: true` + confidence so the screen can say "read by Liv — check it".
export function readingToFacts(facts = {}, kind, { reading, confidence }, { docId } = {}) {
  const f = { ...facts };
  const mark = { doc: docId || "", liv: true, confidence };
  const upsert = (key, item) => {
    const list = [...(f[key] || [])];
    const i = docId ? list.findIndex((x) => x.doc === docId) : -1;
    if (i >= 0) list[i] = { ...list[i], ...item, ...mark, edited: undefined }; else list.push({ ...item, ...mark });
    f[key] = list;
  };
  if (kind === "W-2") {
    upsert("w2s", { owner: ownerFor(reading.employeeName, f), employer: reading.employer, wages: reading.wages, fedWithheld: reading.fedWithheld, stateWithheld: reading.state && reading.state !== "MN" ? 0 : reading.stateWithheld, medicareWages: reading.medicareWages, medicareWithheld: reading.medicareWithheld, dependentCareBenefits: reading.dependentCareBenefits || undefined, paidLeavePremium: reading.paidLeavePremium || undefined, box12: reading.box12 || [] });
  } else if (kind === "1099-INT") {
    upsert("interest", { owner: ownerFor(reading.recipientName, f), payer: reading.payer, amount: reading.amount, withheld: reading.withheld, taxExempt: reading.taxExempt, usBondInterest: reading.usBondInterest });
  } else if (kind === "1099-DIV") {
    upsert("dividends", { owner: ownerFor(reading.recipientName, f), payer: reading.payer, ordinary: reading.ordinary, qualified: reading.qualified, capGainDist: reading.capGainDist, section199A: reading.section199A, withheld: reading.withheld });
  } else if (kind === "1099-composite" || kind === "1099-B") {
    const owner = ownerFor(reading.recipientName, f);
    if (kind === "1099-composite") {
      const i = reading.interest; const d = reading.dividends;
      if (i.amount || i.taxExempt || i.withheld) upsert("interest", { owner, payer: reading.payer, amount: i.amount, withheld: i.withheld, taxExempt: i.taxExempt, foreignTax: i.foreignTax, usBondInterest: i.usBondInterest });
      if (d.ordinary || d.capGainDist || d.withheld) upsert("dividends", { owner, payer: reading.payer, ordinary: d.ordinary, qualified: d.qualified, capGainDist: d.capGainDist, section199A: d.section199A, withheld: d.withheld, foreignTax: d.foreignTax });
    }
    if (reading.sales.length) upsert("sales", { owner, payer: reading.payer, rows: reading.sales, withheld: reading.withheld });
  } else if (kind === "1099-R") {
    upsert("retirement", { owner: ownerFor(reading.recipientName, f), payer: reading.payer, gross: reading.gross, taxable: reading.taxable, taxableNotDetermined: reading.taxableNotDetermined, withheld: reading.withheld, code: reading.distributionCode, ira: reading.iraSepSimple, stateWithheld: reading.state && reading.state !== "MN" ? 0 : reading.stateWithheld });
  } else if (kind === "5498") {
    upsert("iraAccounts", { owner: ownerFor(reading.participantName, f), trustee: reading.trustee, traditional: reading.iraContributions, roth: reading.rothContributions, rollover: reading.rolloverContributions, conversion: reading.rothConversion, forYear: reading.taxYear });
  } else if (kind === "1098-T") {
    // The student may be a dependent; the AOTC guess (undergraduate, at least half-time)
    // shows on the card to check.
    const first = String(reading.studentName || "").trim().toLowerCase().split(/\s+/)[0];
    const dep = (f.dependents || []).find((d) => d.name && String(d.name).trim().toLowerCase().split(/\s+/)[0] === first);
    upsert("students", { who: dep ? `dep:${dep.name}` : ownerFor(reading.studentName, f), school: reading.school, expenses: reading.paymentsReceived, scholarships: reading.scholarships, aotc: reading.atLeastHalfTime && !reading.graduate });
  } else if (kind === "1098-E") {
    // Interest from every lender adds up; one entry per Document file.
    const loans = { ...(f.loans1098E || {}), [docId || `e-${Object.keys(f.loans1098E || {}).length}`]: { lender: reading.lender, interest: reading.interest, ...mark } };
    f.loans1098E = loans;
    // Each 1098-E belongs to the borrower named on it; the loans list adds up by person.
    loans[docId || Object.keys(loans).slice(-1)[0]].owner = ownerFor(reading.borrowerName, f);
    if (!f.adjustments?.studentLoanTyped) f.adjustments = { ...(f.adjustments || {}), studentLoanInterest: Math.round(Object.values(loans).reduce((t, l) => t + (Number(l.interest) || 0), 0) * 100) / 100 };
    const list = [...(f.studentLoans || [])];
    for (const owner of new Set(Object.values(loans).map((l) => l.owner || "taxpayer"))) {
      const sum = Math.round(Object.values(loans).filter((l) => (l.owner || "taxpayer") === owner).reduce((t, l) => t + (Number(l.interest) || 0), 0) * 100) / 100;
      const i = list.findIndex((l) => (l.owner || "taxpayer") === owner);
      if (i < 0) list.push({ owner, interest: sum, plan: "rap", liv: true });
      else if (!list[i].interestTyped) list[i] = { ...list[i], interest: sum };
    }
    f.studentLoans = list;
  } else if (kind === "1099-SSA") {
    upsert("socialSecurity", { owner: ownerFor(reading.beneficiaryName, f), benefits: reading.netBenefits, withheld: reading.withheld });
  } else if (kind === "1099-G") {
    const owner = ownerFor(reading.recipientName, f);
    if (reading.paidLeave) upsert("paidLeave", { owner, payer: reading.payer, amount: reading.paidLeave, withheld: reading.withheld, stateWithheld: reading.stateWithheld, kind: reading.paidLeaveKind || "family", kindGuessed: !reading.paidLeaveKind });
    else if (reading.unemployment || reading.withheld) upsert("unemploymentForms", { owner, payer: reading.payer, amount: reading.unemployment, withheld: reading.withheld });
    // Whether a state refund is taxable depends on last year's itemizing; it's noted for
    // the screen, not added in.
    if (reading.stateRefund) f.stateRefund1099G = { ...mark, amount: reading.stateRefund, year: reading.refundYear };
    // USDA program payments (CCC-1099-G box 7) belong on Schedule F line 4.
    if (reading.agricultural) farmForm(f, docId, { form: kind, payer: reading.payer, owner, agPayments: reading.agricultural, ...mark });
  } else if (kind === "1099-PATR") {
    // Co-op distributions → Schedule F line 3; the §199A(g) deduction → the business income deduction.
    const owner = ownerFor(reading.recipientName, f);
    // Box 7 (qualified payments) sets the §199A(b)(7) patron cut. A form with nothing on it
    // that touches the return doesn't start a farm card.
    const coop = Math.round((reading.patronage + reading.nonpatronage + reading.perUnit) * 100) / 100;
    if (coop > 0 || reading.deduction199Ag > 0 || reading.withheld > 0 || reading.qualifiedPayments > 0) {
      farmForm(f, docId, { form: kind, payer: reading.payer, owner, coop, coopDeduction: reading.deduction199Ag, withheld: reading.withheld, qualifiedPayments: reading.qualifiedPayments, ...mark });
    }
  } else if (kind === "1099-SA") {
    // Code 1 is a normal distribution; others (excess removed, death, transfer) need a look.
    const owner = ownerFor(reading.recipientName, f);
    const list = [...(f.hsa || [])];
    const i = list.findIndex((h) => (h.owner || "taxpayer") === owner);
    const item = { ...(i >= 0 ? list[i] : { owner, coverage: "self" }), distributions: reading.distribution, distributionCode: reading.code, ...mark };
    if (i >= 0) list[i] = item; else list.push(item);
    f.hsa = list;
  } else if (kind === "1099-NEC" || kind === "1099-K") {
    // Business income: the forms add up per person; a business whose income wasn't typed
    // takes their total (a 1099-K can include personal payments — the card says so).
    const owner = ownerFor(reading.recipientName, f);
    const forms = { ...(f.bizForms || {}), [docId || `b-${Object.keys(f.bizForms || {}).length}`]: { form: kind, payer: reading.payer, amount: reading.amount, withheld: reading.withheld, owner, ...mark } };
    f.bizForms = forms;
    const total = Math.round(Object.values(forms).filter((x) => x.owner === owner).reduce((t, x) => t + (Number(x.amount) || 0), 0) * 100) / 100;
    const list = [...(f.businesses || [])];
    const mine = list.map((b, i) => [b, i]).filter(([b]) => (b.owner || "taxpayer") === owner);
    if (!mine.length) list.push({ owner, name: reading.payer, income: total, liv: true });
    else if (mine.length === 1 && !mine[0][0].incomeTyped) list[mine[0][1]] = { ...mine[0][0], income: total, liv: true };
    f.businesses = list;
  } else if (kind === "1099-DA") {
    if (reading.sales.length) upsert("sales", { owner: ownerFor(reading.recipientName, f), payer: reading.payer, rows: reading.sales, withheld: reading.withheld, digital: true });
  } else if (kind === "K-1") {
    // Passive unless you work in the business — the card asks.
    upsert("k1s", { owner: ownerFor(reading.partnerName, f), entity: reading.entity, kind: reading.kind, ordinary: reading.ordinary, rental: reading.rental, interest: reading.interest, dividends: reading.dividends, qualified: reading.qualified, shortTerm: reading.shortTerm, longTerm: reading.longTerm, guaranteed: reading.guaranteed, seEarnings: reading.seEarnings, qbi: reading.qbi, w2Wages: reading.w2Wages, ubia: reading.ubia, sstb: reading.sstb });
  } else if (kind === "1095-A") {
    // One policy for the household is the usual case; several add up (one per file).
    const pols = { ...(f.policies1095A || {}), [docId || `a-${Object.keys(f.policies1095A || {}).length}`]: { premiums: reading.premiums, slcsp: reading.slcsp, advance: reading.advance, ...mark } };
    f.policies1095A = pols;
    const add = (k) => Math.round(Object.values(pols).reduce((t, x) => t + (Number(x[k]) || 0), 0) * 100) / 100;
    f.marketplace = { premiums: add("premiums"), slcsp: add("slcsp"), advance: add("advance") };
  } else if (kind === "W-2G") {
    upsert("gambling", { owner: ownerFor(reading.winnerName, f), payer: reading.payer, winnings: reading.winnings, withheld: reading.withheld });
  } else if (kind === "1099-C") {
    upsert("cancelledDebt", { owner: ownerFor(reading.debtorName, f), creditor: reading.creditor, amount: reading.amount });
  } else if (kind === "MN-CRP") {
    // Several CRPs in a year (a move) add up; one per Document file.
    const crps = { ...(f.crps || {}), [docId || `crp-${Object.keys(f.crps || {}).length}`]: { landlord: reading.landlord, rentPaid: reading.rentPaid, lineA: reading.lineA, ...mark } };
    f.crps = crps;
    const total = Object.values(crps).reduce((s, c) => s + (Number(c.rentPaid) || 0), 0);
    const lineA = Object.values(crps).reduce((s, c) => s + (Number(c.lineA) || 0), 0);
    if (!f.housing?.rentTyped) f.housing = { ...(f.housing || {}), type: f.housing?.type === "own" ? "own" : "rent", rentPaid: Math.round(total * 100) / 100, crpLineA: Math.round(lineA * 100) / 100 };
  } else if (kind === "MN-PTR") {
    if (!f.housing?.taxTyped) f.housing = { ...(f.housing || {}), type: f.housing?.type === "rent" ? "rent" : "own", propertyTax: reading.propertyTax, ...(reading.priorYearTax ? { priorPropertyTax: reading.priorYearTax } : {}) };
    f.readPTR = { ...mark, payableYear: reading.payableYear };
  } else if (kind === "1098") {
    // Mortgage interest is one number in the facts; a lender's 1098 sets it unless typed.
    const typed = f.itemized?.mortgageInterestTyped;
    if (!typed) f.itemized = { ...(f.itemized || {}), mortgageInterest: reading.mortgageInterest, mortgageBalance: reading.balance, ...(reading.realEstateTax ? { realEstateTax: reading.realEstateTax } : {}) };
    // Points and mortgage insurance from the 1098 (purchase-year points are box 6).
    if (reading.points && !f.itemized?.pointsTyped) f.itemized = { ...(f.itemized || {}), mortgagePoints: reading.points };
    if (reading.mortgageInsurance && !f.itemized?.pmiTyped) f.itemized = { ...(f.itemized || {}), mortgageInsurance: reading.mortgageInsurance };
    // A 1098 means a home: "Your home" switches to owning unless it was chosen.
    if (!f.housing?.type || f.housing.type === "none") f.housing = { ...(f.housing || {}), type: "own" };
    f.read1098 = { ...mark, lender: reading.lender };
  }
  return f;
}

// A past return → what it tells next year: the people, who to expect forms from,
// and a summary kept for the year-over-year check. Doesn't overwrite typed answers.
export function pastReturnToFacts(nextYearFacts = {}, { reading }) {
  const f = { ...nextYearFacts };
  if (!f.taxpayer?.name && reading.taxpayerFirstName) f.taxpayer = { ...(f.taxpayer || {}), name: reading.taxpayerFirstName };
  if (!f.spouse?.name && reading.spouseFirstName) f.spouse = { ...(f.spouse || {}), name: reading.spouseFirstName };
  const co = reading.capitalLossCarryover || {};
  if ((co.shortTerm || co.longTerm) && !f.capitalLossCarryover?.typed) f.capitalLossCarryover = { shortTerm: co.shortTerm || 0, longTerm: co.longTerm || 0, fromReturn: true };
  if (!(f.dependents || []).length && reading.dependents.length) {
    f.dependents = reading.dependents.map((d) => ({ name: d.firstName, under17: d.childTaxCredit, fromReturn: true }));
  }
  return f;
}

// The summary row for the return's own year (kept for comparisons and the checklist).
export function pastReturnSummary({ reading, confidence }, { docId } = {}) {
  return {
    filedReturn: { ...reading, confidence, doc: docId || "" },
    w2s: reading.employers.map((employer) => ({ employer, fromReturn: true })),
  };
}

// Expected forms for next year from a past return's employers and payers.
export function expectedFromReturn(reading) {
  return [
    ...(reading?.employers || []).map((e) => ({ form: "W-2", issuer: e })),
    ...(reading?.payers || []).map((p) => ({ form: p.form === "SSA-1099" ? "1099-SSA" : p.form, issuer: p.name })),
  ];
}

// Farm forms (1099-PATR, CCC-1099-G) are kept per document and added up on that
// person's first farm, unless a farm field was typed (taxes/facts.js). A farm card is
// started if there isn't one.
function farmForm(f, docId, item) {
  f.farmForms = { ...(f.farmForms || {}), [docId || `f-${Object.keys(f.farmForms || {}).length}`]: item };
  if (!(f.farms || []).some((x) => (x.owner || "taxpayer") === item.owner)) f.farms = [...(f.farms || []), { owner: item.owner, name: item.payer ? "" : "", workers: [], fromForms: true }];
}
