# Undeployed changes

Work merged to `main` that is **not live yet**. Merging no longer deploys: a production
build runs only when the merge (or a later commit on `main`) has **`[deploy]`** in its
commit message (`scripts/netlify-ignore.sh`). When you deploy, run
[PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md), do the post-deploy steps below, then
empty this list.

Each entry: what shipped · PR · post-deploy steps.

---

- **Weather audit fixes: Radar card shows its map; readable 12-hour chart; "little or no snow" wins** · PR (claude/weather-audit-fixes) · TestFlight build the merge starts; the web rides the next deploy. The Radar card's mini map was hidden by a style meant for NOAA's loop image (blank gray square); the 12-hour chart's numbers had a dark outline; a day NWS calls "little or no snow accumulation" showed ❄0.1″. Luke (iPhone, next build): the Radar card shows a map (and rain when there is some); the 12-hour chart's numbers read cleanly.
