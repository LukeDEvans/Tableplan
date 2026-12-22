# Undeployed changes

Work merged to `main` that is **not live yet**. Merging no longer deploys: a production
build runs only when the merge (or a later commit on `main`) has **`[deploy]`** in its
commit message (`scripts/netlify-ignore.sh`). Deploys run on the owner's schedule (Tuesday and
Friday mornings, a scheduled task with a credit check).

**The entries live in [`undeployed/`](undeployed/), one file per PR** (owner, 2026-12-15).
Parallel sessions all used to edit this one file, so their PRs kept conflicting; a file
per PR can't conflict. **Don't add entries here** (`test/architecture-undeployed.test.js`
fails if one appears).

- **Adding one:** every PR merged to `main` without a deploy adds
  `undeployed/<branch name without claude/>.md` in the same PR, holding one entry:
  `- **What shipped** · PR (claude/<branch>) · how it ships (TestFlight / next deploy /
  migration applied) · post-deploy steps.`
- **When deploying:** run [PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md); everything in
  `undeployed/` ships. Afterwards move each file's post-deploy steps into
  [POST_DEPLOY_CHECKS.md](POST_DEPLOY_CHECKS.md) (under a heading for this deploy), do
  the ones you can, and delete the files.
