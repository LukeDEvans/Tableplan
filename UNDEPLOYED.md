# Undeployed changes

Work merged to `main` that is **not live yet**. Merging no longer deploys: a production
build runs only when the merge (or a later commit on `main`) has **`[deploy]`** in its
commit message (`scripts/netlify-ignore.sh`). When you deploy, run
[PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md), do the post-deploy steps below, then
empty this list.

Each entry: what shipped · PR · post-deploy steps.

---

- **The week runs Saturday–Friday (Meal Plan, Tasks, Exercise), every day with breakfast, lunch and dinner; saved weeks moved to their dates** · PR (claude/week-saturday-friday) · **Ship the web deploy, the TestFlight build and the Supabase functions together, and have Marijane update her phone the same day** — older code keeps using the old Friday weeks (ISSUES.md). Data: each device moves the old Friday-keyed weeks (plans, tasks, exercise, published weeks, recurring-task and rule days) into Saturday weeks on load, only filling gaps; liv-mcp does the same before any write. Claude after the deploy: read the household `:eat` and the `:do` rows and confirm no Friday-keyed weeks remain once a phone has opened the app; spot-check this week and next in Luke's Chrome; run `node scripts/qa-week-saturday.mjs` against dev. Luke (iPhone): open the Meal Plan — Sa–F tabs, today's meals where they were; check this Friday has breakfast, lunch and dinner; open Tasks and check Friday's tasks.
- **Weather audit fixes: Radar card shows its map; readable 12-hour chart; "little or no snow" wins** · PR (claude/weather-audit-fixes) · TestFlight build the merge starts; the web rides the next deploy. The Radar card's mini map was hidden by a style meant for NOAA's loop image (blank gray square); the 12-hour chart's numbers had a dark outline; a day NWS calls "little or no snow accumulation" showed ❄0.1″. Luke (iPhone, next build): the Radar card shows a map (and rain when there is some); the 12-hour chart's numbers read cleanly.
