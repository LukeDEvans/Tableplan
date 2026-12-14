# Undeployed changes

Work merged to `main` that is **not live yet**. Merging no longer deploys: a production
build runs only when the merge (or a later commit on `main`) has **`[deploy]`** in its
commit message (`scripts/netlify-ignore.sh`). When you deploy, run
[PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md), do the post-deploy steps below, then
empty this list.

Each entry: what shipped · PR · post-deploy steps.

---

- **Articles open like emails: the top at once, the rest filled in** · PR (claude/reader-fast-open) · iPhone: the TestFlight build the merge starts (the ArticleReader plugin's early text). Web: the preview and in-place fill-in ride the next deploy (no server change). Claude, after the deploy: open a News story on the laptop in Luke's Chrome and check the picture and subtitle show at once, then the text replaces the loading line without jumping.
- **Removed the unused `web-push` package; PQ plan step 5 (hybrid signatures) designed** · PR (this one, claude/pq-step5-signatures-design) · Post-deploy: none. Nothing imported `web-push` and Web Push is no longer sent, so the app and functions behave the same. The rest is docs.
