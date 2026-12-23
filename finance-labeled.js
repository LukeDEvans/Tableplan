// finance-labeled.js — PURE: the Finance page's labelled transaction list, one copy
// shared by the page (finance-ui.js financeLabeledTxns) and Liv's server
// (liv-mcp query_transactions), so what Liv says always matches the page (owner,
// 2026-12-06; AI_ASSISTANT_DESIGN.md step 3).
//
// labelFinanceTxns({ state, accounts, storeRows, receipts, receiptDuplicates, view,
//   hasBankData }) → { txns, dirty, staleReceiptRows }
//   state          the finance section's state. Like the page always has, the
//                  pipeline tidies it as it reads (moves a pending charge's label to
//                  its posted copy; carries notes to a superseded row's successor; a
//                  linked receipt's row annotations to its charge) and reports
//                  dirty: the page saves those; the server works on a copy.
//   accounts       bank accounts with their transactions ([{ id, org, name, transactions }])
//   storeRows      finance_transactions rows when the stored ledger is in use, else null
//   receipts       the receipts as Finance sees them (receipt-domain receiptForFinance)
//   receiptDuplicates  receipt-duplicates.js duplicateMap(receipts)
//   view           "personal" | "household" | "business" — which books are shown
//   hasBankData    bank data is loaded (receipt-only rows wait until it is)
// The body below is the page's own pipeline, moved here unchanged apart from those
// inputs (no persist(), no module caches): change it here, for both.

import { financeOffsettingPairIds, financeTransferPairIds, financePendingDuplicates } from "./finance-actuals.js";
import { financeMerchantKey, financeMemoryKey, mergeManualTxns, carrySupersededAnnotations } from "./finance-transactions.js";
import { receiptOnlyPurchases, carryReceiptRowAnnotations, isReceiptRowId } from "./finance-evidence.js";
import { oweLabel, owedByLabel } from "./finance-settle.js";
import { merchantDecision, guessForMerchant, guessForLine, splitFromLines, cleanMerchantName, lineFilesItself, categoryForKind } from "./finance-guess.js";

export const FIN_MGMT_KEYWORDS = /payment thank you|autopay|auto pay|online payment|internet transfer|online transfer|transfer (to|from)|crcardpmt|epay/i;
export const FIN_INCOME_KEYWORDS = /payroll|direct dep|dir dep|dirdep|salary/i;

