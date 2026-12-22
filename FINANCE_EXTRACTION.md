# Finance extraction map

> **STATUS (updated):** Commit 1 landed the pure normalizers/helpers. The remaining
> finance UI was then extracted as **ONE whole-module commit (approach A)** rather than
> the per-sub-area staged plan below — the ~15 shared mutable finance vars made a
> partial move require fragile getter/setter plumbing, so moving the whole domain
> together (vars included) was safer. **Receipts moved WITH finance** (they're
> finance-owned; only Shop's own receipts stayed). See **§9** for the authoritative
> post-move inventory + interface; §3–§7 below are the original Commit-0 plan, kept for
> history — treat §9 as what actually happened.

The safety net for the extraction of the Finance domain from `app.js` into
`finance-ui.js`, mirroring the `contacts.js` / `weather-ui.js` / `inventory-ui.js`
pattern (dependency-injected `createFinanceModule(deps)`; nav glue stays in app.js).

**Scope of this pass:** the embedded Finance **UI / render / handler glue** only
(~4,200 lines, scattered across several regions). The pure logic modules and the
sync/hydration machinery are **left untouched**. **Receipts are deferred entirely**
(option c) — no receipt code moves, no finance/shop receipt boundary is decided.

Line numbers are as of Commit 0 and will drift as commits land; treat them as
anchors to re-locate, not fixed addresses.

---

## 1. Pure logic modules — STAY AS-IS (imported, never edited)

Already extracted + tested; `finance-ui.js` imports what it needs, app.js keeps its
own imports for the sync machinery:

| Module | Exports used | Tests |
|---|---|---|
| `finance-actuals.js` | `financeMonthsToSnapshot`, `financeOffsettingPairIds` | `finance-actuals.test.js` |
| `finance-csv.js` | `parseCsvRows`, `aggregateCsvBackfill` (CSV import/export) | `finance-csv.test.js` |
| `finance-review-gesture.js` | `reviewGestureAxis`, `reviewGestureAction`, `REVIEW_GESTURE` | `finance-review-gesture.test.js` |
| `finance-sync.js` | `mergeFinanceBudgetGroups`, `mergeFinancePeople`, `mergeFinancePersonal`, `dedupeFinanceRecurring`, `guardBootEmptyFinance` | `finance-sync.test.js` |
| `receipt-domain.js`, `receipt-scan.js` | receipt scan/parse seam (shared with Shop) | `receipt-*.test.js` (4) |

---

## 2. ⛔ LOAD-BEARING SYNC / HYDRATION MACHINERY — DO NOT MOVE

All of this lives in the **shared state-sync / boot code**, NOT in the finance UI.
It is the guard against the recurring budget-category wipe. **Relocate nothing here;**
it stays byte-for-byte in app.js. The finance module never touches it.

| What | Line(s) | Role |
|---|---|---|
| `financeSectionHydrated` flag | `let` @6972; read @2861, 7008, 7010, 7016, 7018, 7027, **7526** | gate: boot-empty finance must not overwrite the cloud copy, and finance is skipped in push until hydrated |
| `guardBootEmptyFinance(...)` calls | 7008, 7016 (+ `@import` 27) | the boot-empty guard, in the loadState/write path |
| `mergeStates` finance deep-merge | 6653–6660 (`dedupeFinanceRecurring`, `mergeFinanceBudgetGroups/People/Personal`) | union-by-id + nested child-array union in the cross-device merge |
| account-status `financeHydrated` | 2861 | surfaced in the account/status object |
| account-reset residue note | 3652 | clears the flag on account switch |
| `dedupeFinanceRecurring` in `defaultState` | 4612 | boot normalization of `financeRecurring` |

**tp_protect_finance_merge** is the **Postgres trigger** (DB-side, empty-never-erases
LIVE) that backs the same invariant — there is no app.js code to move; nothing about
it changes.

> If anything below turns out to touch this machinery, leave it in place and flag it
> rather than moving it.

---

## 3. Finance UI regions to extract (this pass)

Classified from a full `function` inventory. `showFinanceApp` (the nav/router entry)
**stays in app.js** like every other `show*App`.

| Region | Lines | ~fns | Contents | Commit |
|---|---|---|---|---|
| **A. defaults + normalizers** | 5294–5595 | 20 | `defaultFinanceBudgetGroups`, `normalizeFinance{LineItems,People,BudgetGroups,Accounts,Goals,SubLabels,Personal,TxnReceipts}`, pure helpers (`financeDebtPayoff`, `financeAccountKind/Balance`, `financeSumBy*`, `retirementTargetMultiple`), CSV entrypoints (`exportFinanceCsv`, `financeImportCsvBackfill`, `startFinanceCsvImport`) | 1 (normalizers as top-level exports, createId threaded) |
| **B. nav + services** | 8320–8695 | ~18 | `showFinanceApp` **(STAYS)**; month nav (`financeCurrentMonthKey`, `navigateFinanceMonth`); Supabase/Netlify data layer (`loadFinanceHistory`, `checkFinanceLinkStatus`, `refreshFinanceLive`, `linkFinanceBanks`); merchant/label logic (`financeMerchant*`, `financeSuggestedNote`, `financeTxnRuleGuess`, `financeLabeledTxns`, `invalidateFinanceLabeled`) | 2 (services), showFinanceApp stays |
| **C. main block** | 8691–10406 | ~98 | the core: txn form/edit/split/label/link, the **review deck** (`renderFinanceReviewDeck`, `financeReviewGroups`, `commit*ReviewCard*`), accounts (`financeAccountStatus/Health`, `renderFinanceAccountsPanel`), income/scenarios (`scenario*`, `financeIncomeTotal`), budget (`financeCategoryTotal`, `financeGroupTotal`, `financeExpensesTotal`), notifications/alerts, and `renderFinancePage` (10406) | 2/3/4 (split by sub-area) |
| **D. render/menus/grid** | 10410–~12360 | ~10 | tab render (`financeTabNav`), context menus (`showFinAcctMenu`, `showFinTxnMenu`), grid handlers (`onFinanceGridClick`, `onFinanceGridChange`), scope helpers | 3/4/5 |
| **E. month menu + settings** | 20229–20262, 21787 | 3 | `renderFinanceMonthMenu`, `jumpToFinanceMonth`, `refreshFinanceSettingsIfOpen` | 5 |

**State keys (the `finance` STATE_SECTION, app.js:336 — Supabase-only, never
localStorage):** `financePeople, financeBudgetGroups, financeAccounts,
financeAccountLabels, financeAccountSubLabels, financePersonal, financeTxnLabels,
financeTxnRules, financeMonthActuals, financeRecurring, financeMerchantNames,
financeTxnLinks, financeTxnSignFlips, financeTxnNoteOverrides, financeTxnNoteCounts,
financeManualTxns, financeEmergencyMonths, financeBirthYear, financeAnnualIncome,
financeCashAccountIds, financeEmergencyAccountIds, financeRetirementAccountIds,
financeDismissedAlerts, financeLabelSkips, financeLabelSnoozes, financeNotifDismissed,
financeTxnConfirmed, financeGoals, financeTxnReceipts`. Plus `financeAlertPrefs`
(config section). **Confirmed: no `localStorage.setItem(...financ...)` anywhere.**

Module-level finance vars that move into the factory closure: `financeTab` (8462),
`financeExpanded`, `financeLabeledCache`, `financeLive` (8342), `financeLinkStatus`,
etc. (finalized per-commit).

---

## 4. ⏸ RECEIPTS — DEFERRED (option c): stay in app.js, injected where finance calls them

Two distinct receipt subsystems; **neither is touched this pass.**

- **Finance txn-receipts** (attach/scan a receipt image to a transaction) — embedded
  in the finance regions and **finance-only** (verified: not called by Shop):
  `loadFinanceReceipts` (8368), `financeReceiptForTxn` (8376), and the consecutive
  cluster `startScanReceiptForTxn` (9763) → `scanReceiptIntoSplit` → `uploadReceiptImage`
  → `getReceiptImageUrl` → `deleteReceiptImage` → `viewReceiptImage` → `financeBatchMatchTxn`
  → `financeBatchScanReceipts` (~9920). **CORRECTION (decided after Commit 0):** because
  they are finance-owned with no shop boundary to protect, these **MOVE into
  `finance-ui.js` like any other finance code — they are NOT injected and do NOT stay
  behind.** They land in **Commit 3 (Transactions UI)**, since they are part of the
  transaction detail/split/scan flow. They will import the shared `receipt-scan.js` /
  `receipt-domain.js` modules and use injected Storage/scan helpers
  (`prepareScanImage`, `callNetlifyFunction`, the Supabase client) — those seams stay
  shared, but the finance receipt *functions* belong to finance.
- **Shop receipts** (grocery receipt scanning) — a separate, Shop-owned cluster at
  24239–24728 (`openShopReceiptsDialog`, `openReceiptScanDialog`, `saveReviewedReceipt`,
  `renderReceiptPriceTrends`, …), plus `renderShopReceipts` (31134), `receiptSignature`/
  `missingRestoreReceipts` (26623–26640), `renameReceiptPriceHistory` (25180). **Not
  finance UI; untouched.**

They use the shared `receipt-scan.js` / `document-scan` seam + the private
`receipt-attachments` Supabase Storage bucket. The finance/shop receipt boundary is a
**separate future task**.

---

## 5. Cross-domain touchpoints (the full pass)

**INBOUND — external code that calls a finance function (→ must be exposed by the module):**
- `render()` (8115) → `if (activeAppArea === "finance") renderFinancePage()` (8147) — the
  boot/render dispatch. → **`renderFinancePage` exposed** (destructure above `render()`, TDZ-safe).
- `renderContextSettingsDialog(...)` (21899) → `renderFinancePage()` (21979, 22053) — the
  settings dialog re-renders finance when a finance setting changes. → same exposed const.

**INBOUND — Calendar reads a finance compute fn (found during Commit-2 prep — the map's
"no other domain calls finance" was incomplete):**
- `paydaysByDate()` (Calendar, ~39159) → `financePaydaysInRange(startKey, endKey)` — the
  calendar's read-only "payday dots" read finance's payday schedule. → `financePaydaysInRange`
  must be exposed by the module (destructured const; calendar calls it after boot, TDZ-safe).
- `applyStoredState()` (state-sync, ~7163) → `invalidateFinanceLabeled()` — a cloud state
  replacement nudges the finance labeled-txn cache. → `invalidateFinanceLabeled` exposed too.

**INBOUND — external reads of finance STATE (shared `state`, NOT a UI touchpoint — no injection needed):**
- `STATE_SECTIONS.finance` (336) + `defaultState` (4426+) + `mergeStates` (6653–6660) reference
  the finance state keys — that's state config + the sync machinery (§2), not the UI.
- No other **domain** (travel/shop/AI/calendar) calls a finance UI function or reaches into
  finance internals; they only ever read `state.finance*` via the shared state object.

**OUTBOUND — finance calling into other domains: NONE FOUND.** The primary finance regions
do not call `renderPlanPage` / `renderTravel*` / `renderGroceries` / `renderShopSpaceNav` /
`scanDocument` / other-domain state. Finance is outbound-clean (unlike Inventory's two-way
grocery coupling). The only cross-cutting calls are to the **deferred receipt** functions (§4)
and to **shared shell helpers** (deps, §6).

**FALSE POSITIVES — cleared:**
- `renderTravelBudget` (54129) — **Travel**, not finance (matched on "budget").
- `renderPlanPage()` @12358 — inside `showPlanApp` (**Calendar** nav entry), not a finance
  call. **Cleared** (this was the one flagged in the pre-extraction assessment).
- Shop receipts (24239+), `renderShopReceipts`, price-history — **Shop**, deferred (§4).

---

## 6. Injected-deps contract (`createFinanceModule(deps)`)

Finalized per-commit, but the expected set:

- **Shell primitives:** `state`, `elements`, `persist`, `createId`, `escapeHtml`,
  `recordDeletion`, `showMailToast`, `getActiveAppArea` (for the `activeAppArea === "finance"`
  guards inside moved code).
- **Backend / shared services:** `callNetlifyFunction` (finance is Supabase/Netlify-backed —
  bank link, live refresh, history/receipts load), `trackUsage` (API-usage metering),
  `dateKeyFromDate` (shared date helper), `prepareScanImage`/`fileToDataUrl` (only if a moved
  fn needs them; most are on the deferred receipt side).
- **Finance txn-receipt fns MOVE into the module (Commit 3, §4)** — not injected. They
  import `receipt-scan.js` / `receipt-domain.js` and use the injected scan/Storage helpers
  (`prepareScanImage`, `callNetlifyFunction`, Supabase client). Only **Shop** receipts
  (24239+) stay in app.js this pass.
- **Imported directly by `finance-ui.js`** (not injected): the finance logic-module exports
  (`finance-actuals`, `finance-csv`, `finance-review-gesture`, and `dedupeFinanceRecurring`
  from `finance-sync`), plus `makeSortable` if the finance grid uses it.
- **Nav helpers** (`hideAllPages`, `isPageEnabled`, `setPageTitle`, `setPageHash`,
  `closeAppMenu`, `closePageTitleMenu`, `showHomeApp`, `setWeekToolsMode`, `setPageNotifCount`)
  are used **only by `showFinanceApp`, which stays in app.js** — so they are NOT module deps.

---

## 7. Staged commit sequence (stop for review after each)

- **Commit 0** — this map. *(review before Commit 1)*
- **Commit 1** — scaffold `finance-ui.js` + move Region A normalizers/defaults as pure
  top-level exports (createId threaded; wired into `defaultState`). Small, low-risk.
- **Commit 2** — core finance services + non-render state helpers (Region B services + the
  data/compute helpers from Region C: labels/rules/merchant, income/scenarios, budget/account
  math). Receipt fns injected, not moved.
- **Commit 3** — Transactions tab UI (form/edit/split/label/link + the review deck) **+
  the finance txn-receipt subsystem** (`loadFinanceReceipts`, `financeReceiptForTxn`, and
  the `startScanReceiptForTxn`…`financeBatchScanReceipts` scan/upload/view cluster) — all
  moved into `finance-ui.js`, not injected. Shop receipts (24239+) untouched.
- **Commit 4** — Budget + Accounts tabs UI (`renderFinanceAccountsPanel`, budget rendering,
  goals/net-worth).
- **Commit 5** — Insights/Reports + month nav + settings glue + `renderFinancePage` +
  the grid handlers/menus; finalize the factory + destructure above `render()`.

Each commit: `npm run build` + full `vitest` green before the next. **Never push.**

## 8. Test coverage note

Finance has **8 test files** (`finance-actuals`, `finance-csv`, `finance-review-gesture`,
`finance-sync`, and 4 `receipt-*`). They cover the **pure logic modules only** — none import
app.js or exercise the embedded UI/render/handler glue being moved. So each commit is verified
by "it builds + the full suite stays green"; the moved **UI** remains unverified beyond that and
needs a manual click-through before it's trusted at runtime.

## 9. Commit 2 (whole-module) — function inventory diff (review artifact)

**128 functions** moved from app.js (regions R1 5295–5419, R2 8156–12159 [carving out `showFinanceApp`], R3 20044–20078, R4 21602–21606) into `createFinanceModule(deps)` in `finance-ui.js`.

- **Drops (moved fn missing from finance-ui.js):** NONE ✓
- **Duplicates (defined >once):** NONE ✓
- **Dangling refs (moved fn/var called from app.js outside the interface):** NONE ✓ (verified post-move; the only textual hits were in a code comment)
- **New nav-glue helpers added to the factory (4):** `resetFinanceViewMonth`, `onEnterFinancePage`, `getFinanceViewMonth`, `getFinanceLinkStatus`
- **Exposed interface (20 fns, destructured in app.js):** `checkFinanceLinkStatus`, `financeAlertPref`, `financeCurrentMonthKey`, `financePaydaysInRange`, `formatFinMoney`, `invalidateFinanceLabeled`, `jumpToFinanceMonth`, `navigateFinanceMonth`, `onFinanceGridChange`, `onFinanceGridClick`, `refreshFinanceLive`, `refreshFinanceSettingsIfOpen`, `renderFinanceAccountsPanel`, `renderFinanceMonthMenu`, `renderFinancePage`, `showFinAcctMenu`, `onEnterFinancePage`, `resetFinanceViewMonth`, `getFinanceViewMonth`, `getFinanceLinkStatus`
- **Injected deps (19):** state, persist, createId, escapeHtml, showMailToast, recordDeletion, callNetlifyFunction, trackUsage, dateKeyFromDate, setPageNotifCount, setWeekToolsMode, closeWeekJumpMenu, getCurrentProfileMember, renderContextSettingsDialog, openContextSettingsDialog, prepareScanImage, fileToDataUrl, `getActiveAppArea` (→ activeAppArea), `getSupabaseClient` (→ supabaseClient, a reassigned let)
- **Module imports (finance-ui.js):** finance-actuals (`financeMonthsToSnapshot`, `financeOffsettingPairIds`), finance-csv (`parseCsvRows`, `aggregateCsvBackfill`), finance-review-gesture (`reviewGesture*`, `REVIEW_GESTURE`), finance-sync (`dedupeFinanceRecurring`)
- **Stays in app.js (verified untouched):** `showFinanceApp` nav entry; the sync/hydration machinery (§2); `defaultState`'s finance normalizer calls (Commit-1 imports).
- **Verification:** `npm run build` ✓, full `vitest` 1444/1444 ✓. Finance UI has no test coverage → **manual click-through required** before trusting at runtime.

### Moved functions (128)
exportFinanceCsv financeImportCsvBackfill startFinanceCsvImport financeSumByKind financeCardAccountIds financeSumByAccountIds financeCurrentMonthKey navigateFinanceMonth loadFinanceHistory loadFinanceReceipts financeReceiptForTxn checkFinanceLinkStatus isLocalDevHost refreshFinanceLive linkFinanceBanks financeMerchantTokens financeMerchantKey financeSuggestedNote financeTxnRuleGuess invalidateFinanceLabeled financeLabeledTxns financeLinkedReturnsTotal financeSuggestReturnMatch financeReturnLinkCandidates recordFinanceTxnLink clearFinanceTxnLink toggleFinanceTxnSignFlip openManualTxnForm cancelManualTxnForm saveManualTxnForm deleteManualTxn financeTxnPortions financeTxnLabelName financeTxnLabelOptionsHtml financeResolveLineItem financeLineItemOptionsHtml updateFinanceRecurring financeUpcomingBills financeSpendTrends financeCategoryHistoryAvg financeSetCategoryBudget financeCashFlow financeRecurringAlerts financeUnlabeledByMerchant financeUnlabeledCount financeSnoozeLabelGroup financeDismissNotifGroup financeConfirmTxn financeTxnNeedsConfirm financeReviewGroups openFinanceTxnReview financeNotifAlertCardWrap financeRecurringAlertCardHtml financeAttentionCardHtml financeNotifDeckAlertsHtml renderFinanceReviewDeck updateFinanceReviewProgress finishFinanceReviewCard dismissFinanceReviewCard commitFinanceReviewEdits commitAllFinanceReviewCards approveFinanceReviewCard skipFinanceReviewCard openFinanceTxnDetailFromReview financeReviewQuickChipsHtml flipFinanceReviewCardSign handoffFinanceReviewCard wireFinanceReviewDeck financeAccountsNeedingAttention financeAccountStatus financeAccountHealth financeAlertPref financeAccountStatusPill financeHistoryDays financeTrendSparklineHtml financeNetWorthDelta financeBellCount updateFinanceMonthActuals startSplitTxn startScanReceiptForTxn scanReceiptIntoSplit uploadReceiptImage getReceiptImageUrl deleteReceiptImage viewReceiptImage financeBatchMatchTxn financeBatchScanReceipts startRenameTxn cancelRenameTxn saveRenameTxn saveRenameFromRow recordFinanceTxnSplit recordFinanceTxnLabel unlinkFinanceBanks formatFinMoney parseFinAmount financeActiveIncome payPeriodStepDays scenarioPaydaysInRange scenarioPaydaysInMonth scenarioPeriodsInMonth scenarioDeductionPerPeriod scenarioMonthlyGross scenarioMonthlyDeductions scenarioMonthlyIncome financeIncomeTotal financeGrossIncomeTotal financeDeductionLines financeDeductionsTotal financePaydaysInRange financeItemsTotal financeCategoryActiveItem financeCategoryTotal financeGroupTotal financeExpensesTotal renderFinanceAccountsPanel applyBudgetSearch finUpdatedLabel renderFinancePage showFinAcctMenu showFinTxnMenu financeScopeCategory financeScopeItems onFinanceGridClick onFinanceGridChange renderFinanceMonthMenu jumpToFinanceMonth refreshFinanceSettingsIfOpen

---

## Addendum (2026-09-26): durable transaction store

Transactions now also persist in the relational `finance_transactions` table
(FINANCE_TRANSACTIONS_DESIGN.md):
- the pure logic lives in `finance-transactions.js` — `financeMerchantTokens`/`financeMerchantKey`
  moved there so the server ingest can share them;
- the client data module is `finance-txn-store.js`;
- `finance-ui.js` reads the store only when `state.financeTxnSource === "store"`.

The sync/hydration gate described above is unchanged.


## Decision history (moved from .claude/agents/finance.md 2026-12-15)

The finance agent's decisions and notes as they stood before it became a short code map. Lines are verbatim; the current rules live in the agent.

**App links (owner, 2026-10-27; APP_LINKS_DESIGN.md; changed 2026-11-23):** on the Accounts tab each account's **name** opens its bank's app (or website) when `out-catalog.js` recognises the bank from SimpleFIN's institution name or the account's own name — the old "Your banks" button row is gone. Upcoming bills no longer carry a Pay button (the owner: the extra bill detail isn't needed). Nothing stored, no schema bump.

**Page layout (owner, 2026-11-23 — follow it, don't put the old pieces back):**
- **Three tabs — Transactions · Budget · Accounts.** Insights is gone. The tabs are their own opaque bar pinned across the window top (`.fin-tabbar`, edge to edge so nothing shows through), with a **sliding underline** under the chosen tab like the Meal Plan's day tabs (`--fin-tab-l/-w` on the grid) — no grey track, no white bubble. A tab with something to look at gets the red text underline.
- **Transactions:** no "Transactions" title and no box around the list. One tools row — search, Add, Filter, bell — all 40px; **sort is inside the Filter window**. The row tucks away while scrolling down and slides back on any scroll up; each day's date stays pinned under it. **Upcoming bills** (name, date, amount only) sit just above the newest charge, scrolled out of view on entering the tab. No category chips on rows. A charge still to review (no category, or skipped in the deck) gets a **thin red underline under its name** — not a dot or a left stripe. **A purchase is listed from its first evidence** (owner, 2026-11-29; FINANCE_EVIDENCE_DESIGN.md, `finance-evidence.js`): a receipt with no bank charge yet is a row of its own (`rcpt:<receiptId>`) inside `financeLabeledTxns()`, **labeled and counted in the budget right away** (no "waiting" bubble and no receipt mark on rows, the owner, 2026-12-01; only "needs a read" / "no charge" show). When a charge fits it the row gives way and its decisions (category, note, trip, tax tag) move to the charge (`carryReceiptRowAnnotations`). Past 10 days (21 for online orders) with no charge it stops counting and asks **Paid cash** (becomes a Cash manual txn linked to the receipt) / **Not a purchase** (`financeNotifDismissed[rcpt:…]`) — `financeReceiptOnlyRows()` returns only those. A scan whose read failed is an **unread** receipt ("Receipt · needs a read", no amount) until the read succeeds or the total is typed in. Never link a receipt to a `rcpt:` id. Opening a charge scrolls it to the top. **Return receipts** (owner, 2026-12-03; RETURNS_DESIGN.md): a receipt with `isReturn` is money coming back — amounts stay positive magnitudes on the receipt; it matches only a **credit** (`receiptFitsSign`), its waiting row is a credit ("no refund" / Refunded in cash / Not a refund when stale), and its split portions come back negative on a credit (`financeTxnPortions`) so they net against their categories. Each returned line is traced to the purchase line it came from (`receipt-returns.js` `withReturnOrigins`: printed item number, else name; same store; up to 180 days back; each bought line used once) and takes that line's category and owner unless corrected by hand; a returned personal item comes off that person's balance (`finance-settle.js`). Returns never feed price history or Inventory. A receipt becomes a waiting row only in its own books (household receipts in Household, personal in Personal). **Exchanges** net per category: a purchase receipt's negative item lines (not Savings/Fee — `notItem`) are handed-back items, traced and split as `opposite` lines (portions may be negative). **Refund with no return receipt:** Link as return works on itemized purchases; the linked box lists the purchase's items, a picked line saves `returnedIn: <refund id>` on the receipt line (via injected `setReceiptLineReturnedIn` / `clearReceiptReturnedIn`), and the refund splits by those items. The trace (`traceReturns`, one pass over the whole list) is shown both ways in the receipt editor ("Bought Nov 2 · Costco ›" / "Returned Nov 21 ›").
- **Transaction card:** a viewing space first. No ✎ and no × (tap the row again to close). A **⋯ at the top right** holds Edit · Trip · Split into categories · Scan receipt (· Mark reviewed). Category is one line, plain text; tapping it (or the merchant's name) **filters the list** to it (`financeTxnFilter.kind = "cat:…"` / `.merchant`, shown as a chip). An uncategorized charge shows the dropdown in the card; a categorized one changes only through Edit (or the notifications deck). **Sorted by items, never as a whole receipt (owner, 2026-12-01):** a purchase with an itemized receipt (linked, a certain match, or a receipt's own row; `receiptByTxn` in `financeLabeledTxns`) skips the store's rules and takes its category from its items (`financeItemizedLabel` → `financeReceiptLines`): an item's category set by hand on the receipt, else where that item has always gone (`item:` memory, not mixed) files itself; built-in and AI guesses (`ai:item:` keys, asked once via `guessMerchants` `kind: "items"`) wait for a tap. When every item files itself the purchase is labelled (`labelSource "auto"`, "from items"); a stored `{ split, auto, receiptId }` follows the items. **Tax goes to the taxed items** (`splitFromLines` `{ tax, untaxed }`: groceries untaxed when tax ÷ taxed items is 3–12%, else spread in proportion). The card has **no category dropdown** with a receipt: each item shows its category, a "?" suggestion or "Not sorted", plus **Approve N suggestions** (`approve-receipt-items` → `recordFinanceReceiptCategories`, which now saves line categories and stores the charge as following its items). The receipt editor's Budget choices are remembered (`financeRememberItemCategories`). A charge with no receipt keeps the whole-charge dropdown. **Evidence marks at the top right, beside ⋯ (owner, 2026-12-01):** a receipt mark that opens a menu — **Edit receipt** (Shop's receipt editor) or **View receipt** (`viewReceiptSource`: an emailed receipt opens its email in Mail; a scan shows its photos from this device or Document › Receipts, or Document's PDF) (`receipt-menu`; a photo kept only on the charge opens the image), and a bank mark once the purchase is tied to an account (the charge's account, or the account picked on a receipt-only row) that filters the list to it (`financeTxnFilter.account`, shown as a chip). No "View Receipt" link; with no receipt, a square scan button beside "No receipt image yet". The receipt's items are listed on the card, all of them, scrolling in place past 10 (no "+ N more"); **tapping an item opens just that item's window** — not the editor behind it — and closing it saves the receipt (`open-receipt-item` → `openReceiptDetail(id, { lineId })` → `openReceiptItemOnly`), and one person's item shows their tag. A receipt-only card has no "Counted in your budget…" note — only a problem (unread, no charge) gets one. Edit is a stacked one-field-per-line view in the card (`financeRenamingTxnId`).
- **Merchant filter key:** tapping a merchant filters by the cleaned name (`financeMerchantFilterKey` in finance-guess.js), not `financeMerchantKey` — Amazon's per-order codes gave every Amazon charge its own key (2026-11-25). Use it wherever `financeTxnFilter.merchant` is set, matched or labelled.
- **Merchant memory key (2026-12-02 audit):** what Finance remembers a merchant by — rules (`financeTxnRules`, incl. `ai:` guesses), names, note counts, skips/snoozes, and which merchants move between books — is `financeMemoryKey` (finance-transactions.js): `financeMerchantKey` except that Amazon (not its card payments) and Airbnb, whose bank text carries per-order codes, are one merchant each. Before this, no Amazon sort was ever learned (23 unsorted Amazon charges in Nov 2026). Duplicate/refund pairing and recurring detection keep the full `financeMerchantKey`. A new order-code merchant goes in `ORDER_CODE_MERCHANTS` (a generic "drop the code after *" ate real names like "SQ *DAWN2DUSK FARM").
- **Budget** also holds Cash on hand / Emergency / Retirement, Net worth, and the old Insights charts (Cash flow, Where it went, Spending trend, 3-month outlook, Subscriptions, Tax time). The Returns & warranties card was dropped (owner, 2026-12-12) — nothing sets return-by / warranty dates since those rows left the receipt editor. "Next 30 days", "Notable this month", the Receipts list and **Savings goals** were removed (goal data in `state.financeGoals` is left alone).
- **Accounts** is only the account list (no card), names and balances; no "Updated …" pills — a linked account that's stale or no longer sent gets a small red **!** (the bell explains). **⋯ › Edit accounts** (`financeAcctEditMode`) brings back the label buttons, ✎ per account, unlinked bank accounts and the add row.
- **Accounts listed by category, then person (owner, 2026-11-25):** the list is grouped by account kind first (Retirement, Credit cards, Student loans…) with each person (owner, the partner, Family, the child) as a subsection under it — the inverse of the old person-first list. Data unchanged: `owner` is the person, `sub` the category; a category is every account sharing that `sub` name, so renaming/deleting a category (`rename-category` / `delete-category`) applies across all people, and moving an account to another person keeps its category. Uncategorised accounts sit under "Other" at the end; edit mode manages people in a "People" list below the accounts. UI says Person / Category, not Label / Sub-label.
- **Finance's gear menu** has **Bank Link** (connect/refresh/disconnect, stored-history switch, CSV imports, and "Relinked accounts" when there's something to merge), **Personal Accounts** (the move screen; "Household Accounts" in Personal) and **Alerts** — each a window (`openFinanceSettingsPanel`) using the page's own handlers.

## Amazon orders through Liv's browser (owner, 2026-12-09)
- `browser-readers.js` (browser agent) reads Amazon's Your Orders page (and up to 5 order-detail pages a run) in a hidden web view when Finance opens, at most every 4 hours, once turned on in the browser's ⋯ menu on amazon.com. Each order goes through `importFinanceInboxReceipts` as a `share` receipt `amazon-<order #>` (a later read with more prices upgrades it), so the usual item-by-item flow, matching, returns and duplicate checks apply. BROWSER_DESIGN §9.2.

### Your scope (edit these)
- **Share-sheet receipts** (RECEIPTS.md → "Share sheet"): `share-receipt.js` (share token + order-screenshot read into the `finreceipts_` inbox), `_receipt-extract.js` (receipt prompts/parsing shared with `simplefin.js`), the app-side token sync `receipt-share-token.js`, and the iOS Share Extension (`ios/App/ShareExtension/`, `ShareTokenPlugin.swift`, `ios/App/Shared/ShareTokenStore.swift`). The share token is auth: changes to it need the owner's OK. The extension also takes one **order-summary PDF** (owner, 2026-10-13: Amazon's detailed Order Summary is the best source): its text is extracted on the phone (PDFKit) and read with the `summary` prompt; a scanned PDF falls back to page images. **(2026-12-13, the owner asked for it)** a share token minted before the user's newest verified authenticator (factor created_at, via the admin API) is refused; the app re-mints right after enrolling (`force`).
- **`finance-ui.js`** — the whole finance UI as `createFinanceModule(deps)`: the
  services/data layer (`refreshFinanceLive`, `checkFinanceLinkStatus`,
  `loadFinanceHistory`, bank link), transactions + the review deck, **txn-receipts**
  (`uploadReceiptImage`/`startScanReceiptForTxn`/… — finance-owned), budget / accounts
  / income / scenarios, insights, tabs/menus/grid, and `renderFinancePage`. The pure
  normalizers/helpers are exported top-level in the same file.
  Review card layout (owner, 2026-10-26): **Approve and Skip are pinned in a footer**
  (`.fin-review-footer`) on every card; on phones the card is slimmer, and name + note
  sit behind "Edit details…" (first tap reveals them, the next opens the full
  transaction). Keep Approve reachable at 360×640.
