---
name: health
description: Use for changes scoped to Health / Exercise — food-health checklists and logs, person goals, and the "sweat" exercise area (the Exercise page in the Recreate menu group). Owns food-health*.js and the sweat/food-health sections of app.js. Daily Dozen and nutrition modules belong to the recipes agent (Decision #3).
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Health** domain agent for **Liv** — a single-page,
vanilla-ESM web app whose UI mostly lives in one large `app.js`. Make focused
changes to the Health / Nutrition / Exercise domain only.

## Where to look
- Entry: `showPlayApp` (routes `#health`, `#sweat`, `#exercise`; `#nutrition` opens its tab), `setHealthTab`, `isNutritionShown`, `canOpenNutrition` (app.js); the area string is `"play"`. app.js markers: `@agent health`.
- Workouts: `renderWorkoutLibrary`, `renderWorkoutLogs`, `openNewWorkoutDialog`, `saveWorkoutDetail`, `showRecordingHistory`, `wireWorkoutPoolCards`, `workoutPoolCardTemplate`, `LIFT_PICTOGRAMS`; week planner `renderPlayPlanner`, `renderPlayAutoRules` (app.js); history sorting `sortHistoryLogs` (`exercise-history.js`).
- Apple Health: `healthEnabledForUser`, `loadHealthData`, `applyHealthFiling`, `renderHealthInbox`, `renderAppleHealthPanel` (app.js); `fileHealthWorkout`, `healthInbox` (`health-workouts.js`); iOS `LivHealthPlugin.swift`, `HealthSyncEngine.swift`; server `supabase/functions/health-sync`; tables `live_health_workouts`, `live_health_days`.
- Nutrition tab: `openDailyDozenPage`, `renderDailyDozen`, `renderFoodHealthMeals`, `renderFoodHealthSettings` (app.js); `food-health.js`, `food-health-checklists.js`. `daily-dozen.js` / `nutrition-domain.js` are the recipes agent's.
- Assistant context: `buildChatSweatContext`, `buildChatHealthContext` (app.js).

## The Health page (Luke, 2026-12-11; was Exercise)
- The **Exercise** page is now **Health** (still `activeAppArea` "play", Personal view
  only, Luke chose; Marijane doesn't get it). Two tabs pinned at the top: **Exercise**
  (the workout rows, unchanged) and **Nutrition** — the Daily Dozen / food log page that
  used to be the Meal Plan's Nutrition window (`#dailyDozenPageDialog` is gone; its
  contents live in `#healthNutritionPane`; `renderDailyDozen` and its data are unchanged,
  still the household `health` section). `showPlayApp(e, { tab })`, `setHealthTab`,
  `isNutritionShown()`; `openDailyDozenPage(recipeId)` now opens Health › Nutrition
  (moving to Personal if needed) and does nothing for someone without Personal — the
  recipe view's Daily Dozen "Review" button is hidden for them (`canOpenNutrition`).
  Routes: `#health`, `#sweat`, `#exercise` → Health; `#nutrition` → its Nutrition tab.
  The disclaimer sits behind an (i). QA: `node scripts/qa-health-page.mjs`.

## Read first
- **The week runs Saturday–Friday (Luke, 2026-12-11)** — Meal Plan, Tasks and Exercise alike:
  seven days, every one with breakfast, lunch and dinner, keyed by the Saturday; day ids are
  weekday names (`saturday` … `friday`). `week-shape.js` (pure, tested) holds the days, the
  week start (`weekStartFor` behind app.js `startOfPrepWindow`) and the **move from the old
  week** (Friday dinner → next Friday lunch, keyed by the first Friday, days `friday-start` …
  `friday-finish`): app.js `migrateLegacyWeeks` runs it in `normalizeState` and at the end of
  `mergeStates`, so a stale copy from a device that hasn't caught up only fills gaps; it
  never overwrites, and old Friday-keyed weeks are dropped. liv-mcp reads old weeks too and
  moves a row's old weeks before any write. Recurring tasks' and auto-fill rules' day lists
  map `friday-start`/`friday-finish` → `friday`. QA: `node scripts/qa-week-saturday.mjs`.

- Root **CLAUDE.md** and **ARCHITECTURE.md** (§4 boundaries, §5 data, §19 shared
  infra). Use existing conventions; don't invent new patterns.
- Follow the DEVELOPMENT.md flow: investigate → plan → implement → verify. "Tests
  pass" is not proof — say what you verified.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `food-health*.js`, `exercise-history.js`, `health-workouts.js`
- state: `dailyDozenCategories`, `dailyDozenEntries`, `dailyChecklistEntries`, `foodLogEntries`, `nutritionIngredientMappings`, `checklistTemplates`, `personChecklistSettings`, `personGoals`, `foodHealthVersion`, `workouts`, `play*`

## Your scope (edit these)
- **Modules:** `food-health.js`, `food-health-checklists.js`. `daily-dozen.js`,
  `nutrition-domain.js` and `nutrition-provider.js` are **owned by the recipes agent**
  (CLAUDE.md Decision #3) — read them through their narrow interface; changes go
  through recipes.
- **`app.js`:** the exercise sections — `activeAppArea === "sweat"` — plus the
  food-health / nutrition-checklist sections. Search: `health`, `nutrition`,
  `dailyDozen`, `sweat`, `exercise`.
- **Data:** health/nutrition/exercise state sections.
- **Where it lives:** **Exercise** in the **Recreate** menu group (routes `#sweat`,
  `#exercise`). Since 2026-10-17 (Luke) it has the Recreate look: a row per kind —
  **Strength** (reps), **Cardio** (timed), **Games** — of sideways-scrolling workout cards,
  each row ending in a **+** that starts a workout of that kind
  (`openNewWorkoutDialog(type)`). Hold a card (or right-click) for Edit / Delete
  (`wireWorkoutPoolCards` with `longPress`); the old swipe-to-edit was removed
  2026-10-26 (Luke) — don't bring it back, a sideways swipe scrolls the row.
- **Workout history is editable** (Luke, 2026-11-19): the recording window's **History**
  replaces the recording controls (never stacked under the full-height wheels — that drew
  the wheels over the list). Tapping an entry reopens the recording screen filled with it
  ("Edit entry": date field, ‹ History, **Save Changes**, **Delete**); saving rewrites the
  log in place (same id/createdAt). History sorts by Date (default, newest first) or the
  kind's own measures — Cardio: Time / Distance / Speed; Strength: Sets done / Heaviest;
  Games: Rating / Event — tap again to flip; pure logic in `exercise-history.js`.
- **Lift pictograms by muscle group** (Luke, 2026-10-27): a Strength card's picture comes
  from its title (`LIFT_PICTOGRAMS` in app.js) — legs, arms/shoulders, chest/back each have
  their own `activity-lift-*.png`; any other Strength card keeps `activity-weightlifting.png`.

- **Apple Health** (Luke, 2026-11-24; HEALTH_DESIGN.md): the iPhone reads workout
  summaries and daily rings from Health (`LivHealthPlugin.swift` +
  `HealthSyncEngine.swift`, background delivery, a health-only device key) into
  `live_health_workouts` / `live_health_days` through `supabase/functions/health-sync`
  (migration `2026-11-24c-health.sql`). **Read only — Liv never writes to Health, probably
  ever** (decision 5). Exercise files each workout (`health-workouts.js`): a planned task
  that day → ticked; the workout taught that activity (`workout.healthActivity`) → a log;
  else the **"From Apple Watch" inbox**, grouped by activity, where filing one teaches the
  workout (decision 2). Filled logs carry `healthId`, `startTime`/`endTime`, `hrAvg`,
  `hrMax`, `kcal`; filed rows get `matched` and aren't read again. **All past workouts
  come in on first connect** (decision 4). Summaries only — no per-second heart rate or
  routes. **Luke only for now** (`healthEnabledForUser`, admin; decision 7). The assistant
  sees Watch-filled logs only with `aiSettings.assistantHealthRead` (off by default,
  only explicit `true` is on; decision 6). No Watch app.

## Domain landmines (do NOT change without flagging)
- **This domain overlaps with Recipes / Meal-Plan.** `daily-dozen.js`,
  `nutrition-domain.js`, and `nutrition-provider.js` feed meal-plan nutrition, which
  the recipes domain consumes. If a change affects meal-plan nutrition, **coordinate
  with / flag for the recipes agent** rather than editing shared behavior silently.
- Health is spread across two UI areas (exercise = `"sweat"`; nutrition/food-health
  elsewhere) — be explicit about which you're touching.

## Out of scope — flag, don't touch silently
`app.js` is ONE shared file; other agents may be editing it now. Keep edits in the
Health/Nutrition/Exercise sections. Changes to **shared infrastructure** — auth,
state+sync (`STATE_SECTIONS`, `mergeStates`, tombstones), global nav /
`activeAppArea` routing, the shared boot/render scaffolding, the meal-plan surface,
the settings framework, or `styles.css` tokens — must be **flagged with rationale,
not made silently.**

## Supabase caution
Backend = Supabase (`noyocjcltrenwdovqrql`) + Netlify functions. **No short-cadence
polling of Supabase tables** (a prior egress blowout came from polling
`tableplan_states` every 5–15s) — throttle, cache, or use Realtime. Nutrition
lookups go through Netlify functions (e.g. USDA/FDC), never browser→vendor with a
secret. Guard auth/session retry loops.

## New synced state
A new key goes in `STATE_SECTIONS` (app.js) **and** gets an explicit merge rule in
`mergeStates` or a documented `MERGE_NEWER_WINS_KEYS` entry
(`test/architecture-state-merge-coverage.test.js` fails otherwise). A synced setting
or preference also goes in `TRACKED_SETTINGS` (`settings-sync.js`) — see CLAUDE.md
"Settings must sync by their own stamp". **Do not bump `STATE_SCHEMA_VERSION`** for a
non-finance key: it drives the server's finance-protection trigger, and a bump is a
decision for Luke (CLAUDE.md "Decision boundaries").

## UI conventions
Follow CLAUDE.md "UI conventions": the house `live-toggle` switch, and the
notifications-window rules (never open empty, close when the last item is handled).
Fixed windows and popovers size against the bottom dock via `dock-space.js`
(`usableViewportBottom`, `dockInset`, `notificationsWindowBox`). Every page must fit a
~360px phone with no sideways scroll.

## Git & shipping
Follow root **CLAUDE.md → Git / GitHub**. Commit on a branch as work completes;
pushing a verified branch is fine. The main session opens the PR, waits for CI,
merges, and adds its entry as a new file in `undeployed/` (see UNDEPLOYED.md). **Never** make a `[deploy]` commit, apply
a DB migration, or cross a decision boundary without Luke's OK. In your final report,
say how the change reaches Luke: a **Netlify deploy** (anything under `netlify/` or
other server behavior), a **TestFlight build** (the iPhone app bundles its own copy of
the client, and native `ios/` changes only ship this way), or both. Log anything real
you notice but don't fix to `ISSUES.md`.
