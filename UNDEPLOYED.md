# Undeployed changes

Work merged to `main` that is **not live yet**. Merging no longer deploys: a production
build runs only when the merge (or a later commit on `main`) has **`[deploy]`** in its
commit message (`scripts/netlify-ignore.sh`). When you deploy, run
[PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md), do the post-deploy steps below, then
empty this list.

Each entry: what shipped · PR · post-deploy steps.

---

- **Paper sign-in by email and password, kept signed in** · PR (claude/paper-auto-signin) · iPhone only: the TestFlight build the merge starts (the native sign-in, Keychain copy and Sync Settings form all ship in it). No migration, no server change; the web code rides the next deploy but the form shows only in the iPhone app. Post-deploy: none for Claude.

- **WSJ, Barron's and MarketWatch in News** · PR (claude/dow-jones-papers) · Migration `2026-12-14-news-articles-paper-dow-jones.sql` applied 2026-12-14 (schema_migrations 20261214181900; constraint checked). iPhone: the TestFlight build (sign-in rows, reader, email links). Claude, after the deploy: read `newsfeeds_status` after the first hourly run and prune any dead WSJ/MarketWatch feed; check WSJ stories land in the right sections.

- **Articles open like emails: the top at once, the rest filled in** · PR (claude/reader-fast-open) · iPhone: the TestFlight build the merge starts (the ArticleReader plugin's early text). Web: the preview and in-place fill-in ride the next deploy (no server change). Claude, after the deploy: open a News story on the laptop in Luke's Chrome and check the picture and subtitle show at once, then the text replaces the loading line without jumping.
- **Removed the unused `web-push` package; PQ plan step 5 (hybrid signatures) designed** · PR (this one, claude/pq-step5-signatures-design) · Post-deploy: none. Nothing imported `web-push` and Web Push is no longer sent, so the app and functions behave the same. The rest is docs.

- **Taxes: December 2026 rules check** · PR #568 (claude/taxes-rules-2026-december) · 2026 amounts re-checked (all match); IRS penalty rate 7% for Q3/Q4 2026 (was 6%); 2026 Form 1040 and M1 line numbers in "Line by line" and the FreeTaxUSA check. iPhone: rides the TestFlight build the merge starts. Post-deploy: none for Claude (pure tax rules; no server, no migration).
