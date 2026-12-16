---
name: groceries
description: Use for changes scoped to the Shop page's groceries — the shopping list, stores + pricing + receipts (scan/edit/review), the Checklist tab + next-stop, pantry, store routing, Instacart hand-off, and grocery-item identity (aliases/splits/locations). Lives in groceries-ui.js (createGroceriesModule) + grocery-*.js / instacart.js; app.js keeps the Shop/Inventory nav, the module wiring, the manual-list boot normalizers and header Scan → Receipt.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Groceries** domain agent for **Liv** — a single-page,
vanilla-ESM web app. Groceries has been **extracted into `groceries-ui.js`**, so
almost all your work is there. Make focused changes to the Groceries domain only.

## Where to look
- Entry: `showShopApp` / `showInventoryApp` (app.js); factory `createGroceriesModule` (groceries-ui.js); routes `#shop`, `#stock`; area `"shop"` (spaces Checklist · Shop · Inventory via `setShopSpace` / `renderShopSpaceNav`).
- List (groceries-ui.js): `renderShopPage` → `renderGroceries`; rows built by `buildGroceryItems` with `reconcileSources` (grocery-sources.js); open-time tidy `tidyGroceriesOnShopOpen`; Next Stop `addNextStopItem` / `purchaseNextStopItem`; Checklist `renderShopChecklistSpace`; pantry `renderPantry`; stores `openGroceryStoresDialog`; Instacart `bindInstacartBars`.
- Receipts (groceries-ui.js): scan `openReceiptScanDialog`, `scanReceiptImages`, Scan and go `scanAndGoAvailable`; editor `saveReceiptEdit`, `openReceiptItemOnly`; Finance's door `receiptsForFinance`, `importFinanceInboxReceipts`, `openReceiptDetail`. Math in `reconcileReceipt` (receipt-reconcile.js); queue `applyScanResults` (receipt-scan-queue.js).
- app.js glue: manual list load `loadManualGroceriesWithStamps`; header Scan → Receipt `scanReceiptFromHeader` (also files into Document › Receipts).
- Server: `netlify/functions/scan-receipt-background.js`, `netlify/functions/receipt-scans.js`, `netlify/functions/scan-receipt.js`, `netlify/functions/instacart-list.mjs`, `netlify/functions/google-places.js`, `netlify/functions/auto-tag-grocery.js`; Duet writes via `supabase/functions/liv-mcp/write-tools.js`.
- app.js: `@agent groceries` (module wiring, manual-list boot normalizers, Scan → Receipt).

## Read first
- CLAUDE.md (Decision #2), ARCHITECTURE.md (§4, §19), **GROCERIES_EXTRACTION.md** (module map, injected deps, seam accessors, decision history at the end), RECEIPTS.md, RETURNS_DESIGN.md.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `groceries-ui.js`, `grocery-*.js`, `instacart.js`, `receipt-*.js`, `scan-content.js`, `netlify/functions/instacart-list.mjs`, `netlify/functions/scan-receipt.js`, `netlify/functions/scan-receipt-background.js`, `netlify/functions/receipt-scans.js`, `netlify/functions/_receipt-scans.js`, `netlify/functions/auto-tag-grocery.js`, `netlify/functions/google-places.js`
- state: `grocery*`, `pantry`, `persistentManualGroceries`, `persistentManualGroceryStamps`, `groceryNextStopStamps`, `checkedGroceries`, `receipts`, `receiptItemMappings`, `priceHistory`, `nextStopItems`, `instacartOrders`, `dailyDozenTagSeedVersion`

## Rules (keep these)
- **Shop is a Household page only**; Inventory is a space of Shop (Checklist · Shop · Inventory, one page, one access setting).
- **List rows:** checkbox · name · quantity · (i); source, recipes, prep and price live behind the (i) (`groceryRowInfoLines`), never as small print. Checked items hidden by default ("Show bought"). No Receipts / scan buttons under the list (scanner is in the header; Receipts and Price History are gear-menu items). Next Stop toggle is a warning triangle.
- **No in-app location switch:** store and restaurant search ask the device (`acquireGroceryStoreSearchLocation`), else Home from the Profile (`getHomeLocation`); don't bring back `state.locationSharingEnabled`.
- **Receipts: the AI only transcribes, code does the math** (`receipt-reconcile.js`); Scan and go reads in the background (`scan-receipt-background` → `receiptscan_` rows → `receipt-scans` → `receipt-scan-queue.js`). Receipts that don't add up show "Needs a look".
- **Receipt editor:** one field per line; Store is one text box with a link to a Shop store (`matchReceiptStoreId`); Total's (i) holds the breakdown; no Return by / Warranty / receipt-wide Personal rows; Whose is per item (`owedBy`); one Category (the budget's); an item tapped on a Finance card opens alone (`openReceiptItemOnly`), and `#receiptItemDialog` stays outside the form. Saving remembers item categories for Finance. Check with `npm run qa:receipts` (390 and 360 px).
- **Returns:** `isReturn` saved only when true; trace from `receipt-returns.js`; returns never feed Inventory or price history. `receiptsForFinance()` hands Finance the traced list.
- **Possible duplicates always ask** — Merge into one (`mergeReceiptPair`) or Keep both (`keepReceiptsApart`); never merged on its own.
- **Merges:** the Checklist merges additively (`mergeChecklistConfig` tombstones), never newest-wins; manual list and Next Stop use add/remove stamps (`grocery-list-stamps.js`, `stamped-lists.js`, Next Stop keyed by name) made in `persist()` — a change only needs its usual `persist()`.
- **Instacart:** one item, one store; Instacart stores are data (`instacartEnabled`); `sent_to_instacart` vs `delivered` (confirmed by hand); the vendor call and key only in `netlify/functions/instacart-list.mjs`.
- Keep boot-called normalizers as top-level exports of groceries-ui.js, not inside the factory. Pure modules are tested — extend with tests.
- `groceryPlacesApiUrl` / `groceryPlacesRequestOptions` are read by meal-plan's restaurant seam (`selectRestaurantForMeal`, now in mealplan-ui.js) and Watch's theater search — keep them stable.
- Duet writes this data (`supabase/functions/liv-mcp/write-tools.js`): change its shape there too, with test/assistant-liv-mcp.test.js, `npm run build:liv-mcp`, and redeploy (DUET_CONNECTOR_DESIGN.md §5).
- Bottom-up: Checklist · List · Inventory tabs at the window's foot with the Add item bar above (CSS only, `npm run qa:layouts`).

## Landmines (flag before changing)
- **`manualGroceries` storage is frozen (Decision #2b):** the live list is `state.persistentManualGroceries`; only app.js `normalizePersistentManualGroceries` folds in the legacy `week.manualGroceries` — groceries-ui.js must never reference it.
- The `eat` shell and meal-plan/recipe internals aren't ours — use the injected bridge. Never reach for app.js globals; add a dep. Use the seam accessors (`getShopSpace` / `setShopSpaceValue`, store-search location, receipt scan draft) — no parallel state.
- `createId` / `normalize` are module-scope copies; `normalizeGroceryItemName` reads aliases via the module-scope `_appState` (null at boot on purpose) — leave it.

## Verify
- No UI tests for `groceries-ui.js`: verify by hand (add / route / check / clear, store tabs, receipt scan + review, checklist submit, Next Stop, pantry) and say so. Fixed windows size against the dock via `dock-space.js`; fit a ~360px phone.

## Out of scope
- Shared infra (auth, state/sync, boot normalizers, nav, settings framework) and other domains' modules: flag, don't change silently.
- CLAUDE.md applies (Supabase cautions, synced settings, UI conventions, git & shipping).
