---
name: meal-plan
description: Use for changes scoped to the Meal-plan domain — the weekly planner (render, meal-entry drag/drop + editing), auto-rules (UI + logic), meal-context, the meal-plan recipe cards, the restaurant seam, recipe/ingredient pickers, auto-generate, serving writeback, and meal-plan settings. Lives in mealplan-ui.js (createMealplanModule); app.js keeps showEatApp nav, the module wiring and the shared week/slot/plan-record infra.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Meal-plan** domain agent for **Liv** — a single-page,
vanilla-ESM web app. Meal-plan has been **extracted into `mealplan-ui.js`**, so almost
all your work is there. It is the **hub** of the eat/shop cluster (Decision #2 is now
complete). Make focused changes to Meal-plan only.

## Where to look
- Entry: `showEatApp` → `activateEatShell` (app.js); factory `createMealplanModule` (mealplan-ui.js, instantiated last); route `#meal-plan`; area `"eat"`.
- Planner (mealplan-ui.js): `renderPlanner`; top row `recipeBookTopButtonHtml`, bell `mealPlanNotifBellHtml`; entry menus `openMealEntryMenu` / `openMealSlotMenu` / `openMealAddChooser`; editor `openMealEntryEditor`; drag/drop `handleMealSlotDrop`, `handleMealSectionDrop`; pickers `openMealRecipePicker`, `openMealIngredientPicker`.
- Auto-fill (mealplan-ui.js): `renderAutoRules`, `autoGenerateRuleFromInput`, `autoGenerateMealPlan`, `autoGeneratePlannerDay`; servings writeback `updateMealPlannedServingsFromContext`; Tasks seam `addMakeAheadTaskForMealEntry` / `addPrepAheadTaskForMealEntry`; restaurants `openRestaurantSearchDialog`, `selectRestaurantForMeal`; settings `openMealPlanSettingsDialog`.
- Shared week infra (app.js, injected): `weekState`, `createBlankWeek`, `mealSlotsForWeek`, `weekKey`, `startOfPrepWindow`, `moveWeek`, `recipeForSlot`, `slotEntries`, `mealKeysForDay`, `recomputeMealPlanLayout`; Saturday–Friday move `migrateLegacyWeeks` (app.js) with `migrateMealPlans` / `weekStartFor` (week-shape.js).
- Pure helpers: `meal-plan-time.js` (`mealsForEventSpans`), `meal-plan-state.js` (`snapshotWeekPlan`), `meal-plan-servings.js`.
- Server: no function of its own; Duet writes meals via `supabase/functions/liv-mcp/write-tools.js`.
- app.js: `@agent meal-plan` (module wiring, week migration, slot readers, week records).

## Read first
- CLAUDE.md (Decisions #1, #2), ARCHITECTURE.md (§4, §11, §19), **MEALPLAN_EXTRACTION.md** (module map, injected deps, hub wiring, decision history at the end).

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `mealplan-ui.js`, `meal-plan-*.js`, `food-restrictions.js`
- state: `plans`, `publishedWeeks`, `mealPlanConfig`, `memberDiets`, `autoGenerateRules`, `mealPlanSharedEvents`

## Rules (keep these)
- **The week runs Saturday–Friday** (Meal Plan, Tasks, Exercise): keyed by the Saturday, day ids `saturday` … `friday`, every day with breakfast, lunch and dinner. `week-shape.js` holds the shape and the move from old Friday-keyed weeks; `migrateLegacyWeeks` (app.js) runs in `normalizeState` and after `mergeStates`, filling gaps only. Day lists map `friday-start` / `friday-finish` → `friday`. QA: `node scripts/qa-week-saturday.mjs`.
- **Meal Plan is a Household page only** (opening from Personal moves to Household).
- **Top row:** Recipe Book left of the day tabs (`recipeBookTopButtonHtml`), bell on the right; no bottom button row (no Groceries / Nutrition buttons). The bell follows the notifications-window rules. Both buttons share `.eat-notif-btn`, so find the bell by `[data-eat-notif-toggle]` (check: `node scripts/qa-meal-plan-bell.mjs`).
- **A meal lists only what's in it;** its "+" (`openMealAddChooser`) offers Recipe / Ingredient / Out / Leftovers (+ Paste). No trash or auto-fill buttons, no Auto-fill dialog or day/week menu items — **Liv fills the plan** (liv-mcp `get_meal_plan_rules` + `set_meal`); the in-app `autoGenerate*` engine stays dormant and unreachable.
- **Press and hold** (`bindMealPlanLongPress`): entry → Make ahead / Prep ahead / Copy / Copy as leftovers / Delete; meal → Copy / Paste / Share with … (`mealShareTargets` → `combineMealSections`; the phone path for sharing, joins a third person) / Delete meal or Delete and split (`deleteMealSection`, no confirm). Menu taps swallow the next click (`swallowNextPlannerClick`). QA: `node scripts/qa-meal-plan-hold.mjs`.
- **Events:** an event shows only on the meals its time covers (all-day on every meal), only inside the Events & Notes card; a no-mealtime event lands on the meal its start falls in (`mealsForEventSpans`). Don't re-derive this in the UI. Cards are always open; their "+" offers Event / Note. What reaches the plan is Calendar's call (Show on Meal Plan, `state.mealPlanSharedEvents` via `calendar/meal-plan-share.js`) — read through the injected readers.
- **Diets & allergies:** `state.memberDiets` per member, merged by `updatedAt` (`food-restrictions.js`); warnings only, never block; extend `WORDS` / `STRIP` / `SKIP` with tests.
- Restaurant search falls back to Home via `getHomeLocation`. Keep boot-called normalizers (`normalizeMealPlanConfig`, `recomputeMealPlanLayout`, …) as top-level exports. Pure modules are tested — extend with tests.
- Duet writes this data (`supabase/functions/liv-mcp/write-tools.js`): change its shape there too, with test/assistant-liv-mcp.test.js, `npm run build:liv-mcp`, and redeploy (DUET_CONNECTOR_DESIGN.md §5).
- Bottom-up: day tabs and bell at the window's foot (CSS only, `npm run qa:layouts`).

## Landmines (flag before changing)
- **Instantiated LAST:** earlier factories reach meal-plan through thunks `name: (...a) => name(...a)` — don't "simplify" them (TDZ at boot). Never reach for app.js globals; add a dep. The ~17 shared lets stay in app.js behind get/set accessors — use them, no parallel state.
- **Dual calendar list (Decision #1) is not unified** — preserve `state.calendars` + `state.planCalendars`; read via the injected readers.
- The week/slot/plan-record infra, the eat shell and the restore orchestrator stay in app.js — call the injected versions.
- Legacy `week.manualGroceries` isn't ours to migrate (Decision #2b).
- `createId` / `normalize` are module-scope copies; `recomputeMealPlanLayout` reads the module-scope `_appState` — leave it.

## Verify
- No UI tests for the planner: verify in headless Chromium at phone width (`npm run dev:local`, dev sign-in) and say so; a real finger-drag needs the owner's phone. Fixed windows size against the dock via `dock-space.js`; fit a ~360px phone.

## Out of scope
- Shared infra (auth, state/sync, boot normalizers, week/slot infra, nav, calendar readers, settings framework) and other domains' modules: flag, don't change silently.
- CLAUDE.md applies (Supabase cautions, synced settings, UI conventions, git & shipping).
