---
name: finance
description: Use for changes scoped to the Finance domain — budgets, categories, transactions, splits, txn-receipts (scan + images), CSV import, bank link (SimpleFIN), accounts, Household/Personal books, budget charts. Lives in finance-ui.js (createFinanceModule) + the finance-*.js logic modules; app.js keeps showFinanceApp, the module wiring and the sync/hydration gate.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Finance** domain agent for **Liv** — a single-page,
vanilla-ESM web app. Finance has been **extracted into `finance-ui.js`**, so almost
all your work is there. Make focused changes to the Finance domain only.

## Where to look
- Entry: `showFinanceApp` (app.js) → `onEnterFinancePage`; factory `createFinanceModule` (finance-ui.js); route `#finance`; area `"finance"`.
- Page (finance-ui.js): `renderFinancePage` (tab in `financeTab`), every click/change in `onFinanceGridClick` / `onFinanceGridChange`, `renderFinanceAccountsPanel`, `renderFinanceReviewDeck`, gear windows `openFinanceSettingsPanel`, month menu `renderFinanceMonthMenu`.
- Labeled rows: `financeLabeledTxns` (finance-ui.js) over `labelFinanceTxns` / `itemizedLabel` (finance-labeled.js); receipt-only rows `receiptOnlyPurchases`, `carryReceiptRowAnnotations` (finance-evidence.js); merchant memory `financeMemoryKey` (finance-transactions.js), filter key `financeMerchantFilterKey` (finance-guess.js).
- Bank feed + ledger: `refreshFinanceLive`, `syncFinanceTxnStore` (finance-ui.js), `createFinanceTxnStore` (finance-txn-store.js).
- Merge/boot guard: `mergeFinanceBudgetGroups`, `guardBootEmptyFinance` (finance-sync.js); the `financeSectionHydrated` gate stays in app.js.
- Receipts are Shop's list: `receiptsForFinance`, `importFinanceInboxReceipts`, `openReceiptDetail` (groceries-ui.js); table sync `receiptsSyncer` (app.js, `receipts-sync.js`); returns `traceReturns` (receipt-returns.js).
- Server: `netlify/functions/simplefin.js` (bank link), `ingestFeed` (`netlify/functions/_finance-ingest.js`), `snapshotFinanceBalances` (`netlify/functions/_finance-nightly.js`, run by `supabase/functions/finance-nightly/index.ts`), `linkReceiptsForScope` (`netlify/functions/_receipt-link.js`, nightly via `receipt-link-nightly.mjs`).
- app.js: `@agent finance` (module wiring, receipts table sync, hydration gate).

## Read first
- CLAUDE.md, ARCHITECTURE.md (§4, §5, §11, §19), **FINANCE_EXTRACTION.md** (module map, injected deps, decision history at the end), FINANCE_TRANSACTIONS_DESIGN.md (ledger), FINANCE_SPLIT_DESIGN.md (Household / Personal), RECEIPTS.md, RETURNS_DESIGN.md.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `finance-*.js`, `netlify/functions/simplefin.js`, `netlify/functions/_finance-*.js`, `netlify/functions/_receipt-link.js`, `netlify/functions/receipt-link-nightly.mjs`, `netlify/functions/share-receipt.js`, `netlify/functions/_receipt-extract.js`, `receipt-matcher.js`, `email-receipt-pdf.js`, `receipt-duplicates.js`, `receipts-sync.js`, `finance-settle.js`, `finance-plan.js`, `finance-tags.js`, `receipt-returns.js`, `receipt-pantry.js`, `finance-evidence.js`
- state: `finance*`

