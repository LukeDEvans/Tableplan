# Undeployed changes

Work merged to `main` that is **not live yet**. Merging no longer deploys: a production
build runs only when the merge (or a later commit on `main`) has **`[deploy]`** in its
commit message (`scripts/netlify-ignore.sh`). When you deploy, run
[PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md), do the post-deploy steps below, then
empty this list.

Each entry: what shipped · PR · post-deploy steps.

---

_(empty — everything above shipped in the 2026-12-08 deploy; its checks are in POST_DEPLOY_CHECKS.md)_
- **Every event shared to the Meal Plan goes into an Events & Notes card** · PR (claude/mealplan-shared-events-in-notes) · iPhone half ships with the TestFlight build the merge starts; the web half rides the next deploy. A shared event that took up no mealtime (a 2–4pm appointment, a 9:30 call) showed nowhere; it now lands on the meal whose part of the day it starts in. The strip of every linked Google calendar's events above the meals is gone (it ignored the Meal Plan share), and the day tabs take their colours from the shared events. Luke (iPhone, next build): tick Meal Plan on an afternoon event and check it shows in Lunch's Events & Notes card, with nothing listed above the meals.
