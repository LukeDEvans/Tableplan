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

## Open questions (one at a time)
1. **Exchanges and mixed receipts.** These are a purchase and a return on one receipt. The reader now gives returned lines negative prices on a purchase receipt, but the split ignores negative non-coupon lines. *Recommended:* net them into their traced category.
2. **A refund with no return receipt** (bank credit only). Today's Link as return covers one category. *Recommended:* let Link as return pick the purchase's items when that purchase has a receipt.
3. **Show the trace.** A returned item could say "Bought Nov 2 · Costco" and open that receipt. *Recommended:* yes, in the item window.

## Checked
- `test/finance-receipt-returns-items.test.js` (13): matching by sign, credit rows, auto-split on a refund, tracing by item number, one-to-one use, store and date limits, hand corrections winning, owed balances, no return-by reminder, email reader flag.
- Full suite 4,537 passing; build.
- **Not checked:** on the iPhone; a fresh scan of a return (needs the deploy for the reader).
