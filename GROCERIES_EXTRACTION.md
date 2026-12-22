# Groceries Extraction — Pre-Check Plan (STOP-and-confirm before any code)

**Target:** move the Groceries domain out of `app.js` into `groceries-ui.js` as
`createGroceriesModule(deps)`, following the finance whole-module pattern (approach A —
one contiguous *scope*, assembled from several non-contiguous regions), nav glue staying
in `app.js`.

**Status:** planning only. No code written yet. `app.js` untouched. This doc is the
review artifact requested before implementation. **One correction to the CLAUDE.md
amendment surfaced during this pass — see §3; it needs your call.**

Prereqs read: RECIPES_SPLIT_MAP.md, CLAUDE.md Decision #2 (amended), the inventory row.

---

## 1. Groceries code — functions/regions to move

Grocery code is **NOT one contiguous range** — it's four clusters (matching the map):
scattered normalizers up top, two big mid-file blocks, the shop-page render at ~36.9k,
and the chat-context helper at ~52.4k. Assembled whole-module move, like finance's R1–R4.

### Region G1 — normalizers / merge / defaults (scattered, ~5647–6193, +6382/6632)
`defaultGroceryBaseItems` [5667], `ensureGroceryCatalog` [5674], `normalizeGroceryBaseItems`
[5683], `groceryBaseItems` [5697], `defaultGroceryDailyDozenTags`/`normalize…`/`groceryDailyDozenTags`
[5824–5832], `normalizeGrocerySplitPreferences`/`grocerySplitPreferences` [5864–5878],
`normalizeGroceryAliases`/`groceryAliases` [5879–5903], `normalizeGroceryStores` [5904],
`defaultGroceryStoreSections`/`normalizeGroceryStoreSections` [5936–5945],
`normalizeGroceryChecklist` [5981], `groceryStores` [6003], `normalizeGroceryItemLocations`/`groceryItemLocations`
[6008–6031], `normalizeGroceryStoreItemSections`/`groceryStoreItemSections` [6036–6054],
`normalizeGroceryPriceObservations` [6118], `normalizeGroceryPricingSettings`/`groceryPriceObservations`/`groceryPricingSettings`/`currentGroceryPriceObservations`
[6150–6227], **`normalizePersistentManualGroceries` [5966]** (⚠ see §3),
`mergeGroceryStoreItemSections` [6632]. *Pure normalizers export top-level (finance pattern);
`state.*` merge helpers that live inside `mergeStates` stay put — see §3/§6.*

### Region G2 — stores / pricing / receipts / library dialogs (~19030–20993)
`openGroceryStoresDialog` [19030] → `renderGroceryStoreSettings`, store drag-order
[19089–19153], `addGroceryStore` [19154], store-search + geocode [19174–19387],
`groceryPlacesApiUrl`/`groceryPlacesRequestOptions` [19559–19580] (⚠ Places helpers, also used
by restaurant seam — §4), `openGroceryStoreMenu`/`editGroceryStore`/layout editor
[19581–19807], pricing dialog [19808–19903], `openShopReceiptsDialog`/`closeShopReceiptsDialog`
[19904–19909], `openGroceryLibraryDialog` … `autoTagGroceryWithAI` [20433–20955],
`openIngredientOptionsDialog`/`populate…`/`saveIngredientOptions`/`resetIngredientOptions`
[20956–20992] (⚠ shared with recipes — §4).
**Excluded from G2 (stay in app.js — NOT grocery):** `selectRestaurantForMeal` [19496],
`clearMealRestaurant` [19534], `renderMealRestaurantArea` [19543] — see §4 boundary call.

### Region G3 — shop nav / store tabs / item rows / move / review / pantry (~25663–27358)
`renderShopSpaceNav` [25663], `setShopSpace` [25687], `syncGroceryFormForSpace` [25701],
`renderGroceryStoreTabs` [25727], `renderGroceries` [25773], routing/price-plan/optimize
[26009–26158], skip-store [26159–26191], `groceryStoreSections` [26192] + section resolvers
[26229–26299], `groceryItemTemplate` [26300], `openGroceryItemMenu` [26327], move-sheet
[26474–26596], week-override [26590–26717], merge/split learn [26718–26755],
`rekeyGroceryIdentityState` [26756], item drag/drop [26805–26945], week options/nav
[26946–27011], checked-key [27011], `addManualGroceryItem` [27015], next-stop [27042–27056],
week-override keys [27057–27076], `removeManualGroceryItem` [27077], `editGroceryItem`/`deleteGroceryItem`
[27087–27130], swipe [27131–27163], review flow [27164–27336], `renderPantry` [27337].

