# Undeployed changes

Work merged to `main` that is **not live yet**. Merging no longer deploys: a production
build runs only when the merge (or a later commit on `main`) has **`[deploy]`** in its
commit message (`scripts/netlify-ignore.sh`). When you deploy, run
[PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md), do the post-deploy steps below, then
empty this list.

Each entry: what shipped · PR · post-deploy steps.

---

- **Health page (was Exercise) with a Nutrition tab; Meal Plan's Recipe Book beside the day tabs, no Groceries or Nutrition buttons** · PR (claude/meal-plan-top-row) · TestFlight build the merge starts; the web rides the next deploy. No data change. Exercise is renamed Health (Personal view only) with Exercise and Nutrition tabs; Nutrition is the page that used to open from the Meal Plan's Nutrition button. On the Meal Plan, Recipe Book is now a bell-sized button left of the day tabs and the bottom row (Groceries, Nutrition) is gone. A recipe's Daily Dozen "Review" opens Health › Nutrition (hidden for anyone without the Personal view). Luke (iPhone, next build): open Health, switch to Nutrition and add a food; on the Meal Plan tap the Recipe Book button.
- **Weather audit fixes: Radar card shows its map; readable 12-hour chart; "little or no snow" wins** · PR (claude/weather-audit-fixes) · TestFlight build the merge starts; the web rides the next deploy. The Radar card's mini map was hidden by a style meant for NOAA's loop image (blank gray square); the 12-hour chart's numbers had a dark outline; a day NWS calls "little or no snow accumulation" showed ❄0.1″. Luke (iPhone, next build): the Radar card shows a map (and rain when there is some); the 12-hour chart's numbers read cleanly.
