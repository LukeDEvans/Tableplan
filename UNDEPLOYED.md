# Undeployed changes

Work merged to `main` that is **not live yet**. Merging no longer deploys: a production
build runs only when the merge (or a later commit on `main`) has **`[deploy]`** in its
commit message (`scripts/netlify-ignore.sh`). When you deploy, run
[PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md), do the post-deploy steps below, then
empty this list.

Each entry: what shipped · PR · post-deploy steps.

---

- **Removed the unused `web-push` package; PQ plan step 5 (hybrid signatures) designed** · PR (this one, claude/pq-step5-signatures-design) · Post-deploy: none. Nothing imported `web-push` and Web Push is no longer sent, so the app and functions behave the same. The rest is docs.
