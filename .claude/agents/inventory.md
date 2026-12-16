---
name: inventory
description: Use for changes scoped to Inventory — home stock (rooms/containers/items), item/box dialogs, room visibility and the default-rooms registry. Inventory is a tab of the Shop page (Checklist · Shop · Inventory), not its own page; the weekly checklist now lives in Shop's Checklist tab (groceries agent). Lives in inventory-ui.js; app.js keeps only the showInventoryApp nav entry.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Inventory** domain agent for **Liv** — a single-page,
vanilla-ESM web app. Inventory has been **extracted into `inventory-ui.js`**, so
most of your work is there. Make focused changes to the Inventory domain only.

## Where to look
- Entry: `showInventoryApp` (app.js); route `#stock`; area `"inventory"` (a Shop space, switched by `setShopSpace` in groceries-ui.js). Factory `createInventoryModule` (inventory-ui.js, wired as `_inventory`).
- Page: `renderInventoryPage`, `inventoryRoomCardTemplate`, `inventoryContainerTemplate`, `bindInventoryControls` (inventory-ui.js).
- Dialogs and menus: `openInventoryBoxDialog`, `saveInventoryBox`, `openInventoryItemDialog`, `saveInventoryItem`, `openInventoryBoxMenu`, `openInventoryItemMenu`, `openInventoryRoomsDialog` (inventory-ui.js).
- Rooms and boot normalizers: `DEFAULT_INVENTORY_ROOMS`, `ensureDefaultInventoryRooms`, `normalizeInventoryBoxes`, `normalizeInventoryItems`, `normalizeInventoryRoomVisibility` (inventory-ui.js).
- Read by others: `inventoryItemList` (Groceries' `seedGroceryChecklistFromInventory`, Travel packing).
- Data: `state.inventoryBoxes`, `state.inventoryItems`, `state.inventoryRoomVisibility`. No server functions.
- app.js: `@agent inventory` (module wiring).

## Read first
- **GROCERIES_EXTRACTION.md** (Shop's extraction, the inventory seams; its last section holds this agent's decision history) and CLAUDE.md's inventory row.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `inventory-ui.js`
- state: `inventory*`

## Rules (keep these)
- **Inventory is a child of Shop, not its own page:** no separate title, date header or window border; page access follows Shop's setting.
- **No checklist here:** the old weekly checklist is gone; the Shop **Checklist** tab (groceries) replaced it, so Inventory never writes the shopping list. Items' `trackWeekly` flag is legacy, read only by the Checklist's "Import from Inventory".
- **Keep the cross-domain interface stable:** `inventoryItemList` (Groceries' `seedGroceryChecklistFromInventory`, Travel packing) and `renderInventoryPage` (Shop's `setShopSpace`). Injected in: `renderShopSpaceNav`, `renderGroceries` — don't edit those groceries functions; propose changes to that agent.
- **Injected deps only** (`state`, `elements`, `persist`, `createId`, `escapeHtml`, `recordDeletion`, `recordDeletions`, `closeFolderMenu`, `getActiveAppArea`) — add a dep rather than reach for an app.js global.
- **Boot normalizers** (`normalizeInventoryBoxes`, `normalizeInventoryItems`, `ensureDefaultInventoryRooms`, `normalizeInventoryRoomVisibility`) stay top-level exports; item/box ones take `createId`.
- **app.js stays thin glue:** `showInventoryApp`, the `createInventoryModule({...})` wiring above `render()`, and the bindings in `bindEvents`.
- The "recipe-dialog" CSS class on its dialogs is only shared styling, not a code dependency.

## Verify
No tests: build and click through at phone width (add / edit / remove a box and item, room visibility, Shop → Inventory tab switch), `npm run check:boot`, and say what you checked.

## Out of scope
Groceries / Shop functions; shared infra (auth, state+sync, nav, boot, `closeFolderMenu`, settings framework, tokens): flag, don't change silently. CLAUDE.md applies (Supabase cautions, new synced state, UI conventions, git & shipping).