### Region G4 — build / aggregate / range / checklist (~29460, 29709–30589)
`addPantryItem` [29460], `buildGroceryItems` [29709] (⚠ reads meal-plan+recipe — §4),
`buildGroceryRows`/`buildRawGroceryRows`/`…ForRange` [29731–29825], range init/menus
[29826–30021], `grocerySuggestionItems` [30066], `manualGroceryItems` [30084],
`buildGroceryItemsWithManual`/`buildGroceryRowsWithManual` [30088–30103], checklist
[30104–30338], `plannedSkippedGroceryKeys` [30339], `manualGroceryRow`/`aggregateGroceryRows`
+ amount math [30380–30588]. *Excludes `mealPlanNutritionTotals` [30022] (nutrition, stays).*

### Region G5 — shop page render + shopping-list ops (36866–36890)
`shoppingListHas` [36866], `addToShoppingList` [36870], `removeFromShoppingList` [36877]
(these already appear on the inventory row as injected into inventory — keep them
grocery-side, expose them), `renderShopPage` [36885], `renderShopReceipts` [36890].

### Region G6 — chat context (52406)
`buildChatShopContext` [52406] (reads `state.persistentManualGroceries` + grocery rows).

**Rough size:** ~2,300–2,700 lines / ~95 functions.

---

## 2. Module-level `let`s Groceries reads/writes

### Groceries-owned (move into the module as private state)
`grocerySwipeGesture` [657], `pendingGroceryReview`/`pendingGroceryReviewItems` [736–737],
`selectedGroceryWeekKey` [740], `activeGroceryStoreTab` [741], `groceryRangeStart`/`groceryRangeEnd`
[745–746], `editingDailyDozenGroceryItem` [765], `draggedGroceryItem` [812], the
`groceryStoreSearch*` cluster [813–817], `draggedGroceryStoreId` [823], `activeGroceryStoreLayoutId`
[824], `draggedGroceryStoreSectionId` [826], `groceryMoveSheetEl`/`groceryMoveDragCleanup` [26471–26472],
`groceryMoveConfirmEl` [26596], `groceryAddNextStop` [27041], `groceryChecklistDialogEl` [30270].
*(All single-area; move cleanly.)*

