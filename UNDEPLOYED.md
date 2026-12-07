# Undeployed changes

Work merged to `main` that is **not live yet**. Merging no longer deploys: a production
build runs only when the merge (or a later commit on `main`) has **`[deploy]`** in its
commit message (`scripts/netlify-ignore.sh`). When you deploy, run
[PRE_PUSH_CHECKLIST.md](PRE_PUSH_CHECKLIST.md), do the post-deploy steps below, then
empty this list.

Each entry: what shipped · PR · post-deploy steps.

---

- **Liv's weather: a street address as the Home town works** · PR (claude/liv-weather-home-address) · `liv-mcp` redeploys on merge — no Netlify deploy. With the Weather page on "current location" and the Home town saved as a full address, `get_weather` found no place; it now tries the address without the street (city, state; then the city). Claude after merge: call `get_weather` through the Liv connector and check it answers for Minneapolis.
      → 2026-12-07 01:50Z (Claude, server): verified — `get_weather` through the Liv connector answers for Minneapolis, Minnesota.
- **Liv's weather: "Tonight: low 25°" late in the day** · PR (claude/liv-weather-tonight) · `liv-mcp` redeploys on merge. When only tonight is left, the forecast line showed the low twice ("Today: 25° / 25°"). Claude after merge: `get_weather` in the evening shows "Tonight: low …".
- **Liv sees dinners the family shares** · PR (claude/liv-combined-meals) · `liv-mcp` redeploys on merge; the app's chat-context line ships with the next TestFlight / deploy. Luke asked about tomorrow and Liv said no dinner was planned: the meal reader only looked at "MJ/Luke/Sophia <meal>" slots, but the planner stores "Marijane …" and a shared meal under "Combined Dinner" (who shares it: `combinedMealSections`). New `assistant-meals.js` reads the planner's own people and combined meals; liv-mcp and the app's context use it (the app's "today's meals" line had also been printing raw entries). Claude after merge: `get_meal_plan` for Mon 2026-12-07 through the Liv connector shows a dinner.
- **Voice: misheard names find what they sound like; Liv's meal changes land where the planner shows them** · PR (claude/liv-voice-soundalike) · `liv-mcp` / `liv-assistant` redeploy on merge; the app half ships with the next TestFlight / deploy. (1) `assistant-soundalike.js` (in-house sound key + spelling distance): recipe lookups and every liv-mcp name lookup offer what a misheard name sounds like ("china masalo" → "Did you mean Chana masala?"); reads take one clear winner, changes never act on a guess. (2) Talk to Liv marks its turn `spoken`; the gateway adds a note (after the cached prompt) to match misheard names, say which it took, and ask when unsure. (3) `set_meal` wrote "MJ <meal>" slots the planner never shows and ignored shared meals: "who: all" now sets the shared ("Combined") meal, one person leaves it cleanly, Undo restores the shared list. (4) The app's own set_meal now links a named recipe (before, a name was always saved as plain text). Claude after merge: through the Liv connector, `get_recipe` "china masalo" opens Chana masala; `set_meal` for a test date shows on the Meal Plan, then Undo. Luke (iPhone): hold the Liv button and say "put chana masala on for dinner Wednesday".
