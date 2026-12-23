# Returns, item by item

Status: **built 2026-12-03 (PR below), not deployed.** The app side reaches the iPhone with the TestFlight build. The reader changes (scan and email) are server functions, so they go out with the next Netlify deploy (UNDEPLOYED.md).

Prompted by a Costco return scanned on 2026-11-21. The reader took it for a $117.93 purchase. The bank's +$117.93 credit never matched it, because receipts only matched charges. Ten days later it showed "no charge" in both Household and Personal.

## What was wrong
- **The reader had no idea of a return.** It copied every price as positive and gave no flag.
- **Matching looked at charges only.** That was true in the app, in the nightly server job and for receipt-only rows. A refund could never meet its receipt.
- **Household receipts also became rows in Personal**, where their charge never shows. So every unmatched household receipt went "no charge" in both views.
- Bank-side returns already existed: Link as return (`financeTxnLinks`) borrows the purchase's single category. Nothing worked per item, and nothing reduced what a person owes.

## What was built
- **`isReturn` on a receipt.** Amounts stay positive magnitudes, so the reconciler's arithmetic doesn't change. Set by the reader (`ret: true` from a scan, `"return": true` from an email or order screenshot, or any negative total). There is also a **Return** switch in the receipt editor.
- **Matching by sign** (`receipt-matcher.js` `receiptFitsSign`). A return fits only a credit and a purchase only a charge, with the same amount, date and store rules and no tip rules. This applies in the app, the nightly link and receipt-only rows.
- **A waiting return is a credit row.** When stale it reads "no refund" with **Refunded in cash** / **Not a refund**.
- **Splits on a credit count negative** (`financeTxnPortions`), so each returned item comes off its own category. Before, a single-category credit already netted, but a split credit was counted as spending.
- **Item tracing** (`receipt-returns.js` `withReturnOrigins`). Each returned line finds the line it was bought on:
  - It matches on the printed item number first (Costco, Target), then on the clean name.
  - The purchase must be at the same store, up to 180 days earlier.
  - Each bought line is used once (two jeans bought and two returned pair up one to one).
  - The return line takes that line's **category** and **owner**, unless the return line was corrected by hand. This is worked out on every read, so a later change to the purchase follows through.
- **Owed balances.** A returned personal item comes off that person's balance (`finance-settle.js`).
- **Returns never feed price history, Inventory or return-by reminders.**
- **Receipt rows only in their own books.** Household receipts appear in Household and personal ones in Personal. Matching still sees every receipt.

## Data fixed
The 2026-11-21 Costco receipt is marked a return and linked to its credit (`TRN-d7cccea3…`) in `fin_receipts` and the household state copy.

## Decided (owner, 2026-12-03) and built (second PR)
1. **Exchanges net per category.** A purchase receipt's negative item lines (not savings or fees) are items handed back. They're traced like a return receipt's items and come off their own category and owner. A category can end up negative in the split (`splitFromLines` `opposite` lines; negative split portions are allowed in `financeTxnPortions` and the owed ledger). The reader gives handed-back items negative prices on a mixed receipt.
2. **A refund with no return receipt: pick the returned items.** "Link as return" can now link to an itemized purchase, which was impossible before because split purchases were excluded. The linked box lists the purchase's items as switches ("What came back?"). A picked line saves `returnedIn: <refund txn id>` on the purchase receipt's line, and the refund is split by those items (category or `owe:` owner). Unlinking clears the marks. With nothing picked, it falls back to the purchase's single category as before.
3. **Trace shown both ways.** In the receipt editor, a returned item shows "Bought Nov 2 · Costco ›" and a bought item that came back shows "Returned Nov 21 ›". Each opens the other receipt. An item marked from a refund shows "Returned · refunded".
- One trace for the whole list (`traceReturns`): earliest return first, most recent purchase first, each bought line claimed once. Lines marked by hand are never claimed by a return receipt.
- `isReturn` and `returnedIn` are saved only when set, so other receipts' saved shape doesn't change (no wave of re-syncs).

## Still open
- A **net-refund exchange** (more handed back than bought) read as a return receipt with negative bought items: handled by the math, but the reader's prompt doesn't ask for that shape yet.
- Finance's transaction card doesn't show the trace yet (the receipt editor does). Its items open the editor.

## Checked
- `test/finance-receipt-returns-items.test.js` (13) and `test/finance-returns-exchanges.test.js` (9): matching by sign, credit rows, tracing by item number, one claim per bought line across receipts, hand marks, per-category netting with negative portions, savings still absorbed, owed balances for exchanges, saved shape unchanged for ordinary receipts.
- Full suite (4,546), build, browser boot check.
- **Not checked:** on the iPhone (the picker and trace lines need a look); a fresh scan of a return or exchange (needs the deploy for the reader).