### The 5 flagged cross-area `let`s — how Groceries touches each
| Var | Groceries' access | Verdict |
|---|---|---|
| **`shopSpace`** [744] | **read/write.** Grocery `renderShopSpaceNav`/`setShopSpace` read it and set it to `"shop"`/`"checklist"`/`"inventory"`; **but app.js nav also writes it** (`showInventoryApp` sets `"inventory"` [8176]; `showShopApp` resets `"inventory"→"shop"` [8197]). | **Stays a module `let` in app.js**; inject `getShopSpace()` + `setShopSpace(v)` (mirrors finance's `getActiveAppArea`). Not grocery-private because nav glue co-writes it. |
| **`currentWeek`** [598] | **read-only, indirect** — only via `weekKey()`/`weekState()` (which read `currentWeek`). No grocery code assigns `currentWeek`. | Inject `weekKey()`/`weekState()` (below); no direct `currentWeek` accessor needed. |
| **`prepOptions`** [168] | **read-only, indirect** — through `normalizeIngredientOptions`/`syncIngredientOptionGlobals` when the ingredient-options dialog saves. | Ingredient-options dialog is shared (§4); inject `openIngredientOptionsDialog`. No direct `prepOptions` accessor. |
| **`pendingCookLogId`** [1538] | **none.** | n/a — recipes/cook only. |
| **`recipeViewMealContext`** [752] | **none.** | n/a — recipes/meal-plan only. |

**Conclusion:** of the 5, Groceries genuinely touches only **`shopSpace`** (read/write, via
injected getter/setter) and **`currentWeek`** (read-only, indirect via `weekKey`/`weekState`).

---

## 3. `manualGroceries` accessor design — **correction to the amendment (needs your call)**

The map (and the CLAUDE.md Decision #2b amendment I just wrote per your instruction) said
grocery-list data (`manualGroceries`) is stored inside meal-plan's week record and Groceries
must reach it via an injected getter/setter. **A closer read shows the runtime reality is
different:**

- **The live manual-grocery list Groceries reads/writes at runtime is
  `state.persistentManualGroceries`** — a key in the **`grocery` section**, which Groceries
  owns. Every runtime path uses it: `manualGroceryItems` [30085], `addManualGroceryItem`
  [27028], `removeManualGroceryItem` [27078], `renameGroceryLibraryItem` [27097],
  `shoppingListHas`/`addToShoppingList`/`removeFromShoppingList` [36866–36884],
  `buildChatShopContext` [52407]. `state` is already an injected dep → **no special accessor
  needed for the live data.**
- **`week.manualGroceries` (inside `state.plans[week]`, the `eat` section) is a *legacy*
  field.** The only thing that reads it is the boot normalizer
  **`normalizePersistentManualGroceries(parsed)`** [5966], called once from `defaultState()`
  [4570], which folds any legacy `parsed.plans[*].manualGroceries` into
  `persistentManualGroceries`. It operates on the **raw parsed blob**, not live meal-plan
  state. The other `week.manualGroceries` sites [5544, 5565, 6491, 22828, 29487, 29499,
  29668] are meal-plan/recipe **normalize/merge/clone** functions that merely *preserve* the
  legacy field — none are grocery-UI runtime code.

**So the earlier "grocery reaches into meal-plan's live week record" model does not match the
code.** Groceries does not need a live getter/setter into `state.plans[week].manualGroceries`.

**Proposed design (my recommendation):**
- Live manual groceries → stay `state.persistentManualGroceries` (grocery-owned; `state`
  injected). **No accessor.**
- The legacy boot fold-in → **leave `normalizePersistentManualGroceries` in `app.js`** as part
  of the boot/hydration normalization glue (consistent with Decision #2c: "the shell/section
  boot machinery stays as glue"). Groceries-ui.js then **never references `week.manualGroceries`
  at all**, so there is nothing to migrate and no straddle in the moved code.
- **Net:** the `manualGroceries` storage stays exactly where it is (honoring Decision #2b's
  "do not migrate"), but the accessor turns out to be unnecessary because the entanglement is
  a boot-time normalizer, not a runtime reach.

**Your call (pick one) — this is the stop-and-confirm item:**
- **(A) Accept the above** — no accessor; `normalizePersistentManualGroceries` stays in app.js;
  I'll update the CLAUDE.md amendment wording to reflect the true mechanism. *(Recommended.)*
- **(B) Still define a formal accessor** — e.g. inject `readLegacyWeekManualGroceries()` and
  keep `normalizePersistentManualGroceries` in the module, for symmetry/future-proofing, even
  though runtime doesn't use it.
- **(C) Something else you specify.**

---

## 4. Touchpoints to other domains (active grep pass — beyond the map)

Preserve every one as an **injected function**, never a direct cross-module reach.

### Inventory seam (already documented on the inventory row — cross-reference, don't re-doc)
- `seedGroceryChecklistFromInventory` [30256] (grocery-owned) calls **`inventoryItemList()`**
  [30259, 30286]; `setShopSpace` [25692] calls **`renderInventoryPage()`**. Both already exist
  in app.js as injected consts from `_inventory` [1612]. → **inject `inventoryItemList` +
  `renderInventoryPage` into Groceries.**
- The `"inventory"` value of `shopSpace` is co-owned with inventory nav — handled by the
  `getShopSpace`/`setShopSpace` injection (§2).

### Restaurant / meal seam — **boundary decision (needs your call)**
`selectRestaurantForMeal` [19496], `clearMealRestaurant` [19534], `renderMealRestaurantArea`
[19543] sit physically in the grocery block but **write meal-plan slots** (`weekState`,
`mealEntryList`, `setMeal`, `specialMealSlotId`, `compactMealSlotEntries`) while using grocery's
Google **Places** helpers (`groceryPlacesApiUrl`/`groceryPlacesRequestOptions`) and a separate
`restaurantSearch*` let cluster. Genuinely straddles groceries ↔ meal-plan.
- **(A) Recommended:** leave the three restaurant functions + `restaurantSearch*` lets in
  `app.js` (they belong with meal editing), and **expose `groceryPlacesApiUrl` +
  `groceryPlacesRequestOptions` from the Groceries interface** so app.js's restaurant code calls
  them. One small outbound seam, mirrors finance exposing `formatFinMoney` to Calendar.
- **(B)** Treat the two Places helpers as shared infra, move them to app.js, inject into
  Groceries. (Reverse of A.)
- **(C)** Move the restaurant seam into Groceries too, injecting the meal-plan writers.

### Meal-plan + recipe reads inside `buildGroceryItems`/`buildRawGroceryRows` [29709/29735]
These grocery builders read meal-plan slots and recipe ingredients. Inject:
`mealSlotsForWeek`, `combinedMealSectionsForWeek`, `mealKeysForDay`, `slotEntries`,
`groceryRecipeForSlot`, `recipeForSlot`, `mealEntryList`, `prepDays`, plus recipe/ingredient
helpers `normalizeIngredients`, `scaledIngredientToText`, `scaleIngredientAmount`,
`ingredientToGroceryRow`, and the `LiveMealPlanServings` module (import directly). All
meal-plan/recipe code stays in app.js until those domains extract.

### Ingredient-options seam (shared recipes ↔ groceries)
`openIngredientOptionsDialog`/`saveIngredientOptions` + `prepOptions`/`normalizeIngredientOptions`
are shared. Recommendation: **keep ingredient-options in app.js** (leans recipes) and inject
`openIngredientOptionsDialog` if the grocery library links to it. Confirm during impl whether
`openGroceryLibraryDialog` actually opens it.

### Calendar / Tasks
No direct grocery→calendar or grocery→tasks calls found (those are meal-plan's). ✅

### Shared utilities to inject (finance-style)
`state`, `persist`, `createId`, `escapeHtml`, `normalize`, `callNetlifyFunction` (Places/AI),
`trackUsage`, `recordDeletion`, toast (`showMailToast`), date/format helpers (`dateKeyFromDate`,
`dateFromWeekKey`, `addDays`, `sameCalendarDate`, `formatWeekRange`, `formatShortDate`),
`setWeekToolsMode`, `weekKey`, `weekState`, `setPageNotifCount` (if used), `getShopSpace`/`setShopSpace`.
*(Exact list finalized against an esbuild parse during impl, exactly as finance was.)*

---

## 5. Contiguity verdict → move strategy

**Not contiguous** — six regions (G1–G6) interleaved with meal-plan/recipe code (restaurant
seam and `groceryRecipeForSlot`/`recipeForSlot` live in meal-plan territory; nutrition totals
sit in G4). This is **finance-class**: a **single whole-module commit** assembling the
grocery-owned regions, with clearly excluded neighbors (restaurant seam, nutrition totals,
ingredient-options) staying in app.js. **No sub-splitting into multiple commits** — one
`createGroceriesModule` move, verified by the same pre/post function inventory + no
drops/dupes/orphans check finance used. The excluded-neighbor list above is the thing to get
exactly right; the byte-move itself is mechanical (region slice by verified `^function`/`^}`
boundaries, `activeAppArea→getActiveAppArea()`-style transforms only).

---

## Decisions (confirmed 2026-09-13) + extraction result

**Confirmed:** §3 manualGroceries → **(A)** no accessor; `normalizePersistentManualGroceries`
stays in app.js; module uses `state.persistentManualGroceries`. §4 restaurant seam → **(A)**
`selectRestaurantForMeal`/`clearMealRestaurant`/`renderMealRestaurantArea` stay in app.js;
Groceries exposes `groceryPlacesApiUrl` + `groceryPlacesRequestOptions`. Full scope moved in
one commit (nothing deferred).

**What landed:**
- `groceries-ui.js` — `createGroceriesModule(deps)` with **290** grocery functions. **24 pure
  normalizers** are top-level `export`s (boot-called by `defaultState`/`normalizeState`/
  `mergeStates`); the other **266** live in the factory. `createId` + `normalize` are
  module-scope copies (standalone); `normalizeGroceryItemName` reads live state via a
  module-scope `_appState` the factory sets (null at boot → empty aliases, matching the old
  pre-hydration behavior). Constants `commonGroceryItems` + `groceryPriceProviders` moved in.
- **Injected deps (~50 fns + `state`/`elements`/`persist`/`meals`/`prepDays`):** the
  meal-plan/recipe bridge (`weekState`, `weekKey`, `mealSlotsForWeek`, `slotEntries`,
  `groceryRecipeForSlot`, `recipeForSlot`, `normalizeIngredients`, `scaledIngredientToText`,
  `scaleIngredientAmount`, …), inventory (`inventoryItemList`, `renderInventoryPage`), scan
  seam (`prepareScanImage`, `getScanContent`, …), `makeSortable`, `storeDirectionsUrl`,
  `dailyDozenItemKey`, plus getters `getActiveAppArea`/`getAuthSession` and the meal-plan
  pending-selection get/clear closures.
- **Seam accessors exposed** (state co-touched by app.js nav/settings/bindEvents): `getShopSpace`
  /`setShopSpaceValue` (nav writes the shop space); `get`/`setGroceryStoreSearchLocation` +
  `…LocationPromise` (settings `testLocationAccess` + restore write these); `get`/`setReceiptScanFiles`,
  `…ReceiptImageEdits`, `…PendingReceiptDraft` (bindEvents receipt-scan handlers). App.js call
  sites rewired to these.
- **Interface returned:** 80 factory functions app.js still calls + the 12 accessors; the 18
  boot-used pure normalizers are imported directly.
- `app.js`: **52,792 → 48,559 lines** (290 fns removed).

**Verification (structural move, no behavior change):**
- Function inventory diff: every one of the 290 moved fns appears **exactly once** in
  `groceries-ui.js`, **none** remain defined in `app.js`, **no duplicates**, **no functions
  lost**; only new symbol is `createGroceriesModule`.
- Static undefined-identifier scan of the module: no missing injected dep (surfaced +
  fixed `inventoryItemList`/`renderInventoryPage`/`makeSortable` mid-pass).
- No orphaned grocery call left in app.js; seam vars fully removed (no stale decls/bare refs).
- **`npm run build` passes; full suite 1444/1444 green.** ⚠️ No UI test coverage for grocery
  render/handlers — needs manual click-through (see the groceries subagent note).

## Decision history (moved from .claude/agents/groceries.md 2026-12-15)

The groceries agent's decisions and notes as they stood before it became a short code map. Lines are verbatim; the current rules live in the agent.

**App links (owner, 2026-10-27; APP_LINKS_DESIGN.md):** a known store's heading has an open-app button, and an item's long-press menu has **Find at <store>** (the store's product search) for up to four of the household's stores. Stores are recognised by name in `out-catalog.js`; `handOff` is injected from app.js.

**Next Stop merges by union with add/remove stamps** (2026-11-17, `stamped-lists.js`, stamps in `groceryNextStopStamps`): stamps are made in `persist()` against a baseline, so a Next Stop add/remove/buy only needs its usual `persist()`.

### Your scope (edit these)
- **Receipts: scan and go, code does the math (owner, 2026-10-26).** The AI only *transcribes*
  (items, coupons/fees as their own lines, the summary numbers as printed); `receipt-reconcile.js`
  decides whether it adds up by trying where savings and fees sit (before/after the subtotal), with
  per-store profiles as tie-breaks. A read that doesn't add up gets one second look with a stronger
  model (background path only). Scanning sends the photos off and the person can close the app:
  photos → reading-content bucket, `scan-receipt-background` reads them, results wait in
  `receiptscan_<group>_<id>` rows, `receipt-scans` hands them to any household device, which
  imports them (`receipt-scan-queue.js` + "Scan and go" in groceries-ui.js). Receipts that add up are
  ready as they are; others show "Needs a look". The iPhone's own text recognition (DocumentScanner
  plugin, `ocr`) cross-checks prices when available. See RECEIPTS.md.
- **Store search near Home (owner, 2026-10-13):** when location sharing is off or the device's
  position can't be had, store autocomplete biases to Home from the Profile (injected
  `getHomeLocation`, the Weather "home" place) instead of searching nowhere in particular.
- **`groceries-ui.js`** — the whole grocery UI as `createGroceriesModule(deps)` (290
  functions): shopping list + item rows/menus/drag, stores + layout + pricing + Places
  search, **receipts** (scan/edit/review + price trends), the **checklist** + **next-stop**,
  **pantry**, store routing/skip/optimization, grocery-item identity (aliases / split
  prefs / item-locations / store-item-sections), the shop-space nav, and `renderGroceries`/
  `renderShopPage`. **24 pure normalizers are top-level `export`s** in the same file
  (`normalizeGrocery*`, `normalizeReceipts`, `normalizePriceHistory`, `defaultGrocery*`,
  `mergeGroceryStoreItemSections`, …) because app.js calls them at boot from
  `defaultState`/`normalizeState`/`mergeStates` — **keep boot-called normalizers as
  top-level exports, not inside the factory.**
- **Pure logic modules (tested — extend with tests, don't rewrite):** `grocery-catalog.js`
  (`catalogEntries`, `normalizeGroceryItemName`, `singularizeWord`), `grocery-sources.js`,
  `grocery-bought.js` (a checked-off **manual** item stays bought across shopping cycles;
  meal-plan needs reset each cycle), `grocery-list-stamps.js` (add/remove stamps in
  `persistentManualGroceryStamps` so a removed manual item can't be resurrected by the
  union merge), `instacart.js` (pure Instacart hand-off; the vendor call and API key live
  only in `netlify/functions/instacart-list.mjs`, which re-validates the payload),
  `receipt-domain.js` / `receipt-scan.js` (the shared scan seam, also used by Recipes).
- **Data:** the JSONB `grocery` section — `groceryStores, groceryBaseItems, groceryAliases,
  grocerySplitPreferences, groceryItemLocations, groceryStoreItemSections, priceHistory,
  receipts, receiptItemMappings, groceryPricingSettings, pantry, persistentManualGroceries,
  checkedGroceries, grocerySkippedStores, groceryItemWeekOverride, groceryCleared,
  groceryDailyDozenTags, groceryReviewDismissed, groceryChecklist, nextStopItems,
  persistentManualGroceryStamps, instacartOrders`.
  New keys follow "New synced state" below.
  **`nextStopItems` merges by union with add/remove stamps** (`stamped-lists.js`, stamps in
  `groceryNextStopStamps`, made in persist() against the baseline), keyed by the item's
  **name** (2026-12-12), so the same item added on two devices is one item. Removal stamps
  for items no longer listed are pruned after 120 days; a device away longer can bring an
  old item back (accepted, same bound as the grocery-list stamps).

- **The receipt editor (owner, 2026-12-01).** One field per line, the label to its left, every
  box starting at the same point (`.rcpt-edit-row`, a fixed label column). **Store is one text
  box** with a chain link at its right: linked to a Shop store (`receipt.storeId`) or red and
  broken when not; tapping it opens the store picker (`#receiptStoreLinkDialog`). The link
  follows the name (`matchReceiptStoreId`) until picked by hand. **Total** has an (i) beside
  its label that opens Subtotal / Discounts / Tax / Fees / Tip (`#receiptTotalDialog`) with
  the add-up verdict; those boxes aren't on the page. **No Return by, Warranty or receipt-wide
  Personal rows** (owner, 2026-12-01; saved values are kept, just not shown). **Whose is per
  item**: the item window's Whose select is Household or anyone in the household
  (`householdMemberList`), saved as the line's `owedBy`; the list tags it ("Mine", "the partner's").
  An item tapped on a Finance card opens **on its own** (`openReceiptItemOnly`): the editor's
  fields are filled but its window stays closed, and closing the item window saves the receipt
  (no Inventory step). `#receiptItemDialog` therefore lives outside the form, after
  `#shopReceiptsDialog`. **One Category** in the item window (owner, 2026-12-01): the budget's
  dropdown; the grocery category text box is gone (the read value is kept for Inventory rooms).
  **View receipt** (`viewReceiptSource`, `#receiptViewerDialog`): the email in Mail
  (`openReceiptEmail`), else the photos (scan-content, then Document via
  `loadReceiptDocumentFile`) or Document's PDF. **Account** (Finance's accounts,
  `receipt.accountId`) replaces typing the card's last 4; a receipt matched to its charge
  shows that charge's account, fixed. Items are **one line each** (name · price); tapping one
  opens `#receiptItemDialog` with all its fields; Add item opens it empty. The items are held
  in `editReceiptLines` while the editor is open. The "adds up" box is gone: the banner shows
  **only when something doesn't add up**. The windows live inside `#receiptEditForm`, so their
  boxes count as the form's; Enter in one closes the window instead of saving.
  **Pinned bars (owner, 2026-12-01):** ‹ Edit receipt ✕ sticks to the top; Delete receipt (left)
  and Save changes (right) stick to the bottom, even on a short receipt; Add item is a "+".
  Saving remembers each item's new Budget category for Finance (`rememberItemCategories`).
  `npm run qa:receipts` checks it at 390 and 360 px.
- **Returns in the receipt editor (owner, 2026-12-03; RETURNS_DESIGN.md).** A **Return** switch (`isReturn`, saved only when true). Item rows show the return trace from `receipt-returns.js` (`tracedReceipts()` → `traceReturns` / `applyReturnTrace`): "Bought Nov 2 · Costco ›" on a returned item, "Returned Nov 21 ›" on a bought item that came back (each opens the other receipt), "Returned · refunded" for a line marked from a bank refund (`returnedIn`, set through `setReceiptLineReturnedIn` / `clearReceiptReturnedIn`). Returns never go into Inventory or price history. `receiptsForFinance()` hands Finance the traced list.

- **Possible duplicate receipts (owner, 2026-11-22): the app always asks.** `receipt-duplicates.js`
  (finance-owned, pure) finds the same purchase saved twice: same order number, or same total
  (±2¢) within 2 days at a store whose name starts with the same word. A new arrival (scan
  result, email, shared order, a reviewed scan) that has a twin gets a "looks like one you
  already have" toast with Review instead of the usual "is in" line, and its items wait
  instead of going into Inventory. The list marks both **Possible duplicate**; the editor's
  banner offers **Merge into one** (`mergeReceiptPair`: keeps the more detailed read, the
  charge link and categories; price history of dropped lines tombstoned; Document's file
  relinked or trashed through the injected `onReceiptsMerged`) or **Keep both**
  (`keepReceiptsApart` → `notDuplicateOf` on each, never asked again). Never merged on its own.

### Module contract & seams (preserve — the entanglement is real)
- **Injected deps** (from app.js — add to the deps object, never reach for an app.js global):
  `state`, `elements`, `persist`, `meals`, `prepDays`; the meal-plan/recipe **grocery-list
  bridge** `weekState`/`weekKey`/`mealSlotsForWeek`/`combinedMealSectionsForWeek`/
  `mealKeysForDay`/`slotEntries`/`groceryRecipeForSlot`/`recipeForSlot` +
  `normalizeIngredients`/`scaledIngredientToText`/`scaleIngredientAmount`; inventory
  `inventoryItemList`/`renderInventoryPage`; the scan seam `prepareScanImage`/`getScanContent`/
  `retainScanImageEdits`/`applyScanImageAction`/`renderScanImagePreviews`/`fileToDataUrl`;
  `makeSortable`, `storeDirectionsUrl`, `dailyDozenItemKey`, `renderDailyDozen`,
  `openRecipeDialog`, date/format utils; and getters `getActiveAppArea`/`getAuthSession` +
  the meal-plan pending-selection get/clear closures.
- **`createId` and `normalize` are module-scope copies** in `groceries-ui.js` (identical to
  app.js) — not injected. `normalizeGroceryItemName` reads live aliases via a module-scope
  `_appState` the factory sets; **leave that mechanism alone** (it's null-at-boot on purpose).
- **Seam state co-owned with app.js** (nav / settings / bindEvents write it) is exposed via
  accessors — use them, don't add parallel state: `getShopSpace`/`setShopSpaceValue`;
  `get`/`setGroceryStoreSearchLocation` + `…LocationPromise`; `get`/`setReceiptScanFiles`,
  `…ReceiptImageEdits`, `…PendingReceiptDraft`.
- **Cross-domain OUT (other code depends on these — keep stable):** `groceryPlacesApiUrl` +
  `groceryPlacesRequestOptions` are consumed by **app.js's restaurant seam**
  (`selectRestaurantForMeal`, which stays in app.js and writes meal-plan slots). Groceries is
  also read by Travel packing (`inventoryItemList` is inventory's, not ours). Don't rename
  the returned-interface functions without updating callers.

### The owner's Shop decisions (keep them)
- **Shop is a Household page only** (owner, 2026-10-20): it isn't in the Personal view's menu; opening it from Personal moves to Household (`views.js` `VIEW_PAGES`).
- **List rows (2026-10-15):** a row is just checkbox · name · quantity · (i). Where the
  item came from (Manual / Meal Plan / Checklist), the recipes that call for it, prep
  ("chopped") and price estimate live behind the (i) panel (`groceryRowInfoLines`), never as
  small print under the name. Quantity and (i) are implicit grid columns so a row without
  them gives the name the full width (one line for "Toothbrush Head Replacement" on a phone).
- **Under the list (2026-10-15):** no Receipts or "+" scan buttons — Receipts is in the
  gear menu and the receipt scanner is always in the header. The "Add to Next Stop"
  (urgent) toggle beside Add item is a **warning triangle** (exclamation mark), not a clock.
- **Gear menu (2026-10-14):** Preferred Stores, **Receipts** (the receipts list, which
  holds the Scan receipt button) and **Price History** (prices only) — two separate
  items. No Checklist item: it's configured from the Configure button under the list.
- **No in-app location switch (2026-10-14):** store and restaurant search always ask the
  phone/browser for location (`acquireGroceryStoreSearchLocation`); if it's declined or
  unavailable they use Home from the profile and don't ask again that session. Settings ›
  Location Services and `state.locationSharingEnabled` are gone — don't bring them back.
- **Instacart:** one item, one store (enforced in data, so nothing can be ordered
  twice); Instacart-capable stores are data (`instacartEnabled` on the store), not
  hardcoded; per-store send button after checking off what's on hand; two distinct
  order states — `sent_to_instacart` (handed off, not bought) and `delivered`
  (the owner confirms by hand). No feature flag.
- **Checked items are hidden by default** ("Show bought" reveals them, same as the
  broom cleanup).
- **The Checklist merges additively** (union by key, deletes via
  `mergeChecklistConfig` tombstones in `grocery-sources.js` — not newest-wins) — an under-loaded
  device once wiped the owner's 22-item checklist. Don't regress to newest-wins.
- **Inventory is a child of Shop** (Checklist · Shop · Inventory tabs, one page, one
  page-access setting).

### ⚠️ Landmines / do-not-touch
- **`manualGroceries` storage is frozen (Decision #2b).** The live manual list is
  `state.persistentManualGroceries` (grocery-owned). The legacy `week.manualGroceries` in
  meal-plan's `eat` record is **not** ours to migrate — only app.js's boot normalizer
  `normalizePersistentManualGroceries` folds it in. `groceries-ui.js` must **never** reference
  `week.manualGroceries`. Don't "clean this up" as part of a feature change — flag it.
- **The `eat` shell + section are shared** (recipes/meal-plan/cook). The shop page is our
  shell; don't touch the eat shell or meal-plan/recipe internals — call the injected bridge.
- **No UI test coverage.** The grocery/receipt tests cover the pure logic modules only, not
  `groceries-ui.js` render/handlers. Verify UI changes by hand (Shop page: item add/route/
  check/clear, store tabs, receipt scan+review, checklist submit, next-stop, pantry) and say so.

## Written from outside: Claude Duet (2026-11-17)
`supabase/functions/liv-mcp/write-tools.js` writes this domain's data directly in its
`tableplan_states` row, with tombstones and stamps, the way a device saves. When you change
this domain's data shape, slot ids, tombstone keys or view rules, update write-tools.js and
its tests (test/assistant-liv-mcp.test.js) in the same PR; then `npm run build:liv-mcp`
and redeploy the liv-mcp Edge Function. DUET_CONNECTOR_DESIGN.md §5.

**Bottom-up layout (2026-12-02 audit):** Shop's Checklist · List · Inventory tabs sit along the window's foot with the Add item bar just above them and the list above that (Message's arrangement); Inventory's tab row sits at its foot too. CSS only, in styles.css's Bottom-up block; `npm run qa:layouts` checks it.

## Decision history (moved from .claude/agents/inventory.md 2026-12-15)

The Inventory agent's scope notes and decisions, moved here verbatim when the agent became a code map. The agent keeps only the rules that still constrain a change.

### Your scope (edit these)
- **`inventory-ui.js`** — the whole domain: `createInventoryModule(deps)` returns
  `{ inventoryItemList, renderInventoryPage, saveInventoryBox, saveInventoryItem,
  openInventoryRoomsDialog }`; the pure normalizers (`normalizeInventoryBoxes`,
  `normalizeInventoryItems`, `ensureDefaultInventoryRooms`,
  `normalizeInventoryRoomVisibility`) are exported top-level (they run at boot from
  `defaultState`, and the item/box ones take `createId` as a param). The
  `DEFAULT_INVENTORY_ROOMS` registry lives here too.
- **`app.js` (minimal, shared-glue only):** `showInventoryApp` (nav/router entry —
  mutates `activeAppArea`, mirrors every other `show*App`), the
  `createInventoryModule({...})` instantiation + destructure (above `render()`), and
  the inventory bindings in `bindEvents()`. Keep these thin.
- **Data:** `state.inventoryBoxes`, `state.inventoryItems`,
  `state.inventoryRoomVisibility` (JSONB state).

### Module contract & shared touchpoints (Inventory is NOT isolated — preserve these)
- Injected deps: `state`, `elements`, `persist`, `createId`, `escapeHtml`,
  `recordDeletion`, `recordDeletions`, `closeFolderMenu` (shared menu closer),
  `getActiveAppArea`. Don't reach for app.js globals from the module — add a dep.
- **Cross-domain OUT (this module exposes; other domains read — keep stable):**
  - `inventoryItemList()` — read by **Groceries** (`seedGroceryChecklistFromInventory`)
    and **Travel** packing suggestions.
  - `renderInventoryPage()` — called by **Shop** (`setShopSpace`; Inventory is a Shop
    "space" in the Checklist·Shop·Inventory tab nav).
- **Cross-domain IN (injected — Inventory reaches into Shop/Groceries; preserve):**
  - `renderShopSpaceNav()` — re-render the shared Shop tab nav.
  - `renderGroceries()` — refresh the grocery view.
- **Inventory is a child of Shop, not its own page** (owner, 2026-10-07): no separate
  title, date header or window border; page access follows Shop's setting. The old
  inventory "weekly checklist" dialog was **removed 2026-10-13** — the Shop
  **Checklist** tab (groceries-owned) replaced it, so Inventory no longer writes the
  shopping list. Items' stored `trackWeekly` flag is legacy, read only by the
  Checklist's "Import from Inventory". Don't rebuild a checklist here — that's a
  **groceries** change.
- **No test coverage:** Inventory has **zero** tests. Verify changes by hand (build +
  click-through at phone width: add/edit/remove a box & item, room visibility,
  Shop → Inventory tab switch) and say what you verified.
- The recipe-dialog styling is just a shared CSS class string (`"recipe-dialog …"`),
  not a code dependency.

### Out of scope — flag, don't touch silently
Changes to **shared infrastructure** — auth, state+sync (`STATE_SECTIONS`,
`mergeStates`, tombstones), global nav / `activeAppArea` routing, the shared
boot/render scaffolding, `closeFolderMenu`, the settings framework, or `styles.css`
tokens — must be **flagged with rationale, not made silently.** Don't edit the
Groceries/Shop functions you consume (renderGroceries, renderShopSpaceNav, the
shopping-list ops) — those are the groceries domain; propose changes to that agent.
