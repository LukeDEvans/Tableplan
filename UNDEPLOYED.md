# Undeployed changes

Work merged to `main` that is **not live yet**. Merging no longer deploys: a production
build runs only when the merge (or a later commit on `main`) has **`[deploy]`** in its
commit message (`scripts/netlify-ignore.sh`). When you deploy, run
[PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md), do the post-deploy steps below, then
empty this list.

Each entry: what shipped · PR · post-deploy steps.

---
- **Returns, item by item** · PR (claude/receipt-returns) · app via TestFlight; **the reader part needs the deploy** (`receipt-scan.js` in scan-receipt-background, `_receipt-extract.js`, `_receipt-link.js` nightly now matches credits). Return receipts (`isReturn`, editor switch) match the bank's refund, net item by item against the purchase's categories and owners, and stop going "no charge"; household receipts no longer become rows in Personal. RETURNS_DESIGN.md. Claude after deploy: scan-receipt logs show `ret` read on a return; nightly link counts unchanged otherwise. Luke (iPhone): Finance › the Nov 21 Costco $117.93 is gone from both views and the refund shows its items.
- **Month view day list shows the whole time range** · PR (claude/month-day-times) · client only (TestFlight / next deploy). Each row above the month reads "1–5p" instead of "1p" (`calendar/time-label.js`). Luke (iPhone): tap a day with a timed event.

- **AMiON shifts at the right time on the iPhone** · PR (claude/ics-timezone) · client only — **TestFlight fixes it; no Netlify deploy needed** (the website already sent the zone). The iPhone app called the calendar function without the viewer's time zone, so AMiON times came back in UTC (1–5p showed 7–11p). Luke (iPhone, new TestFlight build): Calendar shows Marijane's Dec 3 shift at 1–5p.
- **Month view header shows the month again (Bottom-up)** · PR (claude/month-header) · client only (TestFlight / next deploy). The header over the calendar reads "December 2026" instead of the selected day's full date (Luke, 2026-12-02). Luke (iPhone): open Calendar in month view.
- **Combined calendars: one calendar, several outside links** · PR (claude/combined-calendars) · client only (TestFlight / next deploy). A subscribed calendar's window lists its links (Paste / + to add, ✕ to remove, "Ended" when a link stops working or has nothing ahead); the calendar shows them merged — repeats once, disagreements twice marked ⚠ with a note. CALENDAR_COMBINE_DESIGN.md. **Before setting up a combined calendar, both phones need this build** (older builds drop the extra links when they save the calendar list), and the website needs the next deploy. Then: Household › Calendar › add "MJ Work" with her AMiON links, Show on Meal Plan on; delete the two Personal AMiON calendars. Post-deploy: Claude runs `npm run qa:calendar-combine` against the live site. Luke (iPhone): open the new MJ Work and check a day both links cover.
- **Calendar function reads AMiON times in Central time when the app sends no zone** · PR (claude/ics-default-tz) · **server — needs the deploy.** An iPhone build from before #356 sends no time zone, so its AMiON times came back in UTC (6 hours late) even after the app fix shipped; the function now falls back to America/Chicago (env `ICS_DEFAULT_TZ` overrides). Post-deploy: Claude reads `ics-proxy` logs; Luke (iPhone): MJ Work's shifts at the right times.
