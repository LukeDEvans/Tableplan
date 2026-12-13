# Undeployed changes

Work merged to `main` that is **not live yet**. Merging no longer deploys: a production
build runs only when the merge (or a later commit on `main`) has **`[deploy]`** in its
commit message (`scripts/netlify-ignore.sh`). When you deploy, run
[PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md), do the post-deploy steps below, then
empty this list.

Each entry: what shipped · PR · post-deploy steps.

---

- **P2 batch: Passwords copy stays on the iPhone, Home Assistant token in the Keychain, finished articles read in every view, finance settings stamped (schema 9), relinked personal accounts merge** · PR (claude/p2-security-batch) · TestFlight build the merge starts (native: LinkOut `copySecret`, MessagingKeys `secret*`); the web and the simplefin function ride the next deploy. **Schema 9:** once a device on this code saves Finance, older builds can no longer write the finance row — update both phones before using Finance. Luke (iPhone, next build): copy a password in Passwords and check it doesn't paste on the Mac; open Home once (the token moves to the Keychain) and check it still connects.
- **P3 cleanup: merged receipts keep both photo sets, Documents drawer survives redraws, one Recipe Box review copy, stronger SSRF guard for importers, unsent shadow copies merge instead of being replaced** · PR (claude/p3-cleanup) · TestFlight build the merge starts; the web and `recipe-review` / import functions ride the next deploy (`recipe-review` now needs `recipe-review-queue.js` via included_files). Claude after the deploy: the Recipe Box bell loads (recipe-review function 200s in the logs).
- **Share-sheet receipts keep their screenshots; Liv's Finance answers read only the asked range; scanned PDFs reach Liv as page images** · PR (claude/p3-finance-assistant) · TestFlight build the merge starts; `share-receipt` rides the next deploy; liv-mcp redeploys with the merge (Supabase). Luke (iPhone, next build): share an Amazon order screenshot to Liv, then open that receipt in Finance — the screenshot is there; attach a scanned PDF in Chat with Liv and ask what it says.
- **Calendar: Google events keep their local hide/rename when renamed in Google** · PR (claude/gcal-event-ids) · TestFlight build the merge starts; the web rides the next deploy. No data change (old hides/renames still apply). Luke (any device): hide or rename a Google event in Liv, rename it in Google, and it stays hidden/renamed.
- **Themes: first sweep of hard-coded colours (104 swapped for theme tokens)** · PR (claude/theme-literals) · TestFlight build the merge starts; the web rides the next deploy. Luke (any device): in Halloween or Christmas, error text and light borders follow the theme on less-used screens.
- **Chat with Liv: attach from Document; Ask Liv from a photo** · PR (claude/chat-doc-picker) · TestFlight build the merge starts; the web rides the next deploy. No data change. Chat's + menu has **From Document** (the everyday files Liv can read on each Document page — never the Safe); the Photos viewer has **Ask Liv** (opens the chat with the photo attached). Claude after the deploy: `npm run qa:chat-doc-picker` against dev. Luke (iPhone, next build): in Chat with Liv tap + › From Document, pick a PDF and ask about it; open a photo in Photos and tap Ask Liv.
