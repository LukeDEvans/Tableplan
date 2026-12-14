# Undeployed changes

Work merged to `main` that is **not live yet**. Merging no longer deploys: a production
build runs only when the merge (or a later commit on `main`) has **`[deploy]`** in its
commit message (`scripts/netlify-ignore.sh`). When you deploy, run
[PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md), do the post-deploy steps below, then
empty this list.

Each entry: what shipped · PR · post-deploy steps.

---

- **WSJ, Barron's and MarketWatch in News** · PR (claude/dow-jones-papers) · **Before the deploy:** Luke runs `migrations/2026-12-14-news-articles-paper-dow-jones.sql` in the Supabase SQL editor (auto mode blocks it from chat), then Claude adds its `schema_migrations` row and checks the constraint. iPhone: the TestFlight build (sign-in rows, reader, email links). Claude, after the deploy: read `newsfeeds_status` after the first hourly run and prune any dead WSJ/MarketWatch feed; check WSJ stories land in the right sections.

- **Articles open like emails: the top at once, the rest filled in** · PR (claude/reader-fast-open) · iPhone: the TestFlight build the merge starts (the ArticleReader plugin's early text). Web: the preview and in-place fill-in ride the next deploy (no server change). Claude, after the deploy: open a News story on the laptop in Luke's Chrome and check the picture and subtitle show at once, then the text replaces the loading line without jumping.
- **Removed the unused `web-push` package; PQ plan step 5 (hybrid signatures) designed** · PR (this one, claude/pq-step5-signatures-design) · Post-deploy: none. Nothing imported `web-push` and Web Push is no longer sent, so the app and functions behave the same. The rest is docs.