- **Pure logic modules (tested — extend with tests, don't rewrite):**
  `finance-actuals.js`, `finance-csv.js`, `finance-review-gesture.js`, and
  `finance-sync.js` (⚠️ sync — see landmines). `receipt-domain.js` / `receipt-scan.js`
  are the shared scan seam (also used by Shop).
- **The transactions ledger** (relational `finance_transactions` table — durable
  bank/CSV/manual rows; read FINANCE_TRANSACTIONS_DESIGN.md first):
  `finance-transactions.js` (pure core, tested), `finance-txn-store.js` (client data
  module), `netlify/functions/_finance-ingest.js` (server ingest). The read path is
  gated by `state.financeTxnSource` (latest choice wins via `financeTxnSourceSetAt`).
  The daily bank pull is SimpleFIN (`netlify/functions/simplefin.js`, cron + manual
  Refresh); the server caps every pull at `SIMPLEFIN_PULL_DAYS` = **44** (`_finance-ingest.js`)
  — 45 triggers SimpleFIN's range-warning banner, so don't raise it.
  Server changes here need a Netlify deploy.
- **Emailed receipts by hand** (owner, 2026-11-22): Mail's ⋯ → Send to Finance
  (`mail-receipt-ui.js`, mail-owned) adds an email receipt through
  `importFinanceInboxReceipts`; the email's text is filed in Document › Receipts as a
  text PDF by `email-receipt-pdf.js` (finance-owned, pure, tested). The reader now also
  returns subtotal, tax, card last 4 and order number (`receiptFromFinanceInbox` carries
  them; `orderNumber` is a receipt field; `receiptForSameOrder` warns about a second
  email for an order already saved). `receipt-matcher.js` lets an online order (source
  email / extension / share) match a charge up to **14 days** after its date — past 5
  days only as "likely", never linked on its own.
- **Possible duplicates** (owner, 2026-11-22: always ask, never merge on its own):
  `receipt-duplicates.js` (pure, tested) — `sameReceipt` / `findDuplicate` /
  `duplicateMap` / `mergeKeeper` / `mergeReceipts` / `keepBoth` /
  `mergedReceiptFileActions`. Finance's `financeReceiptInfo` reports status
  `duplicate` ("Possible duplicate") to Document; the Merge / Keep both buttons are in
  Shop's receipt editor. Receipts linked to two different charges are never duplicates.
- **Categorizing (owner, 2026-11-23 — FINANCE_JOURNEY_AUDIT.md §5).** Decisions:
  (1) **item by item**: a charge with a receipt is categorized per line on the review
  card, with **All one category** to mark the whole receipt (one category → a plain
  label, several → a split, tax spread in proportion); (2) **a choice on one charge
  never changes another** — one review card per charge (no merchant grouping, no
  "applies to all"), and approved labels are never touched by later choices;
  (3) **mixed stores** (any store with more than one approved category, e.g. Trader
  Joe's food and booze) are never filed on their own, only guessed, and are left out
  of "Approve suggested"; a consistent store files itself after 2 approvals; one
  approval only guesses; (4) **AI guesses** for merchants never seen (rules first,
  one call per merchant, `simplefin` action `guessMerchants` — needs the deploy);
  (5) a guess you never touched is not saved when the window closes.
  `finance-guess.js` (pure, tested) holds the rules; memory stays in
  `financeTxnRules` (merchant keys, `item:<name>` for receipt lines, `ai:<merchant>`
  for AI answers — no new synced key). Line categories are written back through the
  injected `setReceiptLineCategories`.
- **Personal items and who owes whom (owner, 2026-11-23).** Decisions: an item or
  charge can belong to the Household, the owner or the partner (household members, not
  The child); a personal item paid with household money **leaves the household budget**
  and goes on that person's balance (label `owe:<uid>`, also as split portions; a
  receipt line keeps its category and gets `owedBy`); household things paid with a
  person's own money go the other way (a household manual transaction with
  `paidBy`, counted in the household budget); **one net balance per person**;
  settling up is **suggested from a matching transfer and confirmed with a tap**
  (the transfer is then filed as Account management), with **Settle up** for
  anything else (settlement amount > 0 person→household, < 0 household→person).
  Pure logic: `financeOwedLedger` / `suggestSettlement` in `finance-settle.js`.
  Shown only in the Household view (the balance lives in the household's books).
- **Skipped stores (owner, 2026-11-23):** all 138 old skips were brought back — only
  skips stored with a date (`financeMerchantSkipped`) count; old `true` values are
  ignored, so no device can restore them.
- **Readable names:** rows show your rename, else a linked receipt's store, else
  `cleanMerchantName` of the bank text; a receipt mark shows on rows with a receipt.
  Cash flow and the spending trend include uncategorized spending.
- **Nightly receipt linking:** `netlify/functions/_receipt-link.js`, run by the
  scheduled Netlify function `receipt-link-nightly.mjs` at 12:10 UTC (after the
  `finance-nightly` Edge Function saves the day's transactions), links "sure" fits in
  `fin_receipts` (household + each owner's Personal scope). Kept out of the Edge
  Function so it ships with a normal deploy.
- **Accounts tab underline (owner, 2026-11-24):** the red underline on Accounts always
  has an explanation: a "Needs your attention" card at the top of Accounts lists each
  problem in plain words (a bank needing sign-in on SimpleFIN, an account not coming
  through or not updating) with **Open SimpleFIN** and **Hide**. The underline follows
  that same list (`financeAccountsNeedingAttention`, hidden items don't count).
- **Each book's own banks only (owner, 2026-11-24):** SimpleFIN reports sign-in errors
  for every bank on the connection, so a bank error counts only when its bank is one of
  this book's own accounts (`financeOrgKey`). The Apple Card is personal, so its error
  shows in Personal and never underlines Household's Accounts.
- **No Household card in Personal (owner, 2026-11-24):** Personal Finance no longer opens
  with the "Household · Net worth · Open in Household" card on any tab.
- **Bank links open the bank's app on the phone** when its app is installed (out-catalog.js
  `app` list, each custom scheme also in LinkOutPlugin.swift `allowedSchemes`), else the website.
- **Email receipts (owner, 2026-11-24):** a $0 total is still a receipt (a membership free
  with a promotion); subscriptions and paid invoices with no item list count, as one item.
- **Month history (owner, 2026-11-23):** past months with no saved totals that stored
  history covers are filled automatically (`financeMonthsToBackfill`) and marked
  `rebuilt: true`; those keep following stored history; months saved any other way
  still change only by Update; closed months never.
- **Receipts are Shop's** (`state.receipts`, one list for Shop and Finance — RECEIPTS.md);
  Finance reads them only through the injected `receiptsForFinance` /
  `linkReceiptToFinanceTxn` / `setReceiptLineCategories` / `openReceiptDetail` interface.
- **`app.js` (minimal, shared-glue only):** `showFinanceApp` (nav/router entry — it
  calls the module's `resetFinanceViewMonth()` + `onEnterFinancePage()`), the
  `createFinanceModule({...})` instantiation + destructure (above `render()`), and the
  finance bindings in `bindEvents()`.
- **Data:** `state.finance*` in `tableplan_states` JSONB. **Finance is Supabase-only
  — never write finance data to localStorage.** Receipt images live in the private
  `receipt-attachments` Storage bucket (per-user RLS, `<auth.uid()>/…`). A new or restructured
  `finance*` key **needs** a `STATE_SCHEMA_VERSION` bump (the `tp_protect_finance_merge`
  trigger relies on it) — that bump is a decision for the owner, so ask first.
- **(2026-11-30)** The window has no inner buffer: `.fin-tabbar` sits at top 0, `.fin-tab-body` keeps a 10px gutter. **Bottom-up layout:** tabs along the window's foot (`--fin-bar-at-foot: 1`, read by `financeTabBarTopHeight`), the month swipes (app.js `bindWeekToolsSwipe`) with small gray hint arrows instead of ‹ › buttons.

### Module contract & cross-domain touchpoints (preserve)
- **The labelled list is shared with Liv's server (owner, 2026-12-06).** The pipeline
  behind `financeLabeledTxns` (dedupe, sign flips, carried annotations, offsetting and
  transfer pairs, receipt rows and itemizing, labels, rules, keywords, dead labels,
  guesses, linked returns) lives in **`finance-labeled.js`** (`labelFinanceTxns`), with
  the helpers it needs (`ruleGuess`, `categoryChoices`, `receiptLines`, `itemizedLabel`,
  `untaxedLabel`, `labelName`, `assistantRows`). The page calls it with its own inputs
  and saves when it reports `dirty`; liv-mcp `query_transactions` (`server-reads.js`
  `financeRows`) calls it on a copy, in ledger mode only. **Change the pipeline there,
  never a copy in finance-ui.js** — `test/finance-labeled-parity.test.js` runs the real
  page and the server on the same data and fails if what Liv is told differs.
- **Injected deps** (from app.js): `state`, `persist`, `createId`, `escapeHtml`,
  `showMailToast`, `recordDeletion`, `callNetlifyFunction`, `trackUsage`,
  `dateKeyFromDate`, `setPageNotifCount`, `setWeekToolsMode`, `closeWeekJumpMenu`,
  `getCurrentProfileMember`, `renderContextSettingsDialog`, `openContextSettingsDialog`,
  `prepareScanImage`, `fileToDataUrl`, `getActiveAppArea`, `getSupabaseClient`. Don't
  reach for app.js globals from the module — add a dep to the injected object.
- **Cross-domain OUT (this module exposes; other domains read — keep stable):**
  `financePaydaysInRange` and `formatFinMoney` are read by **Calendar** (payday dots +
  bill display in `paydaysByDate`/`paydayDotHtml`/`buildPlanAppDataIndex`);
  `invalidateFinanceLabeled` is called by **state-sync** (`applyStoredState`). These are
  in the module's returned interface — don't change their names/shapes without updating
  those callers.
- **Finance settings (owner, 2026-10-14; changed 2026-11-23):** there is still no Settings › Finance panel. Bank Link, Personal Accounts and Alerts are Finance **gear-menu** windows (see Page layout above); the **Emergency savings** card's "Months of Needs to cover" field (`emergency-months`) is on the Budget tab. "Link a bank" opens Bank Link; "Track manually" opens Accounts in edit mode.
- **UI coverage:** the finance/receipt test files cover the pure logic modules only.
  The page layout has a browser check, `node scripts/qa-finance-tabs.mjs` (dev server
  running); otherwise verify UI changes by hand and say so.

### ⛔ Domain landmines (do NOT change without flagging — load-bearing)
- **Personal accounts are private, split on the server (owner, 2026-10-20 — FINANCE_SPLIT_DESIGN.md).** One SimpleFIN connection; `netlify/functions/_finance-split.js` sorts every pulled account by `live_finance_account_views` (row = personal to its owner). Household accounts → `finaccts_<groupId>` / store `group_id <groupId>` / `finhist_<groupId>`; personal → the same with `u-<owner>`. Every `accounts` response goes through `accountsForMember`; unreadable assignments fail closed (never save or serve). Decisions: personal spending never counts toward the household budget; receipts stay in Shop; income/people stay household; personal alerts go only to the owner.
- **Finance follows the view (step 2, 2026-10-20).** `SECTION_SCOPE.finance` is `"toggle"`: Household reads `<groupId>:finance`, Personal reads `u-<uid>:finance` — **but only once the person owns a personal account** (`hasPersonalFinance`, from their own `live_finance_account_views` rows; `views.js` `scopeForView`). Until then Personal shows the household's Finance exactly as before. `finance-ui.js` keeps every pulled account in `financeLiveAll` and shows `accountsForScope` (the `scope: "personal"` ones in Personal, the rest in Household); `onFinanceScopeChanged()` re-picks accounts + history after a swap. Personal Finance gets a read-only **Household** card with "Open in Household". The off-screen finance copy (shadow) is **never** written to localStorage (`persistShadowSections` strips it). No `STATE_SCHEMA_VERSION` bump yet — it moves to step 3, the first change that writes finance outside the household row.
- **The sync/hydration gate STAYS in app.js and is NOT in this module:**
  `financeSectionHydrated`, the `guardBootEmptyFinance(...)` calls, the `mergeStates`
  finance deep-merge (`mergeFinance*` from `finance-sync.js`), and the
  `tp_protect_finance_merge` **Postgres trigger** together guard the recurring
  budget-category wipe. Never move that logic into `finance-ui.js`; never "simplify"
  the deep-merge. If a change seems to need it, flag it.
- Self-canceling transaction pairs are intentionally hidden (`finance-actuals.js`).
- **Any future onboarding/setup UI that CREATES records (a "quick-start budget
  template," seeding a default category, etc.) must gate on `financeSectionHydrated`,
  not just on the empty-state condition (`!financeLinkStatus?.connected &&
  !state.financeAccounts.length`) that decides whether to SHOW an onboarding prompt.**
  That empty-state condition is also transiently true for an *existing* household on
  every fresh boot, until the Supabase pull lands — it's fine for a purely-navigational
  prompt (as the current one is), but not for anything that writes. `financeSectionHydrated`
  stops a premature write from being *persisted* (app.js skips the finance section in the
  write-out loop until hydrated — see `guardBootEmptyFinance`'s call sites), but does NOT
  stop a record from being *created in memory* during that window — and because the finance
  merges are deliberately non-destructive ("empty never erases," see `finance-sync.js`'s
  own header comment), a phantom onboarding-seeded record created pre-hydration would
  survive the next real merge as a permanent, unwanted addition once the cloud data lands,
  not get cleaned up by it. (Raised during the finance UX overhaul's onboarding-redesign
  increment, which stayed UI-only for exactly this reason — scoped out as a separate,
  explicitly-flagged step if it's ever needed.)

### From the end of the old agent (Git & shipping section and the 2026-12-13 note)
- **Moving accounts between Household and Personal** (step 3 of FINANCE_SPLIT_DESIGN.md, server
  half built 2026-11-12, §8): the plan is `finance-move.js` (pure; add any new per-transaction
  or per-account finance key to it AND to the trigger in
  `migrations/2026-11-11-finance-move-guard.sql`, or a move leaves it behind); the server is
  `netlify/functions/_finance-move.js` behind `simplefin` action `moveAccounts` (dry run unless
  `confirm`, real moves only with `FINANCE_MOVE_ENABLED=1`); the screen is Finance › Accounts ›
  "Personal accounts" (`financeMoveBlock` in `finance-ui.js`, admin only; QA `npm run
  qa:finance-move`). The app carries `financeMovedOut` and strips what it lists on every merge;
  only the server's move changes it. The owner, 2026-11-11: the budget
  categories the moved transactions use are copied to Personal with amounts blank.
- **Tax pre-fill (2026-12-04):** `finance-tags.js` also tags student loan servicers and county property tax by payee (new kinds `studentLoan`, `propertyTax` — the latter by payee or by hand only), and `estimatedPaymentsFrom` finds IRS / Minnesota Revenue payments from April 1 to January 31; `financeTaxTotals` returns them as `fedEstimates` / `mnEstimates` for the Taxes screen.

## 2026-12-13
- `STATE_SCHEMA_VERSION` 9: `financeEmergencyMonths` / `financeBirthYear` / `financeAnnualIncome` are tracked settings with their own stamps (`financeSettingStamps`, settings-sync.js).
- Merging a relinked **personal** account: the owner's `remapAccount` first runs `claimRelinkedAccount` (_finance-move.js: assignment, household store rows and cache entry → `u-<owner>`), then merges in the personal scope. Only the owner may; two people's accounts can't be merged.
