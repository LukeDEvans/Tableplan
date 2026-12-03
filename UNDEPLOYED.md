# Undeployed changes

Work merged to `main` that is **not live yet**. Merging no longer deploys: a production
build runs only when the merge (or a later commit on `main`) has **`[deploy]`** in its
commit message (`scripts/netlify-ignore.sh`). When you deploy, run
[PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md), do the post-deploy steps below, then
empty this list.

Each entry: what shipped · PR · post-deploy steps.

---
- **Month view day list shows the whole time range** · PR (claude/month-day-times) · client only (TestFlight / next deploy). Each row above the month reads "1–5p" instead of "1p" (`calendar/time-label.js`). Luke (iPhone): tap a day with a timed event.

- **AMiON shifts at the right time on the iPhone** · PR (claude/ics-timezone) · client only — **TestFlight fixes it; no Netlify deploy needed** (the website already sent the zone). The iPhone app called the calendar function without the viewer's time zone, so AMiON times came back in UTC (1–5p showed 7–11p). Luke (iPhone, new TestFlight build): Calendar shows Marijane's Dec 3 shift at 1–5p.
- **Month view header shows the month again (Bottom-up)** · PR (claude/month-header) · client only (TestFlight / next deploy). The header over the calendar reads "December 2026" instead of the selected day's full date (Luke, 2026-12-02). Luke (iPhone): open Calendar in month view.