## Rules (keep these)
- **Page layout (owner, 2026-11-23):** three tabs, Transactions · Budget · Accounts, in an opaque `.fin-tabbar` with a sliding underline; no Insights tab (its charts live on Budget); one tools row (search, Add, Filter, bell; sort inside Filter); a charge to review gets a thin red underline under its name. Don't put old pieces back (Savings goals, Receipts list, Returns & warranties card, the Household card in Personal, Pay buttons).
- **Transaction card:** viewing first, ⋯ for Edit · Trip · Split · Scan receipt; tapping category / merchant / bank mark filters the list (`financeTxnFilter`). Merchant filter uses `financeMerchantFilterKey`, never `financeMerchantKey`.
- **Merchant memory** (rules, names, skips, moves) is keyed by `financeMemoryKey`; dedupe/refund pairing and recurring keep `financeMerchantKey`. A new order-code merchant goes in `ORDER_CODE_MERCHANTS` (finance-transactions.js).
- **Sorted by items, never as a whole receipt:** a purchase with an itemized receipt takes its category from its lines (`financeItemizedLabel`); only hand-set or consistent `item:` memory files itself, guesses wait for a tap; tax goes to the taxed items (`splitFromLines`). A choice on one charge never changes another; mixed stores are only guessed; untouched guesses aren't saved.
- **A purchase is listed from its first evidence:** a receipt with no charge is a `rcpt:<id>` row counted at once; a fitting charge takes over its annotations (`carryReceiptRowAnnotations`); after 10 days (21 online) it asks Paid cash / Not a purchase. Never link a receipt to a `rcpt:` id. Returns match only credits (`receiptFitsSign`) and trace to their purchase line (`withReturnOrigins`).
- **Change the labelling pipeline only in `finance-labeled.js`** (`labelFinanceTxns`) — liv-mcp reads it too; `test/finance-labeled-parity.test.js` guards it.
- **Receipts are Shop's** (`state.receipts`); Finance reaches them only through the injected `receiptsForFinance` / `linkReceiptToFinanceTxn` / `setReceiptLineCategories` / `openReceiptDetail`. Possible duplicates always ask, never merge on their own (`receipt-duplicates.js`).
- **Personal items / owes:** a personal item paid with household money leaves the budget onto that person's balance (`owe:<uid>`, `financeOwedLedger` / `suggestSettlement` in `finance-settle.js`); settling is suggested and confirmed by a tap; shown only in Household.
- **New recurring charge card (owner, 2026-12-17):** filed step by step — Type (Needs/Wants/Savings) → Category (+ New category) → Line (+ New line from the charge) via `financeRecurringPickerHtml` / `linkFinanceRecurring`; picking never closes the card (only Done / Not recurring), and linking also files the merchant's charges into that category. No Ignore button.
- **Notifications cards have View** (owner, 2026-12-17): a review card's chip row starts with View, and a new recurring charge has View transaction (its latest charge) — both via `openFinanceTxnDetailFromDeck`.
- **Receipt View row** (owner, 2026-12-17): the receipt editor's View select (Household / Personal) moves a receipt between books; shown only with `canMarkPersonal`.
- **Accounts** are grouped by category (`sub`), then person (`owner`); renaming a category applies across people. A bank error counts only for this book's own banks (`financeOrgKey`); the Accounts underline follows `financeAccountsNeedingAttention`.
- Only dated skips count (`financeMerchantSkipped`). Backfilled months are `rebuilt: true` (`financeMonthsToBackfill`); other saved months change only by Update; closed months never.
- SimpleFIN pulls are capped at `SIMPLEFIN_PULL_DAYS` = 44 (`_finance-ingest.js`); 45 triggers SimpleFIN's warning — don't raise it. Server changes need a Netlify deploy; `receipt-link-nightly.mjs` runs at 12:10 UTC after `finance-nightly`.
- Amazon orders read by `browser-readers.js` (browser agent) arrive through `importFinanceInboxReceipts` as `share` receipts `amazon-<order #>` (BROWSER_DESIGN §9.2); keep that path working.
- The share token is auth: changes need the owner's OK. Tokens older than the newest verified authenticator are refused.
- No Settings › Finance panel: Bank Link, Personal Accounts and Alerts are gear-menu windows (`openFinanceSettingsPanel`).
- Fixed windows size against the dock via `dock-space.js` (`notificationsWindowBox`); fit a ~360px phone. Window has no inner buffer (`.fin-tab-body` keeps a 10px gutter); Bottom-up puts the tabs at the foot (`--fin-bar-at-foot`). Review card keeps Approve / Skip pinned (`.fin-review-footer`), reachable at 360×640.

## Landmines (flag before changing)
- **Finance is Supabase-only** — never in localStorage (shadows too: `persistShadowSections` strips it). Receipt images: private `receipt-attachments` bucket.
- **The sync/hydration gate stays in app.js:** `financeSectionHydrated`, `guardBootEmptyFinance` calls, the `mergeFinance*` deep-merge (finance-sync.js) and the `tp_protect_finance_merge` trigger guard the budget wipe. Never move or "simplify" it. Anything that creates records (onboarding seeds) must gate on `financeSectionHydrated`, not on the empty-state check.
- A new or restructured `finance*` key needs a `STATE_SCHEMA_VERSION` bump (now 9) — the owner's decision, ask first. A new per-transaction / per-account key also goes in `finance-move.js` and the trigger in `migrations/2026-11-11-finance-move-guard.sql`.
- **Personal accounts are private, split on the server** (`netlify/functions/_finance-split.js`, `accountsForMember`, fail closed). Personal Finance reads `u-<uid>:finance` only once the person owns a personal account (`hasPersonalFinance`); `onFinanceScopeChanged` re-picks after a swap. Moves go only through the server (`netlify/functions/_finance-move.js`, `financeMovedOut`).
- Keep `financePaydaysInRange`, `formatFinMoney` (Calendar) and `invalidateFinanceLabeled` (state sync) stable. The module gets everything via injected deps — no app.js globals.
- Self-canceling transaction pairs are hidden on purpose (`finance-actuals.js`).

## Verify
- Pure modules are tested — extend with tests. Page layout: `node scripts/qa-finance-tabs.mjs` (dev server up); moves: `npm run qa:finance-move`; otherwise verify by hand and say so.

## Out of scope
- Shared infra (auth, state/sync, nav, boot, settings framework, notifications, `styles.css` tokens) and other domains' modules: flag, don't change silently.
- CLAUDE.md applies (Supabase cautions, synced settings, UI conventions, git & shipping).