export function financeSuggestedNote(counts) {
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
// on the review card (finance-guess.js; the owner, 2026-11-23).
export function ruleGuess(state, desc) {
  const key = financeMemoryKey(desc);
  return merchantDecision(key ? state.financeTxnRules?.[key] : null).auto;
}

// Every budget category as { key, name } ("Needs · Food"), for guesses.
export function categoryChoices(state) {
  return (state.financeBudgetGroups || []).flatMap((g) => (g.categories || []).map((c) => ({ key: `cat:${g.id}:${c.id}`, name: `${g.label} · ${c.name}` })));
}

// A label's name as the page shows it ("Needs · Food", "Income · the owner", "the partner's ·
// personal"); "" when it names nothing. firstName(uid) → a household member's first name.
export function labelName(state, key, { firstName = () => "Someone" } = {}) {
  if (key === "income") return "Income";
  if (key === "mgmt") return "Account mgmt";
  const k = String(key || "");
  const owner = owedByLabel(k);
  if (owner) return `${firstName(owner)}'s · personal`;
  if (k.startsWith("income:")) {
    const p = (state.financePeople || []).find((x) => x.id === k.slice(7));
    return p ? `Income · ${p.name}` : "Income";
  }
  const [, gId, cId] = k.split(":");
  const g = (state.financeBudgetGroups || []).find((x) => x.id === gId);
  const c = g?.categories.find((x) => x.id === cId);
  return g && c ? `${g.label} · ${c.name}` : "";
}

// A "cat:<group>:<category>" label that still names a budget category.
export function catLabelResolves(state, key) {
  const [, gId, cId] = String(key || "").split(":");
  const g = (state.financeBudgetGroups || []).find((x) => x.id === gId);
  return Boolean(g && (g.categories || []).some((c) => c.id === cId));
}

// A receipt's priced items with a category each (owner, 2026-12-01):
//   source "set"    chosen by hand (the receipt editor or the review card)
//   source "yours"  where this item has gone before (mixed: more than one place)
//   source "common" / "ai"  a suggestion only
// An item marked as one person's (owedBy) goes to them, in the household's books.
export function receiptLines(state, receipt, { owesAllowed = true } = {}) {
  const items = Array.isArray(receipt?.items) ? receipt.items : [];
  const choices = categoryChoices(state);
  const valid = new Set(choices.map((c) => c.key));
  const rules = state.financeTxnRules || {};
  // Items only: positive lines, plus an exchange's items going the other way
  // (negative, not savings or a fee; the owner 2026-12-03), which come off their own
  // category. Savings are absorbed into the split by scaling.
  return items.filter((i) => Number(i.price) > 0 || (Number(i.price) < 0 && !i.notItem)).map((i, n) => {
    const base = { id: i.id || `line-${n}`, name: i.name || "Item", price: Number(i.price) || 0, ...(Number(i.price) < 0 ? { opposite: true } : {}) };
    if (i.owedBy && owesAllowed) return { ...base, label: oweLabel(i.owedBy), source: "set", mixed: false };
    if (i.category && valid.has(i.category)) return { ...base, label: i.category, source: "set", mixed: false };
    const g = guessForLine({ name: i.name, readCategory: "", rules, categories: choices });
    return { ...base, label: g?.label || "", source: g?.source || "", mixed: Boolean(g?.mixed) };
  });
}

// Groceries are untaxed (Minnesota): the household's grocery category.
export function untaxedLabel(state) {
  const key = categoryForKind("groceries", categoryChoices(state));
  return (label) => Boolean(key) && label === key;
}

// → { lines, portions } for a purchase with an itemized receipt (portions null
// until every item files itself), or null when the receipt has no priced items.
export function itemizedLabel(state, t, receipt, { owesAllowed = true } = {}) {
  const lines = receiptLines(state, receipt, { owesAllowed });
  if (!lines.length) return null;
  const charge = Math.abs(Number(t.amount) || 0);
  const portions = lines.every(lineFilesItself) ? splitFromLines(lines, charge, { tax: receipt.tax, untaxed: untaxedLabel(state) }) : null;
  return { lines, portions };
}

export function labelFinanceTxns({ state, accounts = [], storeRows = null, receipts = [], receiptDuplicates = new Map(), view = "household", hasBankData = false } = {}) {
  const owesAllowed = view !== "personal";
  const receiptsNow = Array.isArray(receipts) ? receipts : [];
  let dirty = false;
  let staleReceiptRows = [];
  // A handful of institutions/rails (seen with P2P "gift" deposits) report a
  // transaction's amount with the wrong sign — money received shows up as a
  // debit. financeTxnSignFlips holds manually-confirmed corrections; applied
  // here, first, so every downstream check (dedupe, mgmt-pair transfer
  // detection, income keywords, portions, return matching) sees the true sign.
  const flips = state.financeTxnSignFlips || {};
  const bankTxns = (Array.isArray(accounts) ? accounts : []).flatMap((a) =>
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
  const manualSource = storeRows
    ? mergeManualTxns(state.financeManualTxns, storeRows)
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
  if (!bankTxns.length && !manualTxns.length) return { txns: [], dirty, staleReceiptRows, empty: true };
  let txns = [...bankTxns, ...manualTxns];

  // Store mode: the server already resolved pending→posted (incl. pre-auths whose
  // amount changed, which the same-amount dedupe below can't see) and SimpleFIN
  // reconnect merges (design §12), and hides each superseded row — carry every
  // annotation made on it (category, note, receipt, sign flip, links…) to its successor.
  if (storeRows && carrySupersededAnnotations(state, storeRows)) dirty = true;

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
    if (migrated) dirty = true;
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
  // and counted in the budget while the bank catches up (owner, 2026-11-29). Once
  // linked to its charge, what was decided on the row moves to the charge. Added
  // after transfer/offset detection so a receipt can never pair as a transfer, and
  // only once bank data is on screen (no flash of every receipt on a cold start).
  // Which receipt each purchase has, for categorizing it by its items: a receipt
  // linked to its charge, a certain match not linked yet, or a receipt's own row.
  const receiptByTxn = new Map();
  const receiptById = new Map(receiptsNow.map((r) => [r.id, r]));
  for (const r of receiptsNow) if (r.financeTxnId && !isReceiptRowId(r.financeTxnId)) receiptByTxn.set(String(r.financeTxnId), r);
  if (hasBankData) {
    // A receipt becomes a row of its own only in its own books: a household
    // receipt in Household, a personal one in Personal (it can still be matched
    // to a charge anywhere it's seen). Before 2026-12-03 every household receipt
    // also showed in Personal, where its charge never is, so it went "no charge".
    const inPersonal = view === "personal";
    const ownBooks = (r) => (r.view === "personal") === inPersonal;
    const rows = receiptOnlyPurchases(receiptsNow.filter((r) => r.financeTxnId || ownBooks(r)), txns, { duplicates: receiptDuplicates });
    for (const [rid, txnId] of rows.sure || []) if (receiptById.has(rid) && !receiptByTxn.has(String(txnId))) receiptByTxn.set(String(txnId), receiptById.get(rid));
    for (const row of rows.waiting) if (receiptById.has(row.receiptId)) receiptByTxn.set(row.id, receiptById.get(row.receiptId));
    if (carryReceiptRowAnnotations(state, receiptsNow, rows.sure)) dirty = true;
    const dismissed = state.financeNotifDismissed || {};
    staleReceiptRows = rows.stale.filter((r) => !dismissed[r.id]);
    txns = [...txns, ...rows.waiting];
  } else if (carryReceiptRowAnnotations(state, receiptsNow)) dirty = true;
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
    // whole by its store (owner, 2026-12-01): each item files where you put it on
    // the receipt or where that item has always gone; the tax goes to the taxed
    // items (splitFromLines). Built-in and AI guesses wait for a tap. A split
    // filled in automatically from the receipt before follows the items too.
    const rc = receiptByTxn.get(t.id);
    const byItems = rc && (!ex || (typeof ex === "object" && ex.auto)) ? itemizedLabel(state, t, rc, { owesAllowed }) : null;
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
    const rule = ruleGuess(state, t.description);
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
    const dead = (key) => typeof key === "string" && key.startsWith("cat:") && !catLabelResolves(state, key);
    for (const t of txns) {
      if (dead(t.label) || (t.label === "split" && (t.split || []).some((p) => dead(p?.label)))) {
        t.label = ""; t.labelSource = ""; delete t.split;
      }
    }
  }

  // A first guess for every charge still without a category (shown on the
  // review card; never counted until approved).
  const choices = categoryChoices(state);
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
    // Item by item (owner, 2026-12-03): when the purchase has a receipt, the items
    // picked as returned (their returnedIn is this refund) decide where the refund
    // goes — each item back off its own category, or off its owner's balance.
    const rc = receiptByTxn.get(String(purchaseId));
    const picked = rc ? (rc.items || []).filter((i) => i.returnedIn === retId) : [];
    if (rc && (rc.items || []).some((i) => Number(i.price) > 0 && !i.notItem)) {
      ret.linkedPurchaseId = purchaseId;
      ret.linkedReceiptId = rc.id;
      (purchase.linkedReturnIds || (purchase.linkedReturnIds = [])).push(retId);
      const lines = picked.length ? receiptLines(state, { ...rc, items: picked }, { owesAllowed }) : [];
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
  return { txns, dirty, staleReceiptRows };
}

// The rows Liv's query_transactions totals (assistant-queries.js summarizeTransactions):
// a split counts as "Split", everything else under its category's name.
export function assistantRows(state, txns, { firstName } = {}) {
  return (Array.isArray(txns) ? txns : []).map((t) => ({
    posted: t.posted,
    amount: t.amount,
    description: t.description || "",
    category: t.label === "split" ? "Split" : labelName(state, t.label, { firstName }),
    account: t.account || "",
    pending: Boolean(t.pending),
  }));
}
