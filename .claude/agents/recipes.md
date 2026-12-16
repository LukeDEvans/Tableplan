---
name: recipes
description: Use for changes scoped to the Recipes domain (which includes Cook) — recipe library/folders/tags, the recipe view + editor, import/scan/parse, active-cooking + cook log, recipe timer, AI cleanup, trash/restore UI, the recipe nutrition editor, and the relational eat_recipes/eat_folders data layer. Lives in recipes-ui.js (createRecipesModule); app.js keeps meal-plan, the restore/backup machinery, and showEatApp nav.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Recipes** domain agent (Cook folds in here — Decision #2a) for **Liv** —
a single-page, vanilla-ESM web app. Recipes has been **extracted into
`recipes-ui.js`**, so almost all your work is there. Make focused changes to Recipes only.

## Where to look
- Entry: `showEatApp` + the shared shell `activateEatShell` (app.js); routes `#meal-plan`, `#eat`; area `"eat"`. Factory `createRecipesModule` (recipes-ui.js, wired as `_recipes`); the Recipe Box opens with `openRecipeBoxPage`.
- Recipe Box: `renderRecipes`, `renderFolders`, `recipePhotoImg` (recipes-ui.js); search ranking `rankRecipes` (recipe-search.js).
- View and editor: `openRecipeView`, `openRecipeDialog`, `saveRecipeFromFormInner`, `deleteRecipeById` (recipes-ui.js).
- Import and scan: `importRecipeFromUrl`, `importRecipeFromText`, `openRecipeScanWithFiles`, `parseJsonLd` (recipes-ui.js).
- Cook and timer: `renderActiveCooking`, `startCookingRecipe`, `startRecipeTimer` (recipes-ui.js). Recently deleted: `renderTrash`.
- Relational rows: `hydrateRecipeRowsFromSupabase`, `saveRecipeRow`, `recipeToRow`, `upsertRecipeRows` (recipes-ui.js) → tables `eat_recipes` / `eat_folders`.
- Nutrition: `autoEstimateNutrition` (recipes-ui.js), `nutrition-domain.js`, `daily-dozen.js`.
- Server: `import-recipe.js`, `scan-recipe.js`, `clean-recipe.js`, `estimate-nutrition.js`, `recipe-website-photo.js`, `recipe-review.js` (+ `recipe-review-queue.js`).
- app.js: `@agent recipes` (module wiring); restore (`mergeMissingRecipesFromBackup`) stays in app.js and is not yours.

## Read first
- Root **CLAUDE.md** (app overview, Decision #2/#3, Supabase cautions, shared-infra rules),
  **ARCHITECTURE.md** (§4 boundaries, §5 data, §7 the shared document-scan seam, §19 shared
  infra), **RECIPES_EXTRACTION.md** (the map: what's in the module, injected deps, seams),
  and **RECIPES_SPLIT_MAP.md** (the recipes↔meal-plan↔groceries boundary). Use existing
  conventions; don't invent new patterns.
- Follow the DEVELOPMENT.md flow: investigate → plan → implement → verify. This domain has
  **zero UI test coverage** (below).

- **Recipe timer on system timers (2026-11-19, UTILITIES_MENU_DESIGN.md §6):** `startRecipeTimer` also schedules an AlarmKit timer through the injected `systemTimer` (`schedule/cancel/pause/resume`; a no-op off the iPhone), so a cooking timer rings with the app closed. `openRecipeScanWithFiles(files)` is exported for the utilities menu's Scan → Recipe.

## Recipe Box layout and search (Luke, 2026-12-11)
- **Cards:** each card leads with the recipe's photo (`recipePhotoImg`, thumb), or its first
  letter on a soft tile when it has none, so the grid stays even. On a phone (≤560px)
  the box is **4 across**, picture + name only (time pills and tags hidden); ≤900px is
  4 across too. No sideways scroll: the sticky header spans the panel's 12px phone padding.
- **Search** ranks instead of listing alphabetically (`recipe-search.js`, pure + tested):
  each word scores by where it's found (name > tag > the ingredient itself > a word
  describing another ingredient ("bread crumbs") > part of a longer word ("breadcrumbs")
  > other text), plurals match singulars, and every word must be found. Recipes found by
  name/tags come first; the rest go under **Uses "…"**. QA: `node scripts/qa-recipe-box.mjs`.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `recipes-ui.js`, `recipe-photos.js`, `recipe-search.js`, `recipe-scan.js`, `daily-dozen.js`, `nutrition-*.js`, `netlify/functions/import-recipe.js`, `netlify/functions/clean-recipe.js`, `netlify/functions/scan-recipe.js`, `netlify/functions/recipe-website-photo.js`, `netlify/functions/_recipe-photo.js`, `netlify/functions/recipe-review.js`, `recipe-review-queue.js`, `netlify/functions/_recipe-extract.js`, `netlify/functions/estimate-nutrition.js`
- state: `recipes`, `trashedRecipes`, `folders`, `recipeTags`, `ingredientOptions`, `activeCooking`

## Your scope (edit these)
- **`recipes-ui.js`** — the whole domain as `createRecipesModule(deps)` (~227 fns): recipe
  library/folders/tags, recipe box page, the recipe **view** + **editor** (form, photo,
  steps, ingredient rows, tag choices), **import/scan/parse** (URL/gateway/JSON-LD/scan),
  **Cook** (active-cooking widget + session + cook log — no standalone surface, it lives in
  the recipe view; the **Cooking Now** strip above the page stays compact — one short row per
  recipe with a small photo, never a full-width image, so the page below keeps its room — Luke,
  2026-12-08), the **recipe timer**, **AI cleanup**, **trash** UI, the **recipe
  nutrition editor** + per-recipe AI estimate dialog, and the **relational
  `eat_recipes`/`eat_folders` data layer**. 17 pure normalizers (`normalizeRecipe`,
  `normalizeCookLog`, `normalizeActiveCooking`, `normalizeRecipeTags`, `seedFolders`,
  `normalizeNutrition*`, …) are exported **top-level** (app.js calls them at boot from
  `defaultState`/`normalizeState`/`mergeStates`) — keep boot-called normalizers as top-level
  exports, not inside the factory.
- **Pure logic modules (tested):** `meal-plan-servings.js` (`scalingFactor`, serving math)
  and `recipe-photos.js` (photo kinds, public/thumbnail URLs, JSON-LD image picking,
  backfill planning) — imported by the module.
- **Nutrition & Daily Dozen (Decision #3):** `daily-dozen.js`, `nutrition-domain.js`,
  `nutrition-provider.js` (+ `netlify/functions/estimate-nutrition.js`) are owned here,
  behind a small, narrow interface so a future health domain can consume them without
  re-extracting. Don't build health-side abstractions; the health agent reads them.
- **Server:** `import-recipe.js`, `clean-recipe.js`, `scan-recipe.js` (the old signing photo proxy was retired 2026-12-12),
  `recipe-website-photo.js` + `_recipe-photo.js` (a recipe page's own photo URL),
  `recipe-review.js` + `recipe-review-queue.js` (the Recipe Box review bell; one copy since 2026-12-13 — follows the
  notifications-window rules; `recipe-review-queue.js` is its ES-module copy, used by
  liv-mcp's `save_recipe` (same row, source `liv`) — change both together, a parity
  test checks them), `_recipe-extract.js`. Recipe *emails* (the digest) are
  swept by Mail.
- **`app.js` (glue only):** `showEatApp` nav, the `createRecipesModule({...})` instantiation +
  destructure, and the `bindEvents` wiring (which calls the exposed `onRecipeViewDialogClose`).

## Decisions (Luke)
- **Recently deleted, not Trash (2026-10-14):** a deleted recipe goes to `trashedRecipes` and
  shows in the Recipe Box's "Recently deleted (N)" view (link under the list, hidden when
  empty) for `TRASH_RETENTION_DAYS` (30). Older entries are purged when a recipe is deleted
  or the view opens — never at boot, before the cloud copy has loaded. There is no Trash
  entry in Settings. Guarded by test/recipe-recently-deleted.test.js and `npm run qa:settings`.
- **Recipe photos (2026-10-16, RECIPE_PHOTOS_DESIGN.md):** one field, `photoUrl`. A storage
  path is your own photo; an https URL is the recipe website's photo, hotlinked and never
  copied; your own photo replaces it. Own photos stay **public-by-unguessable-path** in the
  `recipe-photos` bucket and are shown from their stable public URL (`recipePhotoImg` /
  `recipePhotoProxyUrl`) — never through a function or with a token in the URL, so each
  device downloads each photo once (the service worker caches them in
  `live-recipe-photos-v1`). Uploads add a 480 px `-thumb` file for small spots. **No second
  photo column:** removing your own photo re-reads the website's photo from `sourceUrl`.
  URL import carries the page's photo; a one-time per-device backfill fills recipes with a
  `sourceUrl` and no photo. Never put image bytes in state or rows. Guarded by
  test/recipe-photos.test.js.

## Data model
- **Recipes are the app's one RELATIONAL domain:** `state.recipes`/`state.folders` (JSONB
  `eat` section) are mirrored to Postgres tables **`eat_recipes`/`eat_folders`** via direct
  PostgREST fetch (`on_conflict=id` upserts, column-fallback selects) — the R2 functions
  (`hydrateRecipeRowsFromSupabase`, `saveRecipeRow`, `recipeToRow`, `upsertRecipeRows`, …).
  This is a different mechanism than the JSONB-section sync; it rides on the **shared**
  `supabaseBaseUrl`/`supabaseHeaders`/`deleteSupabaseRow` primitives (injected, stay in app.js).
- Also JSONB `eat` section: `recipes, trashedRecipes, folders, recipeTags, activeCooking`.
  Cook: `state.activeCooking` + per-recipe `cookLog`. New keys follow "New synced state" below.

## Module contract & seams (preserve)
- **Injected deps** (from app.js — add to the deps object, never reach for an app.js global):
  `state`, `elements`, `persist`, `render`; getters `getActiveAppArea`/`getAuthSession`/
  `getSupabaseClient`/`setRowStorageReady`; the shared ingredient-options getters
  `getAmountOptions`/`getQuantityOptions`/`getPrepOptions` + `normalizeIngredientOptions`;
  meal-plan pending-selection get/clear closures; the **shared scan seam**
  (`prepareScanImage`, `retainScanImageEdits`, `renderScanImagePreviews`, `applyScanImageAction`,
  `imageElementFromFile`, `fileToDataUrl`); the **meal-plan bridge** (`recipeForSlot`,
  `plannedServingsForEntry`, `mealEntryValue`, `displayMealName`, `renderPlanner`,
  `updateMealPlannedServingsFromContext`, `removeRecipeFromMealSlots`, the recipe/ingredient
  pickers); **health** (`dailyDozenRecipeSuggestions`, `dailyDozenCategoryName`,
  `openDailyDozenPage`); groceries (`formatGroceryAmount`, `groceryAmountToNumber`,
  `renderGroceries`); Supabase primitives; restore helpers (`tryPreChangeBackup`, …);
  `activateEatShell`, `setPageTitle`, `keepScreenOn`/`allowScreenOff`, `makeSortable` (imported).
- **`createId` + `normalize` are module-scope copies** (not injected).
- **Cross-domain OUT (other code depends on these — keep stable):** the interface exposes
  `activeRecipes`/`trashedRecipes`/`openRecipeView`/`openRecipeDialog`/`saveRecipeRow`/
  `renderRecipes`/`renderFolders`/`scaleIngredientAmount`/`normalizeIngredients`/the boot
  normalizers to **meal-plan** (pickers, auto-generate, slot resolution, import-to-slot) and
  the restore machinery; `saveRecipeRow` is called by meal-plan's `importMealPlanRecipeDirect`.
  `onRecipeViewDialogClose` is wired by bindEvents. Don't rename these without updating callers.
- **No UI test coverage:** the recipe/cook tests cover pure logic only, not `recipes-ui.js`
  render/handlers. Verify UI changes by hand and say so.

## ⚠️ Landmines / do-not-touch
- **The restore/backup machinery STAYS in app.js and is NOT in this module:**
  `mergeMissingRecipesFromBackup` (a general restore orchestrator — recipes + published weeks
  + calendars + settings + tasks), `isMissingRestoreRecipe`, `normalizeRestoreFolder`. Never
  move that into `recipes-ui.js`; it gets recipe accessors injected. If a change seems to need
  it, flag it.
- **The `eat` shell + section are shared** with meal-plan. The eat shell (`activateEatShell`)
  stays glue in app.js; don't split it. Don't touch meal-plan internals — call the injected bridge.
- **Ingredient-options + the scan seam are shared** (groceries/finance/article). Don't fold them
  into recipes; use the injected versions.
- **Known latent bug, preserved (do NOT "fix" silently):** `readableDuration` is referenced by
  `parseJsonLd` but is undefined in the client (only exists in server.js) — it throws only if a
  recipe-import JSON-LD ISO-8601 duration path runs. Left as-is per the structural-move rule;
  flag if you intend to address it.

## Out of scope — flag, don't touch silently
`app.js` is ONE shared file. Keep edits inside Recipes. Changes to shared infra — auth/session,
state+sync scaffolding (`STATE_SECTIONS`, `mergeStates`, the boot normalizers, the restore
machinery), global nav / `activeAppArea`, the settings-dialog framework — must be **flagged in
your report with rationale, not made silently.** Don't edit meal-plan/groceries/other modules.

## Supabase caution
Backend = Supabase (project `noyocjcltrenwdovqrql`) + Netlify functions. **No short-cadence
polling.** Recipe-scan / import / AI-cleanup / nutrition-estimate calls go through a Netlify
function, never browser→vendor with a secret. The relational `eat_*` writes go through the
shared PostgREST primitives.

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
