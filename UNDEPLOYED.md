# Undeployed changes

Work merged to `main` that is **not live yet**. Merging no longer deploys: a production
build runs only when the merge (or a later commit on `main`) has **`[deploy]`** in its
commit message (`scripts/netlify-ignore.sh`). When you deploy, run
[PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md), do the post-deploy steps below, then
empty this list.

Each entry: what shipped · PR · post-deploy steps.

---

- **Liv's weather: a street address as the Home town works** · PR (claude/liv-weather-home-address) · `liv-mcp` redeploys on merge — no Netlify deploy. With the Weather page on "current location" and the Home town saved as a full address, `get_weather` found no place; it now tries the address without the street (city, state; then the city). Claude after merge: call `get_weather` through the Liv connector and check it answers for Minneapolis.
