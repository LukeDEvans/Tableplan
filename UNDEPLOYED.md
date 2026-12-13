# Undeployed changes

Work merged to `main` that is **not live yet**. Merging no longer deploys: a production
build runs only when the merge (or a later commit on `main`) has **`[deploy]`** in its
commit message (`scripts/netlify-ignore.sh`). When you deploy, run
[PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md), do the post-deploy steps below, then
empty this list.

Each entry: what shipped · PR · post-deploy steps.

---

- **Timers on the Lock Screen and in the Dynamic Island (AlarmKit countdown Live Activity, Pause/Resume/Cancel)** · PR (claude/timer-live-activity) · TestFlight build the merge starts; the small Clock-sheet change rides the next web deploy (no effect on the web). Luke (iPhone, next build): start a timer, lock the phone. The countdown shows; Pause, Resume and Cancel work there, and the Clock sheet matches afterwards; it rings with a Stop button; the Dynamic Island shows it; tapping it opens Clock › Timers.
- **P2 batch: Passwords copy stays on the iPhone, Home Assistant token in the Keychain, finished articles read in every view, finance settings stamped (schema 9), relinked personal accounts merge** · PR (claude/p2-security-batch) · TestFlight build the merge starts (native: LinkOut `copySecret`, MessagingKeys `secret*`); the web and the simplefin function ride the next deploy. **Schema 9:** once a device on this code saves Finance, older builds can no longer write the finance row — update both phones before using Finance. Luke (iPhone, next build): copy a password in Passwords and check it doesn't paste on the Mac; open Home once (the token moves to the Keychain) and check it still connects.
- **P3 cleanup: merged receipts keep both photo sets, Documents drawer survives redraws, one Recipe Box review copy, stronger SSRF guard for importers, unsent shadow copies merge instead of being replaced** · PR (claude/p3-cleanup) · TestFlight build the merge starts; the web and `recipe-review` / import functions ride the next deploy (`recipe-review` now needs `recipe-review-queue.js` via included_files). Claude after the deploy: the Recipe Box bell loads (recipe-review function 200s in the logs).
- **Share-sheet receipts keep their screenshots; Liv's Finance answers read only the asked range; scanned PDFs reach Liv as page images** · PR (claude/p3-finance-assistant) · TestFlight build the merge starts; `share-receipt` rides the next deploy; liv-mcp redeploys with the merge (Supabase). Luke (iPhone, next build): share an Amazon order screenshot to Liv, then open that receipt in Finance — the screenshot is there; attach a scanned PDF in Chat with Liv and ask what it says.
- **Calendar: Google events keep their local hide/rename when renamed in Google** · PR (claude/gcal-event-ids) · TestFlight build the merge starts; the web rides the next deploy. No data change (old hides/renames still apply). Luke (any device): hide or rename a Google event in Liv, rename it in Google, and it stays hidden/renamed.
- **Themes: first sweep of hard-coded colours (104 swapped for theme tokens)** · PR (claude/theme-literals) · TestFlight build the merge starts; the web rides the next deploy. Luke (any device): in Halloween or Christmas, error text and light borders follow the theme on less-used screens.
- **Taxes: NOL limit figured without the NOL, charity carryovers keep cash/non-cash in Pub. 526 order, older cars' own caps and partial bonus, 2025 marriage credit max $1,851, Schedule J base years on rate schedules, FreeTaxUSA check (units, undecided status, new rows)** · PR (claude/taxes-checks) · TestFlight build the merge starts; the web rides the next deploy. No data change (`carryovers.charityNonCash` is a new optional fact). Claude after the deploy: `npm run qa:taxes` (passed before merge). Luke: nothing to check on the phone.
