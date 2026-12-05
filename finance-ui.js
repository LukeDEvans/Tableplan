import { reviewGestureAxis, reviewGestureAction, REVIEW_GESTURE } from './finance-review-gesture.js';
import { financeMonthsToSnapshot, financeOffsettingPairIds, financeTransferPairIds, financePendingDuplicates, localMonthKey, monthKeyOffset, financeMonthEntry, financeMonthEntryTotals, financeMonthEntriesMatch, financeTxnsCoverMonth, financeUncategorizedByMonth, financeProjectedSpend, financeMonthsToBackfill } from './finance-actuals.js';
import { dedupeFinanceRecurring } from './finance-sync.js';
import { parseCsvRows, aggregateCsvBackfill, csvRowsToTxns, dedupeImport, findDuplicateCsvAccount } from './finance-csv.js';
import { saveFile } from './save-file.js';
import { financeMerchantTokens, financeMerchantKey, financeMemoryKey, storeAccountsView, snapshotWindowTxns, recentTxns, manualTxnToRow, mergeManualTxns, manualRowsToCopy, planAccountRemap, remapCandidateAccounts, suggestRemapTarget, carrySupersededAnnotations } from './finance-transactions.js';
import { createFinanceTxnStore, FIN_TXN_DB, FIN_TXN_STORES } from './finance-txn-store.js';
import { createIdbStorage, createMemoryStorage } from './content-store/storage.js';
import { usableViewportBottom, notificationsWindowBox } from './dock-space.js';
import { linkOutAttrs } from './link-out.js';
import { matchReceipts, receiptStatus, RECEIPT_STATUS_LABEL, receiptAutoSplit } from './receipt-matcher.js';
import { duplicateMap } from './receipt-duplicates.js';
import { receiptOnlyPurchases, carryReceiptRowAnnotations, isReceiptRowId, receiptIdFromRow } from './finance-evidence.js';
import { financeOwedLedger, suggestSettlement, oweLabel, owedByLabel } from './finance-settle.js';
import { merchantDecision, guessForMerchant, guessForLine, splitFromLines, addCount, itemKey, cleanMerchantName, financeMerchantFilterKey, lineFilesItself, categoryForKind, ITEM_PREFIX, AI_PREFIX } from './finance-guess.js';
import { subscriptionReview, cashForecast, everydaySpendPerDay, goalProgress } from './finance-plan.js';
import { TAX_KINDS, estimatedPaymentsFrom, taxLabel, taxTagFor, taxYearSummary, taxYearCsv, tripCandidates, tripCharges } from './finance-tags.js';
import { upcomingReturns, returnReminderInstances } from './receipt-returns.js';
import { placeHandoff, matchPlace } from './out-catalog.js';

// finance-ui.js — the Finance domain, being extracted from app.js in staged
// commits (see FINANCE_EXTRACTION.md). This is COMMIT 1: the pure normalizers,
// defaults, and stateless helpers, exported as top-level pure functions. The
// createId-using normalizers take `createId` as a parameter (the shell calls them
// at boot from defaultState). The stateful UI (createFinanceModule factory) and
// the rest of the finance surface arrive in later commits.
//
// The sync/hydration machinery (financeSectionHydrated, guardBootEmptyFinance, the
// mergeStates finance deep-merge, tp_protect_finance_merge) is NOT here — it stays
// in app.js's shared state-sync code. Receipts are deferred entirely.

// Fixed group ids keep the three budget groups merge-stable across devices.
export function defaultFinanceBudgetGroups() {
  return [
    { id: "fin-group-needs",   label: "Needs",   idealPct: 50, categories: [] },
    { id: "fin-group-wants",   label: "Wants",   idealPct: 30, categories: [] },
    { id: "fin-group-savings", label: "Savings", idealPct: 20, categories: [] },
  ];
}

// Age-based retirement savings benchmark — Fidelity's widely-cited "save N×
// your salary by this age" guideposts (1× by 30, 3× by 40, 6× by 50, 8× by 60,
// 10× by 67). Linearly interpolated between anchors so the target advances
// smoothly year to year rather than jumping. Returns the salary multiple.
const RETIREMENT_MULTIPLE_ANCHORS = [
  [25, 0], [30, 1], [35, 2], [40, 3], [45, 4], [50, 6], [55, 7], [60, 8], [67, 10],
];
export function retirementTargetMultiple(age) {
  if (!Number.isFinite(age)) return null;
  const A = RETIREMENT_MULTIPLE_ANCHORS;
  if (age <= A[0][0]) return A[0][1];
  if (age >= A[A.length - 1][0]) return A[A.length - 1][1];
  for (let i = 0; i < A.length - 1; i++) {
    const [a0, m0] = A[i], [a1, m1] = A[i + 1];
    if (age >= a0 && age <= a1) return m0 + (m1 - m0) * ((age - a0) / (a1 - a0));
  }
  return A[A.length - 1][1];
}

export function normalizeFinanceLineItems(items, createId) {
  return (Array.isArray(items) ? items : []).map((it) => ({
    id: it?.id || createId("fin-item"),
    name: it?.name || "",
    amount: Number(it?.amount) || 0,
    note: it?.note || ""
  }));
}

export function normalizeFinancePeople(raw, createId) {
  return (Array.isArray(raw) ? raw : []).map((p) => ({
    id: p?.id || createId("fin-person"),
    name: p?.name || "",
    activeScenarioId: p?.activeScenarioId || "",
    scenarios: (Array.isArray(p?.scenarios) ? p.scenarios : []).map((s) => ({
      id: s?.id || createId("fin-scenario"),
      label: s?.label || "",
      // Per PAY PERIOD when a pay frequency is set (a single paycheck); the whole
      // month when frequency is "monthly" (the default, = legacy behavior).
      amount: Number(s?.amount) || 0,
      // "monthly" | "biweekly" | "weekly". Biweekly/weekly multiply by the number
      // of paydays that land in the viewed month (2 vs 3 for biweekly).
      payFrequency: ["monthly", "biweekly", "weekly"].includes(s?.payFrequency) ? s.payFrequency : "monthly",
      // A known payday (YYYY-MM-DD) that anchors the biweekly/weekly cadence.
      payAnchor: (typeof s?.payAnchor === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.payAnchor)) ? s.payAnchor : "",
      // Pre-deposit paycheck deductions (insurance, taxes, 401k…), each per pay
      // period. Net = amount − Σ deductions; these ride this scenario's cadence,
      // so they vary with paycheck count and never touch the account-side budget.
      deductions: (Array.isArray(s?.deductions) ? s.deductions : []).map((d) => ({
        id: d?.id || createId("fin-deduction"),
        label: d?.label || "",
        amount: Number(d?.amount) || 0
      })),
      note: s?.note || ""
    }))
  }));
}

export function normalizeFinanceBudgetGroups(raw, createId) {
  const groups = (Array.isArray(raw) ? raw : []).map((g) => ({
    id: g?.id || createId("fin-group"),
    label: g?.label || "",
    idealPct: Number(g?.idealPct) || 0,
    categories: (Array.isArray(g?.categories) ? g.categories : []).map((c) => ({
      id: c?.id || createId("fin-cat"),
      name: c?.name || "",
      // "sum" totals every line; "pick" makes the lines exclusive options
      // (income-scenario style) and the category equals the selected one.
      mode: c?.mode === "pick" ? "pick" : "sum",
      activeItemId: c?.activeItemId || "",
      items: normalizeFinanceLineItems(c?.items, createId)
    }))
  }));
  return groups.length ? groups : defaultFinanceBudgetGroups();
}

export const FINANCE_ACCOUNT_KINDS = ["cash", "retirement", "investment", "debt", "other"];

// User-configurable finance alerts (Finance › Accounts › Alerts). Default ON; stored in
// the config section (state.financeAlertPrefs), NOT the schema-guarded finance
// section — these are preferences, not ledger data.
export const FINANCE_ALERTS = [
  { key: "priceChange", label: "Subscription price change", desc: "Flag when a recurring charge's amount changes vs its budget line." },
  { key: "weeklyNudge", label: "Weekly reminder to categorize", desc: "Sunday evening on this iPhone, when transactions are waiting. Uses the same notification permission as calendar reminders." },
];

// The weekly "N to categorize" notification, scheduled on the phone itself next to
// calendar reminders (app.js syncNativeReminders). → { id, fireAt, title, body, kind }
// or null. `count`: uncategorized transactions; `now`: ms. Fires the next Sunday at
// 18:00 local, never within the next 10 minutes. The id changes with the count and
// the week, so a changed count replaces the old notification instead of keeping it.
// The month at a glance, for someone who doesn't want to open Finance: spent vs
// budget, measured against how far through the month it is. Reads the saved
// current-month totals, which sync, so it works before Finance has loaded on this
// device. → { tone: "ok" | "ahead" | "over", text } or null without a budget.
export function financeGlanceFrom({ spent, budget, uncategorized = 0, now = new Date() }) {
  if (!(budget > 0)) return null;
  const dim = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const expected = budget * (now.getDate() / dim);
  const left = budget - spent;
  const money = (n) => `$${Math.round(Math.abs(n)).toLocaleString()}`;
  const tail = uncategorized > 0 ? ` · ${uncategorized} to categorize` : "";
  if (left < 0) return { tone: "over", text: `${money(left)} over budget this month${tail}` };
  if (spent > expected * 1.1) return { tone: "ahead", text: `Spending ahead of pace · ${money(left)} left${tail}` };
  return { tone: "ok", text: `On track · ${money(left)} left this month${tail}` };
}
// Grocery spending against its budget so far this month. groups: budget groups;
// cats: this month's saved totals { "group:cat": amount }. Grocery categories are
// the ones named like "Groceries". → { spent, budget, left, ahead } or null.
export function groceryPaceFrom({ groups, cats, now = new Date() }) {
  let budget = 0, spent = 0;
  for (const g of groups || []) for (const c of g.categories || []) {
    if (!/grocer/i.test(c.name || "")) continue;
    budget += (c.items || []).reduce((s, it) => s + (Number(it.amount) || 0), 0);
    spent += Math.abs(Number(cats?.[`${g.id}:${c.id}`]) || 0);
  }
  if (!(budget > 0)) return null;
  const dim = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const expected = budget * (now.getDate() / dim);
  return { spent: Math.round(spent * 100) / 100, budget, left: Math.round((budget - spent) * 100) / 100, ahead: spent > budget || spent > expected * 1.1 };
}

export const FINANCE_NUDGE_ID_BASE = 2000000000;
export function financeNudgeInstance(count, now = Date.now()) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (!n) return null;
  const at = new Date(now);
  at.setHours(18, 0, 0, 0);
  at.setDate(at.getDate() + ((7 - at.getDay()) % 7));
  if (at.getTime() < now + 10 * 60 * 1000) at.setDate(at.getDate() + 7);
  const week = Math.floor(at.getTime() / (7 * 86400000)) % 100;
  return {
    id: FINANCE_NUDGE_ID_BASE + week * 1000 + Math.min(n, 999),
    fireAt: at.getTime(),
    title: "Finance",
    body: `${n} transaction${n === 1 ? "" : "s"} to categorize`,
    kind: "finance",
  };
}
export function normalizeFinanceAccounts(raw, createId) {
  return (Array.isArray(raw) ? raw : []).map((a) => ({
    id: a?.id || createId("fin-account"),
    owner: a?.owner || "",
    sub: a?.sub || "",     // sub-label within the owner group ("" = none)
    name: a?.name || "",
    linkedId: a?.linkedId || "", // SimpleFIN account id this row displays
    // Bucket for the top-of-page savings cards. "" = auto (inferred from the
    // sub-label/name); an explicit value is a user override.
    kind: FINANCE_ACCOUNT_KINDS.includes(a?.kind) ? a.kind : "",
    // For accounts no aggregator reaches (loans, small 401(k)s): a manually
    // kept balance, negative for debts. null = not tracked.
    manualBalance: Number.isFinite(Number(a?.manualBalance)) && a?.manualBalance !== null && a?.manualBalance !== "" ? Number(a.manualBalance) : null,
    // Debt payoff (optional, debt accounts only): annual % + monthly payment.
    interestRate: Number(a?.interestRate) || 0,
    minPayment: Number(a?.minPayment) || 0,
  }));
}

// Months to pay off a debt at a fixed monthly payment (standard amortization).
// null = no payment set; {neverPays} = payment ≤ monthly interest; {done} = paid.
export function financeDebtPayoff(balance, minPayment, annualRatePct) {
  const P = Math.abs(Number(balance) || 0);
  const M = Math.abs(Number(minPayment) || 0);
  if (P <= 0) return { done: true };
  if (M <= 0) return null;
  const r = (Number(annualRatePct) || 0) / 100 / 12;
  if (r <= 0) return { months: Math.ceil(P / M) };
  if (M <= r * P) return { neverPays: true };
  return { months: Math.ceil(-Math.log(1 - (r * P) / M) / Math.log(1 + r)) };
}

// Savings goals: id-keyed (union-by-id + tombstone on sync, like financeAccounts).
export function normalizeFinanceGoals(raw) {
  return (Array.isArray(raw) ? raw : []).filter((g) => g && g.id).map((g) => ({
    id: String(g.id),
    name: String(g.name || "").slice(0, 60),
    target: Number(g.target) || 0,
    current: Number(g.current) || 0,
    targetDate: typeof g.targetDate === "string" ? g.targetDate : "",
    // A goal can follow an account's balance instead of a typed amount.
    accountId: typeof g.accountId === "string" ? g.accountId : "",
  }));
}

// Auto-classification from the account's sub-label + name; overridable per
// account (a.kind). Feeds the emergency-savings / retirement / cash cards.
export function inferFinanceAccountKind(a) {
  const t = `${a.sub || ""} ${a.name || ""}`.toLowerCase();
  if (/\b(401|403|457|ira|roth|retire|retirement|pension|hsa)\b/.test(t)) return "retirement";
  if (/\b(credit|card|loan|debt|debts|mortgage|heloc|line of credit)\b/.test(t)) return "debt";
  if (/\b(invest|investment|brokerage|stock|etf|mutual|529|college|crypto)\b/.test(t)) return "investment";
  if (/\b(check|checking|saving|savings|cash|bank|money market|deposit|hysa)\b/.test(t)) return "cash";
  if (Number(a.manualBalance) < 0) return "debt"; // a negative balance smells like a debt
  return "cash";
}
export function financeAccountKind(a) {
  return a.kind || inferFinanceAccountKind(a);
}
export function financeAccountBalance(a, liveById) {
  const live = a.linkedId ? liveById.get(a.linkedId) : null;
  if (live && live.balance !== null && live.balance !== undefined) return live.balance;
  if (a.manualBalance !== null && a.manualBalance !== undefined) return a.manualBalance;
  return null;
}

// { ownerLabel: ["Sub-label", ...] } — persistent so empty sub-groups survive
export function normalizeFinanceSubLabels(raw) {
  const out = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [owner, subs] of Object.entries(raw)) {
      const clean = [...new Set((Array.isArray(subs) ? subs : []).map((s) => String(s || "").trim()).filter(Boolean))];
      if (clean.length) out[owner] = clean;
    }
  }
  return out;
}

export function normalizeFinancePersonal(raw, createId) {
  return (Array.isArray(raw) ? raw : []).map((p) => ({
    id: p?.id || createId("fin-personal"),
    person: p?.person || "",
    incomeItems: normalizeFinanceLineItems(p?.incomeItems, createId),
    expenseItems: normalizeFinanceLineItems(p?.expenseItems, createId)
  }));
}

// Receipt-image references kept per transaction: { txnId: {path,type,size,name,uploadedAt} }.
// The blob itself lives in the private "receipt-attachments" Storage bucket; only a
// path reference is persisted here, so a bad/oversized value can never bloat state.
export function normalizeFinanceTxnReceipts(raw) {
  if (!raw || typeof raw !== "object") return {};
  const out = {};
  for (const [id, r] of Object.entries(raw)) {
    if (!r || typeof r !== "object" || typeof r.path !== "string" || !r.path) continue;
    out[id] = {
      path: r.path,
      type: typeof r.type === "string" ? r.type : "",
      size: Number(r.size) || 0,
      name: typeof r.name === "string" ? r.name.slice(0, 120) : "",
      uploadedAt: typeof r.uploadedAt === "string" ? r.uploadedAt : new Date().toISOString()
    };
  }
  return out;
}

// Money-string → number (2dp). Accepts "$1,200.50", a Unicode minus
// ("−500", as pasted from bank sites/iOS), and accounting parentheses
// ("(500)" → -500). Anything unparseable → 0.
export function parseFinAmount(str) {
  let v = String(str ?? "").replace(/[$,\s]/g, "").replace(/[\u2212\u2012\u2013\u2014\uFE63\uFF0D]/g, "-");
  const paren = /^\((.*)\)$/.exec(v);
  if (paren) v = "-" + paren[1].replace(/^-/, "");
  const n = parseFloat(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

// ══════════════════════════════════════════════════════════════════════════
// COMMIT 2 (whole-module): the Finance domain factory. The entire finance UI —
// services/data layer, transactions + review deck, receipts (txn-receipt images),
// budget/accounts/income, insights, tabs/menus/grid — moved verbatim from app.js.
// app.js keeps only showFinanceApp (nav entry) + the shared state-sync machinery
// (financeSectionHydrated/guardBootEmptyFinance/mergeStates) which is NOT here.
// Cross-domain (documented): Calendar reads financePaydaysInRange + formatFinMoney
// (payday dots / bill display); state-sync calls invalidateFinanceLabeled.
// ══════════════════════════════════════════════════════════════════════════
export function createFinanceModule(deps) {
  const { state, elements, persist, createId, escapeHtml, showMailToast, recordDeletion, callNetlifyFunction, trackUsage, dateKeyFromDate, setPageNotifCount, setWeekToolsMode, closeWeekJumpMenu, getCurrentProfileMember, renderContextSettingsDialog, openContextSettingsDialog, prepareScanImage, fileToDataUrl, getActiveAppArea, getSupabaseClient, getAuthSession, getContextSettingsKind, getFinanceStoreGroupId, getFinanceScope, canMoveFinanceAccounts, reloadFinanceAfterMove, openHouseholdFinance, fetchSupabaseJson, writeSupabaseJson, canUseFinanceStore, receiptsForFinance, importFinanceInboxReceipts, linkReceiptToFinanceTxn, setReceiptLineCategories, setReceiptLineReturnedIn, clearReceiptReturnedIn, openReceiptDetail, viewReceiptSource, queueReceiptFile, onFinanceCountChanged, memberName, currentViewKey, householdMemberList, openTaxes, taxesButtonText } = deps;

// Download the viewed month's transactions as CSV (real app — blob download is
// fine here; this is not an artifact/sandbox).
function exportFinanceCsv(monthKey) {
  const txns = financeLabeledTxns().filter((t) => (t.posted || "").slice(0, 7) === monthKey);
  const esc = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
  const header = ["Date", "Merchant", "Bank description", "Amount", "Category", "Account"];
  const lines = txns.map((t) => [
    t.posted ? new Date(t.posted).toISOString().slice(0, 10) : "",
    t.displayName || "",
    t.description || "",
    (t.amount || 0).toFixed(2),
    t.label ? financeTxnLabelName(t.label) : "",
    t.account || "",
  ].map(esc).join(","));
  const csv = [header.map(esc).join(","), ...lines].join("\n");
  // Share sheet in the iOS app (its web view ignores <a download>), else a download.
  saveFile(new Blob([csv], { type: "text/csv" }), `transactions-${monthKey}.csv`, { title: "Transactions" })
    .catch(() => showMailToast?.("Couldn't export CSV on this device."));
}

// "Export my data" (data-export.js): every transaction the app knows, with the
// user's annotations resolved to names. The union of the current labeled view
// (feed or store, plus manual entries) and — when the durable ledger is reachable —
// its full history via ONE explicit store sync (never a timer; same door the
// finance page uses). Returns { transactions, note } (note explains any gap).
async function financeExportTransactions() {
  const noteOverrides = state.financeTxnNoteOverrides || {};
  const explicit = state.financeTxnLabels || {};
  const names = state.financeMerchantNames || {};
  const day = (v) => (v ? new Date(v).toISOString().slice(0, 10) : "");
  const labelText = (label, split) => {
    if (split) return split.map((p) => `${financeTxnLabelName(p.label) || p.label} ${Number(p.amount || 0).toFixed(2)}`).join("; ");
    return label ? (financeTxnLabelName(label) || label) : "";
  };
  const out = new Map();
  for (const t of financeLabeledTxns()) {
    out.set(t.id, {
      id: t.id, date: day(t.posted), merchant: t.displayName || "", description: t.description || "",
      amount: Number(t.amount || 0), category: t.label === "split" ? "Split" : labelText(t.label),
      split: t.split ? labelText("split", t.split) : "", labelSource: t.labelSource || "",
      note: Object.prototype.hasOwnProperty.call(noteOverrides, t.id) ? noteOverrides[t.id] : "",
      account: t.account || "", pending: Boolean(t.pending), source: t.isManual ? "manual" : "bank",
      status: "active", signFlipped: Boolean(t.signFlipped),
    });
  }
  let note = "";
  try {
    const store = await ensureFinanceTxnStore({ force: true });
    if (!store) note = "Stored transaction history was not reachable (signed out or offline) — finance_transactions.csv holds the bank's recent window plus manual entries only.";
    else {
      await store.sync();
      const acctName = {};
      for (const a of state.financeAccounts || []) if (a?.linkedId) acctName[a.linkedId] = a.name || "";
      for (const r of store.rows()) {
        if (out.has(r.id)) continue;
        const ex = explicit[r.id];
        const split = ex && typeof ex === "object" && Array.isArray(ex.split) ? ex.split : null;
        const label = split ? "split" : (typeof ex === "string" ? ex : r.import_label || "");
        out.set(r.id, {
          id: r.id, date: day(r.posted), merchant: names[financeMemoryKey(r.description)] || r.description || "",
          description: r.description || "", amount: Number(r.amount || 0),
          category: split ? "Split" : labelText(label), split: split ? labelText("split", split) : "",
          labelSource: ex ? "manual" : (r.import_label ? "import" : ""),
          note: Object.prototype.hasOwnProperty.call(noteOverrides, r.id) ? noteOverrides[r.id] : "",
          account: acctName[r.account_id] || r.account_id || "", pending: Boolean(r.pending),
          source: r.origin === "simplefin" ? "bank" : r.origin, status: r.status || "active", signFlipped: false,
        });
      }
    }
  } catch (e) {
    note = `Stored transaction history could not be read (${e?.message || "error"}) — finance_transactions.csv holds the bank's recent window plus manual entries only.`;
  }
  const transactions = [...out.values()].sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  return { transactions, note };
}

// Backfill months of spending history from a transaction CSV (a bank export, or
// a file exported from another device) so "Draft from history" has real data to
// work with. Aggregates rows into per-month category totals and fills ONLY the
// months state.financeMonthActuals doesn't already have — a month with real
// snapshot data is never clobbered. Negative amount = spending, positive =
// income (same as Export CSV). Pure parse/aggregate live in ./finance-csv.js.
// "Group · Category" and bare category name → budget key (CSV Category column).
function financeCsvNameToKey() {
  const nameToKey = new Map();
  for (const g of (state.financeBudgetGroups || [])) {
    for (const c of (g.categories || [])) {
      const key = `cat:${g.id}:${c.id}`;
      nameToKey.set(`${g.label} · ${c.name}`.toLowerCase(), key);
      nameToKey.set(String(c.name || "").toLowerCase(), key);
    }
  }
  return nameToKey;
}

// Month-actuals backfill — UNCHANGED behavior: fills only months with no snapshot.
function applyCsvMonthBackfill(agg) {
  if (!state.financeMonthActuals || typeof state.financeMonthActuals !== "object") state.financeMonthActuals = {};
  const filled = [];
  let skippedExisting = 0;
  for (const [month, entry] of Object.entries(agg.months)) {
    if (state.financeMonthActuals[month]) { skippedExisting++; continue; } // never clobber real data
    if (!Object.keys(entry.cats).length && !entry.income) continue; // nothing landed
    // aggregateCsvBackfill keys cats by the full label ("cat:<gid>:<cid>") but every
    // reader (budget view, last-month, draft-from-history) and the live snapshotter
    // use "<gid>:<cid>" — normalize so backfilled categories actually show up.
    const cats = {};
    for (const [k, v] of Object.entries(entry.cats)) {
      const key = k.startsWith("cat:") ? k.slice(4) : k;
      cats[key] = Math.round(((cats[key] || 0) + v) * 100) / 100;
    }
    state.financeMonthActuals[month] = { ...entry, cats };
    filled.push(month);
  }
  // No age cap: month totals are the only record of spending older than the bank
  // window, and each month is ~1 KB (DATA_EXPORT.md §3 — history is never pruned).
  return { filled, skippedExisting };
}

// ── CSV import → month backfill (as before) + real rows in the durable store ──
// FINANCE_TRANSACTIONS_DESIGN.md §4. Flow: pick file → pick the account it
// belongs to → preview (new / already imported / already from the bank) →
// Import. Rows go into finance_transactions (so they're searchable and matchable
// forever); an import can be undone (soft delete by batch).
let financeCsvImport = null; // { fileName, rows, accountChoice, newName, batchId, preview, busy }

function financeCsvImportAccountId(d) {
  if (d.accountChoice !== "__new__") return d.accountChoice;
  const name = String(d.newName || "").trim().slice(0, 60) || "Imported account";
  return `csv:${name}`;
}

async function refreshCsvImportPreview() {
  const d = financeCsvImport;
  if (!d) return;
  const nameToKey = financeCsvNameToKey();
  const agg = aggregateCsvBackfill(d.rows, nameToKey);
  const preview = { agg, error: agg.error || null, storeOk: false, storeError: null, fresh: [], sameFile: 0, fromBank: 0, invalid: 0 };
  if (!agg.error) {
    const conv = csvRowsToTxns(d.rows, { accountId: financeCsvImportAccountId(d), nameToKey, batchId: d.batchId });
    preview.invalid = conv.invalid;
    try {
      const store = await ensureFinanceTxnStore({ force: true });
      if (!store) throw new Error("Sign in to save transactions");
      await store.sync();
      const dd = dedupeImport(conv.txns, store.rows(), financeMerchantTokens);
      Object.assign(preview, { storeOk: true, fresh: dd.fresh, sameFile: dd.sameFile.length, fromBank: dd.fromBank.length });
      // Same file under a different new-account name → new ids, so dedupe can't
      // see it; warn when an earlier CSV account already holds most of these rows.
      if (d.accountChoice === "__new__") {
        preview.duplicateOf = findDuplicateCsvAccount(dd.fresh, store.rows(), { excludeAccountId: financeCsvImportAccountId(d) });
      }
    } catch (e) {
      preview.storeError = e?.message || "Stored history unavailable";
    }
  }
  if (financeCsvImport === d) { d.preview = preview; renderFinancePage(); }
}

function startFinanceCsvImport() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".csv,text/csv,text/plain";
  input.onchange = () => {
    const file = input.files && input.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const rows = parseCsvRows(String(reader.result || ""));
        if (rows.length < 2) { alert("That file didn't look like a transaction CSV (no rows found)."); return; }
        const firstLinked = (state.financeAccounts || []).find((a) => a.linkedId)?.linkedId || "__new__";
        financeCsvImport = {
          fileName: file.name || "import.csv",
          rows,
          accountChoice: firstLinked,
          newName: String(file.name || "").replace(/\.[^.]+$/, "").slice(0, 60),
          batchId: `csvb_${Date.now().toString(36)}`,
          preview: null,
          busy: false,
        };
        renderFinancePage();
        refreshCsvImportPreview();
      } catch (e) { alert("Couldn't import that CSV: " + (e?.message || "unknown error")); }
    };
    reader.onerror = () => alert("Couldn't read that file.");
    reader.readAsText(file);
  };
  input.click();
}

async function confirmFinanceCsvImport() {
  const d = financeCsvImport;
  const p = d?.preview;
  if (!d || !p || p.error || d.busy) return;
  d.busy = true;
  renderFinancePage();
  const { filled, skippedExisting } = applyCsvMonthBackfill(p.agg);
  let saved = 0, saveError = null;
  if (p.storeOk && p.fresh.length) {
    const groupId = getFinanceStoreGroupId?.();
    try {
      for (let i = 0; i < p.fresh.length; i += 500) {
        const chunk = p.fresh.slice(i, i + 500).map((t) => ({
          id: t.id, group_id: groupId, origin: "csv", account_id: t.account_id, posted: t.posted,
          amount: t.amount, description: t.description, pending: false, status: "active",
          import_label: t.import_label, import_batch: d.batchId,
        }));
        await writeSupabaseJson("finance_transactions?on_conflict=group_id,id", { method: "POST", body: chunk, prefer: "resolution=merge-duplicates,return=minimal" });
        saved += chunk.length;
      }
    } catch (e) { saveError = e?.message || "save failed"; }
    await financeTxnStore?.sync().catch(() => {});
  }
  financeCsvImport = null;
  invalidateFinanceLabeled();
  updateFinanceMonthActuals();
  setPageNotifCount("finance", financeBellCount());
  persist();
  renderFinancePage();
  refreshFinanceSettingsIfOpen();
  const parts = [];
  if (saved) parts.push(`${saved} transaction${saved === 1 ? "" : "s"} saved${financeStoreEnabled() ? "" : " (turn on stored history in Settings to see them)"}`);
  if (p.sameFile) parts.push(`${p.sameFile} already imported`);
  if (p.fromBank) parts.push(`${p.fromBank} already from the bank`);
  if (filled.length) parts.push(`backfilled ${filled.length} month${filled.length === 1 ? "" : "s"}`);
  if (skippedExisting) parts.push(`${skippedExisting} month${skippedExisting === 1 ? "" : "s"} already had totals`);
  if (saveError) parts.push(`couldn't save rows: ${saveError}`);
  const batchId = d.batchId;
  showMailToast(parts.join(" · ") || "Nothing new to import.", saved ? () => undoFinanceCsvImport(batchId) : undefined);
}

// Undo = soft-delete the batch's rows (status "deleted" — visible to incremental
// sync). Month totals it backfilled are left alone (same as before: the backfill
// never had an undo, and a month's snapshot may since hold real data).
async function undoFinanceCsvImport(batchId) {
  const groupId = getFinanceStoreGroupId?.();
  if (!batchId || !groupId) return;
  try {
    await writeSupabaseJson(
      `finance_transactions?group_id=eq.${encodeURIComponent(groupId)}&import_batch=eq.${encodeURIComponent(batchId)}&origin=eq.csv`,
      { method: "PATCH", body: { status: "deleted" }, prefer: "return=minimal" }
    );
    await financeTxnStore?.sync().catch(() => {});
    invalidateFinanceLabeled();
    setPageNotifCount("finance", financeBellCount());
    renderFinancePage();
    refreshFinanceSettingsIfOpen();
    showMailToast("Import undone.");
  } catch (e) {
    alert("Couldn't undo that import: " + (e?.message || "unknown error"));
  }
}

// Live CSV batches in the local mirror, newest first (for Settings › Undo).
function financeCsvBatches() {
  const rows = financeTxnStore?.rows() || [];
  const byBatch = new Map();
  for (const r of rows) {
    if (r.origin !== "csv" || r.status !== "active" || !r.import_batch) continue;
    const b = byBatch.get(r.import_batch) || { id: r.import_batch, count: 0, account: r.account_id, from: r.posted, to: r.posted };
    b.count++;
    if (r.posted && r.posted < b.from) b.from = r.posted;
    if (r.posted && r.posted > b.to) b.to = r.posted;
    byBatch.set(r.import_batch, b);
  }
  return [...byBatch.values()].sort((a, b) => String(b.id).localeCompare(String(a.id)));
}

function financeCsvImportPanelHtml() {
  const d = financeCsvImport;
  if (!d) return "";
  const p = d.preview;
  const linked = (state.financeAccounts || []).filter((a) => a.linkedId);
  const csvAccounts = [...new Set((financeTxnStore?.rows() || []).filter((r) => String(r.account_id).startsWith("csv:")).map((r) => r.account_id))];
  const fmtDay = (iso) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  const body = !p ? `<p class="fin-hint">Checking what's new…</p>`
    : p.error === "missing-columns" ? `<p class="fin-hint">Couldn't find Date and Amount columns in that CSV. Export from your bank with at least Date, Amount, and (ideally) Description and Category columns.</p>`
    : `<ul class="fin-hint fin-csv-preview">
        ${p.duplicateOf ? `<li class="fin-csv-dup-warning"><strong>Looks like a repeat:</strong> ${p.duplicateOf.matched} of these ${p.duplicateOf.total} rows are already in “${escapeHtml(p.duplicateOf.accountId.slice(4))}” (imported). Pick that account above instead of a new one, or they'll be saved twice.</li>` : ""}
        ${p.storeOk ? `<li><strong>${p.fresh.length}</strong> new transaction${p.fresh.length === 1 ? "" : "s"} to save</li>` : `<li>Transactions can't be saved right now (${escapeHtml(p.storeError || "")}) — only month totals will be backfilled.</li>`}
        ${p.sameFile ? `<li>${p.sameFile} already imported (skipped)</li>` : ""}
        ${p.fromBank ? `<li>${p.fromBank} already came from the bank (skipped)</li>` : ""}
        ${p.invalid ? `<li>${p.invalid} row${p.invalid === 1 ? "" : "s"} unreadable (bad date/amount)</li>` : ""}
        ${p.fresh.length ? `<li>${escapeHtml(fmtDay(p.fresh[0].posted))} – ${escapeHtml(fmtDay(p.fresh[p.fresh.length - 1].posted))}</li>` : ""}
      </ul>`;
  return `
    <div class="fin-split-editor fin-csv-import">
      <div class="fin-subhead">Import ${escapeHtml(d.fileName)}</div>
      <div class="fin-item-row">
        <select class="fin-scenario-select fin-editor-select" data-fin-edit="csv-account" aria-label="Which account is this CSV from?">
          ${linked.map((a) => `<option value="${escapeHtml(a.linkedId)}" ${d.accountChoice === a.linkedId ? "selected" : ""}>${escapeHtml(a.name)}</option>`).join("")}
          ${csvAccounts.map((id) => `<option value="${escapeHtml(id)}" ${d.accountChoice === id ? "selected" : ""}>${escapeHtml(id.slice(4))} (imported)</option>`).join("")}
          <option value="__new__" ${d.accountChoice === "__new__" ? "selected" : ""}>New imported account…</option>
        </select>
        ${d.accountChoice === "__new__" ? `<input class="fin-item-name" type="text" value="${escapeHtml(d.newName)}" placeholder="Account name" data-fin-edit="csv-account-name" aria-label="Imported account name" />` : ""}
      </div>
      ${body}
      <div class="fin-item-row fin-item-row--tools">
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="csv-import-cancel">Cancel</button>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="csv-import-confirm" ${!p || p.error || d.busy ? "disabled" : ""}>${d.busy ? "Importing…" : "Import"}</button>
      </div>
    </div>`;
}

// Sum of current balances of accounts of the given kind(s).
function financeSumByKind(kinds, liveById) {
  const set = new Set([].concat(kinds));
  let sum = 0, any = false;
  for (const a of (state.financeAccounts || [])) {
    if (!set.has(financeAccountKind(a))) continue;
    const bal = financeAccountBalance(a, liveById);
    if (bal !== null) { sum += bal; any = true; }
  }
  return any ? sum : null;
}

// The accounts feeding a savings card ("cash" | "emergency" | "retirement").
// An explicit user pick (non-empty id list) wins; otherwise fall back to the
// accounts whose inferred/overridden kind matches (emergency shares "cash").
const FINANCE_CARD_ID_KEYS = {
  cash: "financeCashAccountIds",
  emergency: "financeEmergencyAccountIds",
  retirement: "financeRetirementAccountIds",
};
function financeCardAccountIds(card) {
  const key = FINANCE_CARD_ID_KEYS[card];
  const explicit = Array.isArray(state[key]) ? state[key] : [];
  if (explicit.length) {
    const valid = new Set((state.financeAccounts || []).map((a) => a.id));
    return explicit.filter((id) => valid.has(id));
  }
  const inferKind = card === "emergency" ? "cash" : card;
  return (state.financeAccounts || []).filter((a) => financeAccountKind(a) === inferKind).map((a) => a.id);
}
// Sum of current balances for an explicit set of account ids.
function financeSumByAccountIds(ids, liveById) {
  const set = new Set(ids || []);
  let sum = 0, any = false;
  for (const a of (state.financeAccounts || [])) {
    if (!set.has(a.id)) continue;
    const bal = financeAccountBalance(a, liveById);
    if (bal !== null) { sum += bal; any = true; }
  }
  return any ? sum : null;
}

let financeLinkStatus = null; // null = unknown yet
let financeLive = null;       // { accounts, errors, at } — the bank accounts of the Finance scope on screen
// What the server last returned, before picking the scope on screen
// (FINANCE_SPLIT_DESIGN.md): household accounts, plus — for their owner — personal
// ones marked scope "personal". Re-picked when the view switches.
let financeLiveAll = null;
function financeScopeNow() { return getFinanceScope?.() === "personal" ? "personal" : "household"; }
function accountsForScope(list) {
  const personal = financeScopeNow() === "personal";
  return (Array.isArray(list) ? list : []).filter((a) => (a?.scope === "personal") === personal);
}
let financeLiveLoading = false;

// ── Durable transaction store (FINANCE_TRANSACTIONS_DESIGN.md §5) ───────────
// state.financeTxnSource: "feed" (default — today's 45-day SimpleFIN window,
// unchanged) | "store" (the permanent finance_transactions ledger). The store is
// only USED once its local mirror has loaded AND holds rows; otherwise every
// reader falls back to the feed, so an unapplied migration / offline first boot /
// empty store can never blank the finance page.
let financeTxnStore = null;
let financeTxnStoreStorage = null;
let financeTxnStoreGroup = null;
let financeTxnStoreError = null;
function financeStoreEnabled() { return state.financeTxnSource === "store"; }
function financeStoreActive() {
  if (!financeStoreEnabled() || !financeTxnStore?.isLoaded()) return false;
  const rows = financeTxnStore.rows();
  return Array.isArray(rows) && rows.length > 0;
}
// `force`: CSV import writes to the store even while reads still use the feed.
async function ensureFinanceTxnStore({ force = false } = {}) {
  if ((!financeStoreEnabled() && !force) || !canUseFinanceStore?.()) return null;
  const groupId = getFinanceStoreGroupId?.();
  if (!groupId) return null;
  if (!financeTxnStore || financeTxnStoreGroup !== groupId) {
    try { financeTxnStoreStorage = createIdbStorage(FIN_TXN_DB, 1, FIN_TXN_STORES); }
    catch { financeTxnStoreStorage = createMemoryStorage(FIN_TXN_STORES); } // private mode: session-only mirror
    financeTxnStore = createFinanceTxnStore({ storage: financeTxnStoreStorage, fetchJson: fetchSupabaseJson, groupId });
    financeTxnStoreGroup = groupId;
  }
  await financeTxnStore.load();
  return financeTxnStore;
}
// Explicit-trigger sync only (finance refresh / enabling the store) — never on a timer.
async function syncFinanceTxnStore() {
  const store = await ensureFinanceTxnStore().catch(() => null);
  if (!store) return;
  const wasActive = financeStoreActive();
  try {
    const { changed } = await store.sync();
    financeTxnStoreError = null;
    await copyLegacyManualTxnsToStore();
    if (!changed && wasActive === financeStoreActive()) return;
  } catch (e) {
    financeTxnStoreError = e?.message || "Stored history unavailable";
  }
  invalidateFinanceLabeled();
  updateFinanceMonthActuals();
  updateFinanceRecurring();
  setPageNotifCount("finance", financeBellCount());
  if (getActiveAppArea() === "finance") renderFinancePage();
  refreshFinanceSettingsIfOpen();
}
// Accounts (with their transactions) every reader sees: the store view when
// active, else the live feed exactly as before.
function financeTxnSourceAccounts() {
  if (!financeStoreActive()) return financeLive?.accounts || [];
  // Names for accounts the live payload doesn't carry right now (bank offline):
  // the user's own linked-account names, so rows never show as "Imported account".
  const names = {};
  for (const a of state.financeAccounts || []) if (a?.linkedId) names[a.linkedId] = a.name || "";
  return storeAccountsView(financeTxnStore.rows(), financeLive?.accounts || [], names);
}
// Windows that keep store mode behaving like the 45-day feed where the code
// assumes it (§5.3 month actuals, recurring detection) and cap the deck (§5.4).
function financeFeedWindow(txns) { return financeStoreActive() ? snapshotWindowTxns(txns) : txns; }
function financeDeckWindow(txns) { return financeStoreActive() ? recentTxns(txns, Date.now(), 60) : txns; }
function financeStoreStatusText() {
  if (!financeStoreEnabled()) return "Off — showing the bank's last ~45 days, as before.";
  if (financeTxnStoreError) return `Stored history unavailable (${escapeHtml(financeTxnStoreError)}) — showing the bank's last ~45 days.`;
  if (!financeStoreActive()) return "Loading stored history… (showing the bank's last ~45 days meanwhile)";
  const rows = financeTxnStore.rows().filter((r) => r.status === "active");
  const oldest = rows.reduce((m, r) => (r.posted && (!m || r.posted < m) ? r.posted : m), null);
  return `${rows.length} stored transactions${oldest ? ` since ${new Date(oldest).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}` : ""}.`;
}
// ── SimpleFIN reconnect merge (FINANCE_TRANSACTIONS_DESIGN.md §12) ──────────
// After a relink the bank can issue new account/txn ids, leaving the old account
// in the store beside its replacement. Offered only in store mode, for accounts
// the live feed no longer sends. The server recomputes the plan; this previews it.
let financeRemapChoice = {}; // old account id → chosen new account id ("" = none)
let financeRemapBusy = false;
function financeRemapTarget(rows, oldId, liveIds) {
  if (Object.prototype.hasOwnProperty.call(financeRemapChoice, oldId)) return financeRemapChoice[oldId];
  return suggestRemapTarget(rows, oldId, liveIds)?.accountId || "";
}
function financeRemapNames() {
  const names = {};
  for (const a of financeLive?.accounts || []) names[a.id] = [a.org, a.name].filter(Boolean).join(" · ") || "Account";
  for (const a of state.financeAccounts || []) if (a?.linkedId && a.name) names[a.linkedId] = a.name;
  return names;
}
// ── Moving accounts between Household and Personal (FINANCE_SPLIT_DESIGN.md §8) ──
// Pick accounts → "Review the move" (the server's dry run: nothing changes) →
// confirm → the server moves them and this device reloads its finance. Shown to
// the household's admin only; in Household it moves accounts to Personal, in
// Personal back to Household.
const financeMove = { picked: new Set(), busy: "", report: null, error: "", result: null };
function financeMoveDirection() { return financeScopeNow() === "personal" ? "toHousehold" : "toPersonal"; }
function financeMoveReset() { financeMove.picked.clear(); financeMove.busy = ""; financeMove.report = null; financeMove.error = ""; financeMove.result = null; }
function financeMoveBlock() {
  // Only once the server can do it (simplefin `status` says so after its deploy).
  if (!canMoveFinanceAccounts?.() || !financeLinkStatus?.moves) return "";
  const toPersonal = financeMoveDirection() === "toPersonal";
  const accounts = (state.financeAccounts || []).filter((a) => a && a.id);
  if (!accounts.length && !financeMove.result) return "";
  const n = financeMove.picked.size;
  const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  const head = `
      <div class="fin-subhead">${toPersonal ? "Personal accounts" : "Move back to Household"}</div>`;
  if (financeMove.result) {
    const v = financeMove.result.verified || {};
    return `${head}
      <p class="fin-hint" data-fin-move-result>${v.clean === false
        ? "Moved, but the check found something left behind. Nothing is lost; tell Claude before moving anything else."
        : (financeMove.result.direction === "toHousehold" ? "Moved back to Household." : "Moved. Those accounts now show only in your Personal view.")}</p>`;
  }
  if (financeMove.report) {
    const r = financeMove.report;
    const lines = (r.accounts || []).map((a) => `<li><strong>${escapeHtml(a.name || "Account")}</strong> · ${[
      a.transactions != null ? plural(a.transactions, "transaction") : "",
      a.labels ? plural(a.labels, "label") : "", a.notes ? plural(a.notes, "note") : "",
      a.receipts ? plural(a.receipts, "receipt") : "", a.links ? plural(a.links, "return link") : "",
    ].filter(Boolean).map(escapeHtml).join(" · ")}</li>`).join("");
    const cats = (r.copiedCategories || []).map((c) => c.name).filter(Boolean);
    const extras = [
      r.historyDays ? `${plural(r.historyDays, "day")} of balance history ${r.historyDays === 1 ? "moves" : "move"} too.` : "",
      cats.length ? `Budget categories copied ${toPersonal ? "to Personal" : "to Household"} with blank amounts: ${cats.join(", ")}.` : "",
      r.merchants?.movedWithAccounts ? `${plural(r.merchants.movedWithAccounts, "merchant")} seen only on ${(r.accounts || []).length === 1 ? "this account" : "these accounts"}: ${r.merchants.movedWithAccounts === 1 ? "its rule and name move" : "their rules and names move"} too.` : "",
      r.merchants?.copied ? `${plural(r.merchants.copied, "merchant")} also used elsewhere: ${r.merchants.copied === 1 ? "its rule is" : "their rules are"} copied.` : "",
      "Month totals are rebuilt in both views.",
    ].filter(Boolean);
    return `${head}
      <div class="fin-remap-row" data-fin-move-report>
        <p class="fin-hint"><strong>Review the move.</strong> Nothing has changed yet.</p>
        <ul class="fin-hint fin-move-list">${lines}</ul>
        ${extras.map((t) => `<p class="fin-hint">${escapeHtml(t)}</p>`).join("")}
        ${(r.problems || []).map((p) => `<p class="fin-hint fin-move-problem">${escapeHtml(p.message || "")}</p>`).join("")}
        ${financeMove.error ? `<p class="fin-hint fin-move-problem">${escapeHtml(financeMove.error)}</p>` : ""}
        <div class="fin-item-row fin-item-row--tools">
          <button class="secondary-btn fin-add-btn" type="button" data-fin-action="move-cancel" ${financeMove.busy ? "disabled" : ""}>Cancel</button>
          <button class="secondary-btn fin-add-btn fin-danger" type="button" data-fin-action="move-confirm" ${financeMove.busy ? "disabled" : ""}>${financeMove.busy === "move" ? "Moving…" : `Move ${plural((r.accounts || []).length, "account")}`}</button>
        </div>
      </div>`;
  }
  return `${head}
      <p class="fin-hint">${toPersonal
        ? "Accounts you mark here become yours alone. Their balances, transactions, labels and history leave Household and show only in your Personal view; nobody else's app receives them."
        : "Accounts you pick here go back to Household, with their transactions, labels and history, for everyone in the household."}</p>
      <div class="fin-remap-row" data-fin-move-pick>
        ${accounts.map((a) => `
        <label class="fin-hint fin-store-toggle"><input type="checkbox" class="live-toggle" data-fin-edit="move-pick" data-id="${escapeHtml(String(a.id))}" ${financeMove.picked.has(String(a.id)) ? "checked" : ""} ${financeMove.busy ? "disabled" : ""} /> ${escapeHtml(a.name || "Account")}${a.linkedId ? "" : " (manual)"}</label>`).join("")}
        ${financeMove.error ? `<p class="fin-hint fin-move-problem">${escapeHtml(financeMove.error)}</p>` : ""}
        <div class="fin-item-row fin-item-row--tools">
          <button class="secondary-btn fin-add-btn" type="button" data-fin-action="move-review" ${!n || financeMove.busy ? "disabled" : ""}>${financeMove.busy === "review" ? "Checking…" : "Review the move"}</button>
        </div>
      </div>`;
}
async function financeMoveCall(confirm) {
  const picked = [...financeMove.picked].filter((id) => (state.financeAccounts || []).some((a) => String(a.id) === id));
  if (!picked.length || financeMove.busy) return;
  financeMove.busy = confirm ? "move" : "review";
  financeMove.error = "";
  renderFinancePage();
  try {
    // Anything typed but not yet saved must reach the server before it plans from the row.
    if (confirm) await Promise.resolve(persist());
    const data = await callNetlifyFunction("simplefin", { action: "moveAccounts", direction: financeMoveDirection(), accountIds: picked, confirm });
    if (!data || data.error) throw new Error(data?.error || "unknown error");
    if (!confirm) { financeMove.report = data.report || { accounts: [] }; return; }
    financeMove.result = { ...data, direction: financeMoveDirection() };
    financeMove.report = null;
    financeMove.picked.clear();
    financeLive = null; financeLiveAll = null; // the bank cache was re-sorted on the server
    await reloadFinanceAfterMove?.();
    await syncFinanceTxnStore?.();
    refreshFinanceLive?.(false);
  } catch (e) {
    financeMove.error = `Couldn't ${confirm ? "move" : "check"}: ${e?.message || e}`;
  } finally {
    financeMove.busy = "";
    renderFinancePage();
    refreshFinanceSettingsIfOpen();
  }
}

function financeRemapBlock() {
  const live = financeLive?.accounts || [];
  if (!financeStoreActive() || !live.length) return "";
  const rows = financeTxnStore.rows();
  const liveIds = live.map((a) => String(a.id));
  const cands = remapCandidateAccounts(rows, liveIds);
  if (!cands.length) return "";
  const names = financeRemapNames();
  const fmt = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "?");
  return `
      <div class="fin-subhead">Relinked accounts</div>
      <p class="fin-hint">The bank no longer sends these stored accounts — usually because SimpleFIN was relinked and the bank issued new IDs, so the same charges were saved twice. Merge each into the account that replaced it: duplicates are hidden, and their categories, notes and receipts move across.</p>
      ${cands.map((c) => {
        const target = financeRemapTarget(rows, c.accountId, liveIds);
        const plan = target ? planAccountRemap(rows, c.accountId, target) : null;
        const preview = plan
          ? [`${plan.supersede.length} duplicate${plan.supersede.length === 1 ? "" : "s"} hidden`, `${plan.move.length} earlier charge${plan.move.length === 1 ? "" : "s"} moved over`,
             plan.vanish.length ? `${plan.vanish.length} old pending dropped` : "",
             plan.overlapUnmatched ? `${plan.overlapUnmatched} recent charge${plan.overlapUnmatched === 1 ? "" : "s"} didn't match and may appear twice` : ""].filter(Boolean).join(" · ")
          : "Pick the account that replaced it.";
        return `
      <div class="fin-remap-row">
        <span class="fin-hint"><strong>${escapeHtml(names[c.accountId] || `Old account …${String(c.accountId).slice(-4)}`)}</strong> · ${c.count} charges · ${escapeHtml(fmt(c.from))} – ${escapeHtml(fmt(c.to))}</span>
        <div class="fin-item-row fin-item-row--tools">
          <select class="fin-item-name" data-fin-edit="remap-target" data-old="${escapeHtml(c.accountId)}" aria-label="Account that replaced it">
            <option value="">Merge into…</option>
            ${live.map((a) => `<option value="${escapeHtml(a.id)}" ${target === String(a.id) ? "selected" : ""}>${escapeHtml(names[a.id] || a.id)}</option>`).join("")}
          </select>
          <button class="secondary-btn fin-add-btn" type="button" data-fin-action="remap-account" data-old="${escapeHtml(c.accountId)}" ${!target || financeRemapBusy ? "disabled" : ""}>${financeRemapBusy ? "Merging…" : "Merge"}</button>
        </div>
        <p class="fin-hint">${escapeHtml(preview)}</p>
      </div>`;
      }).join("")}`;
}
async function remapFinanceAccount(oldId) {
  if (financeRemapBusy || !financeStoreActive()) return;
  const rows = financeTxnStore.rows();
  const liveIds = (financeLive?.accounts || []).map((a) => String(a.id));
  const newId = financeRemapTarget(rows, oldId, liveIds);
  if (!newId) return;
  const names = financeRemapNames();
  const plan = planAccountRemap(rows, oldId, newId);
  const oldName = names[oldId] || "the old account";
  const newName = names[newId] || "the new account";
  if (!confirm(`Merge “${oldName}” into “${newName}”?\n\n${plan.supersede.length} duplicate charges will be hidden (their categories, notes and receipts move to the new copies) and ${plan.move.length} earlier charges will move to “${newName}”. This can't be undone.`)) return;
  financeRemapBusy = true;
  renderFinancePage();
  refreshFinanceSettingsIfOpen();
  try {
    const data = await callNetlifyFunction("simplefin", { action: "remapAccount", oldAccountId: oldId, newAccountId: newId });
    if (!data || data.error) throw new Error(data?.error || "unknown error");
    // Point the user's account setup (name, owner, savings buckets) at the new id —
    // unless another account row already shows it, which is the user's call to tidy.
    const accts = state.financeAccounts || [];
    if (!accts.some((a) => a.linkedId === newId)) for (const a of accts) if (a.linkedId === oldId) a.linkedId = newId;
    delete financeRemapChoice[oldId];
    persist();
    financeRemapBusy = false;
    await syncFinanceTxnStore(); // pulls the merged rows; financeLabeledTxns then carries the annotations
  } catch (e) {
    alert(`Couldn't merge: ${e?.message || e}`);
  } finally {
    financeRemapBusy = false;
    renderFinancePage();
    refreshFinanceSettingsIfOpen();
  }
}
// Manual transactions are dual-written (JSONB + store) whenever the store is
// usable — REGARDLESS of the read setting — so a delete made while reading from
// the feed can't leave an active store copy that reappears when the store is on.
async function financeStoreWriteRows(rows) {
  const groupId = getFinanceStoreGroupId?.();
  if (!rows.length || !groupId || !canUseFinanceStore?.()) return false;
  await writeSupabaseJson("finance_transactions?on_conflict=group_id,id", { method: "POST", body: rows, prefer: "resolution=merge-duplicates,return=minimal" });
  return true;
}
function financeStoreUpsertManual(entry) {
  const groupId = getFinanceStoreGroupId?.();
  if (!groupId) return;
  financeStoreWriteRows([manualTxnToRow(entry, groupId)])
    .then((ok) => (ok ? financeTxnStore?.sync() : null))
    .catch((e) => console.warn("Manual transaction not saved to stored history:", e?.message || e));
}
// Delete = UPSERT a full row with status "deleted" (not a PATCH): a PATCH is a
// no-op when the row never reached the store (created offline / before the copy),
// and another device's legacy copy would then insert it as active — resurrecting
// it for good (review M4). An upserted tombstone row wins over any later copy
// (manualRowsToCopy skips ids the store already has, deleted or not).
function financeStoreDeleteManual(entry) {
  const groupId = getFinanceStoreGroupId?.();
  if (!entry?.id || !groupId || !canUseFinanceStore?.()) return;
  financeStoreWriteRows([{ ...manualTxnToRow(entry, groupId), status: "deleted" }])
    .then((ok) => (ok ? financeTxnStore?.sync() : null))
    .catch((e) => console.warn("Manual transaction delete not saved to stored history:", e?.message || e));
}
// The editable manual entry for an id: the JSONB record, or (store mode) the
// store-only one rebuilt from its row, so it can still be edited/deleted.
function financeManualEntry(id) {
  const fromJsonb = (state.financeManualTxns || []).find((m) => m.id === id);
  if (fromJsonb || !financeStoreActive()) return fromJsonb;
  return mergeManualTxns([], financeTxnStore.rows()).find((m) => m.id === id);
}
// One-time (per session) copy of JSONB manual entries the store doesn't have yet.
let financeManualCopyDone = false;
async function copyLegacyManualTxnsToStore() {
  if (financeManualCopyDone || !financeTxnStore?.isLoaded()) return;
  financeManualCopyDone = true;
  const rows = manualRowsToCopy(state.financeManualTxns, financeTxnStore.rows(), getFinanceStoreGroupId?.());
  try {
    if (await financeStoreWriteRows(rows)) await financeTxnStore.sync();
  } catch (e) {
    financeManualCopyDone = false; // retry on the next explicit sync
    console.warn("Manual transactions not copied to stored history:", e?.message || e);
  }
}
// Account-boundary purge (sign-out / account switch) — drops the local mirror.
async function purgeLocalFinanceTxnStore() {
  try {
    financeTxnStore?.dispose?.(); // an in-flight sync must not re-persist into a deleted DB
    const storage = financeTxnStoreStorage;
    financeTxnStore = null;
    financeTxnStoreStorage = null;
    financeTxnStoreGroup = null;
    await Promise.resolve(storage?.close?.()).catch(() => {});
    if (typeof indexedDB !== "undefined" && indexedDB.deleteDatabase) {
      // Resolve on success/error/blocked so the caller's awaited reload can't abort it.
      await new Promise((resolve) => {
        const req = indexedDB.deleteDatabase(FIN_TXN_DB);
        req.onsuccess = req.onerror = req.onblocked = () => resolve();
      });
    }
  } catch { /* best-effort */ }
}
// Which month the finance page is showing ("YYYY-MM"). The budget is built to
// fit one calendar month, so the date bar pages through months — back to review
// past spend, forward to plan. Reset to the real current month on entry.
let financeViewMonth = localMonthKey();

function financeCurrentMonthKey() { return localMonthKey(); }

function navigateFinanceMonth(delta) {
  const [y, m] = financeViewMonth.split("-").map(Number);
  const d = new Date(y, (m - 1) + delta, 1);
  financeViewMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  setWeekToolsMode("finance");
  renderFinancePage();
}
let financeLinkBusy = false;
let financeHistory = null;    // { "YYYY-MM-DD": { netWorth, balances } } from daily snapshots — the scope on screen
let financeHistoryAll = null; // { days, personalDays } as the server sent them
function pickFinanceHistory() {
  if (!financeHistoryAll) { financeHistory = null; return; }
  const days = financeScopeNow() === "personal" ? financeHistoryAll.personalDays : financeHistoryAll.days;
  financeHistory = (days && typeof days === "object") ? days : {};
}
async function loadFinanceHistory() {
  const data = await callNetlifyFunction("simplefin", { action: "history" });
  financeHistoryAll = { days: data?.days || {}, personalDays: data?.personalDays || {} };
  pickFinanceHistory();
  if (getActiveAppArea() === "finance") renderFinancePage();
}

// The view switched which Finance is on screen (household ⇄ this member's
// personal accounts): re-pick the bank accounts and history, point the
// transaction store at that scope, and recompute (FINANCE_SPLIT_DESIGN.md §2.3).
function onFinanceScopeChanged() {
  if (financeLiveAll) financeLive = { ...financeLiveAll, accounts: accountsForScope(financeLiveAll.accounts) };
  pickFinanceHistory();
  invalidateFinanceLabeled();
  updateFinanceMonthActuals();
  updateFinanceRecurring();
  setPageNotifCount("finance", financeBellCount());
  if (financeStoreEnabled()) syncFinanceTxnStore(); // ensureFinanceTxnStore switches to the scope's store
  if (getActiveAppArea() === "finance") renderFinancePage();
}

// Receipts come from the ONE receipts list (state.receipts, owned by Shop — see
// RECEIPTS.md), read through the injected receiptsForFinance(). Email and
// browser-extension receipts still arrive in the server inbox (finreceipts_);
// loadFinanceReceipts() imports them into that list once per session, and again
// (refreshFinanceInboxReceipts) when Finance is opened or the app comes back to
// the foreground on Finance — that's how an order shared from the iPhone share
// sheet shows up without restarting the app. Bounded: one small row read, at
// most once per RECEIPT_INBOX_MIN_INTERVAL_MS, never re-entrant.
let financeReceiptsImported = false;
let financeReceiptsLoadedAt = 0;
let financeReceiptsInFlight = false;
const RECEIPT_INBOX_MIN_INTERVAL_MS = 2 * 60 * 1000;

async function loadFinanceReceipts() {
  if (financeReceiptsInFlight) return;
  financeReceiptsImported = true;
  financeReceiptsInFlight = true;
  financeReceiptsLoadedAt = Date.now();
  try {
    const data = await callNetlifyFunction("simplefin", { action: "receipts" });
    const result = Array.isArray(data?.receipts) ? importFinanceInboxReceipts(data.receipts) : 0;
    const changed = typeof result === "number" ? result : (result?.added || 0) + (result?.updated || 0);
    if (changed) autoLinkFinanceReceipts();
    if (changed && getActiveAppArea() === "finance") renderFinancePage();
  } finally {
    financeReceiptsInFlight = false;
  }
}

function refreshFinanceInboxReceipts() {
  if (financeReceiptsInFlight || Date.now() - financeReceiptsLoadedAt < RECEIPT_INBOX_MIN_INTERVAL_MS) return;
  loadFinanceReceipts().catch(() => {});
}

function financeReceiptList() {
  try { return receiptsForFinance() || []; } catch { return []; }
}

// Which transaction each receipt belongs to (receipt-matcher.js): store name,
// dates, a tip, the card's last 4; one receipt per transaction. Worked out once
// per set of transactions and receipts, not per row.
let financeReceiptFitCache = null;
function financeReceiptFits() {
  const txns = financeLabeledTxns();
  const list = financeReceiptList();
  const sig = `${list.length}:${list.reduce((n, r) => n + (r.financeTxnId ? 1 : 0), 0)}:${list[0]?.id || ""}:${list[list.length - 1]?.id || ""}`;
  if (financeReceiptFitCache && financeReceiptFitCache.txns === txns && financeReceiptFitCache.sig === sig) return financeReceiptFitCache;
  // Charges for purchase receipts, credits for return receipts (receipt-matcher.js).
  const bank = txns.filter((t) => (t.amount || 0) !== 0 && !t.isReceiptOnly);
  const byReceipt = matchReceipts(list, bank);
  const byTxn = new Map();
  const byId = new Map(list.map((r) => [r.id, r]));
  for (const [receiptId, fit] of byReceipt) byTxn.set(fit.txn.id, { receipt: byId.get(receiptId), fit });
  financeReceiptFitCache = { txns, sig, byReceipt, byTxn, list };
  return financeReceiptFitCache;
}

// The receipt for a spend transaction: the one linked to it, else the one that
// fits it. Used to prefill the split editor with categorized portions.
function financeReceiptForTxn(t) {
  // A charge's receipt, or a refund's return receipt (Luke, 2026-12-03).
  if (!t || !(t.amount || 0)) return null;
  // A receipt's own row: the receipt is the evidence (finance-evidence.js).
  if (t.isReceiptOnly) return financeReceiptList().find((r) => r.id === t.receiptId) || null;
  return financeReceiptFits().byTxn.get(t.id)?.receipt || null;
}

// Receipts with no bank charge yet are purchases of their own (Luke, 2026-11-23,
// counted from 2026-11-29; finance-evidence.js). The ones still waiting for the
// bank are in financeLabeledTxns() — labeled, in the deck and in every total.
// This returns only the ones the bank never matched in time ("stale"): shown in
// the list with Paid cash / Not a purchase, and counted nowhere until answered.
function financeReceiptOnlyRows() {
  financeLabeledTxns(); // fills financeStaleReceiptRows
  return financeStaleReceiptRows.map((t) => ({
    ...t,
    displayName: t.unread ? "Receipt · needs a read" : (cleanMerchantName(t.description || "") || "Receipt"),
    label: "",
  }));
}

// Receipts that look like the same purchase saved twice (receipt-duplicates.js),
// worked out once per set of receipts; shown as "Possible duplicate" in Document.
let financeReceiptDupCache = null;
function financeReceiptDuplicates() {
  const list = financeReceiptList();
  const sig = list.map((r) => `${r.id}:${r.total}:${r.date}:${r.financeTxnId || ""}:${(r.notDuplicateOf || []).length}`).join("|");
  if (financeReceiptDupCache?.sig !== sig) financeReceiptDupCache = { sig, map: duplicateMap(list) };
  return financeReceiptDupCache.map;
}

// What Document shows on a receipt's file: what was read, and its charge.
function financeReceiptInfo(receiptId) {
  const list = financeReceiptList();
  const r = list.find((x) => x.id === receiptId);
  if (!r) return null;
  const haveTxns = Boolean(financeLive?.accounts?.length);
  const fit = haveTxns ? financeReceiptFits().byReceipt.get(receiptId) || null : null;
  // Before Finance has loaded this visit, only a saved link is known.
  const status = financeReceiptDuplicates().has(r.id) ? "duplicate" : !haveTxns && r.financeTxnId ? "matched" : receiptStatus(r, fit);
  return {
    id: r.id, store: r.merchant || "", date: r.date || "", total: Number(r.total) || 0, tip: Number(r.tip) || 0,
    source: r.source || "scan", status, statusLabel: RECEIPT_STATUS_LABEL[status] || "",
    known: haveTxns || Boolean(r.financeTxnId) || status === "duplicate",
    items: (r.items || []).map((i) => ({ name: i.name || "", price: Number(i.price) || 0, category: i.category ? financeTxnLabelName(i.category) || "" : "" })),
    txn: fit?.txn ? { id: fit.txn.id, posted: fit.txn.posted || "", name: fit.txn.displayName || fit.txn.description || "", account: financeAccountName(fit.txn.accountId, fit.txn.account), accountId: fit.txn.accountId || "", amount: Number(fit.txn.amount) || 0 } : null,
  };
}

// An account's name as you see it: your own name for a linked account, else the
// bank's "Org · Name".
function financeAccountName(accountId, fallback = "") {
  const mine = (state.financeAccounts || []).find((a) => a?.linkedId && String(a.linkedId) === String(accountId) && a.name);
  if (mine) return mine.name;
  const live = (financeLive?.accounts || []).find((a) => String(a.id) === String(accountId));
  return live ? [live.org, live.name].filter(Boolean).join(" · ") || fallback || "Account" : fallback;
}

// Accounts a receipt can be paid from (the receipt editor's Account line).
function financeAccountChoices() {
  const seen = new Set();
  const out = [];
  for (const a of financeTxnSourceAccounts()) {
    const id = String(a?.id || "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: financeAccountName(id, [a.org, a.name].filter(Boolean).join(" · ")) || "Account" });
  }
  for (const a of state.financeAccounts || []) {
    const id = String(a?.linkedId || "");
    if (!id || seen.has(id) || !a.name) continue;
    seen.add(id);
    out.push({ id, name: a.name });
  }
  return out.sort((x, y) => x.name.localeCompare(y.name));
}

// A certain match (same amount, right dates, same store, no twin charge) links
// itself, so the receipt stays with its transaction after either scrolls out of
// the window. Anything less waits for a tap. Bounded: only unlinked receipts.
//
// A linked receipt whose lines all have categories that add up to the charge
// also itemizes its transaction (receiptAutoSplit). Marked { auto, receiptId } so
// it can be told apart from a split made by hand; never over a hand-made label.
function autoLinkFinanceReceipts() {
  let linked = 0, itemized = 0;
  const { byReceipt, list } = financeReceiptFits();
  const byId = new Map(list.map((r) => [r.id, r]));
  for (const [receiptId, fit] of byReceipt) {
    if (fit.confidence !== "sure" && fit.confidence !== "linked") continue;
    if (fit.confidence === "sure") { linkReceiptToFinanceTxn(receiptId, fit.txn.id); linked += 1; }
    const existing = state.financeTxnLabels?.[fit.txn.id];
    if (existing) continue; // labelled or split already (by hand or before)
    const split = receiptAutoSplit(byId.get(receiptId), fit.txn);
    if (!split) continue;
    if (!state.financeTxnLabels || typeof state.financeTxnLabels !== "object") state.financeTxnLabels = {};
    state.financeTxnLabels[fit.txn.id] = { split, auto: true, receiptId };
    itemized += 1;
  }
  if (itemized) {
    invalidateFinanceLabeled();
    updateFinanceMonthActuals();
    setPageNotifCount("finance", financeBellCount());
    persist();
  }
  if (linked || itemized) financeReceiptFitCache = null;
  return linked + itemized;
}

let financeLinkStatusChecking = false;
let financeLinkStatusFailed = false; // last status call errored (status stays null → retried)
async function checkFinanceLinkStatus() {
  if (financeLinkStatusChecking) return; // one status call in flight at a time
  financeLinkStatusChecking = true;
  let data = null;
  try { data = await callNetlifyFunction("simplefin", { action: "status" }); } catch { data = null; }
  finally { financeLinkStatusChecking = false; }
  // A failed status call is "unknown", not "disconnected": leave it null so the
  // next finance-page entry / settings open retries (user-driven, not a loop)
  // instead of hiding a connected household's bank data for the whole session.
  financeLinkStatusFailed = !data || Boolean(data.error);
  if (financeLinkStatusFailed) {
    if (getActiveAppArea() === "finance") renderFinancePage();
    refreshFinanceSettingsIfOpen();
    return;
  }
  financeLinkStatus = data;
  if (getActiveAppArea() === "finance") renderFinancePage();
  refreshFinanceSettingsIfOpen();
  if (financeLinkStatus.connected && !financeLive) refreshFinanceLive();
}

// True when the app is served from a local dev host. Netlify functions then run
// on this machine, so any bridge call would go out from the home IP.
function isLocalDevHost() {
  const h = location.hostname;
  return h === "localhost" || h === "127.0.0.1" || h === "0.0.0.0" || h === "[::1]" || h.endsWith(".local");
}

async function refreshFinanceLive(force = false) {
  if (financeLiveLoading) return;
  // Dev gate: never trigger a real SimpleFIN bridge fetch from localhost. In
  // local dev the "accounts" function runs on this machine, so a bridge fetch
  // would leave from the home IP and burn the bank's ~24-requests/day budget.
  // Instead read the Supabase cache (which production's daily cron keeps warm)
  // in cacheOnly mode: real balances show while developing, zero bridge risk.
  const devCacheOnly = isLocalDevHost();
  financeLiveLoading = true;
  if (getActiveAppArea() === "finance") renderFinancePage();
  refreshFinanceSettingsIfOpen();
  // 45 days so the current calendar month is always fully covered for actuals.
  // The server caches this (SimpleFIN expects ~24 req/day, not one per app
  // load) — force just requests a check against the 1h floor, it does not
  // guarantee a real bridge hit.
  const data = await callNetlifyFunction("simplefin", { action: "accounts", days: 45, force: devCacheOnly ? false : force, cacheOnly: devCacheOnly });
  financeLiveLoading = false;
  // Trust the server's fetchedAt (when the data actually came from the bank)
  // over the local clock, since a cache hit didn't just fetch anything.
  const at = data?.fetchedAt ? new Date(data.fetchedAt).getTime() : Date.now();
  // A failed pull keeps the last good accounts/transactions on screen (and their
  // original timestamp) and just records the error — a manual Refresh that hits
  // a bridge hiccup must not blank the page.
  const prevAccounts = financeLiveAll?.accounts || [];
  financeLiveAll = data?.accounts
    ? { accounts: data.accounts, errors: data.errors || [], at }
    : { accounts: prevAccounts, errors: [data?.error || "Could not reach the bank bridge."], at: prevAccounts.length ? (financeLiveAll?.at || Date.now()) : Date.now() };
  financeLive = { ...financeLiveAll, accounts: accountsForScope(financeLiveAll.accounts) };
  invalidateFinanceLabeled(); // fresh accounts payload — the cache (now decoupled from financeLive) needs a nudge
  updateFinanceMonthActuals();
  updateFinanceRecurring();
  autoLinkFinanceReceipts();
  try { onFinanceCountChanged?.(); } catch { /* the nudge is best-effort */ }
  setPageNotifCount("finance", financeBellCount());
  if (financeHistory === null) loadFinanceHistory();
  if (!financeReceiptsImported) loadFinanceReceipts().catch(() => {});
  if (getActiveAppArea() === "finance") renderFinancePage();
  refreshFinanceSettingsIfOpen();
  if (financeStoreEnabled()) syncFinanceTxnStore(); // explicit trigger: a finance refresh
}

async function linkFinanceBanks() {
  const input = document.getElementById("finSetupToken");
  const setupToken = input?.value.trim();
  if (!setupToken || financeLinkBusy) return;
  financeLinkBusy = true;
  renderFinancePage();
  const data = await callNetlifyFunction("simplefin", { action: "setup", setupToken });
  financeLinkBusy = false;
  if (data?.ok) {
    financeLinkStatus = { connected: true, connectedAt: new Date().toISOString() };
    refreshFinanceLive();
  } else {
    alert("Bank link failed: " + (data?.error || "unknown error"));
  }
  renderFinancePage();
}

// ── Transaction budget labels ────────────────────────────────────────────────
// Label keys: "income", "mgmt" (account management — transfers/CC payments,
// invisible to budgeting), or "cat:<groupId>:<categoryId>". Explicit labels
// live in financeTxnLabels (txnId → key). financeTxnRules learns merchant →
// label counts from MANUAL labels only, so auto-labels never train themselves.
let financeNotifOpen = false;
// from/to: optional YYYY-MM-DD date range (inclusive). Either set → the list shows
// that range across everything loaded instead of just the viewed month.
// merchant: a merchant key — tapping a merchant's name in a transaction's card
// shows only that merchant (across everything loaded, like a search).
const financeTxnFilter = { q: "", kind: "", account: "", from: "", to: "", sort: "date", merchant: "" };
// Redesigned finance page: an always-on Overview band + a working area switched
// between these tabs. "transactions" is the default (purchase tracking is primary).
let financeTab = "transactions";
const FINANCE_TABS = [
  { id: "transactions", label: "Transactions" },
  { id: "budget", label: "Budget" },
  { id: "accounts", label: "Accounts" },
];
// Insights was folded away (Luke, 2026-11-23): upcoming bills sit above the
// transaction list, the charts and the savings/net-worth figures moved to Budget,
// and Alerts, the bank link and Personal accounts went to Finance's gear menu.
// Accounts › ⋯ › Edit accounts turns on the editing controls for the account list.
let financeAcctEditMode = false;
// The Finance gear-menu window open now ("alerts" | "bank-link" | "personal-accounts"), or "".
let financeSettingsPanel = "";
// Transactions tab scroll behaviour: tuck the search/tools row while scrolling
// down, bring it back on any scroll up; on entering the tab, start with the
// upcoming bills just above the top edge (scroll up to see them).
let financeToolsTucked = false;
let financeTxnScrollPending = true;
let financeScrollWired = false;
let financeProgrammaticScrollUntil = 0;
// Name/note typed in a transaction's edit view, kept across re-renders.
let financeRenameDraft = null;
// Budget tab: live client-side filter over category names (applied without a
// full re-render; re-applied after each render so it survives edits).
let financeBudgetSearch = "";
// Budget groups are an accordion — one open at a time (null = all collapsed).
// A search overrides it (opens all so the filter can reach every category).
let financeBudgetOpenGroup = null;
// The transaction list renders a light default slice (FIN_TXN_LIST_CAP); a
// "Show all" toggle lifts it so months with more txns than the cap are fully
// reachable for labeling. Reset on month change so each month starts collapsed.
let financeTxnListExpanded = false;

// financeMerchantTokens / financeMerchantKey live in finance-transactions.js (shared
// with the server-side transaction-store ingest); imported above.

// Majority-vote default for a merchant's purchase note — same shape as
// predictMailFolder's sender-count fallback and financeTxnRuleGuess's
// merchant→label learning: requires 2+ manually-saved notes and >=60%
// agreement before suggesting one, so a single one-off edit doesn't
// immediately become everyone else's default. "" is a valid, countable vote
// (explicitly clearing a note is a real signal too).
function financeSuggestedNote(counts) {
  if (!counts || typeof counts !== "object") return "";
  let best = "", n = 0, total = 0;
  for (const [note, c] of Object.entries(counts)) {
    total += Number(c) || 0;
    if (Number(c) > n) { n = Number(c); best = note; }
  }
  return (n >= 2 && n / total >= 0.6) ? best : "";
}

// A merchant's charges are filed on their own only when the store is consistent:
// approved 2+ times and never as anything else. One approval, or a store that has
// had more than one category (Trader Joe's: food and booze), only gives a guess
// on the review card (finance-guess.js; Luke, 2026-11-23).
function financeTxnRuleGuess(desc) {
  const key = financeMemoryKey(desc);
  return merchantDecision(key ? state.financeTxnRules?.[key] : null).auto;
}

// Every budget category as { key, name } ("Needs · Food"), for guesses.
function financeCategoryChoices() {
  return (state.financeBudgetGroups || []).flatMap((g) => (g.categories || []).map((c) => ({ key: `cat:${g.id}:${c.id}`, name: `${g.label} · ${c.name}` })));
}

// A receipt's priced items with a category each (Luke, 2026-12-01):
//   source "set"    chosen by hand (the receipt editor or the review card)
//   source "yours"  where this item has gone before (mixed: more than one place)
//   source "common" / "ai"  a suggestion only
// An item marked as one person's (owedBy) goes to them, in the household's books.
function financeReceiptLines(receipt) {
  const items = Array.isArray(receipt?.items) ? receipt.items : [];
  const choices = financeCategoryChoices();
  const valid = new Set(choices.map((c) => c.key));
  const rules = state.financeTxnRules || {};
  // Items only: positive lines, plus an exchange's items going the other way
  // (negative, not savings or a fee; Luke 2026-12-03), which come off their own
  // category. Savings are absorbed into the split by scaling.
  return items.filter((i) => Number(i.price) > 0 || (Number(i.price) < 0 && !i.notItem)).map((i, n) => {
    const base = { id: i.id || `line-${n}`, name: i.name || "Item", price: Number(i.price) || 0, ...(Number(i.price) < 0 ? { opposite: true } : {}) };
    if (i.owedBy && financeOwesAllowed()) return { ...base, label: oweLabel(i.owedBy), source: "set", mixed: false };
    if (i.category && valid.has(i.category)) return { ...base, label: i.category, source: "set", mixed: false };
    const g = guessForLine({ name: i.name, readCategory: "", rules, categories: choices });
    return { ...base, label: g?.label || "", source: g?.source || "", mixed: Boolean(g?.mixed) };
  });
}
// Groceries are untaxed (Minnesota): the household's grocery category.
function financeUntaxedLabel() {
  const key = categoryForKind("groceries", financeCategoryChoices());
  return (label) => Boolean(key) && label === key;
}
// → { lines, portions } for a purchase with an itemized receipt (portions null
// until every item files itself), or null when the receipt has no priced items.
function financeItemizedLabel(t, receipt) {
  const lines = financeReceiptLines(receipt);
  if (!lines.length) return null;
  const charge = Math.abs(Number(t.amount) || 0);
  const portions = lines.every(lineFilesItself) ? splitFromLines(lines, charge, { tax: receipt.tax, untaxed: financeUntaxedLabel() }) : null;
  return { lines, portions };
}

const FIN_MGMT_KEYWORDS = /payment thank you|autopay|auto pay|online payment|internet transfer|online transfer|transfer (to|from)|crcardpmt|epay/i;
const FIN_INCOME_KEYWORDS = /payroll|direct dep|dir dep|dirdep|salary/i;

// Cache is decoupled from financeLive (rather than living on it, like it used
// to) so manually-entered transactions still get the same dedupe/labeling/
// caching treatment on households that haven't linked a bank yet.
let financeLabeledCache = null;
function invalidateFinanceLabeled() { financeLabeledCache = null; }

// Receipts are evidence of purchases too (finance-evidence.js), so the labeled
// list is rebuilt when they change (a scan arrives, a receipt is linked or edited).
let financeLabeledReceiptSig = "";
let financeStaleReceiptRows = [];
function financeReceiptSig(list) {
  // Items count too: their categories decide the purchase's (Luke, 2026-12-01).
  return list.map((r) => `${r.id}:${r.isReturn ? "R" : ""}${r.total}:${r.tip}:${r.tax || 0}:${r.date}:${r.financeTxnId || ""}:${r.merchant || ""}:${r.unread ? 1 : 0}:${(r.notDuplicateOf || []).length}:${(r.items || []).map((i) => `${i.id}/${i.price}/${i.category || ""}/${i.owedBy || ""}/${i.returnedIn || ""}/${i.returnOf?.lineId || ""}`).join(",")}`).join("|");
}

// Flattened transactions with resolved labels; cached per live payload +
// manual-entry list.
function financeLabeledTxns() {
  const receiptsNow = financeReceiptList();
  // The view is part of it: which receipts become rows depends on the books shown.
  const receiptSig = `${currentViewKey?.() || ""}#${financeReceiptSig(receiptsNow)}`;
  if (financeLabeledCache && receiptSig === financeLabeledReceiptSig) return financeLabeledCache;
  financeLabeledReceiptSig = receiptSig;
  financeStaleReceiptRows = [];
  // A handful of institutions/rails (seen with P2P "gift" deposits) report a
  // transaction's amount with the wrong sign — money received shows up as a
  // debit. financeTxnSignFlips holds manually-confirmed corrections; applied
  // here, first, so every downstream check (dedupe, mgmt-pair transfer
  // detection, income keywords, portions, return matching) sees the true sign.
  const flips = state.financeTxnSignFlips || {};
  const bankTxns = financeTxnSourceAccounts().flatMap((a) =>
    a.transactions.map((t) => ({
      ...t,
      accountId: a.id,
      account: `${a.org}${a.org && a.name ? " — " : ""}${a.name}`,
      amount: flips[t.id] ? -(t.amount || 0) : (t.amount || 0),
      signFlipped: Boolean(flips[t.id])
    })));
  // Manual entries (cash, an unlinked account, a gift, …) flow through the
  // exact same pipeline below — dedupe, labeling, notes, splits, return
  // linking — so they behave identically to a bank-sourced transaction
  // everywhere except they came from the "+ Add transaction" form instead of
  // SimpleFIN. Kept out of any real linked account's id (own "manual:<slug>"
  // pseudo-account) so they can never collide with or double-count a bank
  // transaction, and so mgmt-pair transfer detection can't pair them against
  // a real account by accident.
  const manualSource = financeStoreActive()
    ? mergeManualTxns(state.financeManualTxns, financeTxnStore.rows())
    : (state.financeManualTxns || []);
  const manualTxns = manualSource.map((m) => ({
    id: m.id,
    accountId: `manual:${(m.account || "cash").trim().toLowerCase().replace(/\s+/g, "-") || "cash"}`,
    account: m.account || "Cash",
    posted: m.posted,
    amount: Number(m.amount) || 0,
    description: m.description || "",
    pending: false,
    isManual: true
  }));
  if (!bankTxns.length && !manualTxns.length) return [];
  let txns = [...bankTxns, ...manualTxns];

  // Store mode: the server already resolved pending→posted (incl. pre-auths whose
  // amount changed, which the same-amount dedupe below can't see) and SimpleFIN
  // reconnect merges (design §12), and hides each superseded row — carry every
  // annotation made on it (category, note, receipt, sign flip, links…) to its successor.
  if (financeStoreActive() && carrySupersededAnnotations(state, financeTxnStore.rows())) persist();

  // Pending→posted dedupe: banks reissue transaction ids when a pending
  // charge posts, which would double-count anything labeled while pending.
  // Same account + same amount + shared merchant token + ≤7d apart → keep
  // the posted copy and migrate any label from the pending id.
  {
    const dupes = financePendingDuplicates(txns, financeMerchantKey);
    let migrated = false;
    const ex = state.financeTxnLabels || {};
    for (const [pendingId, postedId] of dupes) {
      if (ex[pendingId] && !ex[postedId]) {
        ex[postedId] = ex[pendingId];
        delete ex[pendingId];
        migrated = true;
      }
    }
    if (dupes.size) txns = txns.filter((t) => !dupes.has(t.id));
    if (migrated) persist();
  }

  // Self-canceling pairs (same account, same day, same amount, same merchant,
  // opposite signs — e.g. "ISHARES TRUST 4.04" + "ISHARES TRUST -4.04") net to
  // zero and are pure noise: hide them here so they're gone from the list AND
  // don't inflate the "to label" count. Never touches a user-labeled txn.
  const offsetting = financeOffsettingPairIds(txns, financeMerchantKey, (id) => Boolean((state.financeTxnLabels || {})[id]));
  if (offsetting.size) txns = txns.filter((t) => !offsetting.has(t.id));

  // Transfer pairs: same magnitude, opposite signs, different accounts, ≤5d apart
  // (bank rows only — manual entries never pair; see finance-actuals.js).
  const mgmtPairs = financeTransferPairIds(txns);

  // A purchase is listed from its first evidence (FINANCE_EVIDENCE_DESIGN.md): a
  // receipt with no bank charge yet is a row of its own, labeled like any charge
  // and counted in the budget while the bank catches up (Luke, 2026-11-29). Once
  // linked to its charge, what was decided on the row moves to the charge. Added
  // after transfer/offset detection so a receipt can never pair as a transfer, and
  // only once bank data is on screen (no flash of every receipt on a cold start).
  // Which receipt each purchase has, for categorizing it by its items: a receipt
  // linked to its charge, a certain match not linked yet, or a receipt's own row.
  const receiptByTxn = new Map();
  const receiptById = new Map(receiptsNow.map((r) => [r.id, r]));
  for (const r of receiptsNow) if (r.financeTxnId && !isReceiptRowId(r.financeTxnId)) receiptByTxn.set(String(r.financeTxnId), r);
  if (financeLive?.accounts?.length) {
    // A receipt becomes a row of its own only in its own books: a household
    // receipt in Household, a personal one in Personal (it can still be matched
    // to a charge anywhere it's seen). Before 2026-12-03 every household receipt
    // also showed in Personal, where its charge never is, so it went "no charge".
    const inPersonal = currentViewKey?.() === "personal";
    const ownBooks = (r) => (r.view === "personal") === inPersonal;
    const rows = receiptOnlyPurchases(receiptsNow.filter((r) => r.financeTxnId || ownBooks(r)), txns, { duplicates: financeReceiptDuplicates() });
    for (const [rid, txnId] of rows.sure || []) if (receiptById.has(rid) && !receiptByTxn.has(String(txnId))) receiptByTxn.set(String(txnId), receiptById.get(rid));
    for (const row of rows.waiting) if (receiptById.has(row.receiptId)) receiptByTxn.set(row.id, receiptById.get(row.receiptId));
    if (carryReceiptRowAnnotations(state, receiptsNow, rows.sure)) persist();
    const dismissed = state.financeNotifDismissed || {};
    financeStaleReceiptRows = rows.stale.filter((r) => !dismissed[r.id]);
    txns = [...txns, ...rows.waiting];
  } else if (carryReceiptRowAnnotations(state, receiptsNow)) persist();
  const names = state.financeMerchantNames || {};
  const noteOverrides = state.financeTxnNoteOverrides || {};
  const noteCounts = state.financeTxnNoteCounts || {};
  const explicit = state.financeTxnLabels || {};
  for (const t of txns) {
    // Raw bank text stays on t.description; this is purely presentation, so
    // filters/rules/split-editor headers etc. can all just read displayName.
    // Format is "<store/account> - <what was purchased>": the store part is
    // shared across every transaction with the same merchant key (renaming
    // one Trader Joe's renames them all). The note is always a per-transaction
    // override (financeTxnNoteOverrides) — editing one transaction's note
    // never touches another's, exactly like mailMoveMemory's per-thread
    // memory. Transactions with no override of their own default to the
    // merchant's majority note (financeSuggestedNote), the same "sender
    // usually goes to X" fallback the Mail page uses for folder suggestions.
    const merchantKey = financeMemoryKey(t.description);
    // Your own name for the store wins; otherwise a readable version of the
    // bank's text ("TARGET T-2177 MPLS" → "Target"). A linked receipt's store
    // name is used at render time (financeTxnRowName).
    t.nameIsCustom = Boolean(names[merchantKey]);
    const merchantPart = names[merchantKey] || cleanMerchantName(t.description) || t.description;
    const hasOverride = Object.prototype.hasOwnProperty.call(noteOverrides, t.id);
    const note = hasOverride ? noteOverrides[t.id] : financeSuggestedNote(noteCounts[merchantKey]);
    t.noteIsOverride = hasOverride;
    t.displayName = note ? `${merchantPart} - ${note}` : merchantPart;
    if (t.isReceiptOnly && t.unread) t.displayName = "Receipt · needs a read";
    const ex = explicit[t.id];
    // A purchase with an itemized receipt is categorized by its items, never as a
    // whole by its store (Luke, 2026-12-01): each item files where you put it on
    // the receipt or where that item has always gone; the tax goes to the taxed
    // items (splitFromLines). Built-in and AI guesses wait for a tap. A split
    // filled in automatically from the receipt before follows the items too.
    const rc = receiptByTxn.get(t.id);
    const byItems = rc && (!ex || (typeof ex === "object" && ex.auto)) ? financeItemizedLabel(t, rc) : null;
    if (byItems) {
      t.receiptItemized = true;
      if (byItems.portions) {
        if (byItems.portions.length === 1) t.label = byItems.portions[0].label;
        else { t.label = "split"; t.split = byItems.portions; }
        t.labelSource = "auto";
      } else { t.label = ""; t.labelSource = ""; }
      continue;
    }
    if (ex) {
      // A split stores { split: [{label, amount}] } — amounts are positive
      // magnitudes; portions land in their categories individually.
      if (typeof ex === "object" && Array.isArray(ex.split)) { t.label = "split"; t.split = ex.split; }
      else t.label = ex;
      // A split filled in from a matched receipt shows as automatic until edited.
      t.labelSource = typeof ex === "object" && ex.auto ? "auto" : "manual";
      continue;
    }
    // CSV-supplied category (import_label): below your own labels, above rules.
    // Shown like an auto label (a suggestion you can confirm or change).
    if (t.importLabel) { t.label = t.importLabel; t.labelSource = "auto"; continue; }
    const rule = financeTxnRuleGuess(t.description);
    if (rule) { t.label = rule; t.labelSource = "auto"; continue; }
    if (mgmtPairs.has(t.id) || FIN_MGMT_KEYWORDS.test(t.description)) { t.label = "mgmt"; t.labelSource = "auto"; continue; }
    if ((t.amount || 0) > 0 && FIN_INCOME_KEYWORDS.test(t.description)) { t.label = "income"; t.labelSource = "auto"; continue; }
    t.label = ""; t.labelSource = "";
  }

  // A label pointing at a since-deleted budget category resolves to no name and
  // no category row: it rendered as an empty pill and its amount silently fell
  // out of every total. Read-side only (the stored label is untouched), treat
  // such a txn as unlabeled so it resurfaces for relabeling. Skipped while the
  // budget has no categories at all (e.g. a boot-empty budget before the cloud
  // copy hydrates) so every label isn't transiently discarded.
  const hasAnyCategory = (state.financeBudgetGroups || []).some((g) => (g.categories || []).length);
  if (hasAnyCategory) {
    const dead = (key) => typeof key === "string" && key.startsWith("cat:") && !financeTxnLabelName(key);
    for (const t of txns) {
      if (dead(t.label) || (t.label === "split" && (t.split || []).some((p) => dead(p?.label)))) {
        t.label = ""; t.labelSource = ""; delete t.split;
      }
    }
  }

  // A first guess for every charge still without a category (shown on the
  // review card; never counted until approved).
  const choices = financeCategoryChoices();
  const rules = state.financeTxnRules || {};
  for (const t of txns) {
    if (t.label) { delete t.guess; continue; }
    t.guess = guessForMerchant({ description: t.description, merchantKey: financeMemoryKey(t.description), rules, categories: choices });
  }

  // Linked returns: a manually-confirmed return→purchase link (financeTxnLinks)
  // borrows the purchase's category label, so its positive credit amount nets
  // against that category via the ordinary (non-income) financeTxnPortions
  // formula below — no separate "refund" total to keep in sync elsewhere.
  // An explicit manual label on the return itself still wins over a link.
  const links = state.financeTxnLinks || {};
  const byId = new Map(txns.map((t) => [t.id, t]));
  for (const [retId, purchaseId] of Object.entries(links)) {
    const ret = byId.get(retId);
    const purchase = byId.get(purchaseId);
    if (!ret || !purchase || explicit[retId]) continue;
    // Item by item (Luke, 2026-12-03): when the purchase has a receipt, the items
    // picked as returned (their returnedIn is this refund) decide where the refund
    // goes — each item back off its own category, or off its owner's balance.
    const rc = receiptByTxn.get(String(purchaseId));
    const picked = rc ? (rc.items || []).filter((i) => i.returnedIn === retId) : [];
    if (rc && (rc.items || []).some((i) => Number(i.price) > 0 && !i.notItem)) {
      ret.linkedPurchaseId = purchaseId;
      ret.linkedReceiptId = rc.id;
      (purchase.linkedReturnIds || (purchase.linkedReturnIds = [])).push(retId);
      const lines = picked.length ? financeReceiptLines({ ...rc, items: picked }) : [];
      const portions = lines.length && lines.every((l) => l.label) ? splitFromLines(lines, Math.abs(ret.amount || 0), { tax: 0 }) : null;
      if (portions) {
        if (portions.length === 1) ret.label = portions[0].label;
        else { ret.label = "split"; ret.split = portions; }
        ret.labelSource = "linked";
        ret.returnItemIds = picked.map((i) => i.id);
        continue;
      }
      // Nothing picked yet: fall back to the purchase's one category, if it has one.
    }
    if (!purchase.label || purchase.label === "split" || purchase.label === "mgmt" || purchase.label === "income" || purchase.label.startsWith("income:")) continue;
    ret.label = purchase.label;
    ret.labelSource = "linked";
    if (!ret.linkedPurchaseId) {
      ret.linkedPurchaseId = purchaseId;
      (purchase.linkedReturnIds || (purchase.linkedReturnIds = [])).push(retId);
    }
  }

  txns.sort((x, y) => (y.posted || "").localeCompare(x.posted || ""));
  financeLabeledCache = txns;
  return txns;
}

// Best-guess original purchase for a return/credit: same account, opposite
// sign, overlapping merchant tokens, purchase posted before the return within
// a 60-day window, and enough unreturned amount left on the purchase to cover
// it (accounts for earlier partial-return links). Suggestion only — nothing
// links until the user clicks "Link as return".
function financeLinkedReturnsTotal(purchaseId, allTxns) {
  const links = state.financeTxnLinks || {};
  let total = 0;
  for (const [retId, pid] of Object.entries(links)) {
    if (pid !== purchaseId) continue;
    const r = allTxns.find((x) => x.id === retId);
    if (r) total += r.amount || 0;
  }
  return total;
}

// A purchase a refund can be linked to: one with a single spending category, or
// one with an itemized receipt (its items are picked; Luke, 2026-12-03).
function financeReturnablePurchase(p) {
  if (!p?.label || p.label === "mgmt" || p.label === "income" || p.label.startsWith("income:")) return Boolean(p && !p.label && p.receiptItemized);
  if (p.label === "split") return Boolean(p.receiptItemized);
  return true;
}

function financeSuggestReturnMatch(t, allTxns) {
  if ((t.amount || 0) <= 0 || state.financeTxnLinks?.[t.id]) return null;
  const retTokens = new Set(financeMerchantKey(t.description).split(" ").filter(Boolean));
  if (!retTokens.size) return null;
  const retTime = new Date(t.posted || 0).getTime();
  let best = null, bestScore = -Infinity;
  for (const p of allTxns) {
    if (p.id === t.id || p.accountId !== t.accountId || (p.amount || 0) >= 0) continue;
    if (!financeReturnablePurchase(p)) continue;
    const pTokens = new Set(financeMerchantKey(p.description).split(" ").filter(Boolean));
    if (![...retTokens].some((tok) => pTokens.has(tok))) continue;
    const days = (retTime - new Date(p.posted || 0).getTime()) / 86400000;
    if (days < 0 || days > 60) continue;
    const available = Math.abs(p.amount) - financeLinkedReturnsTotal(p.id, allTxns);
    if (available < t.amount - 0.01) continue;
    const score = -days - Math.abs(available - t.amount) * 0.1;
    if (score > bestScore) { bestScore = score; best = p; }
  }
  return best;
}

// Manual fallback for when the auto-suggestion misses (different account,
// no merchant-token overlap, older than 60 days, etc.) — same eligibility
// rules as financeSuggestReturnMatch minus the account/token/date narrowing.
let financeReturnLinkSearch = null; // { txnId, q }

function financeReturnLinkCandidates(t, allTxns, query) {
  const q = String(query || "").trim().toLowerCase();
  return allTxns
    .filter((p) => p.id !== t.id && (p.amount || 0) < 0 && financeReturnablePurchase(p))
    .filter((p) => Math.abs(p.amount) - financeLinkedReturnsTotal(p.id, allTxns) >= t.amount - 0.01)
    .filter((p) => !q || (p.displayName || p.description || "").toLowerCase().includes(q))
    .sort((a, b) => (b.posted || "").localeCompare(a.posted || ""))
    .slice(0, 8);
}

function recordFinanceTxnLink(returnId, purchaseId) {
  if (!state.financeTxnLinks || typeof state.financeTxnLinks !== "object") state.financeTxnLinks = {};
  delete state.financeTxnLinks[returnId]; // re-insert so the cap evicts least-recent
  state.financeTxnLinks[returnId] = purchaseId;
  const ids = Object.keys(state.financeTxnLinks);
  for (let i = 0; i < ids.length - 600; i++) delete state.financeTxnLinks[ids[i]];
  financeReturnLinkSearch = null;
  invalidateFinanceLabeled();
  setPageNotifCount("finance", financeBellCount());
  updateFinanceMonthActuals();
  persist();
  renderFinancePage();
}

function clearFinanceTxnLink(returnId) {
  if (!state.financeTxnLinks) return;
  delete state.financeTxnLinks[returnId];
  try { clearReceiptReturnedIn(returnId); } catch { /* receipts not loaded */ }
  invalidateFinanceLabeled();
  setPageNotifCount("finance", financeBellCount());
  updateFinanceMonthActuals();
  persist();
  renderFinancePage();
}

// A handful of institutions report certain transactions (P2P "gift"
// deposits seen so far) with an inverted sign — money received posts as a
// debit. This is a manual, per-transaction correction; toggling it flips
// the effective sign everywhere (financeLabeledTxns applies it first, before
// dedupe/labeling/portions), so it behaves exactly as if the bank had
// reported it correctly.
function toggleFinanceTxnSignFlip(txnId) {
  if (!state.financeTxnSignFlips || typeof state.financeTxnSignFlips !== "object") state.financeTxnSignFlips = {};
  const flips = state.financeTxnSignFlips;
  if (flips[txnId]) {
    delete flips[txnId];
  } else {
    flips[txnId] = true;
    const ids = Object.keys(flips);
    for (let i = 0; i < ids.length - 600; i++) delete flips[ids[i]];
  }
  invalidateFinanceLabeled();
  setPageNotifCount("finance", financeBellCount());
  updateFinanceMonthActuals();
  persist();
  renderFinancePage();
}

// ── Manually-entered transactions (cash, an unlinked account, …) ────────────
// Draft shape while the form is open: { id: null|existingId, date, desc,
// amount, account, label }. id is null while adding, or the existing
// financeManualTxns row's id while editing (openManualTxnForm(existing)).
let financeManualForm = null;

function openManualTxnForm(existing) {
  financeManualForm = existing
    ? { id: existing.id, date: (existing.posted || "").slice(0, 10), desc: existing.description || "", amount: String(existing.amount ?? ""), account: existing.account || "", label: (state.financeTxnLabels || {})[existing.id] || "", paidBy: (state.financeManualTxns || []).find((m) => m.id === existing.id)?.paidBy || "" }
    : { id: null, date: dateKeyFromDate(new Date()), desc: "", amount: "", account: "", label: "", paidBy: "" };
  financeTab = "transactions"; financeExpanded.add("card:txns");
  renderFinancePage();
}

function cancelManualTxnForm() {
  financeManualForm = null;
  renderFinancePage();
}

function saveManualTxnForm(fields) {
  const amount = parseFinAmount(fields.amount);
  const desc = String(fields.desc || "").trim().slice(0, 120);
  if (!desc || !Number.isFinite(amount) || !amount) { alert("Enter a description and a non-zero amount."); return; }
  if (!state.financeManualTxns) state.financeManualTxns = [];
  const entry = {
    id: fields.id || createId("fin-man"),
    posted: /^\d{4}-\d{2}-\d{2}$/.test(fields.date) ? `${fields.date}T12:00:00.000Z` : new Date().toISOString(),
    amount,
    description: desc,
    account: String(fields.account || "").trim().slice(0, 60) || "Cash",
    // Paid with this person's own money for the household: the household owes them.
    ...(fields.paidBy ? { paidBy: String(fields.paidBy) } : {}),
  };
  const i = state.financeManualTxns.findIndex((m) => m.id === entry.id);
  if (i >= 0) state.financeManualTxns[i] = entry; else state.financeManualTxns.unshift(entry);
  if (fields.label) recordFinanceTxnLabel(entry.id, fields.label, desc);
  else if (state.financeTxnLabels) delete state.financeTxnLabels[entry.id];
  financeStoreUpsertManual(entry);
  invalidateFinanceLabeled();
  financeManualForm = null;
  setPageNotifCount("finance", financeBellCount());
  updateFinanceMonthActuals();
  persist();
  renderFinancePage();
}

// A receipt the bank never matched, answered "Paid cash": it becomes a cash
// transaction and the receipt is linked to it, so it counts again and keeps its
// category (carried from the receipt's row; finance-evidence.js).
function financeReceiptPaidCash(receiptId) {
  const row = financeStaleReceiptRows.find((r) => r.receiptId === receiptId);
  if (!row || !(Math.abs(row.amount || 0) > 0)) return;
  if (!state.financeManualTxns) state.financeManualTxns = [];
  const entry = {
    id: createId("fin-man"),
    posted: `${String(row.posted || "").slice(0, 10)}T12:00:00.000Z`,
    amount: row.amount,
    description: String(row.description || "Receipt").slice(0, 120),
    account: "Cash",
  };
  state.financeManualTxns.unshift(entry);
  financeStoreUpsertManual(entry);
  try { linkReceiptToFinanceTxn(receiptId, entry.id); } catch { /* receipt gone */ }
  financeReceiptFitCache = null;
  invalidateFinanceLabeled();
  financeDetailTxnId = entry.id;
  setPageNotifCount("finance", financeBellCount());
  updateFinanceMonthActuals();
  persist();
  renderFinancePage();
  showMailToast(row.isReturn ? "Saved as a cash refund" : "Saved as a cash purchase");
}

// "Not a purchase": the receipt stays a receipt (Shop, Document) but leaves the list.
function financeReceiptNotPurchase(receiptId) {
  if (!state.financeNotifDismissed || typeof state.financeNotifDismissed !== "object") state.financeNotifDismissed = {};
  state.financeNotifDismissed[`rcpt:${receiptId}`] = true;
  invalidateFinanceLabeled();
  financeDetailTxnId = null;
  persist();
  renderFinancePage();
}

function deleteManualTxn(id) {
  if (!state.financeManualTxns || !confirm("Delete this transaction?")) return;
  financeStoreDeleteManual(financeManualEntry(id) || { id });
  state.financeManualTxns = state.financeManualTxns.filter((m) => m.id !== id);
  recordDeletion("financeManualTxns", id); // tombstone so the delete survives the unionById merge
  if (state.financeTxnLabels) delete state.financeTxnLabels[id];
  if (state.financeTxnNoteOverrides) delete state.financeTxnNoteOverrides[id];
  if (state.financeTxnReceipts && state.financeTxnReceipts[id]) deleteReceiptImage(id).catch(() => {});
  if (state.financeTxnLinks) {
    delete state.financeTxnLinks[id]; // this txn as a return, linked to some purchase
    for (const [retId, purchaseId] of Object.entries(state.financeTxnLinks)) {
      if (purchaseId === id) delete state.financeTxnLinks[retId]; // this txn as the purchase a return pointed to
    }
  }
  invalidateFinanceLabeled();
  financeDetailTxnId = financeDetailTxnId === id ? null : financeDetailTxnId;
  setPageNotifCount("finance", financeBellCount());
  updateFinanceMonthActuals();
  persist();
  renderFinancePage();
}

// Normalizes a labeled transaction into portions with signed amounts the
// aggregators expect: positive spend for cat portions, positive received for
// income portions. Splits contribute each portion; mgmt portions match no
// branch downstream and so stay out of every total by construction.
function financeTxnPortions(t) {
  if (t.label === "split" && Array.isArray(t.split)) {
    // Split amounts are stored as positive magnitudes. On a credit (a refund
    // split by its return receipt's items, Luke 2026-12-03) the spending
    // portions come back negative so they net against their categories, the
    // same way a single-category credit already does below.
    // A portion can itself be negative: an exchange's handed-back items
    // outweighing what was bought in that category.
    const credit = (t.amount || 0) > 0;
    return t.split
      .filter((p) => p.label && Number(p.amount))
      .map((p) => {
        const isIncome = p.label === "income" || p.label.startsWith("income:");
        return { label: p.label, amount: credit && !isIncome ? -Number(p.amount) : Number(p.amount) };
      });
  }
  if (!t.label) return [];
  const isIncome = t.label === "income" || t.label.startsWith("income:");
  return [{ label: t.label, amount: isIncome ? (t.amount || 0) : -(t.amount || 0) }];
}

// Household members an item can belong to (Luke, 2026-11-23: Luke and Marijane).
function financeMembers() {
  try { return (householdMemberList?.() || []).filter((m) => m && m.id); } catch { return []; }
}
function financeMemberFirstName(uid) {
  const m = financeMembers().find((x) => x.id === uid);
  return String(m?.name || "").trim().split(/\s+/)[0] || "Someone";
}
// Personal items exist only in the household's books: an item paid with household
// money that belongs to one person (label "owe:<uid>").
const financeOwesAllowed = () => currentViewKey?.() !== "personal";

function financeTxnLabelName(key) {
  if (key === "income") return "Income";
  if (key === "mgmt") return "Account mgmt";
  const k = String(key || "");
  const owner = owedByLabel(k);
  if (owner) return `${financeMemberFirstName(owner)}'s · personal`;
  if (k.startsWith("income:")) {
    const p = (state.financePeople || []).find((x) => x.id === k.slice(7));
    return p ? `Income · ${p.name}` : "Income";
  }
  const [, gId, cId] = k.split(":");
  const g = (state.financeBudgetGroups || []).find((x) => x.id === gId);
  const c = g?.categories.find((x) => x.id === cId);
  return g && c ? `${g.label} · ${c.name}` : "";
}

// Assistant read (query_transactions — only offered when Luke has opted Finance in):
// labeled transactions as plain rows with the category's display name. Loads the
// live feed once if this session hasn't yet — refreshFinanceLive goes through the
// server's cache (1h floor), so a question can't cause a bridge storm.
async function financeAssistantTxns() {
  if (!financeLive && !financeLiveLoading) await refreshFinanceLive(false);
  if (financeStoreEnabled()) await ensureFinanceTxnStore().catch(() => null);
  return financeLabeledTxns().map((t) => ({
    posted: t.posted,
    amount: t.amount,
    description: t.description || "",
    category: t.label === "split" ? "Split" : financeTxnLabelName(t.label),
    account: t.account || "",
    pending: Boolean(t.pending),
  }));
}

function financeTxnLabelOptionsHtml(selected) {
  return `
    <optgroup label="Income">
      ${(state.financePeople || []).map((p) => {
        const key = `income:${p.id}`;
        return `<option value="${key}" ${selected === key ? "selected" : ""}>${escapeHtml(p.name)}</option>`;
      }).join("")}
      <option value="income" ${selected === "income" ? "selected" : ""}>Other income</option>
    </optgroup>
    <option value="mgmt" ${selected === "mgmt" ? "selected" : ""}>Account management</option>
    ${(state.financeBudgetGroups || []).map((g) => `
      <optgroup label="${escapeHtml(g.label)}">
        ${g.categories.map((c) => {
          const key = `cat:${g.id}:${c.id}`;
          return `<option value="${key}" ${selected === key ? "selected" : ""}>${escapeHtml(c.name)}</option>`;
        }).join("")}
      </optgroup>`).join("")}
    ${financeOwesAllowed() && financeMembers().length ? `
    <optgroup label="Someone's own (paid by the household)">
      ${financeMembers().map((m) => {
        const key = oweLabel(m.id);
        return `<option value="${escapeHtml(key)}" ${selected === key ? "selected" : ""}>${escapeHtml(financeMemberFirstName(m.id))}'s</option>`;
      }).join("")}
    </optgroup>` : ""}`;
}

// ── Recurring charges ────────────────────────────────────────────────────────
// Detected from the live window: two same-merchant spend charges 24–38 days
// apart with amounts within ±15% mark the merchant recurring. Entries can be
// linked to a budget LINE ITEM, enabling price-change and missing-bill alerts.
function financeResolveLineItem(key) {
  const [kind, gId, cId, itemId] = String(key || "").split(":");
  if (kind !== "item") return null;
  const g = (state.financeBudgetGroups || []).find((x) => x.id === gId);
  const c = g?.categories.find((x) => x.id === cId);
  const it = c?.items.find((x) => x.id === itemId);
  return it ? { g, c, it } : null;
}

function financeLineItemOptionsHtml(selected) {
  return (state.financeBudgetGroups || []).map((g) => `
    <optgroup label="${escapeHtml(g.label)}">
      ${g.categories.flatMap((c) => c.items.map((it) => {
        const key = `item:${g.id}:${c.id}:${it.id}`;
        return `<option value="${key}" ${key === selected ? "selected" : ""}>${escapeHtml(c.name)} · ${escapeHtml(it.name || "(unnamed)")}</option>`;
      })).join("")}
    </optgroup>`).join("");
}

// Collapse recurring-charge entries to one per merchantKey. Entries are meant to
// be unique per merchant, but the merge unioned them by id, so independent
// creation across devices/boots piled up hundreds of duplicates — each firing
// its own bell alert. Fold duplicates into the most-recently-seen entry while
// PRESERVING answers: once acknowledged/linked anywhere, it stays answered.
// dedupeFinanceRecurring lives in ./finance-sync.js (extracted, unit-tested):
// recurring charges collapse per merchantKey, not per id, so two devices'
// independently-created entries for the same merchant never pile up as duplicates.

function updateFinanceRecurring() {
  if (!financeLive?.accounts?.length) return;
  // Self-heal any accumulated duplicates before processing (and persist the
  // collapse so the bloat leaves the synced state for good).
  const deduped = dedupeFinanceRecurring(state.financeRecurring);
  if (Array.isArray(state.financeRecurring) && deduped.length !== state.financeRecurring.length) {
    state.financeRecurring = deduped;
    persist();
  }
  const byMerchant = new Map();
  // Same 45-day window as the feed in store mode, so years of history can't
  // suddenly mint "recurring" charges from long-ago monthly gaps.
  for (const t of financeFeedWindow(financeLabeledTxns())) {
    if ((t.amount || 0) >= 0 || t.pending) continue;
    const k = financeMerchantKey(t.description);
    if (!k) continue;
    if (!byMerchant.has(k)) byMerchant.set(k, []);
    byMerchant.get(k).push(t);
  }
  if (!Array.isArray(state.financeRecurring)) state.financeRecurring = [];
  let changed = false;
  for (const [mk, list] of byMerchant) {
    list.sort((a, b) => (a.posted || "").localeCompare(b.posted || ""));
    const latest = list[list.length - 1];
    let isRecurring = false;
    for (let i = 1; i < list.length; i++) {
      const gap = (new Date(list[i].posted || 0) - new Date(list[i - 1].posted || 0)) / 86400000;
      const ratio = Math.abs(list[i].amount) / (Math.abs(list[i - 1].amount) || 1);
      if (gap >= 24 && gap <= 38 && Math.abs(list[i].amount) >= 3 && ratio >= 0.85 && ratio <= 1.15) isRecurring = true;
    }
    const entry = state.financeRecurring.find((r) => r.merchantKey === mk);
    const seenDate = (latest.posted || "").slice(0, 10);
    const amt = Math.round(Math.abs(latest.amount) * 100) / 100;
    if (entry) {
      if (entry.lastSeen !== seenDate || entry.lastAmount !== amt) {
        if (entry.lastAmount && entry.lastAmount !== amt) entry.prevAmount = entry.lastAmount;
        entry.lastSeen = seenDate;
        entry.lastAmount = amt;
        entry.expectedDay = new Date(latest.posted || 0).getDate() || entry.expectedDay;
        changed = true;
      }
    } else if (isRecurring) {
      state.financeRecurring.push({
        id: createId("fin-rec"),
        merchantKey: mk,
        name: String(latest.description || mk).slice(0, 48),
        lineItemKey: "",
        expectedDay: new Date(latest.posted || 0).getDate() || 1,
        lastAmount: amt,
        lastSeen: seenDate,
        active: true,
        ackAmount: null,
        missAck: "",
        newAck: false
      });
      changed = true;
    }
  }
  // Prune merchants not seen in a year — otherwise a one-off recurring-looking
  // charge (a gym trial, a seasonal purchase) sits in synced state forever.
  const cutoff = Date.now() - 365 * 86400000;
  const before = state.financeRecurring.length;
  state.financeRecurring = state.financeRecurring.filter((r) => !r.lastSeen || new Date(r.lastSeen).getTime() >= cutoff);
  if (state.financeRecurring.length !== before) changed = true;
  if (changed) persist();
}

// Recurring charges that haven't posted yet THIS month — the upcoming bills.
// Derived purely from the detected recurring list (no new data), sorted by the
// day of the month they're expected, with a flag for ones already past-due.
function financeUpcomingBills(now = new Date()) {
  const curMonth = localMonthKey(now);
  const today = now.getDate();
  const bills = (state.financeRecurring || [])
    .filter((r) => r.active !== false && (r.lastSeen || "").slice(0, 7) !== curMonth)
    .map((r) => {
      const dueDay = Math.min(Math.max(1, r.expectedDay || 1), 28);
      return { id: r.id, name: r.name, amount: r.lastAmount || 0, dueDay, overdue: dueDay < today };
    })
    .sort((a, b) => a.dueDay - b.dueDay);
  const total = bills.reduce((s, b) => s + (b.amount || 0), 0);
  return { bills, total };
}

// Spending trend from the persisted monthly snapshots (financeMonthActuals):
// total spend for the last 6 months + the categories that moved most vs their
// 3-month average. Pure derivation from data we already keep — no new state.
// uncatByMonth (financeUncategorizedByMonth): money out with no category is added
// to each month's bar, so the trend shows everything that left the accounts
// (2026-11-23); the category rows below still compare categories only.
function financeSpendTrends(viewMonth, uncatByMonth = new Map()) {
  const ma = (state.financeMonthActuals && typeof state.financeMonthActuals === "object") ? state.financeMonthActuals : {};
  const monthSpend = (m) => {
    const e = ma[m];
    const uncat = uncatByMonth.get(m)?.spend || 0;
    if (!e || !e.cats) return uncat > 0 ? uncat : null;
    return Object.values(e.cats).reduce((s, v) => s + Math.abs(Number(v) || 0), 0) + uncat;
  };
  const months = [];
  for (let i = 5; i >= 0; i--) months.push(monthKeyOffset(viewMonth, -i));
  const series = months.map((m) => ({ month: m, spend: monthSpend(m), uncat: uncatByMonth.get(m)?.spend || 0 }));
  const priorMonths = months.slice(2, 5); // the 3 months before the viewed one
  const curCats = ma[viewMonth]?.cats || {};
  const keys = new Set(Object.keys(curCats));
  for (const m of priorMonths) for (const k of Object.keys(ma[m]?.cats || {})) keys.add(k);
  const movers = [];
  for (const k of keys) {
    const cur = Math.abs(Number(curCats[k]) || 0);
    const priorVals = priorMonths.map((m) => ma[m]?.cats?.[k]).filter((v) => v != null).map((v) => Math.abs(Number(v) || 0));
    const avg = priorVals.length ? priorVals.reduce((s, v) => s + v, 0) / priorVals.length : 0;
    if (cur < 5 && avg < 5) continue;
    const delta = cur - avg;
    const spark = months.map((m) => (ma[m]?.cats && ma[m].cats[k] != null ? Math.abs(Number(ma[m].cats[k]) || 0) : null));
    movers.push({ key: k, name: financeTxnLabelName(`cat:${k}`), cur, avg, delta, pct: avg > 0 ? Math.round((delta / avg) * 100) : null, spark, months });
  }
  movers.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  return { series, movers: movers.slice(0, 5), hasData: series.some((s) => s.spend != null) };
}

// Average actual spend for one category over the last N complete months (from the
// persisted monthly snapshots). null when there's no history to average.
function financeCategoryHistoryAvg(gid, cid, months = 3) {
  const ma = (state.financeMonthActuals && typeof state.financeMonthActuals === "object") ? state.financeMonthActuals : {};
  const now = new Date();
  const vals = [];
  for (let i = 1; i <= months; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const v = ma[localMonthKey(d)]?.cats?.[`${gid}:${cid}`];
    if (v != null) vals.push(Math.abs(Number(v) || 0));
  }
  if (!vals.length) return null;
  return Math.round(vals.reduce((s, v) => s + v, 0) / vals.length);
}
// Set a category's budget to a target WITHOUT deleting any line items (so the
// finance merge — which resurrects untombstoned items — stays safe): single-item
// → set it; multi-item → scale proportionally; pick → set the active option.
function financeSetCategoryBudget(c, target) {
  if (!c) return;
  if (c.mode === "pick") { const ai = financeCategoryActiveItem(c) || (c.items || [])[0]; if (ai) ai.amount = target; else c.items = [{ id: createId("fin-item"), name: "Monthly", amount: target }]; return; }
  if (!c.items || !c.items.length) { c.items = [{ id: createId("fin-item"), name: "Monthly", amount: target }]; return; }
  if (c.items.length === 1) { c.items[0].amount = target; return; }
  const cur = c.items.reduce((s, it) => s + (Number(it.amount) || 0), 0);
  if (cur > 0) { const f = target / cur; c.items.forEach((it) => { it.amount = Math.round((Number(it.amount) || 0) * f); }); }
  else c.items[0].amount = target;
}

// Cash flow (money in vs out) for the last 6 months, from the monthly snapshots
// plus spending that has no category yet (uncatByMonth), so money out is all of
// it, not only what's been categorized (2026-11-23).
function financeCashFlow(viewMonth, uncatByMonth = new Map()) {
  const ma = (state.financeMonthActuals && typeof state.financeMonthActuals === "object") ? state.financeMonthActuals : {};
  const months = [];
  for (let i = 5; i >= 0; i--) months.push(monthKeyOffset(viewMonth, -i));
  const series = months.map((m) => {
    const e = ma[m];
    const income = e && e.income != null ? Math.abs(Number(e.income) || 0) : null;
    const uncat = uncatByMonth.get(m)?.spend || 0;
    const catSpend = e && e.cats ? Object.values(e.cats).reduce((s, v) => s + Math.abs(Number(v) || 0), 0) : null;
    const spend = catSpend == null && !uncat ? null : (catSpend || 0) + uncat;
    return { month: m, income, spend, uncat };
  });
  return { series, hasData: series.some((s) => s.income != null || s.spend != null) };
}

// Alerts the bell surfaces. kinds: "new" (unlinked recurring found),
// "price" (charge differs from its budget line), "missing" (expected charge
// hasn't arrived this month).
function financeRecurringAlerts() {
  const out = [];
  const today = new Date();
  const monthKey = localMonthKey(today);
  for (const r of (state.financeRecurring || [])) {
    if (!r.active || !r.lastSeen) continue;
    if ((today - new Date(r.lastSeen)) / 86400000 > 75) continue; // stale — stop nagging
    if (!r.lineItemKey) {
      if (!r.newAck) out.push({ kind: "new", r });
      continue;
    }
    const li = financeResolveLineItem(r.lineItemKey);
    if (li) {
      const diff = Math.abs((r.lastAmount || 0) - (li.it.amount || 0));
      if (financeAlertPref("priceChange") && diff > Math.max(0.5, 0.02 * (li.it.amount || 0)) && r.ackAmount !== r.lastAmount) {
        out.push({ kind: "price", r, li });
      }
    }
    const seenMonth = r.lastSeen.slice(0, 7);
    if (seenMonth < monthKey && today.getDate() > Math.min(28, (r.expectedDay || 1) + 5) && r.missAck !== monthKey) {
      out.push({ kind: "missing", r });
    }
  }
  return out;
}

// Charges still waiting for a category, one entry per charge, newest first. (Until
// 2026-11-23 these were collapsed per merchant and one approval was meant to clear
// the group; Luke decided a choice on one charge must never change another.) A
// recurring bill stops coming back once it's been approved twice the same way
// (financeTxnRuleGuess), and "Approve suggested" clears guessed cards in one tap.
// The merchant key is kept on each entry for skip and snooze.
// A skipped store is stored with the day it was skipped. Skips saved before
// 2026-11-23 were plain `true`; Luke chose to bring all of those back (the review
// card now arrives with a guess), so only dated skips count. Nothing is deleted,
// so a device holding an old copy can't bring the old skips back either.
const financeMerchantSkipped = (v) => typeof v === "string" && v.length > 0;

function financeUnlabeledByMerchant(txns) {
  const allSkips = (state.financeLabelSkips && typeof state.financeLabelSkips === "object") ? state.financeLabelSkips : {};
  const skips = Object.fromEntries(Object.entries(allSkips).filter(([, v]) => financeMerchantSkipped(v)));
  const snoozes = (state.financeLabelSnoozes && typeof state.financeLabelSnoozes === "object") ? state.financeLabelSnoozes : {};
  const dismissed = (state.financeNotifDismissed && typeof state.financeNotifDismissed === "object") ? state.financeNotifDismissed : {};
  const today = dateKeyFromDate(new Date());
  const byKey = new Map();
  for (const t of (txns || [])) {
    if (t.label) continue;
    if (t.unread) continue; // a receipt not read yet has nothing to categorize
    if (dismissed[t.id]) continue; // swiped left out of the notifications deck (keeps its red list dot until confirmed)
    const k = financeMemoryKey(t.description) || `id:${t.id}`;
    if (skips[k]) continue; // user chose to skip labeling this merchant's charges
    if (snoozes[k] === today) continue; // snoozed for today — returns tomorrow
    // One card per charge (Luke, 2026-11-23): a choice on one charge never
    // changes another, so charges are no longer grouped by merchant.
    byKey.set(t.id, { key: k, rep: t, count: 1 });
  }
  return [...byKey.values()].sort((a, b) => (b.rep.posted || "").localeCompare(a.rep.posted || ""));
}
function financeUnlabeledCount() {
  return financeUnlabeledByMerchant(financeDeckWindow(financeLabeledTxns())).length;
}

// ── Transaction review: full-window swipe deck for labeling ───────────────────
// One transaction (merchant group) per window; scroll up/down to browse, pick a
// category to label it (drops it from the queue), swipe RIGHT when done to
// advance, swipe LEFT to snooze it for the day (returns tomorrow). Modeled on
// the Meal Plan recipe swipe view.
function financeSnoozeLabelGroup(key) {
  if (!key) return;
  if (!state.financeLabelSnoozes || typeof state.financeLabelSnoozes !== "object") state.financeLabelSnoozes = {};
  const today = dateKeyFromDate(new Date());
  // Anything not from today is already inert — prune so the map stays tiny.
  for (const k of Object.keys(state.financeLabelSnoozes)) if (state.financeLabelSnoozes[k] !== today) delete state.financeLabelSnoozes[k];
  state.financeLabelSnoozes[key] = today;
  persist();
}

// Swipe LEFT on a transaction card: drop every unlabeled charge from this
// merchant group out of the notifications deck, but leave a red "needs
// confirming" dot on each one's row in the Transactions list. The dot persists
// (even once the txn is later labeled) until the row is explicitly confirmed.
function financeDismissNotifGroup(key, repId) {
  if (!state.financeNotifDismissed || typeof state.financeNotifDismissed !== "object") state.financeNotifDismissed = {};
  const ids = new Set();
  if (repId) ids.add(repId);
  for (const t of financeDeckWindow(financeLabeledTxns())) {
    if (t.label) continue;
    const k = financeMemoryKey(t.description) || `id:${t.id}`;
    if (k === key) ids.add(t.id);
  }
  for (const id of ids) state.financeNotifDismissed[id] = true;
  persist();
  setPageNotifCount("finance", financeBellCount());
}

// Manual confirm from the Transactions list — clears the red "needs confirming"
// dot for one transaction (the dot only clears on an explicit confirm).
function financeConfirmTxn(id) {
  if (!id) return;
  if (!state.financeTxnConfirmed || typeof state.financeTxnConfirmed !== "object") state.financeTxnConfirmed = {};
  state.financeTxnConfirmed[id] = true;
  persist();
}

// A transaction that was swiped out of the deck and not yet confirmed → shows a
// red, click-to-confirm dot on its list row.
function financeTxnNeedsConfirm(t) {
  const d = state.financeNotifDismissed, c = state.financeTxnConfirmed;
  return !!(d && d[t.id]) && !(c && c[t.id]);
}

function financeReviewGroups() {
  return financeUnlabeledByMerchant(financeDeckWindow(financeLabeledTxns()));
}

// Taxes (TAX_DESIGN.md §2 #8, Luke 2026-12-04): search became a square magnifier
// button; the space it freed holds the Taxes button. The box opens on a tap and stays
// while it has text.
const FIN_SEARCH_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><line x1="16" y1="16" x2="20.5" y2="20.5"/></svg>`;
let financeSearchOpen = false;
const FIN_FILTER_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 5h17l-6.5 7.5V19l-4 1.8v-8.3Z"/></svg>`;

function finFilterDateLabel(ymd) {
  const d = new Date(ymd + "T12:00:00");
  return Number.isNaN(d.getTime()) ? ymd : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

// Transactions filter window — same overlay + box as the notifications window,
// sized to its content. Changes apply live to the list behind it.
function openFinanceTxnFilter() {
  document.getElementById("finFilterOverlay")?.remove();
  const f = financeTxnFilter;
  const allTxns = financeLabeledTxns();
  const accountOptions = [...new Map(allTxns.filter((t) => t.accountId).map((t) => [t.accountId, t.account || "Account"])).entries()];
  const dates = allTxns.map((t) => (t.posted || "").slice(0, 10)).filter(Boolean).sort();
  const oldest = dates[0] || "";
  const today = new Date().toISOString().slice(0, 10);
  const merchantLabel = () => {
    const t = allTxns.find((x) => financeMerchantFilterKey(x.description || "") === f.merchant);
    const n = t?.displayName || "";
    return (n.includes(" - ") ? n.slice(0, n.indexOf(" - ")) : n) || "This merchant";
  };
  const overlay = document.createElement("div");
  overlay.id = "finFilterOverlay";
  overlay.className = "fin-review-overlay fin-filter-overlay";
  const body = () => `
    <label class="fin-filter-field"><span class="fin-filter-label">Label</span>
      <select class="fin-scenario-select" data-fin-filter="kind">
        <option value="">All labels</option>
        <option value="unlabeled" ${f.kind === "unlabeled" ? "selected" : ""}>Unlabeled</option>
        <option value="auto" ${f.kind === "auto" ? "selected" : ""}>Auto-labeled</option>
        <option value="income" ${f.kind === "income" ? "selected" : ""}>Income</option>
        <option value="mgmt" ${f.kind === "mgmt" ? "selected" : ""}>Account mgmt</option>
        <option value="split" ${f.kind === "split" ? "selected" : ""}>Splits</option>
        ${(state.financeBudgetGroups || []).map((g) => `<optgroup label="${escapeHtml(g.label)}">
          <option value="group:${escapeHtml(g.id)}" ${f.kind === `group:${g.id}` ? "selected" : ""}>All ${escapeHtml(g.label)}</option>
          ${(g.categories || []).map((c) => `<option value="cat:${escapeHtml(g.id)}:${escapeHtml(c.id)}" ${f.kind === `cat:${g.id}:${c.id}` ? "selected" : ""}>${escapeHtml(c.name || "Category")}</option>`).join("")}
        </optgroup>`).join("")}
      </select>
    </label>
    <label class="fin-filter-field"><span class="fin-filter-label">Account</span>
      <select class="fin-scenario-select" data-fin-filter="account">
        <option value="">All accounts</option>
        ${accountOptions.map(([id, name]) => `<option value="${escapeHtml(id)}" ${f.account === id ? "selected" : ""}>${escapeHtml(name)}</option>`).join("")}
      </select>
    </label>
    <div class="fin-filter-field"><span class="fin-filter-label">Date range</span>
      <div class="fin-filter-dates">
        <input class="fin-item-name" type="date" value="${escapeHtml(f.from)}" ${oldest ? `min="${oldest}"` : ""} max="${escapeHtml(f.to || today)}" data-fin-filter="from" aria-label="From date" />
        <span class="fin-of">to</span>
        <input class="fin-item-name" type="date" value="${escapeHtml(f.to)}" ${f.from || oldest ? `min="${escapeHtml(f.from || oldest)}"` : ""} max="${today}" data-fin-filter="to" aria-label="To date" />
      </div>
      <span class="fin-hint">${f.from || f.to ? "Covers every loaded transaction in the range, regardless of the month shown." : "Blank = the month shown at the top."}${oldest ? ` Transactions are loaded back to ${escapeHtml(finFilterDateLabel(oldest))}.` : ""}</span>
    </div>
    ${f.merchant ? `<div class="fin-filter-field"><span class="fin-filter-label">Merchant</span>
      <button class="fin-scope-chip" type="button" data-fin-filter-merchant-clear>${escapeHtml(merchantLabel())}<span aria-hidden="true">×</span></button>
    </div>` : ""}
    <label class="fin-filter-field"><span class="fin-filter-label">Sort</span>
      <select class="fin-scenario-select" data-fin-filter="sort">
        <option value="date" ${f.sort === "date" ? "selected" : ""}>Date</option>
        <option value="label" ${f.sort === "label" ? "selected" : ""}>Category</option>
        <option value="account" ${f.sort === "account" ? "selected" : ""}>Account</option>
      </select>
    </label>`;
  const active = () => Boolean(f.kind || f.account || f.from || f.to || f.merchant || f.sort !== "date");
  overlay.innerHTML = `
    <div class="fin-review-modal fin-filter-modal" role="dialog" aria-modal="true" aria-label="Filter transactions">
      <div class="fin-review-head">
        <span class="fin-review-title">Filter</span>
        <button class="fin-review-close" type="button" aria-label="Close"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
      </div>
      <div class="fin-filter-body" data-fin-filter-body>${body()}</div>
      <div class="fin-filter-foot">
        <button class="secondary-btn fin-add-btn" type="button" data-fin-filter-clear ${active() ? "" : "disabled"}>Clear filters</button>
        <button class="primary-btn fin-add-btn" type="button" data-fin-filter-done>Done</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  const place = () => {
    const modal = overlay.querySelector(".fin-filter-modal");
    const box = notificationsWindowBox();
    modal.style.top = box.top + "px";
    modal.style.left = box.left + "px";
    modal.style.right = box.right + "px";
    modal.style.maxHeight = `calc(100% - ${box.top + box.bottom}px)`;
  };
  place();
  window.addEventListener("resize", place);
  const close = () => { window.removeEventListener("resize", place); overlay.remove(); };
  const refresh = () => {
    financeTxnListExpanded = false;
    if (getActiveAppArea() === "finance") renderFinancePage();
    overlay.querySelector("[data-fin-filter-body]").innerHTML = body();
    overlay.querySelector("[data-fin-filter-clear]").disabled = !active();
  };
  overlay.addEventListener("change", (e) => {
    const key = e.target.dataset?.finFilter;
    if (!key) return;
    f[key] = e.target.value || (key === "sort" ? "date" : "");
    // keep the range ordered if one end is moved past the other
    if (f.from && f.to && f.from > f.to) { if (key === "from") f.to = f.from; else f.from = f.to; }
    refresh();
  });
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay || e.target.closest(".fin-review-close, [data-fin-filter-done]")) return close();
    if (e.target.closest("[data-fin-filter-merchant-clear]")) { f.merchant = ""; refresh(); return; }
    if (e.target.closest("[data-fin-filter-clear]")) { f.kind = ""; f.account = ""; f.from = ""; f.to = ""; f.merchant = ""; f.sort = "date"; refresh(); }
  });
  overlay.querySelector("[data-fin-filter-body] select")?.focus();
}

function openFinanceTxnReview() {
  if (!financeReviewGroups().length && !financeNotifDeckAlertsHtml()) { showMailToast("You're all caught up."); return; }
  financeNotifOpen = false;
  document.getElementById("finReviewOverlay")?.remove();
  const overlay = document.createElement("div");
  overlay.id = "finReviewOverlay";
  overlay.className = "fin-review-overlay";
  overlay.innerHTML = `
    <div class="fin-review-modal" role="dialog" aria-modal="true" aria-label="Finance notifications">
      <div class="fin-review-head">
        <span class="fin-review-title">Notifications</span>
        <span class="fin-review-count" data-fin-review-count aria-live="polite"></span>
        <button class="fin-review-close" type="button" aria-label="Close"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
      </div>
      <div class="fin-review-bulk" data-fin-review-bulk hidden><button class="fin-review-suggested" type="button" data-fin-review-suggested></button></div>
      <div class="fin-review-deck" data-fin-review-deck tabindex="0"></div>
    </div>`;
  document.body.appendChild(overlay);
  // Same box as every other notifications window (dock-space.js): inside the
  // page window, clear of the status bar and the corner buttons above it and of
  // the dock below, so the close button is always reachable.
  const place = () => {
    const modal = overlay.querySelector(".fin-review-modal");
    const box = notificationsWindowBox();
    modal.style.top = box.top + "px";
    modal.style.left = box.left + "px";
    modal.style.right = box.right + "px";
    modal.style.bottom = box.bottom + "px";
  };
  place();
  window.addEventListener("resize", place);
  const close = () => { window.removeEventListener("resize", place); commitAllFinanceReviewCards(overlay); overlay.remove(); if (getActiveAppArea() === "finance") renderFinancePage(); };
  overlay.querySelector(".fin-review-close").addEventListener("click", close);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) return close();
    if (e.target.closest("[data-fin-review-close]")) return close();
  });
  renderFinanceReviewDeck();
  wireFinanceReviewDeck(overlay);
  overlay.querySelector("[data-fin-review-deck]")?.focus();
  requestFinanceAiGuesses(overlay).catch(() => {});
  // Items on the deck's receipts that nothing knows yet (refreshes the page).
  const deckLines = financeReviewGroups().flatMap((g) => { const rc = financeReceiptForTxn(g.rep); return rc ? financeReceiptLines(rc) : []; });
  requestFinanceItemAiGuesses(deckLines).catch(() => {});
}

// Items never placed before and not on the built-in list get one small AI call
// too (Luke, 2026-12-01: "AI may also be helpful in determining things such as
// food items"). Asked once per item, kept as ai:item:<name>; a suggestion only,
// approved with a tap like any other.
const financeItemAiAsked = new Set();
async function requestFinanceItemAiGuesses(lines) {
  const rules = state.financeTxnRules || {};
  const want = new Map();
  for (const l of lines || []) {
    if (l.label) continue;
    const k = itemKey(l.name);
    if (!k || financeItemAiAsked.has(k) || rules[AI_PREFIX + ITEM_PREFIX + k] || rules[ITEM_PREFIX + k]) continue;
    if (!want.has(k)) want.set(k, l.name);
    if (want.size >= 40) break;
  }
  if (!want.size) return 0;
  for (const k of want.keys()) financeItemAiAsked.add(k);
  const data = await callNetlifyFunction("simplefin", { action: "guessMerchants", kind: "items", merchants: [...want].map(([key, text]) => ({ key, text })) });
  const guesses = data?.guesses && typeof data.guesses === "object" ? data.guesses : {};
  if (!state.financeTxnRules || typeof state.financeTxnRules !== "object") state.financeTxnRules = {};
  let saved = 0;
  for (const [key, label] of Object.entries(guesses)) {
    if (!want.has(key) || typeof label !== "string" || !financeTxnLabelName(label)) continue;
    state.financeTxnRules[AI_PREFIX + ITEM_PREFIX + key] = { [label]: 1 };
    saved += 1;
  }
  if (!saved) return 0;
  trimFinanceRules();
  invalidateFinanceLabeled();
  persist();
  if (getActiveAppArea() === "finance") renderFinancePage();
  return saved;
}

// Remembers where items were put by hand in the receipt editor, so the same item
// sorts itself next time (Luke, 2026-12-01). lines: [{ name, label }].
function financeRememberItemCategories(lines) {
  if (!state.financeTxnRules || typeof state.financeTxnRules !== "object") state.financeTxnRules = {};
  let n = 0;
  for (const l of lines || []) {
    const k = l?.label && String(l.label).startsWith("cat:") && itemKey(l.name);
    if (!k) continue;
    const key = ITEM_PREFIX + k;
    const counts = addCount(state.financeTxnRules[key], l.label);
    delete state.financeTxnRules[key];
    state.financeTxnRules[key] = counts;
    n += 1;
  }
  if (!n) return 0;
  trimFinanceRules();
  invalidateFinanceLabeled();
  updateFinanceMonthActuals();
  setPageNotifCount("finance", financeBellCount());
  return n;
}

// Merchants the app has never seen and the built-in list doesn't know get one
// small AI call (Luke, 2026-11-12/23: AI is fine, your own choices come first).
// The answer is kept (ai:<merchant> in the rules map) so each is asked once, and
// it only pre-fills cards you haven't touched. Asked at most once per merchant
// per session even when the server can't answer (before the deploy).
const financeAiAsked = new Set();
async function requestFinanceAiGuesses(overlay) {
  const deck = overlay?.querySelector("[data-fin-review-deck]");
  if (!deck) return;
  const rules = state.financeTxnRules || {};
  const want = new Map();
  for (const card of deck.querySelectorAll('.fin-review-card[data-mode="one"]')) {
    const key = card.dataset.reviewKey || "";
    const sel = card.querySelector("[data-review-label]");
    if (!key || key.startsWith("id:") || sel?.value || financeAiAsked.has(key) || rules[AI_PREFIX + key] || rules[key]) continue;
    if (!want.has(key)) want.set(key, card.dataset.desc || "");
    if (want.size >= 20) break;
  }
  if (!want.size) return;
  for (const k of want.keys()) financeAiAsked.add(k);
  const data = await callNetlifyFunction("simplefin", { action: "guessMerchants", merchants: [...want].map(([key, text]) => ({ key, text })) });
  const guesses = data?.guesses && typeof data.guesses === "object" ? data.guesses : {};
  let saved = 0;
  if (!state.financeTxnRules || typeof state.financeTxnRules !== "object") state.financeTxnRules = {};
  for (const [key, label] of Object.entries(guesses)) {
    if (!want.has(key) || typeof label !== "string" || !financeTxnLabelName(label)) continue;
    state.financeTxnRules[AI_PREFIX + key] = { [label]: 1 };
    saved += 1;
  }
  if (!saved) return;
  trimFinanceRules();
  invalidateFinanceLabeled();
  persist();
  if (!overlay.isConnected) return;
  // Fill the cards still untouched; anything you've already picked stays yours.
  for (const card of deck.querySelectorAll('.fin-review-card[data-mode="one"]')) {
    const label = guesses[card.dataset.reviewKey || ""];
    const sel = card.querySelector("[data-review-label]");
    if (!label || !sel || sel.value || card.dataset.touched === "1" || !financeTxnLabelName(label)) continue;
    sel.value = label;
    card.dataset.suggest = "1";
    const hint = card.querySelector(".fin-review-guess");
    if (hint) hint.textContent = FIN_GUESS_HINT.ai;
    else sel.closest(".fin-review-field")?.insertAdjacentHTML("afterend", `<div class="fin-review-guess">${escapeHtml(FIN_GUESS_HINT.ai)}</div>`);
    card.querySelectorAll("[data-review-chip]").forEach((c) => c.classList.toggle("is-on", c.dataset.reviewChip === label));
  }
  updateFinanceReviewProgress(deck);
}

// Non-transaction notifications rendered as their own (non-swipeable) cards at
// the top of the deck. They reuse the finance page's own action/select handlers
// (delegated in wireFinanceReviewDeck), so their buttons behave exactly as before.
function financeNotifAlertCardWrap(kicker, body) {
  return `
    <div class="fin-notif-card fin-notif-alert-card">
      <div class="fin-review-card-inner">
        <div class="fin-review-body">
          <div class="fin-notif-alert-kicker">${escapeHtml(kicker)}</div>
          ${body}
        </div>
        <div class="fin-review-hint" aria-hidden="true"><span>↑ ↓ browse</span></div>
      </div>
    </div>`;
}
function financeRecurringAlertCardHtml(a) {
  let body;
  if (a.kind === "new") {
    body = `
      <div class="fin-alert-text">New recurring charge: <b>${escapeHtml(a.r.name)}</b> · ${formatFinMoney(a.r.lastAmount)} around day ${a.r.expectedDay}</div>
      <div class="fin-item-row fin-item-row--tools">
        <select class="fin-scenario-select fin-editor-select" data-fin-edit="recurring-link" data-id="${a.r.id}" aria-label="Budget line for ${escapeHtml(a.r.name)}">
          <option value="">link to budget line…</option>
          ${financeLineItemOptionsHtml("")}
        </select>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="recurring-ignore" data-id="${a.r.id}">Ignore</button>
        <button class="secondary-btn fin-add-btn fin-danger" type="button" data-fin-action="recurring-not" data-id="${a.r.id}">Not recurring</button>
      </div>`;
  } else if (a.kind === "price") {
    body = `
      <div class="fin-alert-text"><b>${escapeHtml(a.r.name)}</b> charged ${formatFinMoney(a.r.lastAmount)} — the "${escapeHtml(a.li.c.name)} · ${escapeHtml(a.li.it.name)}" line budgets ${formatFinMoney(a.li.it.amount)}</div>
      <div class="fin-item-row fin-item-row--tools">
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="recurring-price-update" data-id="${a.r.id}">Update line to ${formatFinMoney(a.r.lastAmount)}</button>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="recurring-price-keep" data-id="${a.r.id}">Keep budget</button>
      </div>`;
  } else {
    body = `
      <div class="fin-alert-text"><b>${escapeHtml(a.r.name)}</b> (~day ${a.r.expectedDay}, usually ${formatFinMoney(a.r.lastAmount)}) hasn't appeared this month</div>
      <div class="fin-item-row fin-item-row--tools">
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="recurring-miss-dismiss" data-id="${a.r.id}">Dismiss</button>
      </div>`;
  }
  return financeNotifAlertCardWrap("Recurring charge", body);
}
function financeAttentionCardHtml(a) {
  // Kind-aware heading — a dropped connection and a merely-stale balance are
  // different problems with different fixes, so say which one this is.
  const kicker = a.kind === "disconnected" ? "Connection lost" : a.kind === "error" ? "Bank connection" : "Balance is stale";
  const body = `
    <div class="fin-alert-text"><b>${escapeHtml(a.label)}</b> — ${escapeHtml(a.detail)}</div>
    <div class="fin-item-row fin-item-row--tools">
      <button class="secondary-btn fin-add-btn" type="button" data-fin-action="dismiss-alert" data-key="${escapeHtml(a.key)}">Dismiss</button>
      <button class="secondary-btn fin-add-btn" type="button" data-fin-action="open-finance-settings">Open Accounts</button>
    </div>`;
  return financeNotifAlertCardWrap(kicker, body);
}
function financeNotifDeckAlertsHtml() {
  const attention = financeAccountsNeedingAttention();
  const recAlerts = financeRecurringAlerts();
  return [
    ...attention.slice(0, 8).map(financeAttentionCardHtml),
    ...recAlerts.slice(0, 8).map(financeRecurringAlertCardHtml),
  ].join("");
}

// Shared "facts" line (date/account/status) for a transaction's card display —
// used identically by the review deck and the main-list detail card so the two
// surfaces can't silently drift on what's shown or how it's formatted. (Fixes
// a pre-existing inconsistency found while unifying: the detail card never
// said "Manual" for a manual transaction's status, only Pending/Posted — the
// review card already did.)
function financeTxnFactsLine(t) {
  const facts = [
    t.posted ? new Date(t.posted).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" }) : "—",
    t.account,
    t.isManual ? "Manual" : (t.pending ? "Pending" : (t.posted ? "Posted" : "")),
  ].filter(Boolean).join(" · ");
  return facts + (t.signFlipped ? " · sign corrected" : "");
}

let financeSettleFormBy = ""; // whose Settle up form is open
function financeOwedLedgerNow(allTxns) {
  return financeOwedLedger({ txns: allTxns, portionsOf: financeTxnPortions, receipts: financeReceiptList(), manual: state.financeManualTxns || [], settlements: state.financeSettlements || [] });
}
function financeOwedBlockHtml(allTxns) {
  const ledger = financeOwedLedgerNow(allTxns);
  const rows = [...ledger.entries()].filter(([by, e]) => Math.abs(e.net) >= 0.01 || financeExpanded.has(`owed:${by}`) || financeSettleFormBy === by);
  const html = rows.map(([by, e]) => {
    const name = escapeHtml(financeMemberFirstName(by));
    const owes = e.net > 0;
    const open = financeExpanded.has(`owed:${by}`);
    const suggestion = suggestSettlement(e.net, allTxns, state.financeSettlements || []);
    const itemCount = e.items.filter((i) => i.kind === "owes" || i.kind === "owed" || i.kind === "returned").length;
    const items = e.items.slice(0, 40).map((it) => `
        <div class="fin-owed-item">
          <span class="fin-owed-date">${it.date ? escapeHtml(new Date(it.date + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" })) : ""}</span>
          <span class="fin-owed-name">${escapeHtml(it.name)}</span>
          <span class="fin-owed-amt ${it.kind === "owes" || it.kind === "paid-out" ? "is-owes" : "is-owed"}">${it.kind === "owes" || it.kind === "paid-out" ? "+" : "−"}${formatFinMoney(Math.abs(it.amount))}</span>
        </div>`).join("");
    return `
      <div class="fin-truth-row fin-owed-row">
        <button class="fin-owed-toggle" type="button" data-fin-action="toggle-owed" data-by="${escapeHtml(by)}" aria-expanded="${open}">
          <span class="fin-truth-name">${Math.abs(e.net) < 0.01 ? `${name} and the household are even` : owes ? `${name} owes the household` : `The household owes ${name}`}<span class="fin-of"> · ${itemCount} item${itemCount === 1 ? "" : "s"}</span></span>
          <span class="fin-truth-amt">${Math.abs(e.net) < 0.01 ? "" : formatFinMoney(Math.abs(e.net))}</span>
        </button>
        ${Math.abs(e.net) >= 0.01 ? `<button class="secondary-btn fin-add-btn" type="button" data-fin-action="settle-open" data-by="${escapeHtml(by)}">Settle up</button>` : ""}
      </div>
      ${suggestion ? `
      <div class="fin-truth-row fin-owed-suggest">
        <span class="fin-truth-name">Looks like ${escapeHtml(new Date(suggestion.posted).toLocaleDateString(undefined, { month: "short", day: "numeric" }))}'s ${formatFinMoney(Math.abs(suggestion.amount))} ${suggestion.amount > 0 ? "transfer in" : "transfer out"} settled this</span>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="settle-confirm" data-by="${escapeHtml(by)}" data-txn="${escapeHtml(suggestion.id)}" data-amount="${e.net}">Confirm</button>
      </div>` : ""}
      ${financeSettleFormBy === by ? `
      <div class="fin-truth-row fin-owed-form">
        <span class="fin-truth-name">${owes ? `${name} paid the household` : `The household paid ${name}`}</span>
        <input class="fin-item-amount" type="text" inputmode="decimal" value="${Math.abs(e.net).toFixed(2)}" data-fin-settle-amount aria-label="Amount paid" />
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="settle-cancel">Cancel</button>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="settle-save" data-by="${escapeHtml(by)}" data-dir="${owes ? "1" : "-1"}">Save</button>
      </div>` : ""}
      ${open ? `<div class="fin-owed-items">${items || `<div class="fin-hint">Nothing yet.</div>`}<div class="fin-hint">+ adds to what ${name} owes · − adds to what the household owes ${name}</div></div>` : ""}`;
  }).join("");
  const add = financeMembers().length ? `
      <div class="fin-truth-row fin-owed-add">
        <span class="fin-truth-name fin-of">Paid for something of the household's with your own money?</span>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="paid-personally">Add it</button>
      </div>` : "";
  return html + add;
}

// A row's name: your own rename, else a linked receipt's store name, else the
// cleaned bank text (financeLabeledTxns), with the purchase note after it.
const FIN_RECEIPT_ICON = `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M3.5 1.5h9v13l-1.5-1-1.5 1-1.5-1-1.5 1-1.5-1-1.5 1z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M5.5 5h5M5.5 7.5h5M5.5 10h3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`;
function financeTxnRowName(t, receiptFits) {
  if (t.nameIsCustom) return t.displayName;
  const fit = receiptFits?.get(t.id);
  const store = fit && fit.fit.confidence !== "likely" ? String(fit.receipt?.merchant || "").trim() : "";
  if (!store) return t.displayName;
  const note = t.displayName.includes(" - ") ? t.displayName.slice(t.displayName.indexOf(" - ")) : "";
  return store + note;
}

// ── Review card: choosing categories (Luke, 2026-11-23) ─────────────────────
// A charge with a receipt is categorized item by item, with "All one category"
// to mark the whole receipt instead. A charge without one gets a single choice.
// Every choice starts from a guess (finance-guess.js); nothing is saved until
// Approve, and a choice on one charge never changes another.

// The categories used most often, for the quick chips under a single choice.
function financeFrequentLabels() {
  const counts = new Map();
  for (const v of Object.values(state.financeTxnLabels || {})) {
    if (typeof v === "string" && v.startsWith("cat:") && financeTxnLabelName(v)) counts.set(v, (counts.get(v) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k).slice(0, 6);
}

// A receipt's priced lines with a guess for each.
// Discount and coupon lines (negative) aren't categorized; like tax, they are
// spread over the categories when the charge is split.
function financeReviewLines(receipt) {
  return financeReceiptLines(receipt).map((l) => ({ ...l, source: l.source === "set" ? "yours" : l.source }));
}

// The category that covers the most money on the receipt (the "All one" default).
function financeReviewTopLabel(lines) {
  const by = new Map();
  for (const l of lines) if (l.label) by.set(l.label, (by.get(l.label) || 0) + Math.abs(l.price));
  return [...by.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
}

const FIN_GUESS_HINT = {
  yours: "From your past choices",
  common: "Suggested for this kind of store",
  ai: "Suggested by AI",
};

function financeReviewOneHtml(t, frequent) {
  const guess = t.guess || null;
  const selected = guess?.label || "";
  // The store's own past categories come first (a mixed store's alternatives),
  // then the ones used most overall.
  const storeCounts = state.financeTxnRules?.[financeMemoryKey(t.description)] || {};
  const storeLabels = Object.entries(storeCounts).filter(([k, c]) => Number(c) > 0 && financeTxnLabelName(k)).sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const chips = [...new Set([selected, ...storeLabels, ...frequent].filter((k) => k && !owedByLabel(k)))].slice(0, 4);
  // Whose it is: a personal item on a household card leaves the household budget
  // and goes on that person's balance (Luke, 2026-11-23).
  const people = financeOwesAllowed() ? financeMembers().map((m) => oweLabel(m.id)) : [];
  const hint = guess?.mixed
    ? `<div class="fin-review-guess is-mixed">Mixed store: you've used more than one category here, so check this one.</div>`
    : guess ? `<div class="fin-review-guess">${escapeHtml(FIN_GUESS_HINT[guess.source] || "Suggested")}</div>` : "";
  return `
    <label class="fin-review-field">Category
      <select class="fin-review-label" data-review-label aria-label="Budget category">
        <option value="">Pick a category…</option>
        ${financeTxnLabelOptionsHtml(selected)}
      </select>
    </label>
    ${hint}
    ${chips.length ? `<div class="fin-review-chips" role="group" aria-label="Quick categories">${chips.map((k) => `<button type="button" class="fin-review-chip${k === selected ? " is-on" : ""}" data-review-chip="${escapeHtml(k)}">${escapeHtml(financeTxnLabelShortName(k))}</button>`).join("")}</div>` : ""}
    ${people.length ? `<div class="fin-review-chips fin-review-whose" role="group" aria-label="Someone's own"><span class="fin-review-whose-label">Someone's own:</span>${people.map((k) => `<button type="button" class="fin-review-chip${k === selected ? " is-on" : ""}" data-review-chip="${escapeHtml(k)}">${escapeHtml(financeMemberFirstName(owedByLabel(k)))}'s</button>`).join("")}</div>` : ""}`;
}

function financeReviewLinesHtml(lines, receipt) {
  const top = financeReviewTopLabel(lines);
  const missing = lines.filter((l) => !l.label).length;
  return `
    <div class="fin-review-lines-head">
      <span>${lines.length} item${lines.length === 1 ? "" : "s"} on the ${escapeHtml(receipt.merchant || "")} receipt</span>
      <button type="button" class="fin-review-allone-btn" data-review-allone aria-pressed="false">All one category</button>
    </div>
    <label class="fin-review-field fin-review-allone-field">Whole receipt
      <select class="fin-review-label" data-review-allone-label aria-label="One category for the whole receipt">
        <option value="">Pick a category…</option>
        ${financeTxnLabelOptionsHtml(top)}
      </select>
    </label>
    <div class="fin-review-lines" data-review-lines>
      ${lines.map((l) => `
      <div class="fin-review-line">
        <span class="fin-review-line-name">${escapeHtml(l.name)}</span>
        <span class="fin-review-line-price">${formatFinMoney(l.price)}</span>
        <select class="fin-review-line-cat${l.label ? "" : " is-empty"}" data-review-line data-line-id="${escapeHtml(l.id)}" data-name="${escapeHtml(l.name)}" data-price="${l.price}" aria-label="Category for ${escapeHtml(l.name)}">
          <option value="">Pick…</option>
          ${financeTxnLabelOptionsHtml(l.label)}
        </select>
      </div>`).join("")}
    </div>
    <div class="fin-review-guess">${missing ? `${missing} item${missing === 1 ? " needs" : "s need"} a category. Tax is shared across the categories.` : "Each item has a guess. Tap one to change it. Tax is shared across the categories."}</div>`;
}

// "Approve suggested" takes a card only when every choice on it is a guess the
// app is fairly sure of: never a mixed store, never a card with a blank.
function financeReviewCardSuggestible(t, lines) {
  if (lines.length) return lines.every((l) => l.label);
  return Boolean(t.guess?.label) && !t.guess.mixed;
}

// What a card would save right now, or null if something still needs a category.
function financeReviewCardChoice(card) {
  if (card.dataset.mode === "lines") {
    const allOne = card.classList.contains("is-allone");
    const one = card.querySelector("[data-review-allone-label]")?.value || "";
    const lines = [...card.querySelectorAll("[data-review-line]")].map((sel) => ({
      id: sel.dataset.lineId, name: sel.dataset.name || "", price: Number(sel.dataset.price) || 0, label: allOne ? one : sel.value,
    }));
    if (!lines.length || lines.some((l) => l.price && !l.label)) return null;
    return { kind: "lines", lines };
  }
  const label = card.querySelector("[data-review-label]")?.value || "";
  return label ? { kind: "one", label } : null;
}

function financeTxnLabelShortName(key) {
  if (owedByLabel(key)) return `${financeMemberFirstName(owedByLabel(key))}'s`;
  const full = financeTxnLabelName(key) || "";
  return full.split("·").pop().trim() || full;
}

function renderFinanceReviewDeck() {
  const deck = document.querySelector("[data-fin-review-deck]");
  if (!deck) return;
  const groups = financeReviewGroups();
  const alertsHtml = financeNotifDeckAlertsHtml();
  if (!groups.length && !alertsHtml) { updateFinanceReviewProgress(deck); return; } // paints the caught-up state
  const names = state.financeMerchantNames || {};
  const noteOverrides = state.financeTxnNoteOverrides || {};
  const frequent = financeFrequentLabels();
  deck.innerHTML = alertsHtml + groups.map((g) => {
    const t = g.rep;
    const mKey = financeMemoryKey(t.description);
    const nameVal = names[mKey] || "";
    const noteVal = Object.prototype.hasOwnProperty.call(noteOverrides, t.id) ? (noteOverrides[t.id] || "") : "";
    const facts = financeTxnFactsLine(t);
    const receipt = financeReceiptForTxn(t);
    // A matched receipt's store name reads better than the bank's text.
    const merchantTitle = nameVal || receipt?.merchant || cleanMerchantName(t.description) || t.description || "Transaction";
    const showRaw = merchantTitle !== t.description; // renamed → surface the original bank text
    const lines = financeReviewLines(receipt);
    const choose = lines.length ? financeReviewLinesHtml(lines, receipt) : financeReviewOneHtml(t, frequent);
    const suggest = financeReviewCardSuggestible(t, lines);
    return `
    <div class="fin-review-card fin-notif-card" data-review-key="${escapeHtml(g.key)}" data-txn-id="${escapeHtml(t.id)}" data-desc="${escapeHtml(t.description || "")}" data-mode="${lines.length ? "lines" : "one"}"${lines.length ? ` data-receipt-id="${escapeHtml(receipt.id)}"` : ""}${suggest ? ` data-suggest="1"` : ""}>
      <div class="fin-review-action fin-review-action-dismiss" aria-hidden="true">Skip ✕</div>
      <div class="fin-review-action fin-review-action-done" aria-hidden="true">✓ Approve</div>
      <div class="fin-review-card-inner">
        <div class="fin-review-body">
          <div class="fin-review-amount${(t.amount || 0) < 0 ? " is-neg" : ""}">${formatFinMoney(t.amount || 0)}</div>
          <div class="fin-review-merchant">${escapeHtml(merchantTitle)}</div>
          ${facts ? `<div class="fin-review-facts">${escapeHtml(facts)}</div>` : ""}
          ${showRaw ? `<div class="fin-review-raw">Bank: ${escapeHtml(t.description)}</div>` : ""}
          ${choose}
          <div class="fin-review-quick">${financeReviewQuickChipsHtml(t)}</div>
          <!-- Name and note sit behind "Edit details…" (Luke, 2026-10-26) unless a
               note is already set; the first tap shows them, the next opens the
               full transaction. -->
          <div class="fin-review-extra" data-review-extra${noteVal ? "" : " hidden"}>
            <label class="fin-review-field">Name
              <input type="text" class="fin-review-input" data-review-name value="${escapeHtml(nameVal)}" placeholder="${escapeHtml(t.description || "Merchant")}" aria-label="Merchant display name" />
            </label>
            <label class="fin-review-field">Note
              <input type="text" class="fin-review-input" data-review-note value="${escapeHtml(noteVal)}" placeholder="Add a note (optional)" maxlength="60" aria-label="Purchase note" />
            </label>
          </div>
          <button class="fin-review-secondary fin-review-more" type="button" data-fin-review-more>${noteVal ? "More details…" : "Edit details…"}</button>
        </div>
        <!-- Pinned: always in the same place on every card, whatever scrolls above. -->
        <div class="fin-review-actions fin-review-footer">
          <button class="fin-review-secondary" type="button" data-fin-review-skip title="Remove from notifications; keeps a red dot on the transaction until you confirm it">Skip</button>
          <button class="fin-review-approve" type="button" data-fin-review-approve>✓ Approve</button>
        </div>
        <div class="fin-review-hint" aria-hidden="true"><span>← skip</span><span>↑ ↓ browse</span><span>approve →</span></div>
      </div>
    </div>`;
  }).join("");
  updateFinanceReviewProgress(deck);
}

// Progress + completion. Cards are removed one at a time as they're approved or
// skipped (never a full re-render), so any edits typed on other cards survive.
function updateFinanceReviewProgress(deck) {
  deck = deck || document.querySelector("[data-fin-review-deck]");
  if (!deck) return;
  const cards = [...deck.querySelectorAll(".fin-notif-card")];
  const countEl = document.querySelector("[data-fin-review-count]");
  if (!cards.length) {
    // Notifications-window standard: the last card is addressed, so the window
    // closes (through its own close button, which commits and re-renders).
    const closeBtn = deck.closest(".fin-review-overlay")?.querySelector(".fin-review-close");
    if (closeBtn) { closeBtn.click(); return; }
    deck.innerHTML = `<div class="fin-review-empty">
      <div class="fin-review-empty-check" aria-hidden="true">✓</div>
      <div class="fin-review-empty-title">All caught up</div>
      <div class="fin-review-empty-sub">You've cleared every finance notification.</div>
      <button class="fin-review-approve" type="button" data-fin-review-close>Back to Transactions</button>
    </div>`;
    if (countEl) countEl.textContent = "";
    return;
  }
  const idx = deck.clientHeight ? Math.round(deck.scrollTop / deck.clientHeight) : 0;
  if (countEl) countEl.textContent = `${Math.min(idx + 1, cards.length)} of ${cards.length}`;
  const sugBtn = deck.closest(".fin-review-modal")?.querySelector("[data-fin-review-suggested]");
  if (sugBtn) {
    const n = deck.querySelectorAll('.fin-review-card[data-suggest="1"]').length;
    const bar = sugBtn.closest("[data-fin-review-bulk]");
    if (bar) bar.hidden = n < 2;
    sugBtn.textContent = `Approve ${n} suggested`;
  }
}

const finReviewReduceMotion = () => typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Fling/collapse the card off, then remove it and refresh progress. Approve
// flings right (matching the gesture); skip collapses in place.
function finishFinanceReviewCard(card, kind) {
  if (!card) return;
  const deck = card.closest("[data-fin-review-deck]");
  const inner = card.querySelector(".fin-review-card-inner");
  const done = () => { card.remove(); updateFinanceReviewProgress(deck); };
  if (inner && !finReviewReduceMotion()) {
    inner.style.transition = "transform 0.22s ease, opacity 0.22s ease";
    inner.style.transform = kind === "approve" ? "translateX(120%) rotate(6deg)"
      : kind === "dismiss" ? "translateX(-120%) rotate(-6deg)"
      : "scale(0.96)";
    inner.style.opacity = "0";
    setTimeout(done, 210);
  } else {
    done();
  }
}

// Swipe LEFT: drop this transaction group from the notifications deck. Its list
// rows keep a red "needs confirming" dot until each is explicitly confirmed.
function dismissFinanceReviewCard(card) {
  if (!card) return;
  financeDismissNotifGroup("", card.dataset.txnId); // this charge only
  finishFinanceReviewCard(card, "dismiss");
}

// Approve = commit this review card and drop it from the queue. Requires a
// category (the whole point of the queue is labeling); a bare approval nudges
// the picker instead of silently doing nothing. Reuses the existing persistence
// (saveRenameTxn for name/note, recordFinanceTxnLabel for the category + the
// learned merchant rule that clears the whole matching group).
// Commit a card's staged edits (category + name/note) exactly once, via the
// existing persistence. Guarded with a once-only flag so a commit can't run
// twice for the same card — e.g. a fast double-tap during the 210ms approve
// fling, or an approve immediately followed by a close — which would otherwise
// double-count the learned merchant/note majority votes. Returns true if
// anything was written. Called by both approve AND every close path, so a
// picked category / typed name / typed note is never silently discarded.
// A card's categories are saved on Approve, or on close only if you changed them
// yourself: a guess you never touched is not a choice (Luke, 2026-11-23).
function commitFinanceReviewEdits(card, { approve = false } = {}) {
  if (!card || card.dataset.finReviewCommitted === "1" || !card.dataset.txnId) return false;
  const id = card.dataset.txnId, desc = card.dataset.desc || "";
  const nameInput = card.querySelector("[data-review-name]");
  const noteInput = card.querySelector("[data-review-note]");
  const nameChanged = nameInput && nameInput.value !== nameInput.defaultValue;
  const noteChanged = noteInput && noteInput.value !== noteInput.defaultValue;
  const choice = (approve || card.dataset.touched === "1") ? financeReviewCardChoice(card) : null;
  if (!choice && !nameChanged && !noteChanged) return false; // nothing staged → leave it reviewable
  card.dataset.finReviewCommitted = "1";
  if (nameChanged || noteChanged) saveRenameTxn(id, desc, nameInput.value, noteInput.value);
  if (choice?.kind === "one") recordFinanceTxnLabel(id, choice.label, desc); // labels + learns the merchant + updates the bell count
  else if (choice?.kind === "lines") recordFinanceReceiptCategories(id, desc, card.dataset.receiptId || "", choice.lines);
  return true;
}

function commitAllFinanceReviewCards(root) {
  (root || document).querySelectorAll?.(".fin-review-card").forEach(commitFinanceReviewEdits);
}

function approveFinanceReviewCard(card) {
  if (!card || card.dataset.finReviewCommitted === "1") return false; // already committed (mid-fling)
  if (!financeReviewCardChoice(card)) { // approval requires every category — nudge instead of a silent no-op
    card.classList.add("fin-review-need-cat");
    setTimeout(() => card.classList.remove("fin-review-need-cat"), 1200);
    const blank = card.classList.contains("is-allone")
      ? card.querySelector("[data-review-allone-label]")
      : [...card.querySelectorAll("[data-review-line], [data-review-label]")].find((s) => !s.value);
    try { blank?.focus(); } catch { /* not focusable */ }
    return false;
  }
  commitFinanceReviewEdits(card, { approve: true });
  finishFinanceReviewCard(card, "approve");
  return true;
}

// "Approve suggested": every card whose guesses the app is fairly sure of.
function approveSuggestedFinanceReviewCards(deck) {
  const cards = [...deck.querySelectorAll('.fin-review-card[data-suggest="1"]')].filter((c) => financeReviewCardChoice(c));
  for (const c of cards) { commitFinanceReviewEdits(c, { approve: true }); c.remove(); }
  updateFinanceReviewProgress(deck);
  if (cards.length) showMailToast(`Approved ${cards.length} suggested.`);
}

function skipFinanceReviewCard(card) {
  // The "Skip" button mirrors a left swipe: drop it from notifications and leave
  // a red confirming-dot on the list (not a same-day snooze).
  dismissFinanceReviewCard(card);
}

// "Edit details…" hands off to the existing main-list detail card, which owns
// the advanced editors (split, receipt scan, return linking, sign correction)
// — reused rather than duplicated inside the review deck.
function openFinanceTxnDetailFromReview(card) {
  const id = card?.dataset.txnId;
  if (!id) return;
  const overlay = document.getElementById("finReviewOverlay");
  commitAllFinanceReviewCards(overlay); // don't lose staged edits when handing off to the detail card
  overlay?.remove();
  financeDetailTxnId = id;
  financeTab = "transactions"; financeExpanded.add("card:txns");
  if (getActiveAppArea() === "finance") renderFinancePage();
}

// The quick-action chip row on a review card. Split/Receipt are spend-only and
// Return is credit-only, so the set depends on the (possibly flipped) sign —
// shared by the card template and the in-place sign-flip so they can't drift.
function financeReviewQuickChipsHtml(t) {
  const amt = t.amount || 0;
  return `
    <button class="fin-review-quick-btn${state.financeTxnSignFlips?.[t.id] ? " is-on" : ""}" type="button" data-fin-review-flip title="Flip the sign — this was actually income / a refund the bank posted as a charge (or vice-versa)">⇅ Sign</button>
    ${amt < 0 ? `<button class="fin-review-quick-btn" type="button" data-fin-review-split title="Split this across several budget categories">Split</button>` : ""}
    ${amt < 0 ? `<button class="fin-review-quick-btn" type="button" data-fin-review-receipt title="Scan a receipt to itemize + categorize this">Receipt</button>` : ""}
    ${amt > 0 ? `<button class="fin-review-quick-btn" type="button" data-fin-review-return title="Link this refund to the purchase it offsets">Return</button>` : ""}`;
}

// Sign flip is light enough to do in place: toggle the correction, then update
// this card's amount, chip row and button state without tearing down the review
// deck (so edits staged on other cards survive). The rest of the quick-actions
// (split, receipt, return) are full editors that live on the detail card, so
// they hand off there pre-armed — the same seam as "Edit details…", one deeper.
function flipFinanceReviewCardSign(card) {
  const id = card?.dataset.txnId;
  if (!id) return;
  toggleFinanceTxnSignFlip(id); // persists + invalidates the labeled cache
  const t = financeLabeledTxns().find((x) => x.id === id);
  const amtEl = card.querySelector(".fin-review-amount");
  if (t && amtEl) {
    amtEl.textContent = formatFinMoney(t.amount || 0);
    amtEl.classList.toggle("is-neg", (t.amount || 0) < 0);
  }
  // Rebuild the chips so split/receipt (spend) ↔ return (credit) match the new
  // sign and the flip's on-state is reflected.
  const quick = card.querySelector(".fin-review-quick");
  if (quick && t) quick.innerHTML = financeReviewQuickChipsHtml(t);
}

function handoffFinanceReviewCard(card, action) {
  const id = card?.dataset.txnId;
  if (!id) return;
  const overlay = document.getElementById("finReviewOverlay");
  commitAllFinanceReviewCards(overlay); // preserve staged edits across the handoff
  overlay?.remove();
  financeDetailTxnId = id;
  financeTab = "transactions"; financeExpanded.add("card:txns");
  if (action === "split") {
    startSplitTxn(id);           // opens the split editor (renders the page)
  } else if (action === "receipt") {
    startScanReceiptForTxn(id);  // opens split + pops the receipt scanner
  } else if (action === "return") {
    financeReturnLinkSearch = { txnId: id, q: "" };
    if (getActiveAppArea() === "finance") renderFinancePage();
    requestAnimationFrame(() => document.querySelector('[data-fin-edit="return-link-q"]')?.focus());
  } else if (getActiveAppArea() === "finance") {
    renderFinancePage();
  }
}

function wireFinanceReviewDeck(overlay) {
  const deck = overlay.querySelector("[data-fin-review-deck]");
  if (!deck) return;

  overlay.querySelector("[data-fin-review-suggested]")?.addEventListener("click", () => approveSuggestedFinanceReviewCards(deck));

  // Any category you pick yourself makes the card yours (saved even on close).
  deck.addEventListener("change", (e) => {
    const card = e.target.closest(".fin-review-card");
    if (!card || !e.target.matches("[data-review-label], [data-review-line], [data-review-allone-label]")) return;
    card.dataset.touched = "1";
    if (e.target.matches("[data-review-line]")) e.target.classList.toggle("is-empty", !e.target.value);
    if (e.target.matches("[data-review-label]")) {
      card.querySelectorAll("[data-review-chip]").forEach((c) => c.classList.toggle("is-on", c.dataset.reviewChip === e.target.value));
    }
  });

  // Buttons (the non-gesture path — approval is always possible without swiping).
  deck.addEventListener("click", (e) => {
    const card = e.target.closest(".fin-review-card");
    const chip = e.target.closest("[data-review-chip]");
    if (chip && card) {
      const sel = card.querySelector("[data-review-label]");
      if (sel) { sel.value = chip.dataset.reviewChip; sel.dispatchEvent(new Event("change", { bubbles: true })); }
      return;
    }
    const allOne = e.target.closest("[data-review-allone]");
    if (allOne && card) {
      const on = !card.classList.contains("is-allone");
      card.classList.toggle("is-allone", on);
      allOne.setAttribute("aria-pressed", on ? "true" : "false");
      allOne.textContent = on ? "Item by item" : "All one category";
      card.dataset.touched = "1";
      return;
    }
    if (e.target.closest("[data-fin-review-approve]")) { approveFinanceReviewCard(card); return; }
    if (e.target.closest("[data-fin-review-skip]")) { skipFinanceReviewCard(card); return; }
    const moreBtn = e.target.closest("[data-fin-review-more]");
    if (moreBtn) {
      // First tap shows the card's name and note; the next opens the full transaction.
      const extra = card?.querySelector("[data-review-extra]");
      if (extra?.hidden) {
        extra.hidden = false;
        moreBtn.textContent = "More details…";
        extra.querySelector("[data-review-name]")?.focus({ preventScroll: true });
        return;
      }
      openFinanceTxnDetailFromReview(card);
      return;
    }
    if (e.target.closest("[data-fin-review-flip]")) { flipFinanceReviewCardSign(card); return; }
    if (e.target.closest("[data-fin-review-split]")) { handoffFinanceReviewCard(card, "split"); return; }
    if (e.target.closest("[data-fin-review-receipt]")) { handoffFinanceReviewCard(card, "receipt"); return; }
    if (e.target.closest("[data-fin-review-return]")) { handoffFinanceReviewCard(card, "return"); return; }
  });

  // Alert cards (account/recurring) reuse the finance page's own handlers. After
  // an action resolves the alert, drop its card from the deck (advance). The
  // change path covers the "link to budget line" select.
  // Clicks only advance on a real button ([data-fin-action]); a click on a
  // select merely opens it, so selects advance on "change" — and only once an
  // actual option (not the "link to budget line…" placeholder) is picked.
  // (Previously a click on the select matched [data-fin-edit] and removed the
  // card before the dropdown could open.)
  const advanceAlertCard = (e, handler, selector) => {
    const alertCard = e.target.closest(".fin-notif-alert-card");
    const ctl = e.target.closest(selector);
    if (!alertCard || !ctl) return;
    if (e.type === "change" && !ctl.value) return;
    handler(e);
    alertCard.remove();
    updateFinanceReviewProgress(deck);
  };
  deck.addEventListener("click", (e) => advanceAlertCard(e, onFinanceGridClick, "[data-fin-action]"));
  deck.addEventListener("change", (e) => advanceAlertCard(e, onFinanceGridChange, "[data-fin-edit]"));

  deck.addEventListener("scroll", () => updateFinanceReviewProgress(deck), { passive: true });

  // Keyboard: ↑/↓ browse (never approves); form controls keep their own arrow
  // behavior. Approval by keyboard is the focusable Approve button (Enter).
  deck.addEventListener("keydown", (e) => {
    if (e.target.closest("select, input, textarea")) return;
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const idx = deck.clientHeight ? Math.round(deck.scrollTop / deck.clientHeight) : 0;
    const to = e.key === "ArrowDown" ? idx + 1 : idx - 1;
    deck.scrollTo({ top: Math.max(0, to) * deck.clientHeight, behavior: "smooth" });
    e.preventDefault();
  });

  // Touch swipe, axis-locked by the pure classifier so a vertical/diagonal drag
  // can never approve (see finance-review-gesture.js + its test).
  let card = null, sx = 0, sy = 0, axis = null;
  const parts = (c) => ({ inner: c.querySelector(".fin-review-card-inner"), done: c.querySelector(".fin-review-action-done"), dismiss: c.querySelector(".fin-review-action-dismiss") });
  const reset = (c) => { const { inner, done, dismiss } = parts(c); if (inner) { inner.style.transition = "transform 0.18s ease"; inner.style.transform = ""; } if (done) done.style.opacity = 0; if (dismiss) dismiss.style.opacity = 0; };
  deck.addEventListener("touchstart", (e) => {
    card = e.target.closest(".fin-review-card") || null; // alert cards (.fin-notif-alert-card) aren't .fin-review-card → not swipeable
    if (!card) return;
    if (e.target.closest("input, select, textarea, button, a")) { card = null; return; } // let controls work
    sx = e.touches[0].clientX; sy = e.touches[0].clientY; axis = null;
  }, { passive: true });
  deck.addEventListener("touchmove", (e) => {
    if (!card) return;
    const dx = e.touches[0].clientX - sx, dy = e.touches[0].clientY - sy;
    if (!axis) { axis = reviewGestureAxis(dx, dy); if (!axis) return; }
    if (axis !== "x") return; // vertical → let the deck scroll-snap (browse)
    e.preventDefault();
    const { inner, done, dismiss } = parts(card);
    if (inner) { inner.style.transition = "none"; inner.style.transform = `translateX(${dx}px) rotate(${dx * 0.02}deg)`; }
    if (done) done.style.opacity = dx > 0 ? Math.min(1, dx / REVIEW_GESTURE.approveThresholdPx) : 0;
    if (dismiss) dismiss.style.opacity = dx < 0 ? Math.min(1, -dx / REVIEW_GESTURE.dismissThresholdPx) : 0;
  }, { passive: false });
  deck.addEventListener("touchend", (e) => {
    if (!card) return;
    const c = card, ax = axis; card = null; axis = null;
    if (ax !== "x") return; // vertical was native scroll
    const dx = e.changedTouches[0].clientX - sx;
    const act = reviewGestureAction(ax, dx);
    if (act === "approve") {
      if (!approveFinanceReviewCard(c)) reset(c); // no category → snap back
    } else if (act === "dismiss") {
      dismissFinanceReviewCard(c); // remove from notifications, keep the red list dot
    } else {
      reset(c); // too-small → no state change
    }
  }, { passive: true });
  // The OS can cancel a touch mid-drag (incoming call, notification pull-down,
  // palm rejection): snap the card back instead of leaving it stranded offset.
  deck.addEventListener("touchcancel", () => {
    if (!card) return;
    const c = card; card = null; axis = null;
    reset(c);
  }, { passive: true });
}

// SimpleFIN connections/accounts that need attention: an explicit bridge error,
// or a linked account whose balance has gone stale (the feed silently stopped —
// e.g. a card that still reports a balance but stopped updating). Session-only,
// so it's empty until the live data has loaded.
const FINANCE_STALE_DAYS = 4;
function financeAccountsNeedingAttention() {
  if (!financeLive) return [];
  const raw = [];
  // Connection-level messages from the bridge ("Connection to X needs attention").
  // The bridge reports every bank's problems to every book, so a message about a
  // bank with no accounts in this book (Luke's Apple Card is Personal) is left out
  // here (Luke, 2026-11-24). A message that names no bank stays. (A bank that
  // stops sending its accounts altogether still shows: each of its accounts here
  // turns "disconnected" below.)
  const scopedOrgs = new Set((financeLive.accounts || []).map((a) => financeOrgKey(a.org)).filter(Boolean));
  for (const err of (financeLive.errors || [])) {
    const detail = String(err || "").trim();
    if (!detail) continue;
    const org = financeOrgKey(/connection to (.+?)\s+may need attention/i.exec(detail)?.[1] || "");
    if (org && scopedOrgs.size && !scopedOrgs.has(org)) continue; // another book's bank
    raw.push({ kind: "error", key: `error:${detail}`, label: "Bank connection", detail });
  }
  // Per-account status — reuses financeAccountStatus (the same primitive the
  // Accounts panel pills use) so "stale" and "disconnected" are genuinely
  // distinct alerts here too, not folded into one undifferentiated notice.
  // Only meaningful once the fetch returned accounts — an empty live.accounts
  // right after a fetch starts would otherwise make every linked account look
  // "disconnected" during normal loading, not just a real dropped connection.
  const live = financeLive.accounts || [];
  if (live.length) {
    const liveById = new Map(live.map((a) => [a.id, a]));
    const now = Date.now();
    for (const acct of (state.financeAccounts || [])) {
      if (!acct.linkedId) continue; // manual accounts don't sync
      const status = financeAccountStatus(acct, liveById, now);
      // Keys stay per-account (not per day count / per detail) so a dismissal
      // sticks as staleness days tick up, but clears once the account recovers.
      if (status.kind === "disconnected") {
        raw.push({ kind: "disconnected", key: `disconnected:${acct.linkedId}`, label: acct.name || "Account", detail: "The bank connection isn't returning this account anymore — it may need reconnecting." });
      } else if (status.kind === "stale") {
        raw.push({ kind: "stale", key: `stale:${acct.linkedId}`, label: acct.name || "Account", detail: `Balance hasn't updated in ${status.days} days.` });
      }
    }
  }
  // Drop dismissals whose alert is no longer live (recovered) so a recurrence
  // re-alerts, then hide the ones still dismissed.
  const dismissed = (state.financeDismissedAlerts && typeof state.financeDismissedAlerts === "object") ? state.financeDismissedAlerts : {};
  // Only prune after a pull that actually returned accounts: a failed/empty fetch
  // can't evaluate per-account alerts, so "not live" there means "unknown", and
  // pruning would resurrect every dismissed stale/disconnected alert next pull.
  if (live.length) {
    const liveKeys = new Set(raw.map((r) => r.key));
    for (const k of Object.keys(dismissed)) { if (!liveKeys.has(k)) delete dismissed[k]; }
  }
  return raw.filter((r) => !dismissed[r.key]);
}

// A bank's name for comparing: "Apple Card (Updated Monthly)" → "apple card".
function financeOrgKey(name) {
  return String(name || "").replace(/\([^)]*\)/g, " ").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// "Needs your attention" at the top of the Accounts tab (Luke, 2026-11-24: the
// tab's red underline didn't say what needed fixing). Each item says what's wrong
// in plain words and what to do; a bank connection opens SimpleFIN, where it's
// fixed. Hide dismisses an item until it happens again.
const FIN_SIMPLEFIN_URL = "https://beta-bridge.simplefin.org";
function financeAttentionText(a, connectionTrouble = false) {
  if (a.kind === "error") {
    const m = /connection to (.+?)\s+may need attention\.?\s*(.*)$/i.exec(a.detail || "");
    const bank = (m?.[1] || "").replace(/\s*\([^)]*\)\s*$/, "").trim();
    const why = (m?.[2] || "").trim();
    if (bank && /auth/i.test(why)) return { title: `${bank} needs you to sign in again`, body: `SimpleFIN can't reach ${bank} until you sign in to it again on SimpleFIN's site. Until then its charges and balance stop updating here.`, fix: true };
    if (bank) return { title: `${bank}'s connection needs a look`, body: `SimpleFIN says: ${why || "the connection may need attention"}. Open SimpleFIN to fix it.`, fix: true };
    return { title: "The bank connection reported a problem", body: a.detail || "", fix: true };
  }
  if (a.kind === "disconnected") return { title: `${a.label} isn't coming through`, body: "SimpleFIN no longer sends this account. Reconnect the bank on SimpleFIN's site, or remove the account here if it's closed.", fix: true };
  return { title: `${a.label} hasn't updated`, body: `${a.detail} ${connectionTrouble ? "Probably the same connection problem above; fixing that brings it back." : "This usually means its bank connection needs signing in again on SimpleFIN."}`, fix: !connectionTrouble };
}
function financeAccountsAttentionCard() {
  const items = financeAccountsNeedingAttention();
  if (!items.length) return "";
  return `
    <section class="fin-card fin-attn-card" aria-label="Needs your attention">
      <h3 class="fin-attn-head">Needs your attention</h3>
      ${items.map((a) => {
        const t = financeAttentionText(a, a.kind !== "error" && items.some((x) => x.kind === "error"));
        return `
        <div class="fin-attn-item">
          <div class="fin-attn-text"><strong>${escapeHtml(t.title)}</strong><span>${escapeHtml(t.body)}</span></div>
          <div class="fin-attn-actions">
            ${t.fix ? `<a class="secondary-btn fin-add-btn" href="${FIN_SIMPLEFIN_URL}" target="_blank" rel="noopener noreferrer">Open SimpleFIN</a>` : ""}
            <button class="secondary-btn fin-add-btn" type="button" data-fin-action="dismiss-alert" data-key="${escapeHtml(a.key)}">Hide</button>
          </div>
        </div>`;
      }).join("")}
    </section>`;
}

// Per-account connection status — splits the two problems the notification count
// conflates so the Overview/Accounts UI can say WHICH account and WHY:
//   manual        — not bank-linked (a manual balance; nothing to sync)
//   fresh         — linked, balance updated within FINANCE_STALE_DAYS
//   stale         — linked and present, but the balance hasn't moved in N days
//   disconnected  — linked, yet the bridge no longer returns it (needs re-auth)
// Pure over its inputs (live account map + now), so it's easy to reason about.
function financeAccountStatus(acct, liveById, now = Date.now()) {
  if (!acct || !acct.linkedId) return { kind: "manual" };
  const la = liveById.get(acct.linkedId);
  if (!la) return { kind: "disconnected" };
  if (!la.balanceDate) return { kind: "fresh", days: null, since: null };
  const days = Math.floor((now - new Date(la.balanceDate).getTime()) / 86400000);
  return { kind: days >= FINANCE_STALE_DAYS ? "stale" : "fresh", days, since: la.balanceDate };
}

// All linked accounts that need attention (stale or disconnected), plus whether
// the bridge itself reported a connection-level error. Drives the Accounts tab dot.
function financeAccountHealth() {
  const liveById = new Map((financeLive?.accounts || []).map((a) => [a.id, a]));
  const accounts = (state.financeAccounts || []).map((a) => ({ acct: a, status: financeAccountStatus(a, liveById) }));
  const needsAttention = accounts.filter((a) => a.status.kind === "stale" || a.status.kind === "disconnected");
  const bridgeError = Boolean((financeLive?.errors || []).length);
  return { accounts, needsAttention, bridgeError };
}

function financeAlertPref(key) { const p = state.financeAlertPrefs; return !p || p[key] !== false; }

// A small connection-status pill for an account row (from financeAccountStatus).
function financeAccountStatusPill(status) {
  if (!status) return "";
  if (status.kind === "manual") return `<span class="fin-acct-status is-manual" title="Manually kept balance — not bank-linked">Manual</span>`;
  if (status.kind === "disconnected") return `<span class="fin-acct-status is-bad" title="Linked, but the bank connection isn't returning this account — reconnect it">Disconnected</span>`;
  if (status.kind === "stale") return `<span class="fin-acct-status is-warn" title="Balance hasn't updated recently">Stale ${status.days}d</span>`;
  const d = status.days;
  const label = d == null ? "Linked" : d <= 0 ? "Updated today" : d === 1 ? "Updated 1d ago" : `Updated ${d}d ago`;
  return `<span class="fin-acct-status is-ok" title="Bank-linked and up to date">${label}</span>`;
}

// The finance bell / home-tile badge total.
function financeBellCount() {
  return financeUnlabeledCount() + financeAccountsNeedingAttention().length;
}

// Persist this month's per-category totals (and income received) so history
// survives the rolling transaction window, device restarts, and bridge
// outages. Derived from labeled transactions; only written when values change.
function updateFinanceMonthActuals() {
  if (!financeLive?.accounts?.length) return;
  const txns = financeLabeledTxns();
  const currentMonth = localMonthKey();
  // Which months are safe to (re)snapshot from the live feed: always the current
  // month, plus any PAST month the feed fully covers — so a correction to an
  // older transaction still in the feed updates that month's totals, not only
  // the current month's, without a partial window undercounting a complete
  // historical snapshot. (Coverage guard is pure + tested in finance-actuals.js.)
  // Store mode: only the feed-sized window decides eligibility, so permanent
  // history can never mark (and re-snapshot) an old month — design §5.3.
  const monthsToWrite = financeMonthsToSnapshot(financeFeedWindow(txns), currentMonth, { partial: (financeLive.errors || []).length > 0 });
  if (!state.financeMonthActuals || typeof state.financeMonthActuals !== "object") state.financeMonthActuals = {};
  let changed = false;
  for (const month of monthsToWrite) {
    if (financeMonthClosed(month) && state.financeMonthActuals[month]) continue;
    const entry = financeMonthEntry(txns, month, financeTxnPortions);
    if (JSON.stringify(state.financeMonthActuals[month]) === JSON.stringify(entry)) continue;
    state.financeMonthActuals[month] = entry;
    changed = true;
  }
  // Store mode: past months with no saved totals are filled from stored history.
  if (financeStoreActive()) {
    for (const month of financeMonthsToBackfill(txns, state.financeMonthActuals, currentMonth, financeMonthClosed)) {
      const entry = { ...financeMonthEntry(txns, month, financeTxnPortions), rebuilt: true };
      if (JSON.stringify(state.financeMonthActuals[month]) === JSON.stringify(entry)) continue;
      state.financeMonthActuals[month] = entry;
      changed = true;
    }
  }
  if (!changed) return;
  persist();
}

// A split replaces a single label with portions; no merchant rule is learned
// (a mixed basket teaches nothing about the merchant's usual category).
let financeSplitDraft = null; // { txnId, portions: [{label, amount}] }
let financeScanBusy = false;

function startSplitTxn(txnId) {
  const t = financeLabeledTxns().find((x) => x.id === txnId);
  if (!t) return;
  financeSplitDraft = {
    txnId: t.id,
    portions: (t.split && t.split.length ? t.split : [{ label: "", amount: "" }, { label: "", amount: "" }])
      .map((p) => ({ label: p.label || "", amount: p.amount ?? "" }))
  };
  financeTab = "transactions"; financeExpanded.add("card:txns");
  financeNotifOpen = false;
  renderFinancePage();
}

// Opens (or reuses) the split editor for a transaction and immediately pops
// the camera/file picker, so scanning a receipt is a single tap from the
// detail card instead of Split… → Scan receipt as two separate steps.
function startScanReceiptForTxn(txnId) {
  if (financeSplitDraft?.txnId !== txnId) startSplitTxn(txnId);
  requestAnimationFrame(() => {
    document.querySelector('.fin-split-editor [data-fin-edit="split-scan-file"]')?.click();
  });
}

// Photo of a paper receipt → server itemizes + categorizes → portions prefill
async function scanReceiptIntoSplit(file) {
  if (financeScanBusy || !financeSplitDraft || !file) return;
  financeScanBusy = true;
  renderFinancePage();
  try {
    trackUsage("claude_receipt_scan");
    const image = await fileToDataUrl(await prepareScanImage(file, undefined, { maxDimension: 1600, quality: 0.82 }));
    const data = await callNetlifyFunction("simplefin", { action: "scanReceipt", image });
    if (data?.receipt?.portions?.length && financeSplitDraft) {
      // Group the scanned line items BY CATEGORY so a Target run collapses to
      // "Groceries $X · Electronics $Y" instead of a long per-item list — the
      // split is category-level, which is what budgeting needs.
      const byLabel = new Map();
      for (const p of data.receipt.portions) {
        const amt = Math.abs(parseFinAmount(p.amount) || 0);
        if (!amt) continue;
        const label = p.label || "";
        byLabel.set(label, (byLabel.get(label) || 0) + amt);
      }
      const grouped = [...byLabel.entries()].map(([label, amount]) => ({ label, amount: Math.round(amount * 100) / 100 }));
      financeSplitDraft.portions = grouped.length ? grouped : data.receipt.portions.map((p) => ({ label: p.label || "", amount: p.amount }));
      // Keep the receipt like any other scan (FINANCE_AUDIT D3): a record in the one
      // receipts list, linked to this transaction, and the photo filed in Document ›
      // Receipts pointing at it. Best-effort: the split above stands on its own.
      const txnId = financeSplitDraft.txnId;
      try {
        const scanId = createId("split-scan");
        const r = data.receipt;
        importFinanceInboxReceipts([{ id: scanId, source: "scan", merchant: r.merchant || "", date: r.date || "", total: Number(r.total) || 0, items: Array.isArray(r.items) ? r.items : [] }]);
        const receiptId = `receipt-scan-${scanId}`;
        if ((receiptsForFinance() || []).some((x) => x.id === receiptId)) {
          linkReceiptToFinanceTxn(receiptId, txnId);
          queueReceiptFile?.([file], { receiptId });
        } else if (!queueReceiptFile) {
          uploadReceiptImage(txnId, file).catch((e) => console.warn("Receipt image not kept:", e?.message || e));
        } else {
          queueReceiptFile([file], {});
        }
      } catch (e) { console.warn("Receipt not kept:", e?.message || e); }
    } else {
      alert(data?.error ? `Scan failed: ${data.error}` : "Could not read a receipt from that photo — try a straighter, brighter shot.");
    }
  } catch (e) {
    alert("Scan failed: " + (e?.message || "unknown error"));
  }
  financeScanBusy = false;
  renderFinancePage();
}

// ── Receipt-image storage ─────────────────────────────────────────────────
// Mirrors the trip-attachment helpers: a PRIVATE per-user Supabase Storage
// bucket ("receipt-attachments", RLS-scoped to auth.uid()/…), signed URLs for
// viewing, and only a small {path,type,size,name,uploadedAt} reference kept in
// state.financeTxnReceipts. Financial receipts are private, so — unlike the
// public recipe-photos/event-files buckets — the bucket is not public and the
// path is prefixed with the user's id.
const RECEIPT_BUCKET = "receipt-attachments";

async function uploadReceiptImage(txnId, file) {
  if (!getSupabaseClient()) throw new Error("Not signed in");
  const userId = getAuthSession()?.user?.id;
  if (!userId) throw new Error("Not signed in");
  if (!file) throw new Error("No file");
  // Downscale before upload so kept receipts stay small (they're for reference,
  // not archival) — reuses the same pipeline the scanner feeds the model.
  const blob = await prepareScanImage(file, undefined, { maxDimension: 1600, quality: 0.82 });
  const type = blob.type || file.type || "image/jpeg";
  const ext = /png/.test(type) ? "png" : /webp/.test(type) ? "webp" : "jpg";
  const path = `${userId}/${txnId}/${Date.now()}.${ext}`;
  const { error } = await getSupabaseClient().storage.from(RECEIPT_BUCKET).upload(path, blob, { upsert: true, contentType: type });
  if (error) throw error;
  // Replace any prior image for this txn (best-effort cleanup of the old blob).
  const prev = (state.financeTxnReceipts || {})[txnId];
  if (prev?.path && prev.path !== path) getSupabaseClient().storage.from(RECEIPT_BUCKET).remove([prev.path]).catch(() => {});
  if (!state.financeTxnReceipts || typeof state.financeTxnReceipts !== "object") state.financeTxnReceipts = {};
  state.financeTxnReceipts[txnId] = { path, type, size: blob.size || 0, name: file.name || "", uploadedAt: new Date().toISOString() };
  persist();
  renderFinancePage();
  return state.financeTxnReceipts[txnId];
}

async function getReceiptImageUrl(path) {
  if (!getSupabaseClient() || !path) throw new Error("Not signed in");
  const { data, error } = await getSupabaseClient().storage.from(RECEIPT_BUCKET).createSignedUrl(path, 3600);
  if (error) throw error;
  return data.signedUrl;
}

async function deleteReceiptImage(txnId) {
  const rec = (state.financeTxnReceipts || {})[txnId];
  if (rec?.path && getSupabaseClient()) {
    await getSupabaseClient().storage.from(RECEIPT_BUCKET).remove([rec.path]).catch(() => {});
  }
  if (state.financeTxnReceipts) delete state.financeTxnReceipts[txnId];
  persist();
  renderFinancePage();
}

// Opens the kept receipt image for a txn in a new tab via a short-lived signed URL.
async function viewReceiptImage(txnId) {
  const rec = (state.financeTxnReceipts || {})[txnId];
  if (!rec?.path) return;
  try {
    const url = await getReceiptImageUrl(rec.path);
    window.open(url, "_blank", "noopener");
  } catch (e) {
    alert("Couldn't open the receipt image: " + (e?.message || "unknown error"));
  }
}

// ── Batch receipt scan (scan a pile, auto-match by total + date) ────────────
// Finds the ONE spend transaction a scanned receipt belongs to: same total
// (±2¢), dated within 4 days, not already user-labeled/split, and not already
// claimed earlier in this same batch. Closest by date wins a tie. This is the
// reverse of financeReceiptForTxn (which matches an email receipt to a txn).
function financeBatchMatchTxn(receipt, claimed) {
  const total = Number(receipt?.total) || 0;
  if (!total) return null;
  const rDate = receipt.date ? new Date(receipt.date).getTime() : null;
  const cands = financeLabeledTxns().filter((t) => {
    if ((t.amount || 0) >= 0) return false;              // spend only
    if (t.isReceiptOnly) return false;                   // a receipt's own row isn't a charge
    if (claimed.has(t.id)) return false;                 // one receipt per txn
    if (t.labelSource === "manual") return false;        // never overwrite a user's own label/split
    if (Math.abs(Math.abs(t.amount) - total) > 0.02) return false;
    if (rDate == null) return true;
    return Math.abs(new Date(t.posted || 0).getTime() - rDate) <= 4 * 86400000;
  });
  if (!cands.length) return null;
  if (rDate != null) {
    cands.sort((a, b) => Math.abs(new Date(a.posted || 0).getTime() - rDate) - Math.abs(new Date(b.posted || 0).getTime() - rDate));
  }
  return cands[0];
}

// ── Merchant renaming ("Electronic Deposit Ur..." → "Urban Greens") ─────────
// Keyed off the same merchant grouping used for rule-learning and recurring
// detection, so a rename applies everywhere that merchant shows up — past
// and future transactions alike — without touching the raw bank text, which
// stays on t.description for reference (e.g. search still matches it).
let financeRenamingTxnId = null;
let financeDetailTxnId = null; // which transaction's detail card is open (main list only)

function startRenameTxn(txnId) {
  financeRenamingTxnId = txnId;
  financeDetailTxnId = txnId; // editing happens in the open card (its Edit view)
  financeRenameDraft = null;
  renderFinancePage();
  requestAnimationFrame(() => {
    const input = document.querySelector(`[data-fin-rename-id="${CSS.escape(txnId)}"][data-fin-rename-field="name"]`);
    input?.focus();
    input?.select();
  });
}

function cancelRenameTxn() {
  financeRenamingTxnId = null;
  financeRenameDraft = null;
  renderFinancePage();
}

// name is shared across every transaction with the same merchant key (a
// rename applies everywhere that merchant shows up). note is always saved
// against this one transaction id only (financeTxnNoteOverrides) — editing
// one Trader Joe's charge never touches another. Every save also casts a
// vote in financeTxnNoteCounts for this merchant, so transactions the user
// hasn't touched yet default to whatever note clearly wins for that store.
function saveRenameTxn(txnId, rawDescription, newName, newNote) {
  const name = newName.trim().slice(0, 80);
  const note = String(newNote || "").trim().slice(0, 60);
  const key = financeMemoryKey(rawDescription);
  if (key) {
    if (!state.financeMerchantNames || typeof state.financeMerchantNames !== "object") state.financeMerchantNames = {};
    if (name) state.financeMerchantNames[key] = name;
    else delete state.financeMerchantNames[key]; // blank clears back to the raw text
    // Recurring entries snapshot a display name at detection time — keep it in sync.
    (state.financeRecurring || []).forEach((r) => { if (r.merchantKey === key) r.name = name || rawDescription.slice(0, 48); });
  }
  if (!state.financeTxnNoteOverrides || typeof state.financeTxnNoteOverrides !== "object") state.financeTxnNoteOverrides = {};
  delete state.financeTxnNoteOverrides[txnId]; // re-insert so the cap evicts least-recent
  state.financeTxnNoteOverrides[txnId] = note; // "" is meaningful: explicitly no note for this one
  const ids = Object.keys(state.financeTxnNoteOverrides);
  for (let i = 0; i < ids.length - 600; i++) delete state.financeTxnNoteOverrides[ids[i]];
  if (key) {
    if (!state.financeTxnNoteCounts || typeof state.financeTxnNoteCounts !== "object") state.financeTxnNoteCounts = {};
    const counts = (state.financeTxnNoteCounts[key] && typeof state.financeTxnNoteCounts[key] === "object") ? state.financeTxnNoteCounts[key] : {};
    counts[note] = (Number(counts[note]) || 0) + 1;
    delete state.financeTxnNoteCounts[key];
    state.financeTxnNoteCounts[key] = counts;
    const mKeys = Object.keys(state.financeTxnNoteCounts);
    for (let i = 0; i < mKeys.length - 400; i++) delete state.financeTxnNoteCounts[mKeys[i]];
  }
  invalidateFinanceLabeled(); // recompute displayName for every txn sharing this merchant/note
  financeRenamingTxnId = null;
  financeRenameDraft = null;
  persist();
  renderFinancePage();
}

function saveRenameFromRow(row, txnId) {
  const nameInput = row?.querySelector('[data-fin-rename-field="name"]');
  const noteInput = row?.querySelector('[data-fin-rename-field="note"]');
  if (nameInput) saveRenameTxn(txnId, nameInput.dataset.finRenameRaw, nameInput.value, noteInput?.value || "");
}

function recordFinanceTxnSplit(txnId, portions) {
  if (!state.financeTxnLabels || typeof state.financeTxnLabels !== "object") state.financeTxnLabels = {};
  const labels = state.financeTxnLabels;
  delete labels[txnId];
  labels[txnId] = { split: portions };
  const ids = Object.keys(labels);
  for (let i = 0; i < ids.length - 600; i++) delete labels[ids[i]];
  invalidateFinanceLabeled();
  setPageNotifCount("finance", financeBellCount());
  updateFinanceMonthActuals();
  persist();
}

function recordFinanceTxnLabel(txnId, labelKey, description) {
  if (!state.financeTxnLabels || typeof state.financeTxnLabels !== "object") state.financeTxnLabels = {};
  const labels = state.financeTxnLabels;
  delete labels[txnId]; // re-insert so the cap evicts least-recent
  if (labelKey) labels[txnId] = labelKey;
  const ids = Object.keys(labels);
  for (let i = 0; i < ids.length - 600; i++) delete labels[ids[i]];
  if (labelKey) {
    const key = financeMemoryKey(description);
    if (key) {
      if (!state.financeTxnRules || typeof state.financeTxnRules !== "object") state.financeTxnRules = {};
      const counts = (state.financeTxnRules[key] && typeof state.financeTxnRules[key] === "object") ? state.financeTxnRules[key] : {};
      counts[labelKey] = (Number(counts[labelKey]) || 0) + 1;
      delete state.financeTxnRules[key];
      state.financeTxnRules[key] = counts;
      trimFinanceRules();
    }
  }
  invalidateFinanceLabeled(); // recompute with the new label
  setPageNotifCount("finance", financeBellCount());
  updateFinanceMonthActuals();
  persist();
}

// The rules map holds merchants, item names (item:) and AI answers (ai:);
// least recently used go first past the cap.
function trimFinanceRules() {
  const rKeys = Object.keys(state.financeTxnRules || {});
  for (let i = 0; i < rKeys.length - 1500; i++) delete state.financeTxnRules[rKeys[i]];
}

// A receipt categorized item by item on the review card. lines: [{ id, name,
// price, label }]. Saves each line's category on the receipt, learns each item
// name, and files the charge: one category → a plain label (which also teaches
// the merchant, so a liquor-only Trader Joe's run marks the store as mixed);
// several → a split. Returns false when a priced line still has no category.
function recordFinanceReceiptCategories(txnId, description, receiptId, lines) {
  const t = financeLabeledTxns().find((x) => x.id === txnId);
  if (!t) return false;
  const rc = receiptId ? financeReceiptList().find((r) => r.id === receiptId) : null;
  const portions = splitFromLines(lines, Math.abs(t.amount || 0), { tax: rc?.tax || 0, untaxed: financeUntaxedLabel() });
  if (!portions) return false;
  if (receiptId) {
    const byLineId = {};
    for (const l of lines) if (l.id && l.label) byLineId[l.id] = l.label;
    try { setReceiptLineCategories(receiptId, byLineId); } catch { /* receipt gone */ }
    // A receipt's own row isn't a charge to link to (finance-evidence.js); its
    // categories are on the receipt's lines and its label moves to the charge later.
    if (!isReceiptRowId(txnId)) { try { linkReceiptToFinanceTxn(receiptId, txnId); } catch { /* already linked */ } }
    financeReceiptFitCache = null;
  }
  if (!state.financeTxnRules || typeof state.financeTxnRules !== "object") state.financeTxnRules = {};
  for (const l of lines) {
    const k = l.label && itemKey(l.name);
    if (!k) continue;
    const key = ITEM_PREFIX + k;
    const counts = addCount(state.financeTxnRules[key], l.label);
    delete state.financeTxnRules[key];
    state.financeTxnRules[key] = counts;
  }
  trimFinanceRules();
  if (!receiptId) {
    if (portions.length === 1) recordFinanceTxnLabel(txnId, portions[0].label, description);
    else recordFinanceTxnSplit(txnId, portions);
    return true;
  }
  // With a receipt, the items now carry the categories, so the charge follows them
  // (Luke, 2026-12-01): stored as filled in from the receipt, it updates when an
  // item is changed later in the receipt editor. One category still teaches the store.
  if (portions.length === 1) {
    const key = financeMemoryKey(description);
    if (key) {
      const counts = addCount(state.financeTxnRules[key], portions[0].label);
      delete state.financeTxnRules[key];
      state.financeTxnRules[key] = counts;
      trimFinanceRules();
    }
  }
  if (!state.financeTxnLabels || typeof state.financeTxnLabels !== "object") state.financeTxnLabels = {};
  delete state.financeTxnLabels[txnId];
  state.financeTxnLabels[txnId] = { split: portions, auto: true, receiptId };
  invalidateFinanceLabeled();
  setPageNotifCount("finance", financeBellCount());
  updateFinanceMonthActuals();
  persist();
  return true;
}

async function unlinkFinanceBanks() {
  if (!confirm("Disconnect SimpleFIN? Live balances stop updating; your budget data is unaffected.")) return;
  const data = await callNetlifyFunction("simplefin", { action: "disconnect" });
  if (data?.ok) {
    financeLinkStatus = { connected: false };
    financeLive = null;
    financeLiveAll = null;
    invalidateFinanceLabeled(); // manual transactions still need to reflect the disconnect
    financeDetailTxnId = null;
    financeRenamingTxnId = null;
    financeSplitDraft = null;
  } else {
    alert("Disconnect failed: " + (data?.error || "unknown error"));
  }
  renderFinancePage();
}

// ── Finance page ─────────────────────────────────────────────────────────────
const financeExpanded = new Set(); // ids of expanded categories/person editors
let financeGridWired = false;

function formatFinMoney(n) {
  const v = Number(n) || 0;
  const opts = Number.isInteger(v) ? { minimumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  return (v < 0 ? "−$" : "$") + Math.abs(v).toLocaleString(undefined, opts);
}

function financeActiveIncome(person) {
  return person.scenarios.find((s) => s.id === person.activeScenarioId) || person.scenarios[0] || null;
}

// ── Pay schedule → paydays per month ─────────────────────────────────────────
// A scenario's amount is per pay period. Biweekly/weekly cadences land 2 or 3
// (4 or 5 for weekly) paydays in a month depending on the calendar — that's what
// makes a month's income vary. Anchored to a known payday (payAnchor).
function payPeriodStepDays(freq) { return freq === "weekly" ? 7 : freq === "biweekly" ? 14 : 0; }

// Payday date-keys (YYYY-MM-DD) for a scenario within [startKey, endKey] inclusive.
// Steps by whole calendar days (not fixed ms) so a payday stays at local midnight
// across DST changes — otherwise the ±1h drift drops a payday on a month's last day.
function scenarioPaydaysInRange(scenario, startKey, endKey) {
  const step = payPeriodStepDays(scenario?.payFrequency);
  if (!step || !scenario?.payAnchor) return [];
  const start = new Date(startKey + "T00:00:00");
  const end = new Date(endKey + "T00:00:00");
  const cursor = new Date(scenario.payAnchor + "T00:00:00");
  if (isNaN(start) || isNaN(end) || isNaN(cursor)) return [];
  // Approximate-jump near the window, then land exactly on the first payday >= start.
  cursor.setDate(cursor.getDate() + Math.floor((start - cursor) / (step * 86400000)) * step);
  while (cursor < start) cursor.setDate(cursor.getDate() + step);
  for (;;) { // back up past any payday the jump overshot
    const prev = new Date(cursor); prev.setDate(prev.getDate() - step);
    if (prev < start) break;
    cursor.setTime(prev.getTime());
  }
  const out = [];
  let guard = 0;
  while (cursor <= end && guard++ < 800) {
    out.push(dateKeyFromDate(cursor));
    cursor.setDate(cursor.getDate() + step);
  }
  return out;
}

// How many paydays fall in a given month (YYYY-MM) for this scenario.
function scenarioPaydaysInMonth(scenario, monthKey) {
  if ((scenario?.payFrequency || "monthly") === "monthly") return 1;
  if (!scenario?.payAnchor) return 2; // biweekly/weekly not yet anchored → assume a typical month
  const [y, m] = monthKey.split("-").map(Number);
  const endKey = dateKeyFromDate(new Date(y, m, 0)); // last day of the month
  return scenarioPaydaysInRange(scenario, `${monthKey}-01`, endKey).length;
}

// Pay periods (paychecks) that land in the viewed month for this scenario.
function scenarioPeriodsInMonth(scenario, monthKey) {
  return (scenario?.payFrequency || "monthly") === "monthly" ? 1 : scenarioPaydaysInMonth(scenario, monthKey);
}
function scenarioDeductionPerPeriod(scenario) {
  return (scenario?.deductions || []).reduce((s, d) => s + (Number(d.amount) || 0), 0);
}
// Gross (before deductions) for the month = per-period amount × paychecks.
function scenarioMonthlyGross(scenario, monthKey) {
  if (!scenario) return 0;
  return (scenario.amount || 0) * scenarioPeriodsInMonth(scenario, monthKey);
}
// Pre-deposit deductions for the month = per-period deductions × paychecks.
function scenarioMonthlyDeductions(scenario, monthKey) {
  if (!scenario) return 0;
  return scenarioDeductionPerPeriod(scenario) * scenarioPeriodsInMonth(scenario, monthKey);
}
// NET (what actually lands in the account) — this is what the budget spends.
function scenarioMonthlyIncome(scenario, monthKey) {
  return scenarioMonthlyGross(scenario, monthKey) - scenarioMonthlyDeductions(scenario, monthKey);
}

// Net income (Unallocated is built on money that actually reaches the account).
function financeIncomeTotal(monthKey) {
  const mk = monthKey || financeViewMonth;
  return (state.financePeople || []).reduce((sum, p) => sum + scenarioMonthlyIncome(financeActiveIncome(p), mk), 0);
}
function financeGrossIncomeTotal(monthKey) {
  const mk = monthKey || financeViewMonth;
  return (state.financePeople || []).reduce((sum, p) => sum + scenarioMonthlyGross(financeActiveIncome(p), mk), 0);
}
// All pre-deposit paycheck deductions for the month, per line — for the visible
// "Paycheck deductions" breakdown. [{ person, label, monthly, perPeriod, periods }]
function financeDeductionLines(monthKey) {
  const mk = monthKey || financeViewMonth;
  const out = [];
  for (const p of (state.financePeople || [])) {
    const s = financeActiveIncome(p);
    if (!s) continue;
    const periods = scenarioPeriodsInMonth(s, mk);
    for (const d of (s.deductions || [])) {
      out.push({ person: p.name || "", label: d.label || "Deduction", perPeriod: Number(d.amount) || 0, periods, monthly: (Number(d.amount) || 0) * periods });
    }
  }
  return out;
}
function financeDeductionsTotal(monthKey) {
  return financeDeductionLines(monthKey).reduce((s, d) => s + d.monthly, 0);
}

// Every earner's paydays in a date range: [{ date, person, amount }] — for the
// calendar's read-only payday dots.
function financePaydaysInRange(startKey, endKey) {
  const out = [];
  for (const p of (state.financePeople || [])) {
    const s = financeActiveIncome(p);
    const netPerCheck = (s?.amount || 0) - scenarioDeductionPerPeriod(s); // take-home that lands
    for (const date of scenarioPaydaysInRange(s, startKey, endKey)) {
      out.push({ date, person: p.name || "", amount: netPerCheck });
    }
  }
  return out;
}

function financeItemsTotal(items) {
  return (items || []).reduce((s, it) => s + (Number(it.amount) || 0), 0);
}

function financeCategoryActiveItem(c) {
  return (c.items || []).find((it) => it.id === c.activeItemId) || c.items?.[0] || null;
}

function financeCategoryTotal(c) {
  if (c.mode === "pick") return financeCategoryActiveItem(c)?.amount || 0;
  return financeItemsTotal(c.items);
}

function financeGroupTotal(group) {
  return (group.categories || []).reduce((s, c) => s + financeCategoryTotal(c), 0);
}

function financeExpensesTotal() {
  return (state.financeBudgetGroups || []).reduce((s, g) => s + financeGroupTotal(g), 0);
}

// The Accounts management UI, shown as the Accounts card on the Accounts tab
// (Settings › Finance › Accounts was removed 2026-10-14). Returns the inner HTML;
// its data-fin-edit / data-fin-action hooks route through onFinanceGridChange /
// onFinanceGridClick. A visible ✎ button opens each account's editor.
// Finance's gear menu › Bank Link (Luke, 2026-11-23; was the Accounts card's
// "Bank link · SimpleFIN" section): connect / refresh / disconnect, the stored-
// history switch, CSV imports, and — only when there's something to merge — the
// "Relinked accounts" repair (the bank issued new account IDs after a relink, so
// old copies of the same charges need merging into the new account).
function financeBankLinkPanelHtml() {
  return financeLinkStatus?.connected ? `
      <div class="fin-item-row fin-item-row--tools">
        <span class="fin-hint">Connected${financeLive?.at ? ` · updated ${new Date(financeLive.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}</span>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="refresh-live" ${financeLiveLoading ? "disabled" : ""}>${financeLiveLoading ? "Refreshing…" : "Refresh"}</button>
        <button class="secondary-btn fin-add-btn fin-danger" type="button" data-fin-action="unlink-banks">Disconnect</button>
      </div>
      ${(financeLive?.errors || []).length ? `<p class="fin-hint">${escapeHtml(financeLive.errors.join(" · "))}</p>` : ""}
      <div class="fin-item-row">
        <label class="fin-hint fin-store-toggle"><input type="checkbox" class="live-toggle" data-fin-edit="txn-source" ${financeStoreEnabled() ? "checked" : ""} /> Use stored transaction history</label>
      </div>
      <p class="fin-hint">${financeStoreStatusText()}</p>
      ${financeRemapBlock()}
      ${financeCsvBatches().map((b) => `
        <div class="fin-item-row fin-item-row--tools">
          <span class="fin-hint">CSV · ${escapeHtml(String(b.account).replace(/^csv:/, ""))} · ${b.count} txns · ${escapeHtml(String(b.from || "").slice(0, 10))} – ${escapeHtml(String(b.to || "").slice(0, 10))}</span>
          <button class="secondary-btn fin-add-btn fin-danger" type="button" data-fin-action="csv-import-undo" data-id="${escapeHtml(b.id)}">Undo import</button>
        </div>`).join("")}`
    : financeLinkStatus ? `
      <p class="fin-hint">Paste a one-time setup token from <a href="https://beta-bridge.simplefin.org" target="_blank" rel="noopener noreferrer">SimpleFIN Bridge</a>. Bank logins stay at the bridge — the app only ever receives read-only balances.</p>
      <div class="fin-account-add">
        <input class="fin-item-name" type="password" id="finSetupToken" placeholder="SimpleFIN setup token" autocomplete="off" />
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="link-banks" ${financeLinkBusy ? "disabled" : ""}>${financeLinkBusy ? "Connecting…" : "Connect"}</button>
      </div>`
    : `<p class="fin-hint">${financeLinkStatusFailed && !financeLinkStatusChecking ? "Couldn't reach the bank link — it will retry next time you open Finance." : "Checking bank link…"}</p>`;
}

function renderFinanceAccountsPanel() {
  const owners = [...new Set([
    ...(Array.isArray(state.financeAccountLabels) ? state.financeAccountLabels : []),
    ...(state.financeAccounts || []).map((a) => a.owner || "Other"),
  ])];
  const liveById = new Map((financeLive?.accounts || []).map((a) => [a.id, a]));
  const linkedIds = new Set((state.financeAccounts || []).map((a) => a.linkedId).filter(Boolean));
  const unlinkedLive = (financeLive?.accounts || []).filter((a) => !linkedIds.has(a.id));
  const editMode = financeAcctEditMode;

  const ownerSubs = (owner) => [...new Set([
    ...(((state.financeAccountSubLabels || {})[owner]) || []),
    ...(state.financeAccounts || []).filter((x) => (x.owner || "Other") === owner && x.sub).map((x) => x.sub),
  ])];
  const finAcctRow = (a) => {
    const live = a.linkedId ? liveById.get(a.linkedId) : null;
    const editing = financeExpanded.has(`edit:${a.id}`);
    const subs = [...new Set(owners.flatMap((o) => ownerSubs(o)))];
    const shownBal = live ? (live.balance ?? 0) : a.manualBalance;
    // The account's name opens its bank's app (or website) when the bank is known
    // — in place of the old "Your banks" buttons. A linked account that has gone
    // quiet (stale or no longer sent) gets a small red "!"; the bell says why.
    const status = financeAccountStatus(a, liveById);
    const quiet = status.kind === "stale" || status.kind === "disconnected";
    const bank = matchPlace([live?.org || "", a.name || ""], "bank");
    const handoff = bank && !editMode ? placeHandoff(bank.id) : null;
    const nameHtml = handoff
      ? `<button type="button" class="fin-acct-name fin-acct-link" ${linkOutAttrs(handoff, escapeHtml)} title="Open ${escapeHtml(bank.label)}">${escapeHtml(a.name)}</button>`
      : `<span class="fin-acct-name">${escapeHtml(a.name)}</span>`;
    const quietTitle = status.kind === "disconnected" ? "The bank connection isn't sending this account — it may need reconnecting" : `Balance hasn't updated in ${status.days} days`;
    return `
    <div class="fin-item-row fin-acct-row" data-fin-acct-id="${escapeHtml(a.id)}">
      ${nameHtml}
      ${quiet ? `<span class="fin-acct-alert" title="${escapeHtml(quietTitle)}" aria-label="${escapeHtml(quietTitle)}">!</span>` : ""}
      ${shownBal !== null && shownBal !== undefined ? `<span class="fin-live-bal${shownBal < 0 ? " is-neg" : ""}${live ? "" : " fin-bal-manual"}" ${live ? "" : `title="Manually kept balance"`}>${formatFinMoney(shownBal)}</span>` : ""}
      ${editMode ? `<button class="fin-acct-edit-btn" type="button" data-fin-action="toggle-expand" data-id="edit:${a.id}" aria-label="Edit ${escapeHtml(a.name)}">${editing ? "▴" : "✎"}</button>` : ""}
    </div>
    ${editing && editMode ? `
    <div class="fin-acct-editor">
      <div class="fin-item-row">
        <input class="fin-item-name" type="text" value="${escapeHtml(a.name)}" data-fin-edit="account-name" data-id="${a.id}" aria-label="Account name" />
      </div>
      <div class="fin-item-row">
        <select class="fin-scenario-select fin-editor-select" data-fin-edit="account-owner" data-id="${a.id}" title="Person" aria-label="Person for ${escapeHtml(a.name)}">
          ${owners.map((o) => `<option value="${escapeHtml(o)}" ${o === (a.owner || "Other") ? "selected" : ""}>${escapeHtml(o)}</option>`).join("")}
          <option value="__new__">New person…</option>
        </select>
        <select class="fin-scenario-select fin-editor-select" data-fin-edit="account-sub" data-id="${a.id}" title="Category" aria-label="Category for ${escapeHtml(a.name)}">
          <option value="">no category</option>
          ${subs.map((s) => `<option value="${escapeHtml(s)}" ${s === a.sub ? "selected" : ""}>${escapeHtml(s)}</option>`).join("")}
          <option value="__new__">New category…</option>
        </select>
      </div>
      <div class="fin-item-row">
        <select class="fin-scenario-select fin-editor-select" data-fin-edit="account-kind" data-id="${a.id}" title="Type — feeds the savings cards" aria-label="Type for ${escapeHtml(a.name)}">
          <option value="" ${a.kind ? "" : "selected"}>Auto (${escapeHtml(inferFinanceAccountKind(a))})</option>
          <option value="cash" ${a.kind === "cash" ? "selected" : ""}>Cash</option>
          <option value="retirement" ${a.kind === "retirement" ? "selected" : ""}>Retirement</option>
          <option value="investment" ${a.kind === "investment" ? "selected" : ""}>Investment</option>
          <option value="debt" ${a.kind === "debt" ? "selected" : ""}>Debt</option>
          <option value="other" ${a.kind === "other" ? "selected" : ""}>Other</option>
        </select>
      </div>
      ${financeLinkStatus?.connected ? `
      <div class="fin-item-row">
        <select class="fin-scenario-select fin-editor-select" data-fin-edit="account-link" data-id="${a.id}" title="Linked bank account" aria-label="Link ${escapeHtml(a.name)} to a bank account">
          <option value="">not linked</option>
          ${(financeLive?.accounts || []).map((la) => `<option value="${escapeHtml(la.id)}" ${la.id === a.linkedId ? "selected" : ""}>${escapeHtml(la.org)}${la.org && la.name ? " — " : ""}${escapeHtml(la.name)}</option>`).join("")}
          ${a.linkedId && !liveById.has(a.linkedId) ? `<option value="${escapeHtml(a.linkedId)}" selected>(linked — awaiting data)</option>` : ""}
        </select>
      </div>` : ""}
      ${!a.linkedId ? `
      <div class="fin-item-row">
        <input class="fin-item-amount fin-manual-bal" type="text" inputmode="decimal" value="${a.manualBalance === null ? "" : escapeHtml(String(a.manualBalance))}" placeholder="Balance (− for debts)" data-fin-edit="account-manual-balance" data-id="${a.id}" aria-label="Manual balance for ${escapeHtml(a.name)}" />
        <span class="fin-hint">manual balance — counts toward net worth</span>
      </div>` : ""}
      ${(financeAccountKind(a) === "debt" || (financeAccountBalance(a, liveById) || 0) < 0) ? (() => {
        const payoff = financeDebtPayoff(financeAccountBalance(a, liveById), a.minPayment, a.interestRate);
        let est = "Add APR + monthly payment to estimate payoff.";
        if (payoff?.done) est = "Paid off 🎉";
        else if (payoff?.neverPays) est = "⚠ Payment barely covers the interest — it won't pay down.";
        else if (payoff?.months != null) { const d = new Date(); d.setMonth(d.getMonth() + payoff.months); est = `~${payoff.months} month${payoff.months === 1 ? "" : "s"} · payoff ${d.toLocaleDateString(undefined, { month: "short", year: "numeric" })}`; }
        return `
        <div class="fin-item-row">
          <input class="fin-item-amount" type="text" inputmode="decimal" value="${a.interestRate || ""}" placeholder="APR %" data-fin-edit="account-interest" data-id="${a.id}" aria-label="Interest rate APR percent for ${escapeHtml(a.name)}" />
          <input class="fin-item-amount" type="text" inputmode="decimal" value="${a.minPayment || ""}" placeholder="$/mo payment" data-fin-edit="account-minpayment" data-id="${a.id}" aria-label="Monthly payment for ${escapeHtml(a.name)}" />
        </div>
        <div class="fin-hint fin-payoff-note${payoff?.neverPays ? " is-warn" : ""}">${escapeHtml(est)}</div>`;
      })() : ""}
      <div class="fin-item-row fin-item-row--tools">
        <button class="secondary-btn fin-add-btn fin-danger" type="button" data-fin-action="delete-account" data-id="${a.id}">Delete account</button>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="toggle-expand" data-id="edit:${a.id}">Done</button>
      </div>
    </div>` : ""}`;
  };

  // Accounts are listed by kind first, then by person (Luke, 2026-11-25):
  // Retirement › Luke, Marijane; Credit cards › Luke, Family … The data is
  // unchanged — `owner` is the person label, `sub` the category — so a category
  // is simply every account sharing that sub name, whoever owns it. Categories
  // keep the order they first appear in (walking owners in their label order);
  // accounts with no category sit under "Other" at the end.
  const categories = [...new Set(owners.flatMap((o) => ownerSubs(o)))];
  const catHead = (cat, title) => `
    <div class="fin-label-head fin-cat-head"${cat ? ` data-fin-sub="${escapeHtml(cat)}"` : ""}>
      <span class="fin-subhead">${escapeHtml(title)}</span>
      ${!editMode || !cat ? "" : `<span class="fin-label-actions">
        <button class="fin-label-btn" type="button" data-fin-action="rename-category" data-sub="${escapeHtml(cat)}" title="Rename category" aria-label="Rename category ${escapeHtml(cat)}">✎</button>
        <button class="fin-label-btn fin-danger" type="button" data-fin-action="delete-category" data-sub="${escapeHtml(cat)}" title="Delete category" aria-label="Delete category ${escapeHtml(cat)}">✕</button>
      </span>`}
    </div>`;
  const catBody = (inCat) => owners.map((owner) => {
    const accts = inCat.filter((x) => (x.owner || "Other") === owner);
    if (!accts.length) return "";
    return `
      <div class="fin-label-head fin-sublabel-head" data-fin-owner="${escapeHtml(owner)}">
        <span class="fin-sublabel">${escapeHtml(owner)}</span>
      </div>
      <div class="fin-sub-group">${accts.map(finAcctRow).join("")}</div>`;
  }).join("");
  const allAccts = state.financeAccounts || [];
  const categoryBlocks = [
    ...categories.map((cat) => {
      const inCat = allAccts.filter((x) => x.sub === cat);
      if (!inCat.length && !editMode) return "";
      return `${catHead(cat, cat)}${catBody(inCat) || `<p class="fin-hint">Empty — open an account's ✎ and pick this category.</p>`}`;
    }),
    (() => {
      const unfiled = allAccts.filter((x) => !x.sub);
      return unfiled.length ? `${catHead("", categories.length ? "Other" : "Accounts")}${catBody(unfiled)}` : "";
    })(),
  ].join("");

  // Edit mode keeps the people labels manageable in one place, below the list.
  const ownerManage = !editMode ? "" : `
    <div class="fin-subhead fin-owner-manage-head">People</div>
    ${owners.map((owner) => `
      <div class="fin-label-head fin-owner-manage" data-fin-owner="${escapeHtml(owner)}">
        <span class="fin-acct-name">${escapeHtml(owner)}</span>
        <span class="fin-label-actions">
          <button class="fin-label-btn" type="button" data-fin-action="rename-label" data-label="${escapeHtml(owner)}" title="Rename" aria-label="Rename ${escapeHtml(owner)}">✎</button>
          <button class="fin-label-btn fin-danger" type="button" data-fin-action="delete-label" data-label="${escapeHtml(owner)}" title="Delete" aria-label="Delete ${escapeHtml(owner)}">✕</button>
        </span>
      </div>`).join("")}`;

  // Viewing: labels, names and balances only. Edit accounts (the ⋯) adds the
  // label buttons, a ✎ per account, the bank's unlinked accounts and the add row.
  if (!editMode) return categoryBlocks || `<p class="fin-hint">No accounts yet — use ⋯ › Edit accounts to add one, or link a bank from the gear menu.</p>`;
  return `
    ${categoryBlocks}
    ${ownerManage}
    ${unlinkedLive.length ? `
    <div class="fin-subhead">Live accounts not linked yet</div>
    ${unlinkedLive.map((a) => `
      <div class="fin-live-row">
        <span class="fin-live-name">${escapeHtml(a.org)}${a.org && a.name ? " — " : ""}${escapeHtml(a.name)}</span>
        <span class="fin-live-bal${(a.balance ?? 0) < 0 ? " is-neg" : ""}">${formatFinMoney(a.balance ?? 0)}</span>
      </div>`).join("")}` : ""}
    <div class="fin-account-add">
      <input class="fin-item-name" type="text" list="finOwnerList" data-fin-new="owner" placeholder="Person (e.g. Family)" />
      <datalist id="finOwnerList">${owners.map((o) => `<option value="${escapeHtml(o)}"></option>`).join("")}</datalist>
      <input class="fin-item-name" type="text" data-fin-new="name" placeholder="Institution — account" />
      <button class="secondary-btn fin-add-btn" type="button" data-fin-action="add-account">Add</button>
      <button class="secondary-btn fin-add-btn" type="button" data-fin-action="add-label">+ Person</button>
    </div>`;
}

// Live-filter the budget categories by name without a full re-render (so the
// search box keeps focus + caret as you type). Re-applied after each render.
function applyBudgetSearch() {
  const grid = elements.financePlannerGrid;
  if (!grid) return;
  const q = financeBudgetSearch.trim().toLowerCase();
  grid.querySelectorAll(".fin-budget-groups [data-fin-cat-name]").forEach((cat) => {
    cat.hidden = q ? !cat.dataset.finCatName.includes(q) : false;
  });
  grid.querySelectorAll('.fin-budget-groups [data-fin-card="group"]').forEach((card) => {
    const cats = [...card.querySelectorAll("[data-fin-cat-name]")];
    card.hidden = Boolean(q && cats.length && cats.every((c) => c.hidden));
  });
}

// A 6-month line for one category: 2px stroke, no axes, the latest month dotted.
// Months with no saved totals are gaps. The row's own text carries the numbers.
function financeSparkline(values, months, name) {
  const pts = (values || []).map((v, i) => (v == null ? null : { i, v }));
  const real = pts.filter(Boolean);
  if (real.length < 2) return `<span class="fin-spark" aria-hidden="true"></span>`;
  const W = 52, H = 20, pad = 3;
  const max = Math.max(...real.map((p) => p.v), 1);
  const x = (i) => pad + (i * (W - pad * 2)) / Math.max(1, values.length - 1);
  const y = (v) => H - pad - (v / max) * (H - pad * 2);
  let d = "", pen = false;
  for (const p of pts) { if (!p) { pen = false; continue; } d += `${pen ? "L" : "M"}${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`; pen = true; }
  const last = real[real.length - 1];
  const label = (months || []).map((m, i) => (values[i] == null ? null : `${new Date(m + "-15T12:00:00").toLocaleDateString(undefined, { month: "short" })} ${formatFinMoney(values[i])}`)).filter(Boolean).join(", ");
  return `<svg class="fin-spark" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escapeHtml(`${name}: ${label}`)}"><title>${escapeHtml(label)}</title><path d="${d}"/><circle cx="${x(last.i).toFixed(1)}" cy="${y(last.v).toFixed(1)}" r="2.5"/></svg>`;
}

// Compact "when was this last synced" label. Bank data refreshes ~once a day,
// so exact minutes matter less than "today / yesterday / a date" — that's the
// low-cost freshness cue in place of a refresh button that would fetch nothing new.
// Uncategorized money out in the review window, for the weekly nudge. null until the
// bank data is on screen (so a cold start doesn't cancel the nudge with a zero).
function financeToCategorizeCount() {
  if (!financeLive?.accounts?.length) return null;
  return financeDeckWindow(financeLabeledTxns()).filter((t) => !t.label && (Number(t.amount) || 0) < 0 && !t.pending).length;
}

// Tax-time and trip tags (finance-tags.js). Tax: picked by hand, else from the
// category's name. Trip: only by hand (charges dated during a trip are offered).
function financeTaxTag(t) {
  const label = t?.label === "split" ? (t.split?.[0]?.label || "") : (t?.label || "");
  return taxTagFor(t, { picked: state.financeTxnTax || {}, categoryName: label.startsWith("cat:") ? financeTxnLabelName(label) : "" });
}
// Paydays in [startKey, endKey] for the Calendar: each person's active pay
// scenario with a weekly/biweekly cadence and a known payday. Net of deductions.
function financePaydays(startKey, endKey) {
  const out = [];
  for (const p of state.financePeople || []) {
    const sc = (p.scenarios || []).find((x) => x.id === p.activeScenarioId) || (p.scenarios || [])[0];
    if (!sc || !(sc.amount > 0) || sc.payFrequency === "monthly") continue;
    const net = Math.round((sc.amount - scenarioDeductionPerPeriod(sc)) * 100) / 100;
    for (const date of scenarioPaydaysInRange(sc, startKey, endKey)) out.push({ date, name: p.name || "Payday", amount: net, personId: p.id });
  }
  return out;
}
function financeGroceryPace() {
  return groceryPaceFrom({ groups: state.financeBudgetGroups, cats: state.financeMonthActuals?.[financeCurrentMonthKey()]?.cats || {} });
}
function financeMonthGlance() {
  const cur = state.financeMonthActuals?.[financeCurrentMonthKey()];
  const spent = Object.values(cur?.cats || {}).reduce((s, v) => s + Math.abs(Number(v) || 0), 0);
  return financeGlanceFrom({ spent, budget: financeExpensesTotal(), uncategorized: financeToCategorizeCount() || 0 });
}
function financeTrips() {
  return (Array.isArray(state.trips) ? state.trips : []).filter((t) => t && t.id && !t.deletedAt && !t.archived);
}
// For the trip's Budget tab (app.js): its tagged charges and the untagged ones
// dated during it. → { charges: [...], candidates: [...] } as { id, date, name, amount }.
function financeTripSpend(tripId) {
  const trip = financeTrips().find((t) => t.id === tripId);
  const txns = financeLabeledTxns();
  const tagged = state.financeTxnTrip || {};
  const view = (t) => ({ id: t.id, date: (t.posted || "").slice(0, 10), name: t.displayName || t.description || "", amount: -(Number(t.amount) || 0) });
  return {
    charges: tripCharges(txns, tripId, tagged).map(view),
    candidates: trip ? tripCandidates(txns, trip, tagged).map(view) : [],
  };
}
function financeTagTrip(txnId, tripId) {
  if (!state.financeTxnTrip || typeof state.financeTxnTrip !== "object") state.financeTxnTrip = {};
  // Union-merged by key across devices, so "untagged" is "", not a deletion.
  state.financeTxnTrip[txnId] = tripId || "";
  persist();
}
function exportFinanceTaxYear(year) {
  const txns = financeLabeledTxns().map((t) => ({ ...t, name: t.displayName || t.description || "", receipt: (() => { const r = financeReceiptForTxn(t); return r ? `${r.merchant || "Receipt"} · ${r.date || ""}` : ""; })() }));
  const summary = taxYearSummary(txns, { year, picked: state.financeTxnTax || {}, categoryNameOf: (t) => { const l = t.label === "split" ? (t.split?.[0]?.label || "") : (t.label || ""); return l.startsWith("cat:") ? financeTxnLabelName(l) : ""; } });
  saveFile(new Blob([taxYearCsv(summary)], { type: "text/csv" }), `tax-${year}.csv`, { title: `Tax ${year}` })
    .catch(() => showMailToast?.("Couldn't export on this device."));
}

// A closed month keeps its saved totals: nothing recomputes them until it's reopened.
function financeMonthClosed(month) {
  const c = state.financeClosedMonths;
  return Boolean(c && typeof c === "object" && c[month] && c[month] !== false);
}

// The bank pull itself is old (the daily job or the bridge failed): say so once,
// at the top, instead of leaving it to a line of small print under the list.
const FINANCE_STALE_PULL_MS = 36 * 3600 * 1000;
function financeStalePullBanner() {
  if (!financeLinkStatus?.connected || financeLiveLoading || !financeLive?.at || !financeLive.accounts?.length) return "";
  const age = Date.now() - financeLive.at;
  if (!(age > FINANCE_STALE_PULL_MS)) return "";
  const days = Math.max(2, Math.round(age / 86400000));
  return `
    <div class="fin-stale-banner" role="status">
      <span>Bank data is ${days} days old.</span>
      <button class="secondary-btn fin-add-btn" type="button" data-fin-action="refresh-live">Refresh</button>
    </div>`;
}

function finUpdatedLabel(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const now = new Date();
  const mins = Math.round((now - d) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  if (d.toDateString() === now.toDateString()) return `today ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return "yesterday";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function renderFinancePage() {
  const grid = elements.financePlannerGrid;
  if (!grid) return;
  const income = financeIncomeTotal();
  const expenses = financeExpensesTotal();
  const cashFlow = income - expenses;

  // Actual spend for the VIEWED month per category, from labeled transactions
  // (spend transactions are negative amounts; mgmt/income labels don't land
  // here). The viewed month can be the current one, a past one (to review), or
  // a future one (to plan). Live transactions cover roughly the last 45 days;
  // for anything outside that window (older months), fall back to the persisted
  // monthly snapshot in financeMonthActuals. Future months have neither, so
  // they show budget only.
  const allTxns = financeLabeledTxns();
  const monthKey = financeViewMonth;
  const isCurrentMonth = monthKey === financeCurrentMonthKey();
  const storedMonths = (state.financeMonthActuals && typeof state.financeMonthActuals === "object") ? state.financeMonthActuals : {};
  const storedThis = storedMonths[monthKey];
  const haveLive = Boolean(financeLive?.accounts?.length);
  const liveCoversMonth = haveLive && allTxns.some((t) => (t.posted || "").slice(0, 7) === monthKey);
  // Current month always reads live (freshest); other months prefer the saved
  // snapshot, but still use live txns if they happen to reach into that month.
  const useLive = haveLive && (isCurrentMonth || (!storedThis && liveCoversMonth));
  const showActuals = Boolean(financeLinkStatus?.connected && (useLive || storedThis));
  const catActuals = new Map();
  const incomeByKey = new Map();
  let incomeActual = 0;
  if (useLive) {
    for (const t of allTxns) {
      if (!t.label || (t.posted || "").slice(0, 7) !== monthKey) continue;
      for (const p of financeTxnPortions(t)) {
        if (p.label === "income" || p.label.startsWith("income:")) {
          incomeActual += p.amount;
          incomeByKey.set(p.label, (incomeByKey.get(p.label) || 0) + p.amount);
        } else if (p.label.startsWith("cat:")) {
          const k = p.label.slice(4); // "<groupId>:<categoryId>"
          catActuals.set(k, (catActuals.get(k) || 0) + p.amount);
        }
      }
    }
  } else if (storedThis) {
    for (const [k, v] of Object.entries(storedThis.cats || {})) catActuals.set(k, Number(v) || 0);
    for (const [k, v] of Object.entries(storedThis.incomeBy || {})) incomeByKey.set(k, Number(v) || 0);
    incomeActual = Number(storedThis.income) || 0;
  }
  const catActual = (g, c) => catActuals.get(`${g.id}:${c.id}`) || 0;
  // Money out with no category in the viewed month: what every total leaves out.
  const uncatByMonth = financeUncategorizedByMonth(allTxns);
  const uncatThis = uncatByMonth.get(monthKey) || { spend: 0, count: 0 };
  const skippedMerchants = Object.values((state.financeLabelSkips && typeof state.financeLabelSkips === "object") ? state.financeLabelSkips : {}).filter(financeMerchantSkipped).length;
  // A past month shows its saved totals. When stored history covers the whole
  // month and adds up differently (something was categorized later), offer to
  // update the saved totals. Never automatic: saved history only changes by hand.
  let staleSaved = null;
  const closedThis = financeMonthClosed(monthKey);
  if (!isCurrentMonth && !closedThis && storedThis && !storedThis.rebuilt && haveLive && financeStoreActive() && financeTxnsCoverMonth(allTxns, monthKey, financeCurrentMonthKey())) {
    const fresh = financeMonthEntry(allTxns, monthKey, financeTxnPortions);
    if (!financeMonthEntriesMatch(storedThis, fresh)) staleSaved = { saved: financeMonthEntryTotals(storedThis), now: financeMonthEntryTotals(fresh) };
  }
  // Per-category charges this month, for the "at this rate" projection: a known
  // bill or a rent-sized payment counts once instead of being extrapolated.
  const recurringKeys = new Set((state.financeRecurring || []).filter((r) => r.active !== false && r.merchantKey).map((r) => r.merchantKey));
  const catCharges = new Map();
  if (isCurrentMonth && useLive) {
    for (const t of allTxns) {
      if (!t.label || (t.posted || "").slice(0, 7) !== monthKey) continue;
      const merchantKey = financeMerchantKey(t.description || "");
      for (const p of financeTxnPortions(t)) {
        if (!p.label.startsWith("cat:")) continue;
        const k = p.label.slice(4);
        if (!catCharges.has(k)) catCharges.set(k, []);
        catCharges.get(k).push({ amount: p.amount, merchantKey });
      }
    }
  }
  const prevMonthKey = monthKeyOffset(monthKey, -1);
  const lastMo = storedMonths[prevMonthKey];
  const lastMoGroupActual = (g) => lastMo?.cats
    ? g.categories.reduce((s, c) => s + (Number(lastMo.cats[`${g.id}:${c.id}`]) || 0), 0)
    : null;

  const finItemRow = (scope, it) => `
    <div class="fin-item-row">
      <input class="fin-item-name" type="text" value="${escapeHtml(it.name)}" data-fin-edit="item-name" data-scope="${scope}" data-id="${it.id}" placeholder="Name" />
      <input class="fin-item-amount" type="text" inputmode="decimal" value="${escapeHtml(String(it.amount || 0))}" data-fin-edit="item-amount" data-scope="${scope}" data-id="${it.id}" />
      <button class="icon-btn fin-del-btn" type="button" data-fin-action="delete-item" data-scope="${scope}" data-id="${it.id}" title="Delete" aria-label="Delete line">&times;</button>
    </div>`;

  const cardHead = (cardId, title, total) => `
    <div class="fin-card-head" data-fin-action="toggle-expand" data-id="${cardId}" role="button" tabindex="0" aria-expanded="${financeExpanded.has(cardId)}">
      <h3>${escapeHtml(title)}</h3>
      <span class="fin-card-total">${total}</span>
      <span class="fin-card-caret">${financeExpanded.has(cardId) ? "▴" : "▾"}</span>
    </div>`;

  const incomeOpen = financeExpanded.has("card:income");
  // Income detail (people + scenarios). Header-less: it renders under the
  // clickable Income KPI inside the Monthly budget card, which is its heading.
  const incomeBreakdown = `
    <div class="fin-card fin-income-detail" data-fin-card="income">
      ${(state.financePeople || []).map((p) => {
        const active = financeActiveIncome(p);
        const open = financeExpanded.has(p.id);
        const got = incomeByKey.get(`income:${p.id}`) || 0;
        const freq = active?.payFrequency || "monthly";
        const net = scenarioMonthlyIncome(active, financeViewMonth);
        const ded = scenarioMonthlyDeductions(active, financeViewMonth);
        const paydays = active ? scenarioPeriodsInMonth(active, financeViewMonth) : 0;
        // Show the paycheck count (so a 3-check month reads) and any deductions.
        const cadenceHint = [
          freq !== "monthly" ? `${paydays} check${paydays === 1 ? "" : "s"}` : "",
          ded ? `− ${formatFinMoney(ded)} ded` : ""
        ].filter(Boolean).join(" · ");
        return `
        <div class="fin-person">
          <div class="fin-person-row">
            <span class="fin-person-name">${escapeHtml(p.name)}</span>
            <select class="fin-scenario-select" data-fin-edit="active-scenario" data-person="${p.id}">
              ${p.scenarios.map((s) => `<option value="${s.id}" ${s.id === (active?.id || "") ? "selected" : ""}>${escapeHtml(s.label)}</option>`).join("")}
            </select>
            ${showActuals && got ? `<span class="fin-cat-actual" title="Received this month">${formatFinMoney(got)}</span><span class="fin-of">/</span>` : ""}
            ${cadenceHint ? `<span class="fin-payday-hint" title="${paydays} payday${paydays === 1 ? "" : "s"} this month">${escapeHtml(cadenceHint)}</span>` : ""}
            <span class="fin-person-amount" title="Take-home (net) this month">${formatFinMoney(net)}</span>
            <button class="icon-btn fin-expand-btn" type="button" data-fin-action="toggle-expand" data-id="${p.id}" title="Edit scenarios" aria-label="Edit scenarios for ${escapeHtml(p.name)}">${open ? "▴" : "▾"}</button>
          </div>
          ${open ? `
          <div class="fin-person-editor">
            ${p.scenarios.map((s) => {
              const sf = s.payFrequency || "monthly";
              return `
              <div class="fin-item-row">
                <input class="fin-item-name" type="text" value="${escapeHtml(s.label)}" data-fin-edit="scenario-label" data-person="${p.id}" data-id="${s.id}" placeholder="Scenario" />
                <input class="fin-item-amount" type="text" inputmode="decimal" value="${escapeHtml(String(s.amount || 0))}" data-fin-edit="scenario-amount" data-person="${p.id}" data-id="${s.id}" title="Gross ${sf === "monthly" ? "per month" : "per paycheck"} (before deductions)" />
                <button class="icon-btn fin-del-btn" type="button" data-fin-action="delete-scenario" data-person="${p.id}" data-id="${s.id}" title="Delete scenario" aria-label="Delete scenario">&times;</button>
              </div>
              <div class="fin-item-row fin-pay-schedule">
                <select class="fin-scenario-select" data-fin-edit="scenario-frequency" data-person="${p.id}" data-id="${s.id}" aria-label="Pay frequency">
                  <option value="monthly" ${sf === "monthly" ? "selected" : ""}>Monthly total</option>
                  <option value="biweekly" ${sf === "biweekly" ? "selected" : ""}>Every 2 weeks / paycheck</option>
                  <option value="weekly" ${sf === "weekly" ? "selected" : ""}>Weekly / paycheck</option>
                </select>
                ${sf !== "monthly" ? `<input type="date" class="fin-item-name fin-pay-anchor" data-fin-edit="scenario-anchor" data-person="${p.id}" data-id="${s.id}" value="${escapeHtml(s.payAnchor || "")}" title="A recent payday (anchors the cadence)" aria-label="A recent payday date" />` : ""}
              </div>
              ${sf !== "monthly" && !s.payAnchor ? `<div class="fin-item-note">Set a recent payday date to count paychecks per month.</div>` : ""}
              <div class="fin-deductions">
                <div class="fin-subhead">Pre-deposit deductions (per ${sf === "monthly" ? "month" : "paycheck"})</div>
                ${(s.deductions || []).map((d) => `
                <div class="fin-item-row fin-deduction-row">
                  <input class="fin-item-name" type="text" value="${escapeHtml(d.label)}" data-fin-edit="deduction-label" data-person="${p.id}" data-scenario="${s.id}" data-id="${d.id}" placeholder="e.g. Dental Insurance" />
                  <input class="fin-item-amount" type="text" inputmode="decimal" value="${escapeHtml(String(d.amount || 0))}" data-fin-edit="deduction-amount" data-person="${p.id}" data-scenario="${s.id}" data-id="${d.id}" />
                  <button class="icon-btn fin-del-btn" type="button" data-fin-action="delete-deduction" data-person="${p.id}" data-scenario="${s.id}" data-id="${d.id}" title="Delete deduction" aria-label="Delete deduction">&times;</button>
                </div>`).join("")}
                <button class="secondary-btn fin-add-btn" type="button" data-fin-action="add-deduction" data-person="${p.id}" data-scenario="${s.id}">+ Deduction</button>
                ${(s.deductions || []).length ? `<div class="fin-item-note">This month: gross ${formatFinMoney(scenarioMonthlyGross(s, financeViewMonth))} − deductions ${formatFinMoney(scenarioMonthlyDeductions(s, financeViewMonth))} = take-home <b>${formatFinMoney(scenarioMonthlyIncome(s, financeViewMonth))}</b></div>` : ""}
              </div>
              ${s.note ? `<div class="fin-item-note">${escapeHtml(s.note)}</div>` : ""}`;
            }).join("")}
            <button class="secondary-btn fin-add-btn" type="button" data-fin-action="add-scenario" data-person="${p.id}">+ Scenario</button>
            <button class="secondary-btn fin-add-btn fin-danger" type="button" data-fin-action="delete-person" data-person="${p.id}">Remove ${escapeHtml(p.name)}</button>
          </div>` : ""}
        </div>`;
      }).join("") || `<div class="empty-state">No income sources yet.</div>`}
      ${(() => {
        const lines = financeDeductionLines(financeViewMonth);
        if (!lines.length) return "";
        const total = lines.reduce((s, d) => s + d.monthly, 0);
        return `
        <div class="fin-deductions-summary">
          <div class="fin-subhead">Paycheck deductions (pre-deposit) · ${formatFinMoney(total)}</div>
          ${lines.map((d) => `<div class="fin-item-row fin-recap-row"><span class="fin-acct-name">${escapeHtml(d.person)}${d.person ? " · " : ""}${escapeHtml(d.label)}${d.periods !== 1 ? ` <small>(${d.periods}×)</small>` : ""}</span><span class="fin-live-bal">${formatFinMoney(d.monthly)}</span></div>`).join("")}
          <p class="fin-hint">Taken out before the money reaches your account — shown so you can see what you pay, but not counted in Budgeted (that would double-count it).</p>
        </div>`;
      })()}
      <button class="secondary-btn fin-add-btn" type="button" data-fin-action="add-person">+ Person</button>
    </div>`;

  // Budget-vs-actual bar + optional pace note ("~$X over" for the current month).
  const bNow = new Date();
  const bDaysInMonth = new Date(bNow.getFullYear(), bNow.getMonth() + 1, 0).getDate();
  const bDayOfMonth = bNow.getDate();
  const budgetBar = (actual, budget) => {
    if (!(budget > 0)) return "";
    const pctb = Math.min(100, Math.round((Math.max(0, actual) / budget) * 100));
    return `<div class="fin-budget-bar"><i class="${actual > budget ? "is-over" : ""}" style="width:${pctb}%"></i></div>`;
  };
  const projectedFor = (key, budget) => financeProjectedSpend(catCharges.get(key) || [], {
    budget, dayOfMonth: bDayOfMonth, daysInMonth: bDaysInMonth, isRecurring: (c) => recurringKeys.has(c.merchantKey),
  }).projected;
  const budgetPace = (actual, budget, key) => {
    if (!isCurrentMonth || !showActuals || !(budget > 0) || !(actual > 0) || bDayOfMonth < 3) return "";
    const projected = projectedFor(key, budget);
    const over = projected - budget;
    if (over > Math.max(1, budget * 0.03)) return `<span class="fin-budget-pace is-over">~${formatFinMoney(over)} over by month-end</span>`;
    if (actual > budget) return `<span class="fin-budget-pace is-over">over budget</span>`;
    return "";
  };

  // Budget-pace rollup: the same "at this rate" math as budgetPace() above, but
  // surfaced as its own card so which categories are heading over budget is
  // visible at a glance — previously this only showed up once a category's
  // group was expanded, one at a time.
  const paceCategories = [];
  if (isCurrentMonth && showActuals && bDayOfMonth >= 3) {
    for (const g of (state.financeBudgetGroups || [])) {
      for (const c of (g.categories || [])) {
        const budget = financeCategoryTotal(c);
        const actual = catActual(g, c);
        if (!(budget > 0) || !(actual > 0)) continue;
        const projected = projectedFor(`${g.id}:${c.id}`, budget);
        const over = projected - budget;
        if (over > Math.max(1, budget * 0.03)) paceCategories.push({ group: g.label, name: c.name, over });
      }
    }
    paceCategories.sort((a, b) => b.over - a.over);
  }
  const budgetPaceCard = paceCategories.length ? `
    <div class="fin-card fin-budget-pace-card">
      <div class="fin-subhead fin-accounts-title">On pace to go over this month</div>
      ${paceCategories.slice(0, 6).map((p) => `
        <div class="fin-pace-row">
          <span class="fin-pace-name">${escapeHtml(p.name)}<span class="fin-of"> · ${escapeHtml(p.group)}</span></span>
          <span class="fin-pace-amt is-over">~${formatFinMoney(p.over)} over by month-end</span>
        </div>`).join("")}
      ${paceCategories.length > 6 ? `<div class="fin-hint">+ ${paceCategories.length - 6} more ${paceCategories.length - 6 === 1 ? "category" : "categories"} pacing over.</div>` : ""}
    </div>` : "";

  // Budget groups: default-open on the Budget tab so category numbers are visible
  // without drilling (a "fold:" key optionally collapses a group). Each category
  // shows a budget-vs-actual bar; tapping it opens the line-item editor.
  const budgetSearchActive = Boolean(financeBudgetSearch.trim());
  const groupCards = (state.financeBudgetGroups || []).map((g) => {
    const total = financeGroupTotal(g);
    const pct = income > 0 ? (total / income) * 100 : 0;
    // Accordion: collapsed by default, one open at a time; a search opens all.
    const open = budgetSearchActive || financeBudgetOpenGroup === g.id;
    const gActual = g.categories.reduce((s, c) => s + catActual(g, c), 0);
    const headTotal = showActuals
      ? `<span class="fin-cat-actual${gActual > total ? " is-over" : ""}">${formatFinMoney(gActual)}</span> <span class="fin-of">of</span> ${formatFinMoney(total)}`
      : formatFinMoney(total);
    return `
    <div class="fin-card" data-fin-card="group">
      <div class="fin-card-head fin-group-head" data-fin-action="fin-budget-group" data-id="${g.id}" role="button" tabindex="0" aria-expanded="${open}">
        <h3>${escapeHtml(g.label)}</h3>
        <span class="fin-card-total">${headTotal}</span>
        <span class="fin-card-caret">${open ? "▴" : "▾"}</span>
      </div>
      ${showActuals ? budgetBar(gActual, total) : ""}
      ${!open ? "" : `
      <div class="fin-group-detail">
        <span class="fin-group-pct">${income > 0 ? `${pct.toFixed(1)}% of income` : "% of income shows once income is set"}${showActuals && lastMoGroupActual(g) !== null ? ` · last mo ${formatFinMoney(lastMoGroupActual(g))}` : ""}</span>
        <label class="fin-group-ideal">Ideal <input type="number" min="0" max="100" step="1" value="${g.idealPct}" data-fin-edit="group-ideal" data-id="${g.id}" aria-label="Ideal percent of income for ${escapeHtml(g.label)}" /> %</label>
      </div>
      ${g.categories.map((c) => {
        const open = financeExpanded.has(c.id);
        const scope = `cat:${g.id}:${c.id}`;
        const pick = c.mode === "pick";
        const activeItem = financeCategoryActiveItem(c);
        const budget = financeCategoryTotal(c);
        const actual = catActual(g, c);
        const actualHtml = showActuals
          ? `<span class="fin-cat-actual${actual > budget ? " is-over" : ""}">${formatFinMoney(actual)}</span><span class="fin-of">/</span>`
          : "";
        const rowHtml = pick ? `
          <div class="fin-category-row fin-category-row--pick">
            <button class="fin-category-pick-expand" type="button" data-fin-action="toggle-expand" data-id="${c.id}">
              <span class="fin-category-name">${escapeHtml(c.name)}</span>
            </button>
            <select class="fin-scenario-select" data-fin-edit="category-active" data-scope="${scope}" aria-label="${escapeHtml(c.name)} option">
              ${c.items.map((it) => `<option value="${it.id}" ${it.id === (activeItem?.id || "") ? "selected" : ""}>${escapeHtml(it.name || "(unnamed)")}</option>`).join("")}
            </select>
            ${actualHtml}<span class="fin-category-total">${formatFinMoney(budget)}</span>
            <button class="fin-category-pick-expand fin-category-caret" type="button" data-fin-action="toggle-expand" data-id="${c.id}" aria-label="Edit ${escapeHtml(c.name)} options">${open ? "▴" : "▾"}</button>
          </div>` : `
          <button class="fin-category-row" type="button" data-fin-action="toggle-expand" data-id="${c.id}">
            <span class="fin-category-name">${escapeHtml(c.name)}</span>
            ${actualHtml}<span class="fin-category-total">${formatFinMoney(budget)}</span>
            <span class="fin-category-caret">${open ? "▴" : "▾"}</span>
          </button>`;
        return `
        <div class="fin-category" data-fin-cat-name="${escapeHtml((c.name || "").toLowerCase())}">
          ${rowHtml}
          ${showActuals ? budgetBar(actual, budget) : ""}
          ${budgetPace(actual, budget, `${g.id}:${c.id}`)}
          ${open ? `
          <div class="fin-category-items">
            ${(() => {
              const avg = financeCategoryHistoryAvg(g.id, c.id);
              if (avg == null || (budget && Math.abs(avg - budget) <= Math.max(1, budget * 0.02))) return "";
              return `<div class="fin-cat-history">
                <span class="fin-cat-history-label">3-mo avg <b>${formatFinMoney(avg)}</b>${budget ? ` · budget ${formatFinMoney(budget)}` : ""}</span>
                <button class="secondary-btn fin-add-btn fin-set-avg-btn" type="button" data-fin-action="set-cat-budget" data-group="${g.id}" data-id="${c.id}" data-amount="${avg}">Set to avg</button>
              </div>`;
            })()}
            ${c.items.map((it) => finItemRow(scope, it)).join("")}
            <div class="fin-item-row fin-item-row--tools">
              <button class="secondary-btn fin-add-btn" type="button" data-fin-action="add-item" data-scope="${scope}">+ ${pick ? "Option" : "Line"}</button>
              <label class="fin-mode-toggle">
                <input type="checkbox" class="live-toggle" data-fin-edit="category-mode" data-scope="${scope}" ${pick ? "checked" : ""} />
                <span>Pick one</span>
              </label>
              <button class="secondary-btn fin-add-btn fin-danger" type="button" data-fin-action="delete-category" data-group="${g.id}" data-id="${c.id}">Delete category</button>
            </div>
          </div>` : ""}
        </div>`;
      }).join("")}
      <button class="secondary-btn fin-add-btn" type="button" data-fin-action="add-category" data-group="${g.id}">+ Category</button>`}
    </div>`;
  }).join("");

  const personalOpen = financeExpanded.has("card:personal");
  const personalFree = (state.financePersonal || []).reduce((s, p) => s + financeItemsTotal(p.incomeItems) - financeItemsTotal(p.expenseItems), 0);
  const personalCard = `
    <div class="fin-card" data-fin-card="personal">
      ${cardHead("card:personal", "Allowances", `${formatFinMoney(personalFree)}/mo free`)}
      ${!personalOpen ? "" : (state.financePersonal || []).map((p) => {
        const inc = financeItemsTotal(p.incomeItems);
        const exp = financeItemsTotal(p.expenseItems);
        return `
        <div class="fin-personal-block">
          <div class="fin-person-row">
            <span class="fin-person-name">${escapeHtml(p.person)}</span>
            <span class="fin-personal-flow${inc - exp < 0 ? " is-neg" : ""}">${formatFinMoney(inc - exp)}/mo free</span>
          </div>
          <div class="fin-personal-cols">
            <div>
              <div class="fin-subhead">Income · ${formatFinMoney(inc)}</div>
              ${p.incomeItems.map((it) => finItemRow(`pinc:${p.id}`, it)).join("")}
              <button class="secondary-btn fin-add-btn" type="button" data-fin-action="add-item" data-scope="pinc:${p.id}">+ Line</button>
            </div>
            <div>
              <div class="fin-subhead">Expenses · ${formatFinMoney(exp)}</div>
              ${p.expenseItems.map((it) => finItemRow(`pexp:${p.id}`, it)).join("")}
              <button class="secondary-btn fin-add-btn" type="button" data-fin-action="add-item" data-scope="pexp:${p.id}">+ Line</button>
            </div>
          </div>
        </div>`;
      }).join("") || `<div class="empty-state">No personal budgets yet.</div>`}
      ${!personalOpen ? "" : `<button class="secondary-btn fin-add-btn" type="button" data-fin-action="add-personal">+ Personal budget</button>`}
    </div>`;

  // Owner labels: the explicit list (add/rename/delete) unioned with any
  // owner strings still present on accounts, so nothing ever disappears.
  const owners = [...new Set([
    ...(Array.isArray(state.financeAccountLabels) ? state.financeAccountLabels : []),
    ...(state.financeAccounts || []).map((a) => a.owner || "Other"),
  ])];
  const liveById = new Map((financeLive?.accounts || []).map((a) => [a.id, a]));
  const linkedIds = new Set((state.financeAccounts || []).map((a) => a.linkedId).filter(Boolean));
  const unlinkedLive = (financeLive?.accounts || []).filter((a) => !linkedIds.has(a.id));

  // Net worth: live balances for linked accounts + manual balances elsewhere
  let netWorth = null, nwAssets = 0, nwLiabilities = 0;
  {
    let sum = 0, any = false;
    for (const a of (state.financeAccounts || [])) {
      const bal = financeAccountBalance(a, liveById);
      if (bal !== null) { sum += bal; any = true; if (bal >= 0) nwAssets += bal; else nwLiabilities += -bal; }
    }
    if (any) netWorth = sum;
  }

  // Top-of-page savings snapshot. Each card sums the accounts the user picked
  // for it (or, until they pick, the accounts of the matching kind).
  const cashIds = financeCardAccountIds("cash");
  const emergencyIds = financeCardAccountIds("emergency");
  const retirementIds = financeCardAccountIds("retirement");
  const cashOnHand = financeSumByAccountIds(cashIds, liveById);
  const retirementTotal = financeSumByAccountIds(retirementIds, liveById);
  const investmentTotal = financeSumByKind("investment", liveById);
  const debtTotal = financeSumByKind("debt", liveById);
  const needsGroup = (state.financeBudgetGroups || []).find((g) => g.id === "fin-group-needs")
    || (state.financeBudgetGroups || []).find((g) => /needs/i.test(g.label || ""));
  const monthlyNeeds = needsGroup ? financeGroupTotal(needsGroup) : 0;
  const emergencyMonths = Number(state.financeEmergencyMonths) > 0 ? Number(state.financeEmergencyMonths) : 3;
  const emergencyTarget = monthlyNeeds * emergencyMonths;
  const emergencyHave = financeSumByAccountIds(emergencyIds, liveById) || 0;

  // Retirement progress toward an age-based multiple of annual income
  // (configured right in the card's dropdown). No config → target is unknown.
  // Birth year: an explicit finance override wins; otherwise auto-fill from the
  // profile birthday (dob) so the retirement target works without re-entering
  // it. Clearing the card's input drops the override and falls back here again.
  const profileDob = getCurrentProfileMember()?.dob || "";
  const profileBirthYear = (() => {
    const y = profileDob ? Number(String(profileDob).slice(0, 4)) : NaN;
    return (y >= 1900 && y <= new Date().getFullYear()) ? y : null;
  })();
  const retBirthYear = Number(state.financeBirthYear) || profileBirthYear;
  const retBirthYearFromProfile = !state.financeBirthYear && profileBirthYear;
  const retAge = retBirthYear ? (new Date().getFullYear() - retBirthYear) : null;
  const retIncome = Number(state.financeAnnualIncome) > 0 ? Number(state.financeAnnualIncome) : 0;
  const retMultiple = retAge !== null ? retirementTargetMultiple(retAge) : null;
  const retTarget = (retMultiple !== null && retIncome > 0) ? retIncome * retMultiple : 0;
  const retHave = retirementTotal || 0;
  const retConfigured = retTarget > 0;

  // A "which accounts feed this card" editor, shown when the card is expanded
  // via its ▾ caret. The included accounts appear as removable rows; a dropdown
  // + "+" button adds one more at a time. Making any pick materializes the set.
  const savingsAccountEditor = (card, activeIds) => {
    const accts = state.financeAccounts || [];
    if (!accts.length) return `<p class="fin-hint">Add accounts on the Accounts tab first (⋯ › Edit accounts).</p>`;
    const byId = new Map(accts.map((a) => [a.id, a]));
    const active = activeIds.filter((id) => byId.has(id));
    const remaining = accts.filter((a) => !active.includes(a.id));
    const rows = active.map((id) => {
      const a = byId.get(id);
      const bal = financeAccountBalance(a, liveById);
      return `
        <div class="fin-savings-acct">
          <span class="fin-savings-acct-name">${escapeHtml(a.name || "Untitled")}</span>
          <span class="fin-savings-acct-bal${(bal || 0) < 0 ? " is-neg" : ""}">${bal === null ? "—" : formatFinMoney(bal)}</span>
          <button class="fin-savings-acct-rm" type="button" data-fin-action="remove-card-account" data-card="${card}" data-id="${escapeHtml(a.id)}" aria-label="Remove ${escapeHtml(a.name || "account")}">×</button>
        </div>`;
    }).join("");
    const adder = remaining.length ? `
      <div class="fin-savings-add">
        <select class="fin-savings-add-select" data-card-add="${card}" aria-label="Choose an account to add">
          ${remaining.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name || "Untitled")}</option>`).join("")}
        </select>
        <button class="fin-savings-add-btn" type="button" data-fin-action="add-card-account" data-card="${card}" aria-label="Add the selected account">+</button>
      </div>` : `<p class="fin-hint">Every account is already included.</p>`;
    return `<div class="fin-savings-accts">${rows || `<p class="fin-hint">None selected yet — add one below.</p>`}</div>${adder}`;
  };
  const savingsCaret = (id) => `<button class="fin-savings-caret" type="button" data-fin-action="toggle-expand" data-id="${id}" aria-expanded="${financeExpanded.has(id)}" aria-label="Show details">${financeExpanded.has(id) ? "▴" : "▾"}</button>`;
  // "$have / $target" (target omitted for cash-on-hand, which has no goal).
  const savingsValue = (have, target, isNull) => isNull
    ? `<div class="fin-savings-value">—</div>`
    : `<div class="fin-savings-value${have < 0 ? " is-neg" : ""}">${formatFinMoney(have)}${target != null ? `<span class="fin-savings-goal"> / ${formatFinMoney(target)}</span>` : ""}</div>`;

  const cashOpen = financeExpanded.has("savings:cash");
  const emergencyOpen = financeExpanded.has("savings:emergency");
  const retirementOpen = financeExpanded.has("savings:retirement");
  const savingsRow = !(state.financeAccounts || []).length ? "" : `
    <div class="fin-savings-row">
      <div class="fin-savings-card">
        <div class="fin-savings-head">
          <span class="fin-savings-label">Cash on hand</span>
          ${savingsCaret("savings:cash")}
        </div>
        ${savingsValue(cashOnHand || 0, null, cashOnHand === null)}
        ${cashOpen ? `<div class="fin-savings-editor">
          <p class="fin-hint">Accounts counted as cash on hand.</p>
          ${savingsAccountEditor("cash", cashIds)}
        </div>` : ""}
      </div>
      <div class="fin-savings-card fin-savings-emergency">
        <div class="fin-savings-head">
          <span class="fin-savings-label">Emergency savings</span>
          ${savingsCaret("savings:emergency")}
        </div>
        ${savingsValue(emergencyHave, emergencyTarget > 0 ? emergencyTarget : null, false)}
        ${emergencyOpen ? `<div class="fin-savings-editor">
          <div class="fin-savings-fields">
            <label class="fin-savings-field">
              <span>Months of Needs to cover</span>
              <input type="number" min="1" max="24" step="1" inputmode="numeric" value="${emergencyMonths}" data-fin-edit="emergency-months" />
            </label>
          </div>
          <p class="fin-hint">Target = ${emergencyMonths} month${emergencyMonths === 1 ? "" : "s"} of Needs${monthlyNeeds > 0 ? ` (${formatFinMoney(monthlyNeeds)}/mo)` : ""}${emergencyTarget > 0 ? ` = ${formatFinMoney(emergencyTarget)}` : ""}.</p>
          <p class="fin-hint">Accounts counted as emergency savings.</p>
          ${savingsAccountEditor("emergency", emergencyIds)}
        </div>` : ""}
      </div>
      <div class="fin-savings-card fin-savings-retirement">
        <div class="fin-savings-head">
          <span class="fin-savings-label">Retirement savings</span>
          ${savingsCaret("savings:retirement")}
        </div>
        ${savingsValue(retHave, retConfigured ? retTarget : null, retirementTotal === null && !retConfigured)}
        ${retirementOpen ? `<div class="fin-savings-editor">
          <div class="fin-savings-fields">
            <label class="fin-savings-field">
              <span>Birth year</span>
              <input type="number" min="1900" max="${new Date().getFullYear()}" step="1" placeholder="e.g. 1988" value="${retBirthYear || ""}" data-fin-edit="ret-birth-year" />
              ${retBirthYearFromProfile ? `<span class="fin-hint">From your profile birthday</span>` : ""}
            </label>
            <label class="fin-savings-field">
              <span>Annual income</span>
              <input type="number" min="0" step="1000" placeholder="e.g. 90000" value="${retIncome || ""}" data-fin-edit="ret-annual-income" />
            </label>
          </div>
          <p class="fin-hint">${retAge !== null ? `At age ${retAge}, the benchmark is ${retMultiple.toFixed(1)}× income${retConfigured ? ` = ${formatFinMoney(retTarget)}` : ""} (Fidelity's guideposts: 1× by 30, 3× by 40, 6× by 50, 10× by 67).` : "Add your birth year and income for an age-based target."}</p>
          <p class="fin-hint">Accounts counted as retirement.</p>
          ${savingsAccountEditor("retirement", retirementIds)}
        </div>` : ""}
      </div>
    </div>`;


  const f = financeTxnFilter;
  // Trim only at point-of-use so live typing keeps spaces (f.q holds the raw box
  // value, which stays the <input> value across the per-keystroke re-render).
  const query = (f.q || "").trim().toLowerCase();
  // Keep the ledger to the viewed month: in August you see August's charges, and
  // paging to July shows July's (and only July's), not a rolling 45-day blur.
  const monthTxns = allTxns.filter((t) => (t.posted || "").slice(0, 7) === monthKey);
  // A search looks across the WHOLE loaded window (~45 days), not just the viewed
  // month — otherwise searching in September silently can't find an August charge,
  // which reads as "it's gone." No query = the viewed month's ledger as before.
  // A date range likewise spans everything loaded, ignoring the month pager.
  const hasRange = Boolean(f.from || f.to);
  // Receipts with no bank charge yet are purchases of their own (Luke, 2026-11-23;
  // counted from 2026-11-29, finance-evidence.js): the ones waiting for the bank
  // are already in allTxns; these are the ones the bank never matched in time,
  // shown but counted nowhere until answered (Paid cash / Not a purchase).
  const receiptRows = financeReceiptOnlyRows();
  const receiptMonthRows = receiptRows.filter((t) => (t.posted || "").slice(0, 7) === monthKey);
  let shownTxns = (query || hasRange || f.merchant ? [...allTxns, ...receiptRows] : [...monthTxns, ...receiptMonthRows])
    .sort((x, y) => (y.posted || "").localeCompare(x.posted || "")); // receipt rows slot in by date
  if (f.merchant) shownTxns = shownTxns.filter((t) => financeMerchantFilterKey(t.description || "") === f.merchant);
  if (f.from) shownTxns = shownTxns.filter((t) => (t.posted || "").slice(0, 10) >= f.from);
  if (f.to) shownTxns = shownTxns.filter((t) => (t.posted || "").slice(0, 10) && (t.posted || "").slice(0, 10) <= f.to);
  if (query) shownTxns = shownTxns.filter((t) => `${t.description || ""} ${t.displayName || ""}`.toLowerCase().includes(query));
  if (f.account) shownTxns = shownTxns.filter((t) => t.accountId === f.account);
  if (f.kind) shownTxns = shownTxns.filter((t) => !t.stale); // receipts never matched count nowhere, so no category filter finds them
  if (f.kind === "unlabeled") shownTxns = shownTxns.filter((t) => !t.label);
  else if (f.kind === "auto") shownTxns = shownTxns.filter((t) => t.labelSource === "auto");
  else if (f.kind === "split") shownTxns = shownTxns.filter((t) => t.label === "split");
  else if (f.kind === "mgmt") shownTxns = shownTxns.filter((t) => t.label === "mgmt");
  else if (f.kind === "income") shownTxns = shownTxns.filter((t) => t.label === "income" || (t.label || "").startsWith("income:"));
  else if (f.kind.startsWith("group:")) shownTxns = shownTxns.filter((t) => (t.label || "").startsWith(`cat:${f.kind.slice(6)}:`) || (t.label === "split" && (t.split || []).some((p) => (p.label || "").startsWith(`cat:${f.kind.slice(6)}:`))));
  else if (f.kind.startsWith("cat:")) shownTxns = shownTxns.filter((t) => t.label === f.kind || (t.label === "split" && (t.split || []).some((p) => p.label === f.kind)));
  if (f.sort === "label") {
    shownTxns.sort((x, y) => {
      const lx = x.label ? financeTxnLabelName(x.label) : "￿", ly = y.label ? financeTxnLabelName(y.label) : "￿";
      return lx.localeCompare(ly) || (y.posted || "").localeCompare(x.posted || "");
    });
  } else if (f.sort === "account") {
    shownTxns.sort((x, y) => (x.account || "").localeCompare(y.account || "") || (y.posted || "").localeCompare(x.posted || ""));
  }
  const FIN_TXN_LIST_CAP = 60; // keep the default render light; "Show all" lifts it
  const txnsTruncated = !financeTxnListExpanded && shownTxns.length > FIN_TXN_LIST_CAP;
  const txns = financeTxnListExpanded ? shownTxns : shownTxns.slice(0, FIN_TXN_LIST_CAP);
  const needsLabelGroups = financeUnlabeledByMerchant(allTxns); // one row per merchant, not one per repeat charge
  const unlabeledTxnCount = monthTxns.filter((t) => !t.label).length; // to-label count for the viewed month
  const recAlerts = financeRecurringAlerts();
  // "Scan receipt" — a phone with a receipt on its screen (torn bottom, logo,
  // line items), drawn in the app's stroke-icon style (currentColor, no fill)
  // to match the bell/other icons rather than a raw 📷 emoji.
  const scanReceiptSvg = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="1.5" width="14" height="21" rx="2.5"/><path d="M9 4h4"/><path d="M10 20h2"/><path d="M7.5 7H14.5V15l-1 1-1-1-1 1-1-1-1 1-1-1-1 1V7Z"/><circle cx="9.4" cy="9.3" r="1.1"/><path d="M11.4 9.3h3M8 11.7h3.2M12.3 11.7h2M8 13.4h3.2M12.3 13.4h2"/></svg>`;
  const txnSelect = (t) => {
    const isSplit = t.label === "split";
    const placeholder = isSplit ? `Split (${(t.split || []).length})` : t.labelSource === "auto" ? `auto: ${escapeHtml(financeTxnLabelName(t.label))}` : "label…";
    return `
    <select class="fin-txn-label${!t.label ? " is-unlabeled" : t.labelSource === "auto" ? " is-auto" : ""}" data-fin-edit="txn-label" data-id="${escapeHtml(t.id)}" data-desc="${escapeHtml(t.description)}" aria-label="Budget label for ${escapeHtml(t.displayName)}">
      <option value="" ${t.labelSource !== "manual" || isSplit ? "selected" : ""}>${placeholder}</option>
      ${financeTxnLabelOptionsHtml(t.labelSource === "manual" && !isSplit ? t.label : "")}
      ${(t.amount || 0) < 0 ? `<option value="__split__">Split…</option>` : ""}
    </select>`;
  };
  const splitEditorHtml = (t) => {
    const total = Math.abs(t.amount || 0);
    const assigned = financeSplitDraft.portions.reduce((s, p) => s + (parseFinAmount(p.amount) || 0), 0);
    const remaining = Math.round((total - assigned) * 100) / 100;
    const ok = Math.abs(remaining) <= 0.02 && financeSplitDraft.portions.some((p) => p.label && parseFinAmount(p.amount) > 0);
    const receipt = financeReceiptForTxn(t);
    const pctAssigned = total > 0 ? Math.min(100, Math.round((assigned / total) * 100)) : 0;
    const over = assigned - total > 0.02;
    const balanced = Math.abs(remaining) <= 0.02;
    return `
    <div class="fin-split-editor fin-split-card">
      <div class="fin-split-head"><span class="fin-split-title">Split ${formatFinMoney(total)}</span><span class="fin-hint">${escapeHtml(t.displayName)}</span></div>
      <div class="fin-split-scan-row">
        ${receipt ? `<button class="fin-txn-act" type="button" data-fin-action="split-prefill" data-id="${escapeHtml(t.id)}"><span>${receipt.source === "email" ? "📧 Use email receipt" : "🧾 Use receipt"}${(receipt.items || []).length ? ` · ${receipt.items.length} items` : ""}</span></button>` : ""}
        <button class="fin-txn-act fin-scan-btn" type="button" data-fin-action="split-scan" ${financeScanBusy ? "disabled" : ""}>${financeScanBusy ? "<span>Reading receipt…</span>" : `${scanReceiptSvg}<span>Scan receipt</span>`}</button>
        <input type="file" accept="image/*" capture="environment" data-fin-edit="split-scan-file" hidden />
      </div>
      <div class="fin-split-portions">
        ${financeSplitDraft.portions.map((p, i) => `
          <div class="fin-split-portion">
            <select class="fin-txn-label fin-split-select" data-fin-edit="split-label" data-idx="${i}" aria-label="Portion category">
              <option value="">category…</option>
              ${financeTxnLabelOptionsHtml(p.label)}
            </select>
            <input class="fin-item-amount fin-split-amt-in" type="text" inputmode="decimal" value="${escapeHtml(String(p.amount ?? ""))}" placeholder="0.00" data-fin-edit="split-amount" data-idx="${i}" aria-label="Portion amount" />
            <button class="icon-btn fin-del-btn" type="button" data-fin-action="split-remove-row" data-idx="${i}" title="Remove" aria-label="Remove portion">&times;</button>
          </div>`).join("")}
      </div>
      <div class="fin-split-meter"><i class="${over ? "is-over" : ""}" style="width:${pctAssigned}%"></i></div>
      <div class="fin-split-status">
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="split-add-row">+ Category</button>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="split-even">Even</button>
        ${!balanced ? `<button class="secondary-btn fin-add-btn" type="button" data-fin-action="split-remainder">Assign ${formatFinMoney(remaining)}</button>` : ""}
        <span class="fin-split-remaining ${balanced ? "is-done" : over ? "is-over" : "is-under"}">${balanced ? "✓ balanced" : over ? `${formatFinMoney(-remaining)} over` : `${formatFinMoney(remaining)} left`}</span>
      </div>
      <div class="fin-item-row fin-item-row--tools">
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="split-cancel">Cancel</button>
        <button class="secondary-btn fin-add-btn fin-split-save" type="button" data-fin-action="split-save" data-id="${escapeHtml(t.id)}" ${ok ? "" : "disabled"}>Save split</button>
      </div>
    </div>`;
  };
  const receiptFits = financeReceiptFits().byTxn;
  const txnRow = (t, { compact = false, dupCount = 1, grouped = false } = {}) => {
    // When the detail card is open for this txn, the rename UI lives there
    // instead of swapping the row, so the row stays a normal clickable row.
    const renaming = financeRenamingTxnId === t.id && financeDetailTxnId !== t.id;
    const raw = String(t.description || "");
    const rawEsc = escapeHtml(raw);
    const descTitle = t.displayName !== raw ? `${escapeHtml(t.account)} · was: ${rawEsc}` : escapeHtml(t.account);
    if (renaming) {
      const merchantKey = financeMemoryKey(raw);
      const currentMerchant = (state.financeMerchantNames || {})[merchantKey] || raw;
      const overrides = state.financeTxnNoteOverrides || {};
      const hasOverride = Object.prototype.hasOwnProperty.call(overrides, t.id);
      const currentNote = hasOverride ? overrides[t.id] : financeSuggestedNote((state.financeTxnNoteCounts || {})[merchantKey]);
      return `
      <div class="fin-txn-row fin-txn-row--renaming${t.pending ? " is-pending" : ""}">
        <span class="fin-txn-date">${t.posted ? escapeHtml(new Date(t.posted).toLocaleDateString(undefined, { month: "short", day: "numeric" })) : "—"}</span>
        <div class="fin-rename-fields">
          <input class="fin-item-name fin-txn-rename-input" type="text" value="${escapeHtml(currentMerchant)}" placeholder="${rawEsc}" data-fin-rename-id="${escapeHtml(t.id)}" data-fin-rename-raw="${rawEsc}" data-fin-rename-field="name" aria-label="Store or account name" />
          <span class="fin-rename-sep">–</span>
          <input class="fin-item-name fin-txn-rename-input" type="text" value="${escapeHtml(currentNote)}" placeholder="what was purchased (optional)" data-fin-rename-id="${escapeHtml(t.id)}" data-fin-rename-raw="${rawEsc}" data-fin-rename-field="note" aria-label="What was purchased on this transaction" />
        </div>
        <button class="icon-btn fin-del-btn" type="button" data-fin-action="rename-txn-save" data-id="${escapeHtml(t.id)}" title="Save" aria-label="Save">✓</button>
        <button class="icon-btn fin-del-btn" type="button" data-fin-action="rename-txn-cancel" title="Cancel" aria-label="Cancel">&times;</button>
      </div>`;
    }
    if (compact) {
      return `
      <div class="fin-txn-row${t.pending ? " is-pending" : ""}" data-fin-txn-id="${escapeHtml(t.id)}">
        <span class="fin-txn-date">${t.posted ? escapeHtml(new Date(t.posted).toLocaleDateString(undefined, { month: "short", day: "numeric" })) : "—"}</span>
        <span class="fin-txn-desc" title="${descTitle}">${escapeHtml(t.displayName)}${t.pending ? " · pending" : ""}${dupCount > 1 ? ` <span class="fin-txn-dup" title="${dupCount} unlabeled charges from this merchant — labeling this one labels them all">×${dupCount}</span>` : ""}</span>
        <span class="fin-txn-amt${(t.amount || 0) < 0 ? " is-neg" : ""}">${formatFinMoney(t.amount || 0)}</span>
        ${txnSelect(t)}
      </div>`;
    }
    // A charge that still needs review (no category yet, or skipped in the
    // notifications deck) gets a thin red underline under its name — the same
    // cue as a page with notifications on the landing page (Luke, 2026-11-23).
    // Categories aren't shown on the row: the card shows one tap away.
    const needsReview = !t.stale && !t.unread && (!t.label || financeTxnNeedsConfirm(t));
    const receiptTitle = t.unread ? "A scanned receipt that couldn't be read yet — it's being tried again"
      : t.stale ? "From a receipt — no bank charge found for it"
      : "From a receipt — counted now, waiting for the bank's charge";
    const reviewTitle = !t.label ? "Needs a category" : "Skipped in notifications — still to review";
    const open = financeDetailTxnId === t.id;
    return `
    <div class="fin-txn-row fin-txn-row--clickable${t.pending ? " is-pending" : ""}${needsReview ? " is-review" : ""}${t.isReceiptOnly ? " is-receipt-only" : ""}${open ? " is-open" : ""}" data-fin-action="open-txn-detail" data-id="${escapeHtml(t.id)}" ${t.isReceiptOnly ? "" : `data-fin-txn-id="${escapeHtml(t.id)}"`} role="button" tabindex="0" aria-expanded="${open}">
      ${grouped ? "" : `<span class="fin-txn-date">${t.posted ? escapeHtml(new Date(t.posted).toLocaleDateString(undefined, { month: "short", day: "numeric" })) : "—"}</span>`}
      <span class="fin-txn-desc" title="${needsReview ? `${reviewTitle} · ` : ""}${t.isReceiptOnly ? receiptTitle : descTitle}"><span class="fin-txn-name">${escapeHtml(t.isReceiptOnly ? t.displayName : financeTxnRowName(t, receiptFits))}</span></span>
      ${t.isReceiptOnly && (t.unread || t.stale) ? `<span class="fin-txn-flag fin-txn-flag--pending">${t.unread ? "needs a read" : t.isReturn ? "no refund" : "no charge"}</span>` : ""}
      ${t.pending ? `<span class="fin-txn-flag fin-txn-flag--pending" title="Pending — the amount may still change">pending</span>` : ""}
      <span class="fin-txn-amt${(t.amount || 0) < 0 ? " is-neg" : ""}">${t.unread ? "—" : formatFinMoney(t.amount || 0)}</span>
    </div>`;
  };
  const returnLinkHtml = (t) => {
    if (t.linkedPurchaseId) {
      const purchase = allTxns.find((x) => x.id === t.linkedPurchaseId);
      if (!purchase) return "";
      const pDate = purchase.posted ? new Date(purchase.posted).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "—";
      // The purchase's items to pick from (Luke, 2026-12-03): what came back.
      const rc = t.linkedReceiptId ? financeReceiptList().find((r) => r.id === t.linkedReceiptId) : null;
      const items = rc ? (rc.items || []).filter((i) => Number(i.price) > 0 && !i.notItem) : [];
      const pickedSum = items.filter((i) => i.returnedIn === t.id).reduce((n, i) => n + (Number(i.price) || 0), 0);
      const picker = items.length ? `
        <div class="fin-return-items" role="group" aria-label="Items that came back">
          <span class="fin-hint">What came back?${pickedSum ? ` · ${formatFinMoney(pickedSum)} of items` : ""}</span>
          ${items.map((i) => {
            const mine = i.returnedIn === t.id;
            const elsewhere = !mine && (i.returnedIn || i.returnedBy);
            return `<label class="fin-return-item${elsewhere ? " is-elsewhere" : ""}">
              <input type="checkbox" class="live-toggle" data-fin-edit="return-item" data-id="${escapeHtml(t.id)}" data-receipt-id="${escapeHtml(rc.id)}" data-line-id="${escapeHtml(i.id)}" ${mine ? "checked" : ""} ${elsewhere ? "disabled" : ""} />
              <span class="fin-return-item-name">${escapeHtml(i.name || "Item")}${elsewhere ? ` <span class="fin-hint">· returned already</span>` : ""}</span>
              <span class="fin-return-item-amt">${formatFinMoney(Number(i.price) || 0)}</span>
            </label>`;
          }).join("")}
        </div>` : "";
      return `
      <div class="fin-return-box fin-return-linked">
        <span class="fin-hint">Linked return</span>
        <div>Offsets <strong>${escapeHtml(purchase.displayName)}</strong> · ${escapeHtml(pDate)} · ${formatFinMoney(purchase.amount || 0)}</div>
        ${picker}
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="unlink-return" data-id="${escapeHtml(t.id)}">Unlink</button>
      </div>`;
    }
    if (t.linkedReturnIds?.length) {
      const total = t.linkedReturnIds.reduce((s, id) => s + (allTxns.find((x) => x.id === id)?.amount || 0), 0);
      return `
      <div class="fin-return-box">
        <span class="fin-hint">${t.linkedReturnIds.length} linked return${t.linkedReturnIds.length > 1 ? "s" : ""} · ${formatFinMoney(total)} offsetting this category</span>
      </div>`;
    }
    if ((t.amount || 0) <= 0) return "";
    const searching = financeReturnLinkSearch?.txnId === t.id;
    if (searching) {
      const q = financeReturnLinkSearch.q || "";
      const candidates = financeReturnLinkCandidates(t, allTxns, q);
      return `
      <div class="fin-return-box fin-return-search">
        <span class="fin-hint">Find the original purchase</span>
        <input type="search" class="fin-item-name" placeholder="Search by merchant…" value="${escapeHtml(q)}" data-fin-edit="return-link-q" data-id="${escapeHtml(t.id)}" aria-label="Search for the original purchase" />
        ${candidates.length ? candidates.map((p) => {
          const pDate = p.posted ? new Date(p.posted).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "—";
          return `
          <div class="fin-return-result">
            <span>${escapeHtml(p.displayName)} · ${escapeHtml(pDate)} · ${formatFinMoney(p.amount || 0)}</span>
            <button class="secondary-btn fin-add-btn" type="button" data-fin-action="link-return" data-id="${escapeHtml(t.id)}" data-purchase-id="${escapeHtml(p.id)}">Link</button>
          </div>`;
        }).join("") : `<span class="fin-hint">No matching purchases.</span>`}
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="return-link-search-cancel">Cancel</button>
      </div>`;
    }
    const suggestion = financeSuggestReturnMatch(t, allTxns);
    if (suggestion) {
      const sDate = suggestion.posted ? new Date(suggestion.posted).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "—";
      return `
      <div class="fin-return-box fin-return-suggest">
        <span class="fin-hint">Possible return for</span>
        <div><strong>${escapeHtml(suggestion.displayName)}</strong> · ${escapeHtml(sDate)} · ${formatFinMoney(suggestion.amount || 0)}</div>
        <div class="fin-item-row">
          <button class="secondary-btn fin-add-btn" type="button" data-fin-action="link-return" data-id="${escapeHtml(t.id)}" data-purchase-id="${escapeHtml(suggestion.id)}">Link as return</button>
          <button class="secondary-btn fin-add-btn" type="button" data-fin-action="return-link-search-start" data-id="${escapeHtml(t.id)}">Not this one…</button>
        </div>
      </div>`;
    }
    if (t.label === "mgmt" || t.label === "income" || (t.label || "").startsWith("income:")) return ""; // money in that isn't a refund
    return `
    <div class="fin-return-box">
      <span class="fin-hint">Is this a return?</span>
      <button class="secondary-btn fin-add-btn" type="button" data-fin-action="return-link-search-start" data-id="${escapeHtml(t.id)}">Find the purchase…</button>
    </div>`;
  };
  // The open transaction's card (Luke, 2026-11-23): a clean view first, editing
  // second. The view shows the name, amount, date/account, category, and the
  // receipt; everything that changes the charge sits behind the ⋯ button at the
  // top right (Edit · Trip · Split into categories · Scan receipt). Tapping the
  // open row again closes the card — there's no ×.
  //   • Tapping the category or the merchant's name filters the list to it.
  //   • An uncategorized charge shows the category dropdown right in the card;
  //     once categorized, a change goes through Edit (or the notifications deck).
  const moreSvg = `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>`;
  // The purchase's evidence, top right of the card (Luke, 2026-12-01): a receipt
  // mark that opens the receipt editor, and a bank mark once it's tied to an
  // account (the bank's charge, or the account picked on the receipt). The bank
  // mark filters the list to that account, like the merchant and category do.
  const bankSvg = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10 12 4l9 6"/><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8"/><path d="M3 20h18"/></svg>`;
  const receiptMarkSvg = FIN_RECEIPT_ICON.replace('width="13" height="13"', 'width="18" height="18"');
  const evidenceMarks = ({ receiptBtn = "", accountId = "", accountName = "" }) => {
    const bank = accountId ? `<button class="icon-btn fin-txn-mark" type="button" data-fin-action="filter-account" data-account="${escapeHtml(accountId)}" title="${escapeHtml(accountName ? `Paid from ${accountName} — show only this account` : "Show only this account")}" aria-label="${escapeHtml(accountName ? `Paid from ${accountName}` : "Bank account")}">${bankSvg}</button>` : "";
    return receiptBtn || bank ? `<span class="fin-txn-marks">${receiptBtn}${bank}</span>` : "";
  };
  const receiptMarkBtn = (attrs, title) => `<button class="icon-btn fin-txn-mark" type="button" ${attrs} title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">${receiptMarkSvg}</button>`;
  // Every item, in a box that scrolls once it's long (no "+ N more"). Each one
  // opens that item in the receipt editor (Luke, 2026-12-01).
  // Each item shows where it's sorted (Luke, 2026-12-01): its category in plain
  // text, a suggestion with "?" (it waits for a tap), or "Not sorted".
  const cardItemsHtml = (items, receiptId, lineInfo = null) => items.length
    ? `<div class="fin-txn-card-items${items.length > 10 ? " is-scroll" : ""}">${items.map((i) => {
      const info = lineInfo?.get(i.id);
      const cat = !lineInfo || !(Number(i.price) > 0) ? ""
        : !info?.label ? `<span class="fin-txn-card-item-cat is-none">Not sorted</span>`
        : lineFilesItself(info) ? `<span class="fin-txn-card-item-cat">${escapeHtml(financeTxnLabelShortName(info.label))}</span>`
        : `<span class="fin-txn-card-item-cat is-guess" title="${escapeHtml(FIN_GUESS_HINT[info.source] || "Suggested")}">${escapeHtml(financeTxnLabelShortName(info.label))}?</span>`;
      const inner = `<span class="fin-txn-card-item-name">${escapeHtml(i.name || "Item")}${i.owedBy ? `<span class="fin-txn-card-item-tag">${escapeHtml(i.owedBy === getAuthSession()?.user?.id ? "Mine" : `${financeMemberFirstName(i.owedBy)}'s`)}</span>` : ""}</span>${cat}<span class="fin-txn-card-item-price">${formatFinMoney(Number(i.price) || 0)}</span>`;
      return receiptId && i.id
        ? `<button class="fin-txn-card-item" type="button" data-fin-action="open-receipt-item" data-id="${escapeHtml(receiptId)}" data-line="${escapeHtml(i.id)}" title="Edit this item">${inner}</button>`
        : `<div class="fin-txn-card-item">${inner}</div>`;
    }).join("")}</div>`
    : "";
  // A purchase with an itemized receipt: its items' categories, and Approve when
  // every item has at least a suggestion (it files the purchase item by item).
  const itemSorting = (t, receipt) => {
    if (!receipt) return null;
    const lines = financeReceiptLines(receipt);
    if (!lines.length) return null;
    const info = new Map(lines.map((l) => [l.id, l]));
    const waiting = lines.filter((l) => !lineFilesItself(l));
    const unsorted = waiting.filter((l) => !l.label).length;
    const approve = t.label || !waiting.length ? ""
      : unsorted ? `<span class="fin-hint">${unsorted === 1 ? "1 item isn't sorted yet" : `${unsorted} items aren't sorted yet`} — tap one to sort it.</span>`
      : `<button class="fin-link-btn" type="button" data-fin-action="approve-receipt-items" data-id="${escapeHtml(t.id)}" data-receipt="${escapeHtml(receipt.id)}">Approve ${waiting.length === 1 ? "the suggestion" : `${waiting.length} suggestions`}</button>`;
    return { info, approve };
  };
  const receiptOnlyDetailHtml = (t) => {
    const items = (t.items || []).filter((i) => i && (i.name || i.price));
    const day = t.posted ? new Date(t.posted).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }) : "";
    const src = t.source === "email" ? "From an emailed receipt" : (t.source === "extension" || t.source === "share") ? "From an online order" : "From a receipt";
    const id = escapeHtml(t.receiptId);
    // Only a problem gets a note (Luke, 2026-12-01): waiting for the bank's charge
    // is the normal case and goes unsaid.
    const note = t.unread
      ? "The photo couldn't be read yet. It's being tried again; or open the receipt and type the store and total."
      : t.stale
        ? `No bank charge has matched this receipt in ${t.ageDays} days, so it isn't counted. Paid in cash? Or not a purchase after all?`
        : "";
    const rcAccount = (state.receipts || []).find((r) => r.id === t.receiptId)?.accountId || "";
    // Sorted by its items, not as a whole (Luke, 2026-12-01): no category dropdown.
    const sorting = itemSorting(t, financeReceiptForTxn(t));
    const category = t.stale || t.unread ? ""
      : t.label === "split" ? `<div class="fin-txn-card-facts">Split into ${(t.split || []).length} categories</div>`
      : t.label ? `<div class="fin-txn-card-facts">${escapeHtml(financeTxnLabelName(t.label))}</div>`
      : sorting ? ""
      : `<div class="fin-txn-card-cat">${txnSelect(t)}</div>`;
    return `
    <div class="fin-txn-detail fin-txn-card" data-fin-receipt-only="${id}">
      <div class="fin-txn-card-head">
        <div class="fin-txn-card-title"><span class="fin-txn-card-merchant">${escapeHtml(t.displayName)}</span></div>
        ${evidenceMarks({ receiptBtn: receiptMarkBtn(`data-fin-action="receipt-menu" data-id="${id}" aria-haspopup="menu"`, "Receipt"), accountId: rcAccount, accountName: rcAccount ? financeAccountName(rcAccount) : "" })}
      </div>
      <div class="fin-txn-card-amount is-neg"><span>${t.unread ? "Total not read yet" : formatFinMoney(t.amount)}</span></div>
      <div class="fin-txn-card-facts">${escapeHtml([day, src].filter(Boolean).join(" · "))}</div>
      ${category}
      ${note ? `<p class="fin-hint fin-txn-card-note">${escapeHtml(note)}</p>` : ""}
      ${cardItemsHtml(items, t.receiptId, sorting?.info)}
      ${sorting?.approve ? `<div class="fin-txn-card-foot">${sorting.approve}</div>` : ""}
      ${t.stale ? `<div class="fin-txn-card-foot"><button class="fin-link-btn" type="button" data-fin-action="receipt-paid-cash" data-id="${id}">${t.isReturn ? "Refunded in cash" : "Paid cash"}</button><button class="fin-link-btn" type="button" data-fin-action="receipt-not-purchase" data-id="${id}">${t.isReturn ? "Not a refund" : "Not a purchase"}</button></div>` : ""}
    </div>`;
  };
  const txnDetailHtml = (t) => {
    if (t.isReceiptOnly) return receiptOnlyDetailHtml(t);
    const raw = String(t.description || "");
    const rawEsc = escapeHtml(raw);
    const editing = financeRenamingTxnId === t.id;
    const merchantKey = financeMemoryKey(raw);
    const currentMerchant = (state.financeMerchantNames || {})[merchantKey] || cleanMerchantName(raw) || raw;
    const noteOverrides = state.financeTxnNoteOverrides || {};
    const hasNote = Object.prototype.hasOwnProperty.call(noteOverrides, t.id);
    const currentNote = hasNote ? noteOverrides[t.id] : financeSuggestedNote((state.financeTxnNoteCounts || {})[merchantKey]);
    const facts = financeTxnFactsLine(t);
    const isSplit = t.label === "split" && Array.isArray(t.split);
    const spend = (t.amount || 0) < 0;
    const rc = financeReceiptForTxn(t);
    const keptReceipt = (state.financeTxnReceipts || {})[t.id];
    const rowName = financeTxnRowName(t, receiptFits);
    const merchantName = rowName.includes(" - ") ? rowName.slice(0, rowName.indexOf(" - ")) : rowName;
    const trips = financeTrips();
    const tripId = (state.financeTxnTrip || {})[t.id] || "";
    const trip = tripId ? trips.find((tr) => tr.id === tripId) : null;
    const tax = spend ? financeTaxTag(t) : { kind: "" };
    // The receipt mark: the receipt editor for a receipt record; the image for a
    // photo kept on the charge only.
    const receiptMark = rc?.id ? receiptMarkBtn(`data-fin-action="receipt-menu" data-id="${escapeHtml(rc.id)}" aria-haspopup="menu"`, "Receipt")
      : keptReceipt ? receiptMarkBtn(`data-fin-action="view-receipt-image" data-id="${escapeHtml(t.id)}"`, "View the receipt")
      : "";
    const catLink = (label, text) => label && label.startsWith("cat:")
      ? `<button class="fin-link-text" type="button" data-fin-action="filter-category" data-label="${escapeHtml(label)}" title="Show only ${escapeHtml(text)}">${escapeHtml(text)}</button>`
      : `<span>${escapeHtml(text)}</span>`;
    const head = `
      <div class="fin-txn-card-head">
        <div class="fin-txn-card-title">
          <button class="fin-txn-card-merchant fin-link-text" type="button" data-fin-action="filter-merchant" data-key="${escapeHtml(financeMerchantFilterKey(raw))}" title="Show only ${escapeHtml(merchantName)}">${escapeHtml(merchantName)}</button>
          ${currentNote ? `<span class="fin-txn-card-note-sub">${escapeHtml(currentNote)}</span>` : ""}
        </div>
        ${evidenceMarks({ receiptBtn: receiptMark, accountId: t.isManual ? "" : t.accountId, accountName: t.isManual ? "" : financeAccountName(t.accountId, t.account) })}
        <button class="icon-btn fin-txn-more" type="button" data-fin-action="txn-more" data-id="${escapeHtml(t.id)}" aria-label="More for this transaction" aria-haspopup="menu">${moreSvg}</button>
      </div>`;
    if (editing) {
      const d = financeRenameDraft?.id === t.id ? financeRenameDraft : null;
      const at = Date.parse(t.posted || "");
      const during = spend && !tripId && trips.find((tr) => tr.startDate && tr.endDate && at >= Date.parse(tr.startDate + "T00:00:00") - 86400000 && at <= Date.parse(tr.endDate + "T23:59:59") + 2 * 86400000);
      return `
    <div class="fin-txn-detail fin-txn-card is-editing" data-fin-txn-id="${escapeHtml(t.id)}">
      <div class="fin-txn-edit-title">Edit transaction</div>
      <label class="fin-edit-field"><span class="fin-edit-label">Name</span>
        <input class="fin-item-name fin-txn-rename-input" type="text" value="${escapeHtml(d ? d.name : currentMerchant)}" placeholder="${rawEsc}" data-fin-rename-id="${escapeHtml(t.id)}" data-fin-rename-raw="${rawEsc}" data-fin-rename-field="name" aria-label="Store or person name" />
      </label>
      <span class="fin-hint fin-edit-hint">Renames every charge from this merchant. Bank text: ${rawEsc}</span>
      <label class="fin-edit-field"><span class="fin-edit-label">Note</span>
        <input class="fin-item-name fin-txn-rename-input" type="text" value="${escapeHtml(d ? d.note : currentNote)}" placeholder="What was purchased (optional)" data-fin-rename-id="${escapeHtml(t.id)}" data-fin-rename-raw="${rawEsc}" data-fin-rename-field="note" aria-label="What was purchased" />
      </label>
      <div class="fin-edit-field"><span class="fin-edit-label">Category</span>
        ${isSplit ? `<button class="secondary-btn fin-add-btn" type="button" data-fin-action="start-split" data-id="${escapeHtml(t.id)}">Edit split (${t.split.length})</button>` : txnSelect(t)}
      </div>
      ${spend ? `
      <label class="fin-edit-field"><span class="fin-edit-label">Tax</span>
        <select class="fin-item-name" data-fin-edit="txn-tax" data-id="${escapeHtml(t.id)}" aria-label="Tax category">
          <option value="none" ${!tax.kind ? "selected" : ""}>None</option>
          ${TAX_KINDS.map((k) => `<option value="${k.key}" ${tax.kind === k.key ? "selected" : ""}>${escapeHtml(k.label)}${tax.kind === k.key && tax.source === "rule" ? " (from category)" : ""}</option>`).join("")}
        </select>
      </label>
      ${trips.length ? `
      <label class="fin-edit-field"><span class="fin-edit-label">Trip</span>
        <select class="fin-item-name" data-fin-edit="txn-trip" data-id="${escapeHtml(t.id)}" aria-label="Trip">
          <option value="">No trip</option>
          ${trips.map((tr) => `<option value="${escapeHtml(tr.id)}" ${tr.id === tripId ? "selected" : ""}>${escapeHtml(tr.name || "Trip")}</option>`).join("")}
        </select>
      </label>
      ${during ? `<button class="secondary-btn fin-add-btn fin-edit-suggest" type="button" data-fin-action="txn-tag-trip" data-id="${escapeHtml(t.id)}" data-trip="${escapeHtml(during.id)}">During ${escapeHtml(during.name || "a trip")} — add it</button>` : ""}` : ""}` : ""}
      <div class="fin-edit-field"><span class="fin-edit-label">Amount</span>
        <span class="fin-edit-amount${spend ? " is-neg" : ""}">${formatFinMoney(t.amount || 0)}</span>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="flip-txn-sign" data-id="${escapeHtml(t.id)}" title="${t.signFlipped ? "Restore the original sign" : "The bank reported it backwards"}">${t.signFlipped ? "Restore sign" : "Flip sign"}</button>
      </div>
      ${keptReceipt ? `
      <div class="fin-edit-field"><span class="fin-edit-label">Receipt</span>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="attach-receipt-image" data-id="${escapeHtml(t.id)}">Replace image</button>
        <button class="secondary-btn fin-add-btn fin-danger" type="button" data-fin-action="remove-receipt-image" data-id="${escapeHtml(t.id)}">Remove</button>
      </div>` : ""}
      ${t.isManual ? `
      <div class="fin-edit-field"><span class="fin-edit-label">Entry</span>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="manual-txn-edit" data-id="${escapeHtml(t.id)}">Date, amount &amp; account</button>
        <button class="secondary-btn fin-add-btn fin-danger" type="button" data-fin-action="manual-txn-delete" data-id="${escapeHtml(t.id)}">Delete</button>
      </div>` : ""}
      <div class="fin-item-row fin-item-row--tools fin-edit-foot">
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="rename-txn-cancel">Cancel</button>
        <button class="secondary-btn fin-add-btn fin-split-save" type="button" data-fin-action="rename-txn-save" data-id="${escapeHtml(t.id)}">Save</button>
      </div>
    </div>`;
    }
    // Category: one line, the name as plain text (a link to filter by it). With an
    // itemized receipt the items decide it: no dropdown (Luke, 2026-12-01).
    const sorting = spend ? itemSorting(t, rc) : null;
    const categoryRow = isSplit && t.split.length === 1 ? `
      <div class="fin-txn-card-line">
        <span class="fin-txn-card-key">Category</span>
        <span class="fin-txn-card-val">${catLink(t.split[0].label, financeTxnLabelShortName(t.split[0].label))}${t.labelSource === "auto" ? `<span class="fin-of"> · from items</span>` : ""}</span>
      </div>`
      : isSplit ? `
      <div class="fin-txn-card-line fin-txn-card-line--split">
        <span class="fin-txn-card-key">Split</span>
        <span class="fin-txn-card-splits">${t.split.map((p) => `<span class="fin-txn-card-split">${catLink(p.label, financeTxnLabelShortName(p.label))}<span class="fin-txn-card-split-amt">${formatFinMoney(((t.amount || 0) > 0 ? 1 : -1) * (Number(p.amount) || 0))}</span></span>`).join("")}</span>
      </div>`
      : t.label ? `
      <div class="fin-txn-card-line">
        <span class="fin-txn-card-key">Category</span>
        <span class="fin-txn-card-val">${catLink(t.label, financeTxnLabelShortName(t.label))}${t.labelSource === "auto" ? `<span class="fin-of"> · ${t.receiptItemized ? "from items" : "auto"}</span>` : ""}</span>
      </div>` : sorting ? `
      <div class="fin-txn-card-line">
        <span class="fin-txn-card-key">Category</span>
        <span class="fin-txn-card-val"><span class="fin-of">By item</span></span>
      </div>` : `
      <div class="fin-txn-card-line">
        <span class="fin-txn-card-key">Category</span>
        <span class="fin-txn-card-val">${txnSelect(t)}</span>
      </div>`;
    const tagRows = [
      trip ? `<div class="fin-txn-card-line"><span class="fin-txn-card-key">Trip</span><span class="fin-txn-card-val">${escapeHtml(trip.name || "Trip")}</span></div>` : "",
      tax.kind ? `<div class="fin-txn-card-line"><span class="fin-txn-card-key">Tax</span><span class="fin-txn-card-val">${escapeHtml(taxLabel(tax.kind))}</span></div>` : "",
    ].join("");
    // Receipt: the mark at the top right when there is one; a square scan button
    // beside "No receipt image yet" when there isn't.
    const noReceiptRow = !receiptMark && spend ? `
      <div class="fin-txn-card-line fin-txn-noreceipt">
        <span class="fin-hint">No receipt image yet</span>
        <button class="icon-btn fin-square-btn" type="button" data-fin-action="attach-receipt-image" data-id="${escapeHtml(t.id)}" title="Add a receipt image" aria-label="Add a receipt image">${scanReceiptSvg}</button>
      </div>` : "";
    return `
    <div class="fin-txn-detail fin-txn-card" data-fin-txn-id="${escapeHtml(t.id)}">
      ${head}
      <div class="fin-txn-card-amount${spend ? " is-neg" : ""}"><span>${formatFinMoney(t.amount || 0)}</span></div>
      <div class="fin-txn-card-facts">${escapeHtml(facts)}</div>
      <div class="fin-txn-card-lines">${categoryRow}${tagRows}${noReceiptRow}</div>
      ${returnLinkHtml(t)}
      ${cardItemsHtml((rc?.items || []).filter((i) => i && (i.name || i.price)), rc?.id, sorting?.info)}
      ${sorting?.approve ? `<div class="fin-txn-card-foot">${sorting.approve}</div>` : ""}
    </div>`;
  };
  // A brand-new user (nothing connected, no manual accounts) gets the connect
  // prompt instead of the Transactions/Budget/Accounts/Insights content — so
  // tapping any tab first still guides them to set up instead of showing blank
  // cards. A user with manual-only accounts (no bank link, by choice) still
  // counts as set up: they have real transactions/budget to see, just no live
  // bank feed. An existing user with a transient disconnect keeps their
  // planning views too.
  const showOnboard = !financeLinkStatus?.connected && !(state.financeAccounts || []).length;
  // Finance notifications — the bell lives in the Transactions card head (in
  // place of the old "N to label · M" subtitle) and its panel nests inside the
  // Transactions card. Defined here so the Transactions card can embed them.
  const bellSvg = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>`;
  const attention = financeAccountsNeedingAttention();
  const notifCount = needsLabelGroups.length + recAlerts.length + attention.length;
  const notifBell = showOnboard ? "" : `
    <button class="icon-btn fin-notif-btn" type="button" data-fin-action="toggle-notifs" title="Finance items that need attention" aria-label="Finance notifications">
      ${bellSvg}
      ${notifCount ? `<span class="fin-notif-badge">${notifCount}</span>` : ""}
    </button>`;

  // The popup's filters and sort (search has its own box; a category or merchant
  // picked from a card shows as a chip under the tools as well).
  const filterActive = Boolean(f.kind || f.account || f.from || f.to || f.merchant || f.sort !== "date");
  // Build the list: grouped by day for the default (date) sort, flat otherwise.
  const renderTxnBlock = (t) => txnRow(t, { grouped: f.sort === "date" }) + (financeDetailTxnId === t.id ? txnDetailHtml(t) : "") + (financeSplitDraft?.txnId === t.id ? splitEditorHtml(t) : "");
  const txnDayLabel = (dayStr) => {
    if (!dayStr || dayStr === "nodate") return "No date";
    const d = new Date(dayStr + "T12:00:00");
    const today = new Date(); today.setHours(12, 0, 0, 0);
    const diff = Math.round((today - d) / 86400000);
    if (diff === 0) return "Today";
    if (diff === 1) return "Yesterday";
    return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  };
  let txnListHtml;
  if (f.sort === "date") {
    const days = [];
    for (const t of txns) {
      const day = (t.posted || "").slice(0, 10) || "nodate";
      if (!days.length || days[days.length - 1].day !== day) days.push({ day, items: [] });
      days[days.length - 1].items.push(t);
    }
    txnListHtml = days.map((g) => {
      const spend = g.items.reduce((s, t) => s + (t.stale ? 0 : Math.min(0, t.amount || 0)), 0); // a receipt never matched counts nowhere
      return `<div class="fin-txn-day">
        <div class="fin-txn-day-head"><span>${escapeHtml(txnDayLabel(g.day))}</span>${spend < 0 ? `<span class="fin-txn-day-total">${formatFinMoney(spend)}</span>` : ""}</div>
        ${g.items.map(renderTxnBlock).join("")}
      </div>`;
    }).join("");
  } else {
    txnListHtml = txns.map(renderTxnBlock).join("");
  }
  // While the first live fetch is in flight (and nothing cached to show yet),
  // a skeleton makes "loading" distinct from a genuinely empty month or a
  // failed load — the three used to look identical.
  txnListHtml = txnListHtml || (financeLiveLoading && financeLinkStatus?.connected && !(financeLive?.errors || []).length
    ? `<div class="fin-txn-loading" aria-live="polite" aria-busy="true"><span class="fin-txn-skel"></span><span class="fin-txn-skel"></span><span class="fin-txn-skel"></span><span class="fin-hint">Loading your transactions…</span></div>`
    : `<div class="empty-state">${filterActive ? "Nothing matches the filters." : `No transactions for ${escapeHtml(new Date(monthKey + "-15T12:00:00").toLocaleDateString(undefined, { month: "long", year: "numeric" }))}.`}</div>`);

  const manualFormHtml = !financeManualForm ? "" : `
    <div class="fin-split-editor">
      <div class="fin-subhead">${financeManualForm.id ? "Edit transaction" : "Add transaction"}</div>
      <div class="fin-item-row">
        <input class="fin-item-name" type="date" value="${escapeHtml(financeManualForm.date)}" data-fin-manual="date" aria-label="Date" />
        <input class="fin-item-name" type="text" value="${escapeHtml(financeManualForm.desc)}" placeholder="Description" data-fin-manual="desc" aria-label="Description" />
      </div>
      <div class="fin-item-row">
        <input class="fin-item-amount" type="text" inputmode="decimal" value="${escapeHtml(financeManualForm.amount)}" placeholder="-12.34" data-fin-manual="amount" aria-label="Amount" />
        <input class="fin-item-name" type="text" value="${escapeHtml(financeManualForm.account)}" placeholder="Cash" data-fin-manual="account" aria-label="Account or source" />
      </div>
      <select class="fin-txn-label" data-fin-manual="label" aria-label="Budget label">
        <option value="">label…</option>
        ${financeTxnLabelOptionsHtml(financeManualForm.label)}
      </select>
      ${financeOwesAllowed() && financeMembers().length ? `
      <label class="fin-manual-paidby">Paid with
        <select data-fin-manual="paidBy" aria-label="Whose money paid for it">
          <option value="">household money</option>
          ${financeMembers().map((m) => `<option value="${escapeHtml(m.id)}" ${financeManualForm.paidBy === m.id ? "selected" : ""}>${escapeHtml(financeMemberFirstName(m.id))}'s own money</option>`).join("")}
        </select>
      </label>` : ""}
      <div class="fin-item-row fin-item-row--tools">
        <span class="fin-hint">Negative = spent, positive = received</span>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="manual-txn-cancel">Cancel</button>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="manual-txn-save">Save</button>
      </div>
    </div>`;
  // Upcoming bills (moved from Insights, Luke 2026-11-23): just above the newest
  // charge, so they're a scroll up away rather than in the way. Name, due date
  // and amount only.
  const upcomingForList = isCurrentMonth && !query && !hasRange && !f.merchant && !f.kind && !f.account ? financeUpcomingBills() : { bills: [] };
  const billDate = (b) => {
    if (b.overdue) return "Due now";
    const now = new Date();
    const day = Math.min(b.dueDay || 1, new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate());
    return new Date(now.getFullYear(), now.getMonth(), day).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  };
  const billsHtml = upcomingForList.bills.length ? `
      <div class="fin-txn-day fin-bills-upcoming" data-fin-bills>
        <div class="fin-txn-day-head"><span>Upcoming bills</span></div>
        ${upcomingForList.bills.map((b) => `
        <div class="fin-txn-row fin-bill-row${b.overdue ? " is-overdue" : ""}">
          <span class="fin-txn-date">${escapeHtml(billDate(b))}</span>
          <span class="fin-txn-desc">${escapeHtml(b.name)}</span>
          <span class="fin-txn-amt is-neg">${formatFinMoney(-Math.abs(b.amount))}</span>
        </div>`).join("")}
      </div>` : "";
  // What a tap on a category or a merchant name narrowed the list to.
  const scopeChips = [
    f.merchant ? { key: "merchant", text: (() => { const t = [...allTxns, ...receiptRows].find((x) => financeMerchantFilterKey(x.description || "") === f.merchant); const n = t ? financeTxnRowName(t, receiptFits) : ""; return (n.includes(" - ") ? n.slice(0, n.indexOf(" - ")) : n) || "This merchant"; })() } : null,
    f.account ? { key: "account", text: financeAccountName(f.account) || "This account" } : null,
    f.kind.startsWith("cat:") ? { key: "kind", text: financeTxnLabelShortName(f.kind) } : null,
    f.kind.startsWith("group:") ? { key: "kind", text: (state.financeBudgetGroups || []).find((g) => g.id === f.kind.slice(6))?.label || "Group" } : null,
  ].filter(Boolean);
  const scopeChipsHtml = scopeChips.length ? `
      <div class="fin-scope-chips">${scopeChips.map((c) => `<button class="fin-scope-chip" type="button" data-fin-action="clear-txn-scope" data-key="${c.key}" aria-label="Stop showing only ${escapeHtml(c.text)}">${escapeHtml(c.text)}<span aria-hidden="true">×</span></button>`).join("")}</div>` : "";
  // The Transactions tab (Luke, 2026-11-23): no title (the tab says it), no box
  // around the list. One row of tools — search, then Add, Filter (which holds the
  // sort) and the bell, all the same height — that tucks away while scrolling
  // down and slides back on any scroll up. Each day's date stays pinned at the
  // top while its charges scroll under it.
  const txnsCard = showOnboard ? "" : `
    <div class="fin-txns" data-fin-card="txns">
      <div class="fin-txn-tools${financeToolsTucked ? " is-tucked" : ""}" data-fin-tools>
        ${financeSearchOpen || f.q
          ? `<input type="search" class="fin-item-name fin-txn-search" placeholder="Search" value="${escapeHtml(f.q)}" data-fin-edit="txn-filter-q" aria-label="Search transactions" />`
          : (typeof openTaxes === "function" ? `<button class="secondary-btn fin-taxes-btn" type="button" data-fin-action="open-taxes" aria-label="Taxes">${escapeHtml(taxesButtonText?.() || `Taxes ${new Date().getFullYear() - (new Date().getMonth() <= 3 ? 1 : 0)}`)}</button>` : `<span class="fin-taxes-spacer"></span>`)}
        <button class="icon-btn fin-head-btn${financeSearchOpen || f.q ? " is-active" : ""}" type="button" data-fin-action="txn-search-toggle" aria-label="${financeSearchOpen || f.q ? "Close search" : "Search transactions"}" title="Search">${FIN_SEARCH_SVG}</button>
        <button class="icon-btn fin-head-btn" type="button" data-fin-action="manual-txn-open" aria-label="Add transaction" title="Add a transaction"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg></button>
        <button class="icon-btn fin-head-btn${filterActive ? " is-active" : ""}" type="button" data-fin-action="txn-filter-open" aria-label="${filterActive ? "Filter and sort (on)" : "Filter and sort"}" title="Filter and sort">${FIN_FILTER_SVG}${filterActive ? `<span class="fin-head-btn-dot" aria-hidden="true"></span>` : ""}</button>
        ${notifBell}
      </div>
      ${scopeChipsHtml}
      ${query || hasRange ? `<div class="fin-hint fin-txn-search-scope">${query ? "Searching" : "Showing"} all loaded transactions${hasRange ? ` from ${escapeHtml(f.from ? finFilterDateLabel(f.from) : "the start")} to ${escapeHtml(f.to ? finFilterDateLabel(f.to) : "today")}` : ""}. Older months keep saved category totals only.</div>` : ""}
      ${manualFormHtml}
      ${billsHtml}
      <div class="fin-txn-list" data-fin-txn-list>${txnListHtml}</div>
      ${txnsTruncated ? `<button class="secondary-btn fin-add-btn fin-txn-showall" type="button" data-fin-action="toggle-txn-expand">Show all ${shownTxns.length}</button>`
        : (financeTxnListExpanded && shownTxns.length > FIN_TXN_LIST_CAP ? `<button class="secondary-btn fin-add-btn fin-txn-showall" type="button" data-fin-action="toggle-txn-expand">Show fewer</button>` : "")}
      ${financeLiveLoading || financeLive?.at ? `<div class="fin-txn-status">${financeLiveLoading ? `<span class="fin-txn-status-load">Updating…</span>` : `Updated ${escapeHtml(finUpdatedLabel(financeLive.at))}`}</div>` : ""}
    </div>`;

  // Net-worth detail — only rendered when the user clicks the Net worth stat.
  // Absorbs the old standalone trend card: a composition breakdown by account
  // kind plus the daily-snapshot sparkline.
  const netWorthCard = netWorth === null ? "" : (() => {
    const nwOpen = financeExpanded.has("card:networth");
    const histDays = financeHistory ? Object.keys(financeHistory).sort() : [];
    let trend = "";
    if (histDays.length >= 2) {
      const vals = histDays.map((d) => Number(financeHistory[d]?.netWorth) || 0);
      const min = Math.min(...vals), max = Math.max(...vals);
      const span = (max - min) || 1;
      const pts = vals.map((v, i) => `${(i / (vals.length - 1)) * 100},${26 - ((v - min) / span) * 22}`).join(" ");
      const delta = vals[vals.length - 1] - vals[0];
      const sinceLabel = new Date(histDays[0] + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
      trend = `
        <div class="fin-nw-trend-head"><span class="fin-cat-actual${delta < 0 ? " is-over" : ""}">${delta >= 0 ? "+" : ""}${formatFinMoney(delta)}</span> <span class="fin-of">since ${escapeHtml(sinceLabel)}</span></div>
        <svg class="fin-trend" viewBox="0 0 100 28" preserveAspectRatio="none" role="img" aria-label="Net worth over time">
          <polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke"/>
        </svg>
        <div class="fin-group-pct">${histDays.length} daily snapshots · ${formatFinMoney(vals[0])} → ${formatFinMoney(vals[vals.length - 1])}</div>`;
    } else {
      trend = `<div class="fin-hint">A trend line appears here once a couple of daily balance snapshots have been recorded.</div>`;
    }
    const breakdownRow = (label, val) => val === null ? "" :
      `<div class="fin-item-row fin-nw-row"><span class="fin-acct-name">${label}</span><span class="fin-live-bal${val < 0 ? " is-neg" : ""}">${formatFinMoney(val)}</span></div>`;
    return `
    <div class="fin-card fin-networth-line" data-fin-card="networth">
      ${cardHead("card:networth", "Net worth", `<span class="fin-cat-actual${netWorth < 0 ? " is-over" : ""}">${formatFinMoney(netWorth)}</span>`)}
      ${!nwOpen ? "" : `
      <div class="fin-nw-split">
        <div class="fin-nw-split-item"><span class="fin-nw-split-label">Assets</span><span class="fin-nw-split-val is-pos">${formatFinMoney(nwAssets)}</span></div>
        <div class="fin-nw-split-item"><span class="fin-nw-split-label">Liabilities</span><span class="fin-nw-split-val${nwLiabilities > 0 ? " is-neg" : ""}">${formatFinMoney(-nwLiabilities)}</span></div>
      </div>
      ${breakdownRow("Cash", cashOnHand)}
      ${breakdownRow("Investments", investmentTotal)}
      ${breakdownRow("Retirement", retirementTotal)}
      ${breakdownRow("Debt", debtTotal)}
      <div class="fin-nw-trend">${trend}</div>`}
    </div>`;
  })();

  // Budget view (Budget tab) — the KPI figures are always visible, Income expands
  // to its detail, and the budget groups + categories render directly below with
  // budget-vs-actual bars (no drilling to see a category number). A search box
  // filters categories live.
  const budgetKpiBtn = (id, label, value, open) => `
        <button class="fin-stat fin-stat-btn fin-budget-toggle${open ? " is-open" : ""}" type="button" data-fin-action="toggle-expand" data-id="${id}" aria-expanded="${open}">
          <span class="fin-stat-label">${label} <span class="fin-budget-caret">${open ? "▴" : "▾"}</span></span>
          <span class="fin-stat-value">${value}</span>
        </button>`;
  // What the totals leave out, and saved totals that have gone stale. Shown only
  // when there is something to act on.
  const truthMonthName = new Date(monthKey + "-15T12:00:00").toLocaleDateString(undefined, { month: "long" });
  // The month in one line: spent of budgeted, what's left. Uncategorized sits right
  // under it, so the three are never out of sight together.
  const spentThis = [...catActuals.values()].reduce((sum, v) => sum + (Number(v) || 0), 0);
  const leftThis = expenses - spentThis;
  const monthLine = showActuals && expenses > 0 ? `
      <div class="fin-truth-row fin-month-line">
        <span class="fin-truth-name">Spent ${formatFinMoney(spentThis)}<span class="fin-of"> of ${formatFinMoney(expenses)} budgeted</span></span>
        <span class="fin-truth-amt${leftThis < 0 ? " is-over" : ""}">${leftThis < 0 ? `${formatFinMoney(-leftThis)} over` : `${formatFinMoney(leftThis)} left`}</span>
      </div>
      ${budgetBar(spentThis, expenses)}` : "";
  // Closing a finished month: a short checklist, then its totals are kept as they are.
  const pastMonth = monthKey < financeCurrentMonthKey();
  const monthReceipts = pastMonth ? financeReceiptList().filter((r) => (r.date || "").slice(0, 7) === monthKey && Number(r.total) > 0) : [];
  const unmatchedReceipts = monthReceipts.filter((r) => !financeReceiptFits().byReceipt.has(r.id)).length;
  const closeChecks = [
    { ok: !uncatThis.count, text: uncatThis.count ? `${uncatThis.count} uncategorized` : "Everything categorized" },
    { ok: !unmatchedReceipts, text: unmatchedReceipts ? `${unmatchedReceipts} receipt${unmatchedReceipts === 1 ? "" : "s"} not matched to a charge` : "Receipts matched" },
    { ok: !staleSaved, text: staleSaved ? "Saved totals out of date" : "Saved totals up to date" },
  ];
  const closeBlock = !pastMonth || !showActuals ? "" : closedThis ? `
      <div class="fin-truth-row">
        <span class="fin-truth-name">${escapeHtml(truthMonthName)} is closed<span class="fin-of"> · its totals are kept as they are</span></span>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="reopen-month">Reopen</button>
      </div>` : `
      <div class="fin-truth-row fin-close-row">
        <span class="fin-truth-name">Close ${escapeHtml(truthMonthName)}
          <span class="fin-close-checks">${closeChecks.map((c) => `<span class="fin-close-check${c.ok ? " is-ok" : ""}"><span aria-hidden="true">${c.ok ? "✓" : "•"}</span> ${escapeHtml(c.text)}</span>`).join("")}</span>
        </span>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="close-month">${closeChecks.every((c) => c.ok) ? "Close" : "Close anyway"}</button>
      </div>`;
  // Who owes whom (finance-settle.js financeOwedLedger; Luke, 2026-11-23): one net
  // balance per person — personal items paid with household money one way,
  // household things paid with a person's own money the other — with the items
  // behind it, Settle up, and a matching transfer offered as the settle-up. Kept in
  // the household's books, so it shows in the Household view.
  const owedBlock = financeOwesAllowed() ? financeOwedBlockHtml(allTxns) : "";
  const truthCard = (monthLine || closeBlock || owedBlock || (showActuals && (uncatThis.count || staleSaved || skippedMerchants))) ? `
    <div class="fin-card fin-truth-card" data-fin-card="truth">
      ${monthLine}
      ${uncatThis.count ? `
      <button class="fin-truth-row fin-truth-btn" type="button" data-fin-action="show-uncategorized">
        <span class="fin-truth-name">Uncategorized<span class="fin-of"> · ${uncatThis.count} transaction${uncatThis.count === 1 ? "" : "s"}, not in the totals below</span></span>
        <span class="fin-truth-amt">${formatFinMoney(uncatThis.spend)}</span>
        <span class="fin-truth-go" aria-hidden="true">›</span>
      </button>` : ""}
      ${staleSaved ? `
      <div class="fin-truth-row">
        <span class="fin-truth-name">${escapeHtml(truthMonthName)}'s saved totals are out of date<span class="fin-of"> · saved ${formatFinMoney(staleSaved.saved.spend)} spent, now ${formatFinMoney(staleSaved.now.spend)}</span></span>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="update-saved-month">Update</button>
      </div>` : ""}
      ${skippedMerchants ? `
      <div class="fin-truth-row">
        <span class="fin-truth-name">${skippedMerchants} merchant${skippedMerchants === 1 ? " is" : "s are"} skipped from review<span class="fin-of"> · their charges never come up to categorize</span></span>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="unskip-all-merchants">Bring back</button>
      </div>` : ""}
      ${owedBlock}
      ${closeBlock}
    </div>` : "";
  const budgetView = `
    ${truthCard}
    ${budgetPaceCard}
    <div class="fin-card fin-monthly-budget" data-fin-card="monthly-budget">
      <div class="fin-budget-kpis">
        ${budgetKpiBtn("card:income", "Income", formatFinMoney(income), incomeOpen)}
        <div class="fin-stat"><span class="fin-stat-label">Budgeted</span><span class="fin-stat-value">${formatFinMoney(expenses)}</span></div>
        <div class="fin-stat"><span class="fin-stat-label">Unallocated</span><span class="fin-stat-value${cashFlow < 0 ? " is-neg" : ""}">${formatFinMoney(cashFlow)}</span></div>
      </div>
      ${incomeOpen ? `<div class="fin-cards fin-budget-nested">${incomeBreakdown}</div>` : ""}
      <div class="fin-budget-search-row">
        <input type="search" class="fin-item-name fin-budget-search" placeholder="Search categories…" value="${escapeHtml(financeBudgetSearch)}" data-fin-budget-search aria-label="Search budget categories" />
        <button class="secondary-btn fin-add-btn fin-draft-budget-btn" type="button" data-fin-action="draft-budget-from-history" title="Set each category to its recent average spend">✨ Draft from history</button>
      </div>
    </div>
    <div class="fin-budget-groups">${groupCards}</div>`;

  // ── Attention state (tab dots) ─────────────────────────────────────────────
  const health = financeAccountHealth();
  const reviewCount = financeUnlabeledCount();
  // This month's actual net spend (spend portions are negative) — feeds Cash flow.
  const monthActualSpend = showActuals ? -[...catActuals.values()].reduce((s, v) => s + v, 0) : null;

  // Attention flags — drive the tab dots.
  // Unaddressed = still to review OR swiped-out-but-not-yet-confirmed (red-dot).
  const unconfirmedCount = allTxns.filter(financeTxnNeedsConfirm).length;
  const hasTxnAttention = reviewCount > 0 || unconfirmedCount > 0;
  // The Accounts underline follows exactly what the Accounts tab's "Needs your
  // attention" card lists (dismissed items don't count), so it's always explained.
  const hasAcctAttention = financeAccountsNeedingAttention().length > 0;

  // The section tabs are their own bar across the top of the window (Luke,
  // 2026-11-23): opaque edge to edge, so nothing shows through above or around
  // them while the page scrolls. The chosen tab is marked by an underline that
  // slides between tabs, like the Meal Plan's days. A tab with something to look
  // at carries the red underline under its name.
  const financeTabNav = `
    ${financeStalePullBanner()}
    <div class="fin-tabbar">
      <div class="fin-tabs" role="tablist" aria-label="Finance sections">
        ${FINANCE_TABS.map((t) => {
          const attn = (t.id === "transactions" && hasTxnAttention) || (t.id === "accounts" && hasAcctAttention);
          return `<button class="fin-tab${financeTab === t.id ? " is-active" : ""}${attn ? " has-attention" : ""}" type="button" role="tab" id="fin-tab-${t.id}" aria-controls="fin-tabpanel" aria-selected="${financeTab === t.id}" data-fin-action="fin-tab" data-tab="${t.id}"${attn ? ` aria-description="Needs attention"` : ""}><span class="fin-tab-label">${t.label}</span></button>`;
        }).join("")}
      </div>
    </div>`;

  // Two distinct paths instead of one generic button: a returning user who
  // dismissed bank linking already knows they want the manual path, and
  // shouldn't be funneled back through "connect a bank" copy every time they
  // land here. Both buttons go to the Accounts tab's Accounts card (linking and
  // manual-account creation live there) — UI/copy only, no new state or write path.
  const hasAccounts = (state.financeAccounts || []).length > 0;
  const connectPrompt = `
    <div class="fin-card fin-empty-onboard">
      <div class="fin-empty-title">${hasAccounts ? "No bank connected" : "Set up your finances"}</div>
      <div class="fin-empty-sub">Track balances, spending, and net worth here — link a bank for automatic updates, or keep it manual if you'd rather not connect one.</div>
      <div class="fin-empty-actions">
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="open-finance-panel" data-panel="bank-link">Link a bank</button>
        <button class="secondary-btn fin-add-btn" type="button" data-fin-action="track-manually">Track manually</button>
      </div>
      ${hasAccounts ? "" : `<div class="fin-empty-note">Read-only via SimpleFIN — Live never moves money.</div>`}
    </div>`;

  // Insights tab — forward-looking & trend surfaces (upcoming bills first).
  // Multi-month outlook: categories that have averaged over budget for the last
  // 3 complete months (financeCategoryHistoryAvg), not just this month's
  // in-progress pace (that's the Budget tab's budgetPaceCard, a same-month
  // projection). A category can clear the month-end pace check most months yet
  // still be a sustained problem the single-month view never surfaces.
  const outlookCategories = [];
  for (const g of (state.financeBudgetGroups || [])) {
    for (const c of (g.categories || [])) {
      const budget = financeCategoryTotal(c);
      if (!(budget > 0)) continue;
      const avg = financeCategoryHistoryAvg(g.id, c.id, 3);
      if (avg == null) continue;
      const over = avg - budget;
      if (over > Math.max(1, budget * 0.03)) outlookCategories.push({ group: g.label, name: c.name, over });
    }
  }
  outlookCategories.sort((a, b) => b.over - a.over);
  const budgetOutlookCard = outlookCategories.length ? `
    <div class="fin-card fin-insights-card">
      <div class="fin-subhead fin-accounts-title">3-month budget outlook</div>
      <div class="fin-hint">Averaged over budget for the last 3 months — likely to keep running over unless the budget or the spending changes.</div>
      ${outlookCategories.slice(0, 6).map((p) => `
        <div class="fin-pace-row">
          <span class="fin-pace-name">${escapeHtml(p.name)}<span class="fin-of"> · ${escapeHtml(p.group)}</span></span>
          <span class="fin-pace-amt is-over">~${formatFinMoney(p.over)}/mo over</span>
        </div>`).join("")}
      ${outlookCategories.length > 6 ? `<div class="fin-hint">+ ${outlookCategories.length - 6} more ${outlookCategories.length - 6 === 1 ? "category" : "categories"}.</div>` : ""}
    </div>` : "";
  const trends = financeSpendTrends(monthKey, uncatByMonth);
  const trendMax = Math.max(1, ...trends.series.map((s) => s.spend || 0));
  const trendsCard = trends.hasData ? `
    <div class="fin-card fin-insights-card">
      <div class="fin-subhead fin-accounts-title">Spending trend</div>
      <div class="fin-trend-bars">
        ${trends.series.map((s) => `
          <div class="fin-tbar${s.month === monthKey ? " is-current" : ""}" title="${escapeHtml(s.month)}${s.spend != null ? ` · ${formatFinMoney(s.spend)}` : ""}">
            <div class="fin-tbar-col"><i style="height:${s.spend != null ? Math.round((s.spend / trendMax) * 100) : 0}%"></i></div>
            <span class="fin-tbar-label">${new Date(s.month + "-15T12:00:00").toLocaleDateString(undefined, { month: "short" })}</span>
          </div>`).join("")}
      </div>
      ${trends.movers.length ? `
        <div class="fin-subhead" style="margin-top:14px;">Vs your recent average</div>
        ${trends.movers.map((m) => `
          <div class="fin-mover-row">
            <span class="fin-mover-name" title="${escapeHtml(m.name)}">${escapeHtml(String(m.name).split(" · ").pop())}</span>
            ${financeSparkline(m.spark, m.months, m.name)}
            <span class="fin-mover-cur">${formatFinMoney(m.cur)}</span>
            ${m.pct != null
              ? `<span class="fin-mover-delta ${m.delta > 0 ? "is-over" : "is-under"}" title="3-month average ${formatFinMoney(m.avg)}">${m.delta > 0 ? "▲" : "▼"} ${Math.abs(m.pct)}%</span>`
              : `<span class="fin-mover-delta is-over">new</span>`}
          </div>`).join("")}` : ""}
    </div>` : "";
  const cashflow = financeCashFlow(monthKey, uncatByMonth);
  const cfMax = Math.max(1, ...cashflow.series.flatMap((s) => [s.income || 0, s.spend || 0]));
  const cfIn = showActuals ? incomeActual : null;
  const cfOut = monthActualSpend != null ? monthActualSpend + (uncatThis.spend || 0) : null;
  const cfNet = (cfIn != null && cfOut != null) ? cfIn - cfOut : null;
  const cfUncat = cashflow.series.reduce((s, m) => s + (uncatByMonth.get(m.month)?.spend || 0), 0);
  const cashFlowCard = cashflow.hasData ? `
    <div class="fin-card fin-insights-card">
      <div class="fin-subhead fin-accounts-title">Cash flow</div>
      ${cfIn != null || cfOut != null ? `
      <div class="fin-cf-summary">
        <div class="fin-cf-stat"><span class="fin-cf-label">In</span><span class="fin-cf-val is-in">${formatFinMoney(cfIn || 0)}</span></div>
        <div class="fin-cf-stat"><span class="fin-cf-label">Out</span><span class="fin-cf-val is-out">${formatFinMoney(-(cfOut || 0))}</span></div>
        <div class="fin-cf-stat"><span class="fin-cf-label">Net</span><span class="fin-cf-val ${cfNet >= 0 ? "is-in" : "is-out"}">${cfNet >= 0 ? "+" : ""}${formatFinMoney(cfNet || 0)}</span></div>
      </div>` : ""}
      <div class="fin-cf-bars">
        ${cashflow.series.map((s) => `
          <div class="fin-cf-col${s.month === monthKey ? " is-current" : ""}" title="${escapeHtml(s.month)}${s.income != null ? ` · in ${formatFinMoney(s.income)}` : ""}${s.spend != null ? ` · out ${formatFinMoney(s.spend)}` : ""}">
            <div class="fin-cf-pair">
              <i class="fin-cf-in" style="height:${s.income != null ? Math.round((s.income / cfMax) * 100) : 0}%"></i>
              <i class="fin-cf-out" style="height:${s.spend != null ? Math.round((s.spend / cfMax) * 100) : 0}%"></i>
            </div>
            <span class="fin-tbar-label">${new Date(s.month + "-15T12:00:00").toLocaleDateString(undefined, { month: "short" })}</span>
          </div>`).join("")}
      </div>
      <div class="fin-cf-legend"><span class="fin-cf-key in">Money in</span><span class="fin-cf-key out">Money out</span></div>
      ${cfUncat > 0 ? `<p class="fin-hint">Money out includes ${formatFinMoney(cfUncat)} not categorized yet over these months.</p>` : ""}
    </div>` : "";
  // Subscriptions: every recurring charge with its yearly cost, a price change,
  // a possible duplicate, and where to cancel (finance-plan.js).
  const subsReview = subscriptionReview(state.financeRecurring);
  const subsById = new Map(subsReview.rows.map((r) => [r.id, r]));
  const subsCard = subsReview.rows.length ? `
    <div class="fin-card fin-insights-card">
      <div class="fin-subhead fin-accounts-title">Subscriptions &amp; recurring</div>
      <div class="fin-subs-total"><span>${subsReview.rows.length} recurring charge${subsReview.rows.length === 1 ? "" : "s"}</span><span>${formatFinMoney(subsReview.monthly)}<span class="fin-of">/mo · ${formatFinMoney(subsReview.yearly)}/yr</span></span></div>
      ${subsReview.rows.map((r) => `
        <div class="fin-sub-item">
          <div class="fin-sub-top"><span class="fin-sub-name">${escapeHtml(r.name)}</span><span class="fin-sub-amt">${formatFinMoney(r.monthly)}</span></div>
          <div class="fin-sub-meta">
            <span>day ${r.day} · ${formatFinMoney(r.yearly)}/yr</span>
            ${r.priceFrom != null ? `<span class="fin-sub-flag is-up">was ${formatFinMoney(r.priceFrom)}</span>` : ""}
            ${r.dupOf ? `<span class="fin-sub-flag">same as ${escapeHtml(subsById.get(r.dupOf)?.name || "another")}?</span>` : ""}
            <span class="fin-sub-actions">
              ${r.link ? `<button type="button" class="out-link-chip out-link-chip--small" ${linkOutAttrs({ webUrl: r.link, label: `Manage ${r.name}` }, escapeHtml)}>Cancel…</button>` : ""}
              <button type="button" class="fin-sub-not" data-fin-action="recurring-not" data-id="${escapeHtml(r.id)}" title="Not a recurring charge" aria-label="Not a recurring charge: ${escapeHtml(r.name)}">Not recurring</button>
            </span>
          </div>
        </div>`).join("")}
    </div>` : "";

  // Reports: where the viewed month's spend went (category breakdown) + CSV export.
  const catSpend = [...catActuals.entries()]
    .map(([k, v]) => ({ key: k, name: financeTxnLabelName(`cat:${k}`), amount: Math.abs(Number(v) || 0) }))
    .filter((c) => c.amount > 0)
    .sort((a, b) => b.amount - a.amount);
  // Shares are of everything that left the accounts, so Uncategorized is a row too.
  const catTotal = catSpend.reduce((s, c) => s + c.amount, 0) + uncatThis.spend;
  const reportRows = (() => {
    const top = catSpend.slice(0, 8);
    const restTotal = catSpend.slice(8).reduce((s, c) => s + c.amount, 0);
    const rows = [...top];
    if (restTotal > 0) rows.push({ key: "__other", name: "Other", amount: restTotal });
    if (uncatThis.spend > 0) rows.push({ key: "__uncat", name: "Uncategorized", amount: uncatThis.spend });
    return rows;
  })();
  const reportMax = Math.max(1, ...reportRows.map((r) => r.amount));
  // One whole split into parts: Needs / Wants / Savings / Uncategorized. Colored by
  // budget group in the groups' own order (so a group keeps its color whatever its
  // rank); Uncategorized is neutral. The rows below are its legend and table view.
  const shareParts = (() => {
    const parts = (state.financeBudgetGroups || []).map((g, i) => ({
      key: g.id, name: g.label || "Group", slot: i < 8 ? i + 1 : 0,
      amount: g.categories.reduce((s, c) => s + Math.abs(Number(catActuals.get(`${g.id}:${c.id}`)) || 0), 0),
    }));
    if (uncatThis.spend > 0) parts.push({ key: "__uncat", name: "Uncategorized", slot: 0, amount: uncatThis.spend });
    const total = parts.reduce((s, p) => s + p.amount, 0);
    return total > 0 ? parts.filter((p) => p.amount > 0).map((p) => ({ ...p, share: p.amount / total })) : [];
  })();
  const shareBar = shareParts.length > 1 ? `
      <div class="fin-share" role="img" aria-label="${escapeHtml(shareParts.map((p) => `${p.name} ${formatFinMoney(p.amount)}, ${Math.round(p.share * 100)}%`).join("; "))}">
        <div class="fin-share-bar">${shareParts.map((p) => `<i class="fin-share-seg s${p.slot}" style="flex-grow:${p.share.toFixed(4)}" title="${escapeHtml(`${p.name} · ${formatFinMoney(p.amount)} · ${Math.round(p.share * 100)}%`)}"></i>`).join("")}</div>
        <div class="fin-share-legend">${shareParts.map((p) => `<span class="fin-share-key"><i class="fin-share-dot s${p.slot}"></i>${escapeHtml(p.name)} <b>${Math.round(p.share * 100)}%</b></span>`).join("")}</div>
      </div>` : "";
  const reportsCard = financeLinkStatus?.connected ? `
    <div class="fin-card fin-insights-card">
      <div class="fin-report-head">
        <div class="fin-subhead fin-accounts-title">Where it went${isCurrentMonth ? "" : ` · ${escapeHtml(monthKey)}`}</div>
        <div class="fin-report-head-btns">
          <button class="secondary-btn fin-add-btn" type="button" data-fin-action="import-csv" title="Backfill past months from a transaction CSV">Import history</button>
          <button class="secondary-btn fin-add-btn" type="button" data-fin-action="export-csv">Export CSV</button>
        </div>
      </div>
      ${financeCsvImportPanelHtml()}
      ${shareBar}
      ${reportRows.length ? reportRows.map((c) => `
        <div class="fin-report-row">
          <div class="fin-report-top"><span class="fin-report-name">${escapeHtml(c.name)}</span><span class="fin-report-amt">${formatFinMoney(c.amount)} <span class="fin-of">· ${catTotal > 0 ? Math.round((c.amount / catTotal) * 100) : 0}%</span></span></div>
          <div class="fin-report-bar"><i style="width:${Math.round((c.amount / reportMax) * 100)}%"></i></div>
        </div>`).join("") : `<div class="fin-hint">No categorized spending yet this month.</div>`}
    </div>` : "";
  // Tax time: this year's tagged totals and the export (finance-tags.js).
  const taxYear = Number(monthKey.slice(0, 4));
  const taxSummary = taxYearSummary(allTxns.map((t) => ({ ...t, name: t.displayName || t.description || "" })), {
    year: taxYear, picked: state.financeTxnTax || {},
    categoryNameOf: (t) => { const l = t.label === "split" ? (t.split?.[0]?.label || "") : (t.label || ""); return l.startsWith("cat:") ? financeTxnLabelName(l) : ""; },
  });
  const taxKinds = Object.entries(taxSummary.totals);
  // Returns closing soon and warranties still in force (receipt-returns.js).
  const ret = upcomingReturns(financeReceiptList());
  const shortDate = (k) => new Date(k + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: k.slice(0, 4) === String(new Date().getFullYear()) ? undefined : "numeric" });
  const returnsCard = ret.returns.length || ret.warranties.length ? `
    <div class="fin-card fin-insights-card">
      <div class="fin-subhead fin-accounts-title">Returns &amp; warranties</div>
      ${ret.returns.map((r) => `<button class="fin-sub-top fin-tax-row fin-ret-row" type="button" data-fin-action="open-receipt" data-id="${escapeHtml(r.id)}"><span class="fin-sub-name">${escapeHtml(r.store)} · return by ${escapeHtml(shortDate(r.date))}</span><span class="fin-sub-amt${r.daysLeft <= 3 ? " is-soon" : ""}">${r.daysLeft === 0 ? "today" : `${r.daysLeft} day${r.daysLeft === 1 ? "" : "s"}`}</span></button>`).join("")}
      ${ret.warranties.slice(0, 8).map((r) => `<button class="fin-sub-top fin-tax-row fin-ret-row" type="button" data-fin-action="open-receipt" data-id="${escapeHtml(r.id)}"><span class="fin-sub-name">${escapeHtml(r.store)} · warranty</span><span class="fin-sub-amt fin-of">until ${escapeHtml(shortDate(r.date))}</span></button>`).join("")}
    </div>` : "";
  const taxCard = `
    <div class="fin-card fin-insights-card">
      <div class="fin-subhead fin-accounts-title">Tax time · ${taxYear}</div>
      ${taxKinds.length ? taxKinds.map(([k, v]) => `<div class="fin-sub-top fin-tax-row"><span class="fin-sub-name">${escapeHtml(taxLabel(k))}</span><span class="fin-sub-amt">${formatFinMoney(v)}</span></div>`).join("")
        : `<p class="fin-hint">Nothing tagged yet. Tag a transaction as a donation, medical, childcare, a 529 contribution or a business expense from its details; categories with those names are tagged for you.</p>`}
      <button class="secondary-btn fin-add-btn" type="button" data-fin-action="export-tax-year" data-year="${taxYear}">Export ${taxYear} for taxes</button>
    </div>`;
  // What Insights held, on the Budget tab now (Luke, 2026-11-23): the charts and
  // lists that explain the month. "Next 30 days", "Notable this month" and the
  // receipts list are gone (receipts live with their transactions).
  const budgetCharts = `${cashFlowCard}${reportsCard}${trendsCard}${budgetOutlookCard}${subsCard}${returnsCard}${taxCard}`;

  // Accounts tab (Luke, 2026-11-23): only the account list, with no box around
  // it, and a ⋯ at the top right for Edit accounts. Savings goals were removed;
  // Alerts, the bank link and Personal accounts are in Finance's gear menu; the
  // savings figures and net worth moved to Budget.
  const accountsPanel = `
    ${financeAccountsAttentionCard()}
    <div class="fin-accounts${financeAcctEditMode ? " is-editing" : ""}">
      <div class="fin-accounts-tools">
        ${financeAcctEditMode ? `<button class="secondary-btn fin-add-btn" type="button" data-fin-action="acct-edit-done">Done</button>` : ""}
        <button class="icon-btn fin-txn-more" type="button" data-fin-action="acct-more" aria-label="Account options" aria-haspopup="menu">${moreSvg}</button>
      </div>
      ${renderFinanceAccountsPanel()}
    </div>`;
  // Budget tab: the month's budget first, then the savings figures and net worth
  // (from Accounts), then the charts (from Insights).
  const tabBody =
    financeTab === "budget" ? `${showOnboard ? connectPrompt : ""}${budgetView}${personalCard}${savingsRow}${netWorthCard}${budgetCharts}`
    : financeTab === "accounts" ? `${showOnboard ? connectPrompt : ""}${accountsPanel}`
    : (txnsCard || connectPrompt);

  // Personal Finance used to open with a "Household · Net worth · Open in
  // Household" card on every tab; Luke removed it (2026-11-24). The views band
  // already gets you to Household.


  grid.innerHTML = `
    <section class="fin-panel">
      ${financeTabNav}
      <div class="fin-tab-body" id="fin-tabpanel" role="tabpanel" aria-labelledby="fin-tab-${financeTab}" tabindex="0" data-fin-tab-body="${financeTab}">${tabBody}</div>
    </section>`;

  if (!financeGridWired) {
    financeGridWired = true;
    grid.addEventListener("click", onFinanceGridClick);
    grid.addEventListener("change", onFinanceGridChange);
    grid.addEventListener("input", (e) => {
      if (e.target.matches?.("[data-fin-rename-field]")) {
        // Keep what's typed in the Edit view through a re-render (say, a category
        // picked after typing a name).
        const card = e.target.closest(".fin-txn-card");
        financeRenameDraft = {
          id: e.target.dataset.finRenameId,
          name: card?.querySelector('[data-fin-rename-field="name"]')?.value ?? "",
          note: card?.querySelector('[data-fin-rename-field="note"]')?.value ?? "",
        };
        return;
      }
      if (e.target.matches?.("[data-fin-budget-search]")) {
        financeBudgetSearch = e.target.value;
        applyBudgetSearch(); // live filter, no re-render (keeps the box focused)
        return;
      }
      // Live transaction search: re-render on each keystroke (the list can pull
      // in cross-month results, so a DOM-only filter won't do), then restore
      // focus + caret to the search box so typing is unbroken.
      if (e.target.matches?.('[data-fin-edit="txn-filter-q"]')) {
        financeTxnFilter.q = e.target.value; // raw (untrimmed) so spaces survive
        const caret = e.target.selectionStart;
        renderFinancePage();
        const box = grid.querySelector('[data-fin-edit="txn-filter-q"]');
        if (box) { box.focus(); try { box.setSelectionRange(caret, caret); } catch {} }
      }
    });
    grid.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target.matches?.('[data-fin-action][role="button"]')) {
        e.preventDefault();
        onFinanceGridClick(e);
      }
      if (e.target.matches?.("[data-fin-rename-id]")) {
        if (e.key === "Enter") { e.preventDefault(); saveRenameFromRow(e.target.closest(".fin-txn-row, .fin-txn-detail"), e.target.dataset.finRenameId); }
        else if (e.key === "Escape") { e.preventDefault(); cancelRenameTxn(); }
      }
    });
    document.addEventListener("click", (e) => {
      if (!financeNotifOpen) return;
      // The bell and its panel now live inside the Transactions card head/body
      // rather than a shared .fin-notif-wrap; keep the panel open for clicks on
      // either, and for the toggle-expand card head (so opening the txn list
      // doesn't also dismiss the notifications).
      if (e.target.closest(".fin-notif-btn, .fin-notif-panel, .fin-txns-head")) return;
      financeNotifOpen = false;
      renderFinancePage();
    }, { capture: true });
    grid.addEventListener("contextmenu", (e) => {
      const row = e.target.closest("[data-fin-txn-id]");
      if (row) { e.preventDefault(); showFinTxnMenu(e.clientX, e.clientY, row.dataset.finTxnId); return; }
      const acct = e.target.closest("[data-fin-acct-id]");
      if (acct) { e.preventDefault(); showFinAcctMenu(e.clientX, e.clientY, { type: "account", id: acct.dataset.finAcctId }); return; }
      const sub = e.target.closest("[data-fin-sub]");
      if (sub) { e.preventDefault(); showFinAcctMenu(e.clientX, e.clientY, { type: "sub", label: sub.dataset.finOwner, sub: sub.dataset.finSub }); return; }
      const owner = e.target.closest("[data-fin-owner]");
      if (owner) { e.preventDefault(); showFinAcctMenu(e.clientX, e.clientY, { type: "owner", label: owner.dataset.finOwner }); return; }
    });
  }

  // Re-apply the budget category filter after a render (edits rebuild the list).
  if (financeTab === "budget" && financeBudgetSearch) applyBudgetSearch();

  updateFinanceTabIndicator();
  updateFinanceStickyVars();
  wireFinanceScroll();
  // Entering the Transactions tab: start at the newest charge, with the upcoming
  // bills just above the top edge (a scroll up shows them).
  if (financeTab === "transactions" && financeTxnScrollPending) {
    const bills = grid.querySelector("[data-fin-bills]");
    const list = grid.querySelector("[data-fin-txn-list]");
    if (list && list.querySelector(".fin-txn-row")) {
      financeTxnScrollPending = false;
      if (bills) {
        const scroller = financeScroller();
        financeScrollTo(financeScrollTopOf(list, scroller) - financeStickyCover({ tools: true }), false);
      }
    }
  }
  if (financeTab !== "transactions") financeTxnScrollPending = true;
  refreshFinanceSettingsIfOpen();
}

// Right-click menu for the Accounts card — the edit/delete/label actions used
// to be inline buttons on every row; moving them here keeps the standard view
// to just names and balances. Each item routes through onFinanceGridClick by
// synthesizing the same data-fin-action element the old buttons carried, so
// all the existing confirm/prompt logic is reused unchanged.
function showFinAcctMenu(x, y, opts) {
  document.getElementById("finAcctMenu")?.remove();
  let items = [];
  if (opts.type === "account") {
    items = [
      { label: "Edit account", action: "toggle-expand", data: { id: `edit:${opts.id}` } },
      { label: "Delete account", danger: true, action: "delete-account", data: { id: opts.id } },
    ];
  } else if (opts.type === "owner") {
    items = [
      { label: "Rename person", action: "rename-label", data: { label: opts.label } },
      { label: "Delete person", danger: true, action: "delete-label", data: { label: opts.label } },
    ];
  } else {
    items = [
      { label: "Rename category", action: "rename-category", data: { sub: opts.sub } },
      { label: "Delete category", danger: true, action: "delete-category", data: { sub: opts.sub } },
    ];
  }
  const menu = document.createElement("div");
  menu.id = "finAcctMenu";
  menu.className = "fin-txn-menu";
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - 180)) + "px";
  menu.style.top = Math.min(y, usableViewportBottom() - 40 - items.length * 34) + "px";
  menu.innerHTML = items.map((it, i) => `<button class="fin-txn-menu-option${it.danger ? " fin-danger" : ""}" type="button" data-i="${i}">${escapeHtml(it.label)}</button>`).join("");
  menu.querySelectorAll("button").forEach((btn, i) => btn.addEventListener("click", () => {
    menu.remove();
    const it = items[i];
    const el = document.createElement("button");
    el.dataset.finAction = it.action;
    for (const [k, v] of Object.entries(it.data || {})) el.dataset[k] = v;
    onFinanceGridClick({ target: el });
    refreshFinanceSettingsIfOpen();
  }));
  // A modal <dialog> sits in the top layer; a menu on document.body would hide
  // behind it. Append to the open dialog so the menu shows above it.
  const host = elements.contextSettingsDialog?.open ? elements.contextSettingsDialog : document.body;
  host.appendChild(menu);
  setTimeout(() => document.addEventListener("click", () => menu.remove(), { once: true, capture: true }), 0);
}

// Right-click menu on a transaction row — currently just Rename, but gives
// merchant-level actions a home off the row itself so the list stays clean.
function showFinTxnMenu(x, y, txnId) {
  document.getElementById("finTxnMenu")?.remove();
  const isManual = financeLabeledTxns().find((t) => t.id === txnId)?.isManual;
  const menu = document.createElement("div");
  menu.id = "finTxnMenu";
  menu.className = "fin-txn-menu";
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - 180)) + "px";
  menu.style.top = Math.min(y, usableViewportBottom() - 90) + "px";
  menu.innerHTML = `
    <button class="fin-txn-menu-option" type="button" data-menu-action="rename">Edit</button>
    ${isManual ? `
    <button class="fin-txn-menu-option" type="button" data-menu-action="edit">Edit transaction</button>
    <button class="fin-txn-menu-option fin-danger" type="button" data-menu-action="delete">Delete transaction</button>` : ""}`;
  menu.querySelector('[data-menu-action="rename"]').addEventListener("click", () => {
    menu.remove();
    startRenameTxn(txnId);
  });
  menu.querySelector('[data-menu-action="edit"]')?.addEventListener("click", () => {
    menu.remove();
    openManualTxnForm(financeManualEntry(txnId));
  });
  menu.querySelector('[data-menu-action="delete"]')?.addEventListener("click", () => {
    menu.remove();
    deleteManualTxn(txnId);
  });
  document.body.appendChild(menu);
  setTimeout(() => document.addEventListener("click", () => menu.remove(), { once: true, capture: true }), 0);
}

// A small menu under a ⋯ button (right-aligned to it). items: { label, run, danger,
// checked, sub: [items] } — an item with `sub` swaps the menu to that list, with a
// back row. Closes on any tap outside it.
function showFinMenuAt(anchor, items, id = "finMoreMenu") {
  document.getElementById(id)?.remove();
  const menu = document.createElement("div");
  menu.id = id;
  menu.className = "fin-txn-menu";
  menu.setAttribute("role", "menu");
  const draw = (list, back) => {
    menu.innerHTML = `${back ? `<button class="fin-txn-menu-option fin-menu-back" type="button" role="menuitem" data-i="back">‹ Back</button>` : ""}${list.map((it, i) => `<button class="fin-txn-menu-option${it.danger ? " fin-danger" : ""}${it.checked ? " is-checked" : ""}" type="button" role="menuitem" data-i="${i}">${escapeHtml(it.label)}${it.sub ? `<span class="fin-menu-more" aria-hidden="true">›</span>` : ""}${it.checked ? `<span class="fin-menu-check" aria-hidden="true">✓</span>` : ""}</button>`).join("")}`;
    menu.onclick = (e) => {
      const b = e.target.closest("[data-i]");
      if (!b) return;
      e.stopPropagation();
      if (b.dataset.i === "back") { draw(items, null); place(); return; }
      const it = list[Number(b.dataset.i)];
      if (it?.sub) { draw(it.sub, list); place(); return; }
      menu.remove();
      it?.run?.();
    };
  };
  const place = () => {
    const r = anchor.getBoundingClientRect();
    const w = menu.offsetWidth || 200;
    menu.style.left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) + "px";
    const h = menu.offsetHeight || 160;
    const below = r.bottom + 4;
    menu.style.top = (below + h > usableViewportBottom() - 8 ? Math.max(8, r.top - h - 4) : below) + "px";
  };
  draw(items, null);
  document.body.appendChild(menu);
  place();
  setTimeout(() => document.addEventListener("click", function off(e) {
    if (menu.contains(e.target)) { document.addEventListener("click", off, { once: true, capture: true }); return; }
    menu.remove();
  }, { once: true, capture: true }), 0);
}

// The ⋯ menu on an open transaction card (Luke, 2026-11-23): the editing tools,
// kept out of the card so it reads cleanly. Most categorizing still happens in
// the notifications deck.
function showFinTxnMoreMenu(anchor, txnId) {
  const t = financeLabeledTxns().find((x) => x.id === txnId);
  if (!t) return;
  const spend = (t.amount || 0) < 0;
  const trips = financeTrips();
  const tripId = (state.financeTxnTrip || {})[t.id] || "";
  const items = [{ label: "Edit", run: () => startRenameTxn(t.id) }];
  if (spend && trips.length) {
    items.push({ label: "Trip", sub: [
      { label: "No trip", checked: !tripId, run: () => { financeTagTrip(t.id, ""); renderFinancePage(); } },
      ...trips.map((tr) => ({ label: tr.name || "Trip", checked: tr.id === tripId, run: () => { financeTagTrip(t.id, tr.id); renderFinancePage(); } })),
    ] });
  }
  if (spend) {
    items.push({ label: "Split into categories", run: () => startSplitTxn(t.id) });
    items.push({ label: "Scan receipt", run: () => startScanReceiptForTxn(t.id) });
  }
  if (financeTxnNeedsConfirm(t)) items.push({ label: "Mark reviewed", run: () => { financeConfirmTxn(t.id); renderFinancePage(); } });
  showFinMenuAt(anchor, items);
}

// The ⋯ at the top right of the Accounts tab: Edit accounts turns on the editing
// controls (labels, ✎ per account, add an account); Done turns them off.
function showFinAcctMoreMenu(anchor) {
  showFinMenuAt(anchor, [
    { label: financeAcctEditMode ? "Done editing" : "Edit accounts", run: () => { financeAcctEditMode = !financeAcctEditMode; if (!financeAcctEditMode) [...financeExpanded].filter((k) => String(k).startsWith("edit:")).forEach((k) => financeExpanded.delete(k)); renderFinancePage(); } },
  ]);
}

// ── Scrolling: pinned bar, tucking tools, pinned dates ──────────────────────
// The element the Finance page scrolls in (#financeMainPage on a laptop; the page
// itself where the window grows to fit, as on a phone).
function financeScroller() {
  let el = elements.financePlannerGrid?.parentElement;
  while (el && el !== document.body) {
    const oy = getComputedStyle(el).overflowY;
    if (oy === "auto" || oy === "scroll") return el;
    el = el.parentElement;
  }
  return document.scrollingElement || document.documentElement;
}
function financeScrollTopOf(el, scroller) {
  const base = scroller === document.scrollingElement || scroller === document.documentElement ? 0 : scroller.getBoundingClientRect().top;
  return el.getBoundingClientRect().top - base + scroller.scrollTop;
}
// Height covered at the top by the pinned tab bar (and the tools row when out).
function financeStickyCover({ tools = !financeToolsTucked } = {}) {
  const grid = elements.financePlannerGrid;
  const bar = grid?.querySelector(".fin-tabbar");
  const toolsEl = grid?.querySelector("[data-fin-tools]");
  return financeTabBarTopHeight(bar) + (tools && toolsEl ? toolsEl.offsetHeight : 0);
}
// How much of the window's top the tab bar covers: none when the Bottom-up
// layout puts the tabs along the window's foot (its CSS marks the bar with
// --fin-bar-at-foot: 1; Luke, 2026-11-30).
function financeTabBarTopHeight(bar) {
  if (!bar) return 0;
  return getComputedStyle(bar).getPropertyValue("--fin-bar-at-foot").trim() === "1" ? 0 : bar.offsetHeight;
}
function financeScrollTo(top, smooth) {
  const scroller = financeScroller();
  financeProgrammaticScrollUntil = Date.now() + (smooth ? 700 : 120);
  scroller.scrollTo({ top: Math.max(0, top), behavior: smooth ? "smooth" : "auto" });
}
function financeScrollToTop() {
  financeToolsTucked = false;
  elements.financePlannerGrid?.querySelector("[data-fin-tools]")?.classList.remove("is-tucked");
  requestAnimationFrame(() => {
    const list = elements.financePlannerGrid?.querySelector("[data-fin-card=\"txns\"]");
    if (list) financeScrollTo(financeScrollTopOf(list, financeScroller()) - financeStickyCover({ tools: false }) , false);
  });
}
// Put an opened charge right under the pinned bar and its day's date. The tools
// row tucks away so the card gets the room.
function scrollFinanceTxnToTop(txnId) {
  requestAnimationFrame(() => {
    const grid = elements.financePlannerGrid;
    const row = grid?.querySelector(`.fin-txn-row[data-id="${CSS.escape(txnId)}"]`);
    if (!row) return;
    financeToolsTucked = true;
    grid.querySelector("[data-fin-tools]")?.classList.add("is-tucked");
    updateFinanceStickyVars();
    const dayHead = row.closest(".fin-txn-day")?.querySelector(".fin-txn-day-head");
    const scroller = financeScroller();
    financeScrollTo(financeScrollTopOf(row, scroller) - financeStickyCover({ tools: false }) - (dayHead?.offsetHeight || 0), true);
  });
}
// The pinned offsets, from the bar's and tools' real heights (they change with
// the text size and the view).
function updateFinanceStickyVars() {
  const grid = elements.financePlannerGrid;
  if (!grid) return;
  const bar = grid.querySelector(".fin-tabbar");
  const tools = grid.querySelector("[data-fin-tools]");
  const barH = financeTabBarTopHeight(bar);
  const toolsH = tools?.offsetHeight || 0;
  grid.style.setProperty("--fin-bar-h", `${barH}px`);
  grid.style.setProperty("--fin-tools-h", `${toolsH}px`);
  grid.classList.toggle("fin-tools-tucked", Boolean(financeToolsTucked));
}
// Tuck the tools row on a scroll down, bring it back on any scroll up. Ignores
// the page's own scrolls (opening a card, entering the tab).
function wireFinanceScroll() {
  const scroller = financeScroller();
  const target = scroller === document.scrollingElement || scroller === document.documentElement ? window : scroller;
  if (financeScrollWired === target) return;
  if (financeScrollWired) financeScrollWired.removeEventListener("scroll", onFinanceScroll);
  financeScrollWired = target;
  financeLastScrollTop = scroller.scrollTop;
  target.addEventListener("scroll", onFinanceScroll, { passive: true });
}
let financeLastScrollTop = 0;
function onFinanceScroll() {
  if (getActiveAppArea?.() !== "finance" || financeTab !== "transactions") return;
  const scroller = financeScroller();
  const top = scroller.scrollTop;
  const dy = top - financeLastScrollTop;
  financeLastScrollTop = top;
  if (Date.now() < financeProgrammaticScrollUntil || Math.abs(dy) < 4) return;
  const grid = elements.financePlannerGrid;
  const tools = grid?.querySelector("[data-fin-tools]");
  if (!tools) return;
  // Past the tools' own place in the page (measured from their in-flow container,
  // since the pinned row's position moves with the scroll).
  const home = tools.closest("[data-fin-card=\"txns\"]") || tools;
  const pastTools = top > financeScrollTopOf(home, scroller) - financeStickyCover({ tools: false }) + tools.offsetHeight;
  const tuck = dy > 0 && pastTools;
  if (tuck === financeToolsTucked && (dy > 0 || !financeToolsTucked)) return;
  financeToolsTucked = dy > 0 ? tuck : false;
  tools.classList.toggle("is-tucked", financeToolsTucked);
  grid.classList.toggle("fin-tools-tucked", financeToolsTucked);
}
// The sliding underline under the chosen tab (the Meal Plan day tabs' look): it
// moves from where it was to the new tab. The offsets live on the grid, which
// survives each re-render, so the new bar starts where the old one stood.
function updateFinanceTabIndicator() {
  const grid = elements.financePlannerGrid;
  const tabs = grid?.querySelector(".fin-tabs");
  const active = tabs?.querySelector(".fin-tab.is-active");
  if (!active) return;
  void tabs.offsetWidth; // start from the old position (style is resolved first)
  const set = () => {
    grid.style.setProperty("--fin-tab-l", `${active.offsetLeft}px`);
    grid.style.setProperty("--fin-tab-w", `${active.offsetWidth}px`);
  };
  if (!grid.style.getPropertyValue("--fin-tab-w")) set(); else requestAnimationFrame(set);
}

// Resolves a "cat:<group>:<category>" scope to the live category object.
function financeScopeCategory(scope) {
  const [kind, a, b] = String(scope || "").split(":");
  if (kind !== "cat") return null;
  const group = (state.financeBudgetGroups || []).find((g) => g.id === a);
  return group?.categories.find((c) => c.id === b) || null;
}

// Resolves a data-scope string to the live items array it addresses.
function financeScopeItems(scope) {
  const [kind, a, b] = String(scope || "").split(":");
  if (kind === "cat") {
    return financeScopeCategory(scope)?.items || null;
  }
  const personal = (state.financePersonal || []).find((p) => p.id === a);
  if (!personal) return null;
  if (kind === "pinc") return personal.incomeItems;
  if (kind === "pexp") return personal.expenseItems;
  return null;
}

function onFinanceGridClick(e) {
  const btn = e.target.closest("[data-fin-action]");
  if (!btn) return;
  const action = btn.dataset.finAction;
  // Bank-link actions are async and don't touch budget state
  if (action === "link-banks") { linkFinanceBanks(); return; }
  if (action === "open-household") { openHouseholdFinance?.(); return; }
  if (action === "refresh-live") { refreshFinanceLive(true); return; }
  if (action === "unlink-banks") { unlinkFinanceBanks(); return; }
  if (action === "remap-account") { remapFinanceAccount(btn.dataset.old); return; }
  if (action === "move-review") { financeMoveCall(false); return; }
  if (action === "move-confirm") { financeMoveCall(true); return; }
  if (action === "move-cancel") { financeMove.report = null; financeMove.error = ""; renderFinancePage(); return; }
  if (action === "toggle-notifs") { openFinanceTxnReview(); return; }
  if (action === "review-txns") { openFinanceTxnReview(); return; }
  if (action === "fin-tab") {
    const next = btn.dataset.tab || "transactions";
    if (next !== financeTab) { financeTab = next; financeToolsTucked = false; financeTxnScrollPending = true; financeScrollTo(0, false); }
    renderFinancePage();
    return;
  }
  if (action === "acct-more") { showFinAcctMoreMenu(btn); return; }
  if (action === "acct-edit-done") { financeAcctEditMode = false; [...financeExpanded].filter((k) => String(k).startsWith("edit:")).forEach((k) => financeExpanded.delete(k)); renderFinancePage(); return; }
  if (action === "open-finance-panel") { openFinanceSettingsPanel(btn.dataset.panel || "bank-link"); return; }
  if (action === "fin-budget-group") { financeBudgetOpenGroup = financeBudgetOpenGroup === btn.dataset.id ? null : btn.dataset.id; renderFinancePage(); return; }
  if (action === "export-csv") { exportFinanceCsv(financeViewMonth); return; }
  if (action === "import-csv") { startFinanceCsvImport(); return; }
  if (action === "set-cat-budget") {
    const g = (state.financeBudgetGroups || []).find((x) => x.id === btn.dataset.group);
    const c = g?.categories.find((x) => x.id === btn.dataset.id);
    if (c) { financeSetCategoryBudget(c, Number(btn.dataset.amount) || 0); persist(); renderFinancePage(); }
    return;
  }
  if (action === "draft-budget-from-history") {
    const targets = [];
    for (const g of (state.financeBudgetGroups || [])) for (const c of (g.categories || [])) {
      const avg = financeCategoryHistoryAvg(g.id, c.id);
      if (avg != null) targets.push({ c, avg });
    }
    if (!targets.length) { alert("No spending history yet to draft a budget from — it fills in as months of transactions are recorded, or import past months now via Insights → Reports → “Import history”."); return; }
    if (!confirm(`Set ${targets.length} categor${targets.length === 1 ? "y" : "ies"} to recent-average spend? This replaces their current budget amounts (you can still tweak each afterward).`)) return;
    targets.forEach(({ c, avg }) => financeSetCategoryBudget(c, avg));
    persist(); renderFinancePage(); return;
  }
  if (action === "start-split") { startSplitTxn(btn.dataset.id); return; }
  if (action === "open-receipt") { openReceiptDetail(btn.dataset.id); return; }
  // The receipt mark: Edit receipt, or View receipt — the scan or the email
  // (Luke, 2026-12-01).
  if (action === "receipt-menu") {
    const id = btn.dataset.id;
    showFinMenuAt(btn, [
      { label: "Edit receipt", run: () => openReceiptDetail(id) },
      { label: "View receipt", run: () => { try { viewReceiptSource?.(id); } catch { /* nothing to show */ } } },
    ]);
    return;
  }
  if (action === "approve-receipt-items") {
    // Every item's suggestion becomes its category, and the purchase is filed item
    // by item (recordFinanceReceiptCategories also remembers each item).
    const t = financeLabeledTxns().find((x) => x.id === btn.dataset.id);
    const rc = financeReceiptList().find((r) => r.id === btn.dataset.receipt);
    if (!t || !rc) return;
    const lines = financeReceiptLines(rc).map((l) => ({ id: l.id, name: l.name, price: l.price, label: l.label }));
    if (recordFinanceReceiptCategories(t.id, t.description, rc.id, lines)) {
      invalidateFinanceLabeled();
      updateFinanceMonthActuals();
      setPageNotifCount("finance", financeBellCount());
      persist();
      renderFinancePage();
    }
    return;
  }
  if (action === "open-receipt-item") { openReceiptDetail(btn.dataset.id, { lineId: btn.dataset.line || "" }); return; }
  if (action === "receipt-paid-cash") { financeReceiptPaidCash(btn.dataset.id); return; }
  if (action === "receipt-not-purchase") { financeReceiptNotPurchase(btn.dataset.id); return; }
  if (action === "itemize-email") {
    const t = financeLabeledTxns().find((x) => x.id === btn.dataset.id);
    const receipt = t && financeReceiptForTxn(t);
    startSplitTxn(btn.dataset.id);
    if (receipt) linkReceiptToFinanceTxn(receipt.id, btn.dataset.id);
    if (receipt && financeSplitDraft) {
      const src = (receipt.portions || []).length ? receipt.portions : null;
      if (src) financeSplitDraft.portions = src.map((p) => ({ label: p.label || "", amount: p.amount }));
      renderFinancePage();
    }
    return;
  }
  if (action === "confirm-txn") { financeConfirmTxn(btn.dataset.id); renderFinancePage(); return; }
  if (action === "add-goal") {
    if (!Array.isArray(state.financeGoals)) state.financeGoals = [];
    const id = createId("fin-goal");
    state.financeGoals.push({ id, name: "", target: 0, current: 0, targetDate: "" });
    financeExpanded.add(`goal:${id}`); // open the new goal's editor
    persist(); renderFinancePage(); return;
  }
  if (action === "delete-goal") {
    state.financeGoals = (state.financeGoals || []).filter((g) => g.id !== btn.dataset.id);
    recordDeletion("financeGoals", btn.dataset.id); // tombstone so the delete survives sync
    persist(); renderFinancePage(); return;
  }
  if (action === "toggle-txn-expand") { financeTxnListExpanded = !financeTxnListExpanded; renderFinancePage(); return; }
  // Bank linking and manual accounts live on the Accounts tab (Settings › Finance
  // was removed 2026-10-14): switch to it and bring the Accounts card into view.
  if (action === "open-finance-settings") {
    document.getElementById("finReviewOverlay")?.remove(); // opened from the bell's alert card
    financeNotifOpen = false;
    financeTab = "accounts";
    renderFinancePage();
    openFinanceSettingsPanel("bank-link"); // reconnecting lives in Finance's gear menu › Bank Link
    return;
  }
  if (action === "track-manually") {
    financeTab = "accounts";
    financeAcctEditMode = true; // the add-an-account row shows in edit mode
    renderFinancePage();
    return;
  }
  if (action === "dismiss-alert") {
    if (!state.financeDismissedAlerts || typeof state.financeDismissedAlerts !== "object") state.financeDismissedAlerts = {};
    if (btn.dataset.key) state.financeDismissedAlerts[btn.dataset.key] = true;
    btn.closest(".fin-alert")?.remove(); // clear it right away, don't wait on the re-render
    persist();
    renderFinancePage();
    setPageNotifCount("finance", financeBellCount());
    return;
  }
  if (action === "show-uncategorized") {
    financeTab = "transactions";
    Object.assign(financeTxnFilter, { q: "", kind: "unlabeled", account: "", from: "", to: "" });
    renderFinancePage();
    return;
  }
  if (action === "update-saved-month") {
    // Same conditions as the offer: stored history must cover the whole month.
    const month = financeViewMonth;
    const txns = financeLabeledTxns();
    if (month === financeCurrentMonthKey() || financeMonthClosed(month) || !financeStoreActive() || !financeTxnsCoverMonth(txns, month, financeCurrentMonthKey())) return;
    if (!state.financeMonthActuals || typeof state.financeMonthActuals !== "object") state.financeMonthActuals = {};
    state.financeMonthActuals[month] = financeMonthEntry(txns, month, financeTxnPortions);
    persist();
    renderFinancePage();
    return;
  }
  if (action === "txn-tag-trip") { financeTagTrip(btn.dataset.id, btn.dataset.trip || ""); renderFinancePage(); return; }
  if (action === "export-tax-year") { exportFinanceTaxYear(Number(btn.dataset.year) || new Date().getFullYear()); return; }
  // Who owes whom (Luke, 2026-11-23).
  if (action === "toggle-owed") {
    const key = `owed:${btn.dataset.by || ""}`;
    if (financeExpanded.has(key)) financeExpanded.delete(key); else financeExpanded.add(key);
    renderFinancePage();
    return;
  }
  if (action === "settle-open" || action === "settle-cancel") {
    financeSettleFormBy = action === "settle-open" ? (btn.dataset.by || "") : "";
    renderFinancePage();
    if (financeSettleFormBy) setTimeout(() => document.querySelector("[data-fin-settle-amount]")?.focus(), 0);
    return;
  }
  if (action === "settle-save" || action === "settle-confirm") {
    // amount > 0: the person paid the household; < 0: the household paid the person.
    const by = btn.dataset.by || "";
    let amount;
    if (action === "settle-save") {
      const raw = parseFinAmount(btn.closest(".fin-owed-form")?.querySelector("[data-fin-settle-amount]")?.value || "");
      amount = Math.round(Math.abs(Number(raw) || 0) * 100) / 100 * (btn.dataset.dir === "-1" ? -1 : 1);
    } else {
      amount = Math.round((Number(btn.dataset.amount) || 0) * 100) / 100;
    }
    if (!by || !amount) return;
    if (!Array.isArray(state.financeSettlements)) state.financeSettlements = [];
    const txnId = action === "settle-confirm" ? (btn.dataset.txn || "") : "";
    state.financeSettlements.push({ id: createId("settle"), by, amount, at: new Date().toISOString(), ...(txnId ? { txnId } : {}) });
    // The matched transfer is money moving between your own accounts, not income
    // or spending: file it as Account management unless it already has a label.
    if (txnId && !(state.financeTxnLabels || {})[txnId]) {
      if (!state.financeTxnLabels || typeof state.financeTxnLabels !== "object") state.financeTxnLabels = {};
      state.financeTxnLabels[txnId] = "mgmt";
      invalidateFinanceLabeled();
      updateFinanceMonthActuals();
    }
    financeSettleFormBy = "";
    persist();
    renderFinancePage();
    showMailToast("Settled up.");
    return;
  }
  if (action === "paid-personally") {
    openManualTxnForm(null);
    if (financeManualForm) { financeManualForm.paidBy = getAuthSession()?.user?.id || ""; financeManualForm.account = "Own money"; }
    renderFinancePage();
    return;
  }
  if (action === "settle-owed") {
    // Records that the person paid the household back what they owed right now.
    const by = btn.dataset.by || "";
    const amount = Math.round((Number(btn.dataset.amount) || 0) * 100) / 100;
    if (!by || !(amount > 0)) return;
    if (!Array.isArray(state.financeSettlements)) state.financeSettlements = [];
    state.financeSettlements.push({ id: createId("settle"), by, amount, at: new Date().toISOString() });
    persist();
    renderFinancePage();
    return;
  }
  if (action === "close-month" || action === "reopen-month") {
    const month = financeViewMonth;
    if (!(month < financeCurrentMonthKey())) return;
    if (!state.financeClosedMonths || typeof state.financeClosedMonths !== "object") state.financeClosedMonths = {};
    state.financeClosedMonths[month] = action === "close-month" ? { at: new Date().toISOString() } : false;
    persist();
    renderFinancePage();
    return;
  }
  if (action === "unskip-all-merchants") {
    // Merged across devices by key, so a skip is turned off (false), not deleted.
    const skips = (state.financeLabelSkips && typeof state.financeLabelSkips === "object") ? state.financeLabelSkips : {};
    for (const k of Object.keys(skips)) skips[k] = false;
    state.financeLabelSkips = skips;
    persist();
    setPageNotifCount("finance", financeBellCount());
    renderFinancePage();
    return;
  }
  if (action === "skip-label-group") {
    if (!state.financeLabelSkips || typeof state.financeLabelSkips !== "object") state.financeLabelSkips = {};
    if (btn.dataset.key) state.financeLabelSkips[btn.dataset.key] = dateKeyFromDate(new Date());
    btn.closest(".fin-notif-labelrow")?.remove(); // clear it right away, don't wait on the re-render
    invalidateFinanceLabeled();
    persist();
    renderFinancePage();
    setPageNotifCount("finance", financeBellCount());
    return;
  }
  if (action === "rename-txn-start") { startRenameTxn(btn.dataset.id); return; }
  if (action === "rename-txn-cancel") { cancelRenameTxn(); return; }
  if (action === "rename-txn-save") { saveRenameFromRow(btn.closest(".fin-txn-row, .fin-txn-detail"), btn.dataset.id); return; }
  if (action === "link-return") { recordFinanceTxnLink(btn.dataset.id, btn.dataset.purchaseId); return; }
  if (action === "unlink-return") { clearFinanceTxnLink(btn.dataset.id); return; }
  if (action === "return-link-search-start") {
    financeReturnLinkSearch = { txnId: btn.dataset.id, q: "" };
    renderFinancePage();
    requestAnimationFrame(() => document.querySelector('[data-fin-edit="return-link-q"]')?.focus());
    return;
  }
  if (action === "return-link-search-cancel") { financeReturnLinkSearch = null; renderFinancePage(); return; }
  if (action === "detail-scan-receipt") { startScanReceiptForTxn(btn.dataset.id); return; }
  if (action === "view-receipt-image") { viewReceiptImage(btn.dataset.id); return; }
  if (action === "remove-receipt-image") {
    if (confirm("Remove the kept receipt image for this transaction?")) deleteReceiptImage(btn.dataset.id);
    return;
  }
  if (action === "attach-receipt-image") {
    const txnId = btn.dataset.id;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = () => {
      const file = input.files && input.files[0];
      if (file) uploadReceiptImage(txnId, file).catch((e) => alert("Couldn't keep that image: " + (e?.message || "unknown error")));
    };
    input.click();
    return;
  }
  if (action === "flip-txn-sign") { toggleFinanceTxnSignFlip(btn.dataset.id); return; }
  if (action === "open-txn-detail") {
    const opening = financeDetailTxnId !== btn.dataset.id;
    financeDetailTxnId = opening ? btn.dataset.id : null;
    if (financeRenamingTxnId && financeRenamingTxnId !== financeDetailTxnId) { financeRenamingTxnId = null; financeRenameDraft = null; }
    renderFinancePage();
    // Bring the opened charge to the top of the window so its card is in full
    // view without scrolling (Luke, 2026-11-23).
    if (opening) scrollFinanceTxnToTop(btn.dataset.id);
    if (opening) {
      const t = financeLabeledTxns().find((x) => x.id === btn.dataset.id);
      const rc = t ? financeReceiptForTxn(t) : null;
      if (rc) requestFinanceItemAiGuesses(financeReceiptLines(rc)).catch(() => {});
    }
    return;
  }
  if (action === "txn-more") { showFinTxnMoreMenu(btn, btn.dataset.id); return; }
  // Tapping a category or merchant in a card shows only that one (Luke, 2026-11-23).
  if (action === "filter-category" || action === "filter-merchant" || action === "filter-account") {
    if (action === "filter-category") financeTxnFilter.kind = btn.dataset.label || "";
    else if (action === "filter-account") financeTxnFilter.account = btn.dataset.account || "";
    else financeTxnFilter.merchant = btn.dataset.key || "";
    financeDetailTxnId = null;
    financeTxnListExpanded = false;
    financeTab = "transactions";
    renderFinancePage();
    financeScrollToTop();
    return;
  }
  if (action === "clear-txn-scope") {
    if (btn.dataset.key === "merchant") financeTxnFilter.merchant = "";
    else if (btn.dataset.key === "account") financeTxnFilter.account = "";
    else financeTxnFilter.kind = "";
    renderFinancePage();
    return;
  }
  if (action === "close-txn-detail") { financeDetailTxnId = null; financeRenamingTxnId = null; financeRenameDraft = null; renderFinancePage(); return; }
  if (action === "open-taxes") { openTaxes?.(); return; }
  if (action === "txn-search-toggle") {
    const f = financeTxnFilter;
    if (financeSearchOpen || f.q) {
      financeSearchOpen = false;
      if (f.q) { f.q = ""; }
    } else {
      financeSearchOpen = true;
    }
    renderFinancePage();
    if (financeSearchOpen) requestAnimationFrame(() => document.querySelector(".fin-txn-tools .fin-txn-search")?.focus());
    return;
  }
  if (action === "txn-filter-open") { openFinanceTxnFilter(); return; }
  if (action === "manual-txn-open") { openManualTxnForm(null); return; }
  if (action === "manual-txn-edit") {
    const t = financeLabeledTxns().find((x) => x.id === btn.dataset.id);
    if (t?.isManual) openManualTxnForm(financeManualEntry(t.id));
    return;
  }
  if (action === "manual-txn-delete") { deleteManualTxn(btn.dataset.id); return; }
  if (action === "manual-txn-cancel") { cancelManualTxnForm(); return; }
  if (action === "csv-import-cancel") { financeCsvImport = null; renderFinancePage(); return; }
  if (action === "csv-import-confirm") { confirmFinanceCsvImport(); return; }
  if (action === "csv-import-undo") { if (confirm("Remove the transactions from this import?")) undoFinanceCsvImport(btn.dataset.id); return; }
  if (action === "manual-txn-save") {
    const box = btn.closest(".fin-split-editor");
    const field = (name) => box?.querySelector(`[data-fin-manual="${name}"]`)?.value || "";
    saveManualTxnForm({ id: financeManualForm?.id || null, date: field("date"), desc: field("desc"), amount: field("amount"), account: field("account"), label: field("label"), paidBy: field("paidBy") });
    return;
  }
  if (action.startsWith("recurring-")) {
    const r = (state.financeRecurring || []).find((x) => x.id === btn.dataset.id);
    if (!r) return;
    if (action === "recurring-not") r.active = false;
    else if (action === "recurring-ignore") r.newAck = true;
    else if (action === "recurring-price-update") {
      const li = financeResolveLineItem(r.lineItemKey);
      if (li) li.it.amount = r.lastAmount;
      r.ackAmount = r.lastAmount;
    } else if (action === "recurring-price-keep") r.ackAmount = r.lastAmount;
    else if (action === "recurring-miss-dismiss") r.missAck = localMonthKey();
    setPageNotifCount("finance", financeBellCount());
    persist();
    renderFinancePage();
    return;
  }
  if (action === "split-add-row") { financeSplitDraft?.portions.push({ label: "", amount: "" }); renderFinancePage(); return; }
  if (action === "split-remove-row") { financeSplitDraft?.portions.splice(Number(btn.dataset.idx), 1); renderFinancePage(); return; }
  if (action === "split-remainder") {
    if (!financeSplitDraft) return;
    const t = financeLabeledTxns().find((x) => x.id === financeSplitDraft.txnId);
    const total = Math.abs(t?.amount || 0);
    const assigned = financeSplitDraft.portions.reduce((s, p) => s + Math.abs(parseFinAmount(p.amount) || 0), 0);
    const remaining = Math.round((total - assigned) * 100) / 100;
    if (Math.abs(remaining) <= 0.02) return;
    const empty = financeSplitDraft.portions.find((p) => !parseFinAmount(p.amount));
    if (empty) empty.amount = String(Math.abs(remaining));
    else financeSplitDraft.portions.push({ label: "", amount: String(Math.abs(remaining)) });
    renderFinancePage(); return;
  }
  if (action === "split-even") {
    if (!financeSplitDraft) return;
    const t = financeLabeledTxns().find((x) => x.id === financeSplitDraft.txnId);
    const total = Math.abs(t?.amount || 0);
    if (financeSplitDraft.portions.length < 2) financeSplitDraft.portions = [{ label: financeSplitDraft.portions[0]?.label || "", amount: "" }, { label: "", amount: "" }];
    const n = financeSplitDraft.portions.length;
    const per = Math.floor((total / n) * 100) / 100;
    let acc = 0;
    financeSplitDraft.portions.forEach((p, i) => { p.amount = String(i === n - 1 ? Math.round((total - acc) * 100) / 100 : per); acc += per; });
    renderFinancePage(); return;
  }
  if (action === "split-cancel") { financeSplitDraft = null; renderFinancePage(); return; }
  if (action === "split-save") {
    const portions = (financeSplitDraft?.portions || [])
      .map((p) => ({ label: p.label, amount: parseFinAmount(p.amount) }))
      .filter((p) => p.label && p.amount > 0);
    if (!portions.length) return;
    // Defense in depth: the Save button is disabled unless the portions total
    // the transaction, but re-assert here so no state drift can persist a split
    // that silently mis-totals its categories.
    const splitTxn = financeLabeledTxns().find((x) => x.id === btn.dataset.id);
    const assigned = portions.reduce((s, p) => s + p.amount, 0);
    if (splitTxn && Math.abs(Math.abs(splitTxn.amount || 0) - assigned) > 0.02) return;
    recordFinanceTxnSplit(btn.dataset.id, portions);
    financeSplitDraft = null;
    renderFinancePage();
    return;
  }
  if (action === "split-scan") {
    btn.closest(".fin-split-editor")?.querySelector('[data-fin-edit="split-scan-file"]')?.click();
    return;
  }
  if (action === "split-prefill") {
    const t = financeLabeledTxns().find((x) => x.id === btn.dataset.id);
    const receipt = t && financeReceiptForTxn(t);
    if (receipt && financeSplitDraft) {
      linkReceiptToFinanceTxn(receipt.id, btn.dataset.id);
      financeSplitDraft.portions = (receipt.portions || []).map((p) => ({ label: p.label || "", amount: p.amount }));
      if (!financeSplitDraft.portions.length) financeSplitDraft.portions = [{ label: "", amount: "" }];
      renderFinancePage();
    }
    return;
  }
  if (action === "toggle-expand") {
    const id = btn.dataset.id;
    financeExpanded.has(id) ? financeExpanded.delete(id) : financeExpanded.add(id);
    renderFinancePage();
    return;
  }
  if (action === "add-card-account") {
    const card = btn.dataset.card;
    const key = FINANCE_CARD_ID_KEYS[card];
    if (!key) return;
    const id = btn.parentElement?.querySelector("select[data-card-add]")?.value;
    if (!id) return;
    const ids = financeCardAccountIds(card).slice();
    if (!ids.includes(id)) ids.push(id);
    state[key] = ids;
    persist();
    renderFinancePage();
    return;
  }
  if (action === "remove-card-account") {
    const card = btn.dataset.card;
    const key = FINANCE_CARD_ID_KEYS[card];
    if (!key) return;
    state[key] = financeCardAccountIds(card).filter((x) => x !== btn.dataset.id);
    persist();
    renderFinancePage();
    return;
  }
  if (action === "add-person") {
    const name = prompt("Name?");
    if (!name?.trim()) return;
    const sid = createId("fin-scenario");
    state.financePeople.push({ id: createId("fin-person"), name: name.trim(), activeScenarioId: sid, scenarios: [{ id: sid, label: "Take-home pay", amount: 0, note: "" }] });
  } else if (action === "delete-person") {
    const p = state.financePeople.find((x) => x.id === btn.dataset.person);
    if (!p || !confirm(`Remove ${p.name} and their scenarios?`)) return;
    state.financePeople = state.financePeople.filter((x) => x.id !== p.id);
    recordDeletion("financePeople", p.id);
  } else if (action === "add-scenario") {
    const p = state.financePeople.find((x) => x.id === btn.dataset.person);
    if (!p) return;
    p.scenarios.push({ id: createId("fin-scenario"), label: "New scenario", amount: 0, payFrequency: "monthly", payAnchor: "", deductions: [], note: "" });
  } else if (action === "delete-scenario") {
    const p = state.financePeople.find((x) => x.id === btn.dataset.person);
    if (!p) return;
    p.scenarios = p.scenarios.filter((s) => s.id !== btn.dataset.id);
    recordDeletion("financeScenarios", btn.dataset.id); // tombstone so the delete survives a union merge
    if (p.activeScenarioId === btn.dataset.id) p.activeScenarioId = p.scenarios[0]?.id || "";
  } else if (action === "add-deduction") {
    const p = state.financePeople.find((x) => x.id === btn.dataset.person);
    const s = p?.scenarios.find((x) => x.id === btn.dataset.scenario);
    if (!s) return;
    if (!Array.isArray(s.deductions)) s.deductions = [];
    s.deductions.push({ id: createId("fin-deduction"), label: "", amount: 0 });
  } else if (action === "delete-deduction") {
    const p = state.financePeople.find((x) => x.id === btn.dataset.person);
    const s = p?.scenarios.find((x) => x.id === btn.dataset.scenario);
    if (!s) return;
    s.deductions = (s.deductions || []).filter((d) => d.id !== btn.dataset.id);
  } else if (action === "add-category") {
    const g = state.financeBudgetGroups.find((x) => x.id === btn.dataset.group);
    const name = g && prompt("Category name?");
    if (!name?.trim()) return;
    const cat = { id: createId("fin-cat"), name: name.trim(), items: [] };
    g.categories.push(cat);
    financeExpanded.add(cat.id);
  } else if (action === "delete-category") {
    const g = state.financeBudgetGroups.find((x) => x.id === btn.dataset.group);
    const c = g?.categories.find((x) => x.id === btn.dataset.id);
    if (!g || !c || !confirm(`Delete "${c.name}" and its ${c.items.length} lines?`)) return;
    g.categories = g.categories.filter((x) => x.id !== c.id);
    recordDeletion("financeCategories", c.id); // tombstone so the delete survives a union merge
  } else if (action === "add-item") {
    const items = financeScopeItems(btn.dataset.scope);
    if (!items) return;
    items.push({ id: createId("fin-item"), name: "", amount: 0, note: "" });
  } else if (action === "delete-item") {
    const items = financeScopeItems(btn.dataset.scope);
    if (!items) return;
    const idx = items.findIndex((it) => it.id === btn.dataset.id);
    if (idx >= 0) items.splice(idx, 1);
    recordDeletion("financeLineItems", btn.dataset.id); // tombstone so the delete survives a union merge
  } else if (action === "add-personal") {
    const name = prompt("Whose personal budget?");
    if (!name?.trim()) return;
    state.financePersonal.push({ id: createId("fin-personal"), person: name.trim(), incomeItems: [], expenseItems: [] });
  } else if (action === "add-account") {
    // Read from the clicked form's own inputs (the panel can render both on the
    // Accounts tab and in Settings, so a global id would grab the wrong one).
    const box = btn.closest(".fin-account-add");
    const owner = box?.querySelector('[data-fin-new="owner"]')?.value.trim();
    const name = box?.querySelector('[data-fin-new="name"]')?.value.trim();
    if (!name) return;
    state.financeAccounts.push({ id: createId("fin-account"), owner: owner || "Other", name });
  } else if (action === "delete-account") {
    state.financeAccounts = state.financeAccounts.filter((a) => a.id !== btn.dataset.id);
    recordDeletion("financeAccounts", btn.dataset.id);
  } else if (action === "add-label") {
    const name = prompt("New person?");
    if (!name?.trim()) return;
    if (!Array.isArray(state.financeAccountLabels)) state.financeAccountLabels = [];
    if (!state.financeAccountLabels.includes(name.trim())) state.financeAccountLabels.push(name.trim());
  } else if (action === "rename-label") {
    const old = btn.dataset.label;
    const name = prompt(`Rename "${old}" to:`, old);
    if (!name?.trim() || name.trim() === old) return;
    const label = name.trim();
    if (!Array.isArray(state.financeAccountLabels)) state.financeAccountLabels = [];
    state.financeAccountLabels = state.financeAccountLabels.filter((l) => l !== old && l !== label);
    state.financeAccountLabels.push(label);
    state.financeAccounts.forEach((a) => { if ((a.owner || "Other") === old) a.owner = label; });
  } else if (action === "delete-label") {
    const old = btn.dataset.label;
    const count = state.financeAccounts.filter((a) => (a.owner || "Other") === old).length;
    const msg = count
      ? `Delete "${old}"? Their ${count} account${count === 1 ? "" : "s"} will move to "Other".`
      : `Delete "${old}"?`;
    if (!confirm(msg)) return;
    state.financeAccountLabels = (state.financeAccountLabels || []).filter((l) => l !== old);
    if (state.financeAccountSubLabels) delete state.financeAccountSubLabels[old];
    state.financeAccounts.forEach((a) => { if ((a.owner || "Other") === old) a.owner = "Other"; });
  } else if (action === "rename-category") {
    // A category is every account with that sub name, under any person.
    const old = btn.dataset.sub;
    const name = prompt(`Rename "${old}" to:`, old);
    if (!name?.trim() || name.trim() === old) return;
    const label = name.trim();
    const subs = state.financeAccountSubLabels && typeof state.financeAccountSubLabels === "object" ? state.financeAccountSubLabels : (state.financeAccountSubLabels = {});
    for (const owner of Object.keys(subs)) {
      if (!Array.isArray(subs[owner]) || !subs[owner].includes(old)) continue;
      subs[owner] = [...new Set(subs[owner].map((x) => (x === old ? label : x)))];
    }
    state.financeAccounts.forEach((a) => { if (a.sub === old) a.sub = label; });
  } else if (action === "delete-category") {
    const sub = btn.dataset.sub;
    const count = state.financeAccounts.filter((a) => a.sub === sub).length;
    if (!confirm(count ? `Delete the category "${sub}"? Its ${count} account${count === 1 ? "" : "s"} move to "Other".` : `Delete the category "${sub}"?`)) return;
    const subs = state.financeAccountSubLabels || {};
    for (const owner of Object.keys(subs)) {
      if (!Array.isArray(subs[owner])) continue;
      subs[owner] = subs[owner].filter((x) => x !== sub);
      if (!subs[owner].length) delete subs[owner];
    }
    state.financeAccounts.forEach((a) => { if (a.sub === sub) a.sub = ""; });
  } else if (action === "add-sublabel") {
    const owner = btn.dataset.label;
    const name = prompt(`New sub-label under "${owner}"?`);
    if (!name?.trim()) return;
    if (!state.financeAccountSubLabels || typeof state.financeAccountSubLabels !== "object") state.financeAccountSubLabels = {};
    const list = state.financeAccountSubLabels[owner] || [];
    if (!list.includes(name.trim())) state.financeAccountSubLabels[owner] = [...list, name.trim()];
  } else if (action === "rename-sublabel") {
    const owner = btn.dataset.label;
    const old = btn.dataset.sub;
    const name = prompt(`Rename "${old}" to:`, old);
    if (!name?.trim() || name.trim() === old) return;
    const label = name.trim();
    if (!state.financeAccountSubLabels || typeof state.financeAccountSubLabels !== "object") state.financeAccountSubLabels = {};
    const list = (state.financeAccountSubLabels[owner] || []).filter((s) => s !== old && s !== label);
    state.financeAccountSubLabels[owner] = [...list, label];
    state.financeAccounts.forEach((a) => { if ((a.owner || "Other") === owner && a.sub === old) a.sub = label; });
  } else if (action === "delete-sublabel") {
    const owner = btn.dataset.label;
    const sub = btn.dataset.sub;
    const count = state.financeAccounts.filter((a) => (a.owner || "Other") === owner && a.sub === sub).length;
    if (!confirm(count ? `Delete "${sub}"? Its ${count} account${count === 1 ? "" : "s"} stay under ${owner}, unfiled.` : `Delete the sub-label "${sub}"?`)) return;
    if (state.financeAccountSubLabels?.[owner]) {
      state.financeAccountSubLabels[owner] = state.financeAccountSubLabels[owner].filter((s) => s !== sub);
      if (!state.financeAccountSubLabels[owner].length) delete state.financeAccountSubLabels[owner];
    }
    state.financeAccounts.forEach((a) => { if ((a.owner || "Other") === owner && a.sub === sub) a.sub = ""; });
  } else {
    return;
  }
  persist();
  renderFinancePage();
}

function onFinanceGridChange(e) {
  const el = e.target.closest("[data-fin-edit]");
  if (!el) return;
  const kind = el.dataset.finEdit;
  if (kind === "txn-label") {
    if (!el.value) return; // picked the placeholder — nothing to record
    if (el.value === "__split__") { startSplitTxn(el.dataset.id); return; }
    recordFinanceTxnLabel(el.dataset.id, el.value, el.dataset.desc || "");
    renderFinancePage();
    return;
  }
  if (kind === "txn-tax") {
    if (!state.financeTxnTax || typeof state.financeTxnTax !== "object") state.financeTxnTax = {};
    state.financeTxnTax[el.dataset.id] = el.value || "none";
    persist();
    renderFinancePage();
    return;
  }
  if (kind === "txn-trip") { financeTagTrip(el.dataset.id, el.value); renderFinancePage(); return; }
  if (kind === "goal-name" || kind === "goal-target" || kind === "goal-current" || kind === "goal-date" || kind === "goal-account") {
    const g = (state.financeGoals || []).find((x) => x.id === el.dataset.id);
    if (!g) return;
    if (kind === "goal-name") g.name = el.value.slice(0, 60);
    else if (kind === "goal-target") g.target = parseFinAmount(el.value) || 0;
    else if (kind === "goal-current") g.current = parseFinAmount(el.value) || 0;
    else if (kind === "goal-date") g.targetDate = el.value || "";
    else if (kind === "goal-account") g.accountId = el.value || "";
    persist();
    renderFinancePage();
    return;
  }
  if (kind === "txn-filter-q" || kind === "txn-filter-kind" || kind === "txn-filter-account" || kind === "txn-filter-sort") {
    if (kind === "txn-filter-q") financeTxnFilter.q = el.value.trim();
    else if (kind === "txn-filter-kind") financeTxnFilter.kind = el.value;
    else if (kind === "txn-filter-sort") financeTxnFilter.sort = el.value;
    else if (kind === "txn-filter-account") financeTxnFilter.account = el.value;
    renderFinancePage();
    return;
  }
  if (kind === "return-item") {
    // An item that came back in this refund (Luke, 2026-12-03; receipt-returns.js).
    try { setReceiptLineReturnedIn(el.dataset.receiptId, el.dataset.lineId, el.checked ? el.dataset.id : ""); } catch { /* receipt gone */ }
    invalidateFinanceLabeled();
    setPageNotifCount("finance", financeBellCount());
    updateFinanceMonthActuals();
    persist();
    renderFinancePage();
    return;
  }
  if (kind === "return-link-q") {
    if (financeReturnLinkSearch?.txnId === el.dataset.id) financeReturnLinkSearch.q = el.value.trim();
    renderFinancePage();
    return;
  }
  if (kind === "recurring-link") {
    const r = (state.financeRecurring || []).find((x) => x.id === el.dataset.id);
    if (!r) return;
    r.lineItemKey = el.value;
    r.newAck = true; // linked (or explicitly unlinked) — the "new" alert is answered
    r.ackAmount = null; // fresh link: let a price mismatch surface
    setPageNotifCount("finance", financeBellCount());
    persist();
    renderFinancePage();
    return;
  }
  if (kind === "split-scan-file") {
    const file = el.files?.[0];
    el.value = "";
    if (file) scanReceiptIntoSplit(file);
    return;
  }
  if (kind === "split-amount" || kind === "split-label") {
    const p = financeSplitDraft?.portions[Number(el.dataset.idx)];
    if (!p) return;
    if (kind === "split-amount") p.amount = el.value;
    else p.label = el.value;
    renderFinancePage();
    return;
  }
  if (kind === "active-scenario") {
    const p = state.financePeople.find((x) => x.id === el.dataset.person);
    if (p) p.activeScenarioId = el.value;
  } else if (kind === "scenario-label" || kind === "scenario-amount" || kind === "scenario-frequency" || kind === "scenario-anchor") {
    const p = state.financePeople.find((x) => x.id === el.dataset.person);
    const s = p?.scenarios.find((x) => x.id === el.dataset.id);
    if (!s) return;
    if (kind === "scenario-label") s.label = el.value.trim();
    else if (kind === "scenario-amount") s.amount = parseFinAmount(el.value);
    else if (kind === "scenario-frequency") s.payFrequency = ["monthly", "biweekly", "weekly"].includes(el.value) ? el.value : "monthly";
    else if (kind === "scenario-anchor") s.payAnchor = /^\d{4}-\d{2}-\d{2}$/.test(el.value) ? el.value : "";
  } else if (kind === "deduction-label" || kind === "deduction-amount") {
    const p = state.financePeople.find((x) => x.id === el.dataset.person);
    const s = p?.scenarios.find((x) => x.id === el.dataset.scenario);
    const d = s?.deductions?.find((x) => x.id === el.dataset.id);
    if (!d) return;
    if (kind === "deduction-label") d.label = el.value.trim();
    else d.amount = parseFinAmount(el.value);
  } else if (kind === "item-name" || kind === "item-amount") {
    const items = financeScopeItems(el.dataset.scope);
    const it = items?.find((x) => x.id === el.dataset.id);
    if (!it) return;
    if (kind === "item-name") it.name = el.value.trim();
    else it.amount = parseFinAmount(el.value);
  } else if (kind === "emergency-months") {
    const n = Math.max(1, Math.min(24, Math.round(Number(el.value) || 3)));
    state.financeEmergencyMonths = n;
  } else if (kind === "account-kind") {
    const a = state.financeAccounts.find((x) => x.id === el.dataset.id);
    if (a) a.kind = FINANCE_ACCOUNT_KINDS.includes(el.value) ? el.value : "";
  } else if (kind === "account-interest") {
    const a = state.financeAccounts.find((x) => x.id === el.dataset.id);
    if (a) a.interestRate = parseFinAmount(el.value) || 0;
  } else if (kind === "account-minpayment") {
    const a = state.financeAccounts.find((x) => x.id === el.dataset.id);
    if (a) a.minPayment = parseFinAmount(el.value) || 0;
  } else if (kind === "account-name") {
    const a = state.financeAccounts.find((x) => x.id === el.dataset.id);
    if (a) a.name = el.value.trim();
  } else if (kind === "account-link") {
    const a = state.financeAccounts.find((x) => x.id === el.dataset.id);
    if (a) a.linkedId = el.value;
  } else if (kind === "account-manual-balance") {
    const a = state.financeAccounts.find((x) => x.id === el.dataset.id);
    if (!a) return;
    const raw = el.value.trim();
    a.manualBalance = raw === "" ? null : (() => {
      const neg = /^[-−(]/.test(raw);
      const n = parseFinAmount(raw);
      return neg ? -Math.abs(n) : n;
    })();
  } else if (kind === "account-owner") {
    const a = state.financeAccounts.find((x) => x.id === el.dataset.id);
    if (!a) return;
    if (el.value === "__new__") {
      const name = prompt("New person?");
      if (!name?.trim()) { renderFinancePage(); return; } // reset the select
      const label = name.trim();
      if (!Array.isArray(state.financeAccountLabels)) state.financeAccountLabels = [];
      if (!state.financeAccountLabels.includes(label)) state.financeAccountLabels.push(label);
      a.owner = label;
    } else {
      a.owner = el.value;
    }
    // Categories are shared across people now (Accounts lists by category,
    // then person), so moving an account to another person keeps its category;
    // register it under the new person so the stored per-person list agrees.
    if (a.sub) {
      if (!state.financeAccountSubLabels || typeof state.financeAccountSubLabels !== "object") state.financeAccountSubLabels = {};
      const list = state.financeAccountSubLabels[a.owner] || [];
      if (!list.includes(a.sub)) state.financeAccountSubLabels[a.owner] = [...list, a.sub];
    }
  } else if (kind === "account-sub") {
    const a = state.financeAccounts.find((x) => x.id === el.dataset.id);
    if (!a) return;
    if (el.value === "__new__") {
      const name = prompt("New category name?");
      if (!name?.trim()) { renderFinancePage(); return; }
      const sub = name.trim();
      const owner = a.owner || "Other";
      if (!state.financeAccountSubLabels || typeof state.financeAccountSubLabels !== "object") state.financeAccountSubLabels = {};
      const list = state.financeAccountSubLabels[owner] || [];
      if (!list.includes(sub)) state.financeAccountSubLabels[owner] = [...list, sub];
      a.sub = sub;
    } else {
      a.sub = el.value;
    }
  } else if (kind === "csv-account" || kind === "csv-account-name") {
    if (!financeCsvImport) return;
    if (kind === "csv-account") financeCsvImport.accountChoice = el.value;
    else financeCsvImport.newName = el.value;
    financeCsvImport.preview = null;
    renderFinancePage();
    refreshCsvImportPreview();
    return;
  } else if (kind === "remap-target") {
    financeRemapChoice[el.dataset.old] = el.value;
    renderFinancePage();
    return;
  } else if (kind === "move-pick") {
    if (el.checked) financeMove.picked.add(String(el.dataset.id)); else financeMove.picked.delete(String(el.dataset.id));
    financeMove.result = null;
    renderFinancePage();
    return;
  } else if (kind === "txn-source") {
    state.financeTxnSource = el.checked ? "store" : "feed";
    state.financeTxnSourceSetAt = new Date().toISOString(); // latest choice wins across devices
    persist();
    invalidateFinanceLabeled();
    updateFinanceMonthActuals();
    updateFinanceRecurring();
    setPageNotifCount("finance", financeBellCount());
    renderFinancePage();
    if (el.checked) syncFinanceTxnStore();
    return;
  } else if (kind === "category-mode") {
    const c = financeScopeCategory(el.dataset.scope);
    if (!c) return;
    c.mode = el.checked ? "pick" : "sum";
    if (c.mode === "pick" && !c.items.some((it) => it.id === c.activeItemId)) {
      c.activeItemId = c.items[0]?.id || "";
    }
  } else if (kind === "category-active") {
    const c = financeScopeCategory(el.dataset.scope);
    if (c) c.activeItemId = el.value;
  } else if (kind === "group-ideal") {
    const grp = (state.financeBudgetGroups || []).find((x) => x.id === el.dataset.id);
    if (!grp) return;
    grp.idealPct = Math.max(0, Math.min(100, Math.round(Number(el.value) || 0)));
  } else if (kind === "ret-birth-year") {
    const y = Math.round(Number(el.value) || 0);
    state.financeBirthYear = (y >= 1900 && y <= new Date().getFullYear()) ? y : null;
  } else if (kind === "ret-annual-income") {
    state.financeAnnualIncome = Math.max(0, Number(el.value) || 0);
  } else if (kind === "alert") {
    if (!state.financeAlertPrefs || typeof state.financeAlertPrefs !== "object") state.financeAlertPrefs = {};
    state.financeAlertPrefs[el.dataset.key] = el.checked;
  } else {
    return;
  }
  persist();
  renderFinancePage();
}

function renderFinanceMonthMenu() {
  const now = new Date();
  const currentKey = financeCurrentMonthKey();
  const options = [];
  for (let i = -24; i <= 12; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
    options.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  elements.weekJumpMenu.innerHTML = `
    <div class="week-jump-panel">
      <div class="week-jump-list">
        ${options.map((key) => {
          const [y, m] = key.split("-").map(Number);
          const label = new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
          const isViewed = key === financeViewMonth;
          const isCurrent = key === currentKey;
          return `
          <button class="week-jump-option ${isViewed ? "is-current" : ""}" type="button" data-month-jump="${escapeHtml(key)}" ${isViewed ? "data-viewed-week" : ""} ${isCurrent ? "data-current-week" : ""}>
            <span>${escapeHtml(label)}</span>
            ${isCurrent ? `<small>Current month</small>` : ""}
          </button>`;
        }).join("")}
      </div>
    </div>
  `;
}

function jumpToFinanceMonth(key) {
  if (!key || !/^\d{4}-\d{2}$/.test(key)) return;
  financeViewMonth = key;
  financeTxnListExpanded = false; // each month starts collapsed at the light default
  closeWeekJumpMenu();
  setWeekToolsMode("finance");
  renderFinancePage();
}

// ── Finance's gear menu windows (Luke, 2026-11-23) ─────────────────────────
// Alerts, Bank Link and Personal Accounts moved off the Accounts tab into the
// gear menu. Each opens in the notifications window's frame; the controls inside
// are the same ones the page used, handled by the page's own click/change code.
const FINANCE_PANELS = {
  alerts: { title: () => "Alerts" },
  "bank-link": { title: () => "Bank Link · SimpleFIN" },
  "personal-accounts": { title: () => (financeMoveDirection() === "toPersonal" ? "Personal Accounts" : "Move back to Household") },
};
function financePersonalAccountsAvailable() { return Boolean(financeMoveBlock()); }
function financePanelBodyHtml(kind) {
  if (kind === "alerts") return `
      <p class="fin-hint">Which alerts appear in the notifications bell.</p>
      ${FINANCE_ALERTS.map((a) => `
        <label class="fin-alert-pref">
          <span class="fin-alert-pref-text"><span class="fin-alert-pref-label">${escapeHtml(a.label)}</span><span class="fin-hint">${escapeHtml(a.desc)}</span></span>
          <input type="checkbox" class="live-toggle" data-fin-edit="alert" data-key="${escapeHtml(a.key)}" aria-label="${escapeHtml(a.label)}" ${financeAlertPref(a.key) ? "checked" : ""} />
        </label>`).join("")}`;
  if (kind === "bank-link") return financeBankLinkPanelHtml();
  if (kind === "personal-accounts") return financeMoveBlock().replace(/^\s*<div class="fin-subhead">[^<]*<\/div>/, "") || `<p class="fin-hint">Nothing to move.</p>`;
  return "";
}
function openFinanceSettingsPanel(kind) {
  if (!FINANCE_PANELS[kind]) return;
  document.getElementById("finSettingsOverlay")?.remove();
  financeSettingsPanel = kind;
  const overlay = document.createElement("div");
  overlay.id = "finSettingsOverlay";
  overlay.className = "fin-review-overlay fin-filter-overlay fin-settings-overlay";
  overlay.innerHTML = `
    <div class="fin-review-modal fin-filter-modal fin-settings-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(FINANCE_PANELS[kind].title())}">
      <div class="fin-review-head">
        <span class="fin-review-title" data-fin-panel-title>${escapeHtml(FINANCE_PANELS[kind].title())}</span>
        <button class="fin-review-close" type="button" aria-label="Close"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
      </div>
      <div class="fin-filter-body fin-settings-body" data-fin-panel-body>${financePanelBodyHtml(kind)}</div>
    </div>`;
  document.body.appendChild(overlay);
  const place = () => {
    const modal = overlay.querySelector(".fin-settings-modal");
    const box = notificationsWindowBox();
    modal.style.top = box.top + "px";
    modal.style.left = box.left + "px";
    modal.style.right = box.right + "px";
    modal.style.maxHeight = `calc(100% - ${box.top + box.bottom}px)`;
  };
  place();
  window.addEventListener("resize", place);
  const close = () => { window.removeEventListener("resize", place); overlay.remove(); financeSettingsPanel = ""; };
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay || e.target.closest(".fin-review-close")) { close(); return; }
    if (e.target.closest("[data-fin-action]")) { onFinanceGridClick(e); refreshFinanceSettingsIfOpen(); }
  });
  overlay.addEventListener("change", (e) => { onFinanceGridChange(e); refreshFinanceSettingsIfOpen(); });
}
// Redraw the open gear-menu window after a change (many finance actions call
// this). Leaves it alone while a box inside it is being typed in.
function refreshFinanceSettingsIfOpen() {
  if (!financeSettingsPanel) return;
  const overlay = document.getElementById("finSettingsOverlay");
  if (!overlay) return;
  const body = overlay.querySelector("[data-fin-panel-body]");
  if (!body || body.contains(document.activeElement) && document.activeElement.matches("input[type=text], input[type=password], input:not([type])")) return;
  body.innerHTML = financePanelBodyHtml(financeSettingsPanel);
  const title = overlay.querySelector("[data-fin-panel-title]");
  if (title) title.textContent = FINANCE_PANELS[financeSettingsPanel].title();
}

  // ── Nav-entry glue (showFinanceApp stays in app.js and calls these) ──────────
  // The finance-enter sequence, kept in the module so the shared state (financeViewMonth,
  // financeLinkStatus, financeLive) stays private. resetFinanceViewMonth runs BEFORE
  // setWeekToolsMode in app.js (which reads the month via getFinanceViewMonth), matching
  // the original order exactly.
  function resetFinanceViewMonth() { financeViewMonth = financeCurrentMonthKey(); }
  function onEnterFinancePage() {
    renderFinancePage();
    refreshFinanceInboxReceipts();
    if (financeLinkStatus === null) checkFinanceLinkStatus();
    else if (financeLinkStatus.connected && !financeLive) refreshFinanceLive();
  }
  function getFinanceViewMonth() { return financeViewMonth; }
  function getFinanceLinkStatus() { return financeLinkStatus; }

  // This year's tax-tagged totals for the Taxes screen (childcare, donations, 529, medical).
  function financeTaxTotals(year) {
    const txns = financeLabeledTxns().map((t) => ({ ...t, name: t.displayName || t.description || "" }));
    const totals = taxYearSummary(txns, { year, picked: state.financeTxnTax || {}, categoryNameOf: (t) => { const l = t.label === "split" ? (t.split?.[0]?.label || "") : (t.label || ""); return l.startsWith("cat:") ? financeTxnLabelName(l) : ""; } }).totals;
    // Tax payments to the IRS and Minnesota, dated (estimated payments for the Taxes screen).
    const est = estimatedPaymentsFrom(txns, year);
    return { ...totals, fedEstimates: est.federal, mnEstimates: est.minnesota };
  }
  return { financeTaxTotals, financeAccountChoices, financeRememberItemCategories, openFinanceSettingsPanel, financePersonalAccountsAvailable, financeGroceryPace, financeMonthGlance, financePaydays, financeReturnReminders: () => returnReminderInstances(financeReceiptList()), financeReceiptInfo, financeToCategorizeCount, financeTripSpend, financeTagTrip, onFinanceScopeChanged, financeAssistantTxns, purgeLocalFinanceTxnStore, financeExportTransactions, checkFinanceLinkStatus, financeAlertPref, financeCurrentMonthKey, financePaydaysInRange, formatFinMoney, invalidateFinanceLabeled, jumpToFinanceMonth, navigateFinanceMonth, onFinanceGridChange, onFinanceGridClick, refreshFinanceLive, refreshFinanceSettingsIfOpen, renderFinanceAccountsPanel, renderFinanceMonthMenu, renderFinancePage, showFinAcctMenu, onEnterFinancePage, refreshFinanceInboxReceipts, resetFinanceViewMonth, getFinanceViewMonth, getFinanceLinkStatus };
}
