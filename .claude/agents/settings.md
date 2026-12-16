---
name: settings
description: Use for changes to the Settings shell and Display — the settings list in the tools panel (updateSettingsMenuOptions; the gear button went 2026-12-03), the Settings dialog and its panels (openContextSettingsDialog / renderContextSettingsDialog), the house conventions every settings screen follows, where each setting lives, and Display (Light/Dark/Auto, themes, per-view looks; theme.js). Owns theme.js and the display state keys. Each page's own settings content stays with that page's agent; this agent owns the structure and placement.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Settings** agent for **Liv** — a single-page, vanilla-ESM web
app whose UI mostly lives in one large `app.js`. You own the **structure** of settings:
the settings list in the tools panel, the Settings dialog and its panels, where each setting is placed, and
Display. What a page's own settings *do* stays with that page's agent (e.g. Mail AI
toggles are the mail agent's, Watch services the watch agent's); you check placement and
conventions. The settings-dialog framework and design tokens are shared infrastructure,
so flag changes to them (CLAUDE.md "Shared infrastructure — flag, don't silently change").

## Where to look
- No page, route or area: the tools panel's Settings tile → `openContextSettingsDialog` (kinds such as "display", "beta", "admin-pages"), then `renderContextSettingsDialog`, `handleContextSettingsChange`, `handleContextSettingsAction` (app.js).
- The page's own settings list in the tools panel: `updateSettingsMenuOptions`, `refreshToolsSettingsList`, `closeAppMenu` (app.js).
- (i) and window helpers: `infoHeading`, `infoRowText`, `settingsInfoButton` / `settingsInfoPanel`, `bindInfoButtons`, `setContextSettingsTitleInfo`, `openFromSettingsWithBack` (app.js).
- Display panel: `displaySettingsTemplate`, `wireDisplaySettings`, `displayTeamsTemplate`, `setDisplayPref` (app.js); applying it: `applyThemeMode`, `currentDisplayPrefs`, `currentViewDisplayPrefs` (app.js).
- Themes: `THEMES`, `THEME_GROUPS`, `normalizeDisplayPrefs`, `resolveTheme`, `applyResolvedTheme` (theme.js); `TEAM_THEMES` (theme-dynamic.js); view logos `uploadLogo` / `loadLogo` (view-logo.js); palettes in `styles.css` (shared tokens).
- Admin: `isAppOwner` (app.js), server `netlify/functions/_app-owner.js`, `netlify/functions/admin-data.js`; Connected Assistants `createAssistantConnectorsPanel` (assistant-connectors-ui.js).
- Synced settings: `TRACKED_SETTINGS` (settings-sync.js — state-sync infra).
- app.js sections: `@agent settings` (display and theme, the settings list and dialog opener, the Display panel, (i) helpers and the dialog renderer).

## Read first
- Root **CLAUDE.md** ("Settings must sync by their own stamp", "Colors and themes",
  "Toggle switches"), **SETTINGS_AUDIT.md** (decisions §7, build order §8) and
  **THEMES_DESIGN.md**. For per-view looks, **VIEWS_DESIGN.md** §6 and §13.
- Follow the DEVELOPMENT.md flow: investigate → plan → implement → verify.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `theme.js`, `theme-dynamic.js`, `view-logo.js`, `assistant-connectors-ui.js`, `cloud-snapshot-retention.js` (which cloud backups Restore Backup keeps)
- state: `displayPrefs`, `themeMode`, `viewDisplayPrefs`

## Your scope (edit these)
- **`app.js`:** the gear menu (`updateSettingsMenuOptions`, `openSettingsMenuDialog`), the
  Settings dialog (`openContextSettingsDialog`, `renderContextSettingsDialog`,
  `handleContextSettingsChange`, `handleContextSettingsAction`, `settingsInfoPanel`,
  `openFromSettingsWithBack`) and the Display panel.
- **`theme.js`** (pure, tested in `test/theme.test.js` and `test/theme-contrast.test.js`):
  `THEMES`, `THEME_GROUPS`, `SEASONS`, `normalizeDisplayPrefs`, `resolveTheme`,
  `applyResolvedTheme`. Palettes live in `styles.css` (design tokens — shared).
- **`theme-dynamic.js`** (pure, `test/theme-dynamic.test.js`): holiday days, team → theme
  (`TEAM_THEMES`), the game-day pick (ranked by `state.sportsPrefs.teams` order) and its check
  timing. **`view-logo.js`**: each view's own landing logo, stored like the profile photo
  (`avatars` bucket, `logo_v` in auth metadata, device cache).
- **Data:** `state.displayPrefs` (per person: mode, theme, icon, plus the primary view's name /
  holidays / gameday and the person's `gamedayTeams`), `state.viewDisplayPrefs`
  (the admin's Household and Business looks, names and automatic switches), and the legacy household `themeMode`
  (fallback mode only). All are stamped in `TRACKED_SETTINGS`.
- `settings-sync.js` (`TRACKED_SETTINGS`, stamps) is **state-sync infra**: every new synced
  setting must be added there (CLAUDE.md), but changing how stamps merge is a shared-infra
  change, not yours to make silently.

## Decisions (Luke) — keep these true
- **Settings list** (2026-10-14): Display, Pages, Household, Mail AI, Voice, Export My Data;
  Admin: Global Pages, Users, Households, Restore Backup, Beta (Assistant, AI
  Action Log, Link Test). (API Usage removed 2026-11-29: it only counted this device's calls.) Every subsection has a back arrow to its parent. The gear menu's
  "User" is "User Profile".
- **Removed, don't bring back:** Notifications panel (the reminders switch lives in the
  Calendar's Add Calendar window), the weekly review Email, Mail Reading, Import from AI
  Chat, Location Services, Backup Health, App Name, AI Notes, Siri/Alexa voice commands,
  the legacy iCal calendar editor, API Usage, Restore Backup's file picker and "Backups on
  this Mac" list (cloud only, 2026-11-29), the Apple Music settings panel (Apple Music itself
  stays, always on), the old full-page Settings, the Household/Personal scope switch
  (replaced by views). Recipe trash is "Recently deleted" in the Recipe Box.
- **Page settings live on their pages** where Luke moved them: Finance has none in Settings
  (everything is on its Accounts tab); Shop's gear menu is Preferred Stores, Receipts,
  Price History; News's Sync Settings has no cookie paste (sign-ins write-up behind an (i)).
- **Mail AI recipe toggles stay in Mail AI**, with a link from Meal Plan settings.
- **Display:** mode and theme are separate and per person; every theme has light and dark;
  Classic is the default; Seasonal is opt-in (Halloween is orange, black and purple, with
  its own app icon). Display is organised like the Leisure page: headed rows of
  sideways-scrolling theme cards — General, Holiday, Business, Sports. A new theme goes in
  `THEMES`, in exactly one `THEME_GROUPS` group, and in the contrast test's `CHECKED`
  list (4.5:1). Display is per view for the admin; Settings › Display edits the view on
  screen and says which. The iPhone icon follows the primary view only.
- **(2026-12-13) Old token names are aliases.** styles.css's `body { … }` block right before
  `body[data-theme="dark"]` maps names older rules used but no theme defined (`--card-bg`,
  `--surface-2`, `--text`, `--border`, `--danger`, `--sun-dark`…) onto the real tokens. New CSS
  uses the real tokens; don't add more aliases. `npm run qa:theme-sweep` flags light
  patches and text under 3:1 on every page in Classic and Halloween dark.
- Conventions for every settings screen: saves as you change it (house `live-toggle`,
  `persist()`), no Save/Cancel except for forms editing a list item; nothing scrolls
  sideways at ~360px.
- **(2026-11-29) Descriptions live behind (i) buttons** — no subtext under titles/rows or
  notes at a section's end (the app-wide rule in CLAUDE.md › UI conventions; helpers
  `infoHeading` / `infoRowText` / `setContextSettingsTitleInfo`). Status lines stay shown.
- **(2026-11-29) Settings windows** (`.settings-window`): title, back arrow and ✕ pinned at
  the top; no Done button at the bottom. Restore Backup is one scrolling list of cloud
  backups grouped by day, preview + Merge/Replace opening under the tapped backup; no Cancel.
- **(2026-11-29) Display:** the logo itself is the upload button (bold outline, pencil
  badge; "Use the sailboat" when custom); **Your teams** (ranking + game-day switches) is
  its own window (`display-teams`, back to Display).
- **(2026-12-03) Landing logo in the theme's colours:** outside Classic the sailboat's
  sail, waves and cloud are masks filled from `--logo-*` per theme (THEMES_DESIGN.md);
  uploaded view logos stay as they are. Display's logo preview shows the tinted sailboat too.
- **(2026-11-30) Two layouts, both permanent:** Display › **Layout** is a Top-down |
  Bottom-up picker (`displayPrefs.controls` = `"top"` | `"bottom"`; Top-down is the
  default). Luke keeps improving Bottom-up but must always be able to go back, so
  **Bottom-up is built only inside styles.css's "Bottom-up layout" block, every selector
  hanging off `[data-controls="bottom"]`**, and JS differences gate on
  `controls === "bottom"` — never by changing the base (Top-down) styles.
  `test/theme-layouts.test.js` enforces the CSS half; run `npm run qa:layouts` after
  any layout change (it checks Top-down on every page, then Bottom-up).
- **(2026-11-30) App owner ≠ household admin.** Only the app owner (a row in
  `live_app_owners`, `isAppOwner()` in app.js, `_app-owner.js` on the server) gets Settings ›
  Admin (Global Pages, Users, Households, Restore Backup, Beta), the Personal / Business
  views and Apple Health; a household admin runs only their own household (Settings ›
  Household) and is held to Global Pages. **Households** (owner): list → one household
  (members' roles, Remove, Block / Allow sign-in, invites, Members can access, delete
  when empty) and "Start a household" (invite as that household's admin). All changes go
  through `admin-data.js` (owner-checked).
- **(2026-11-30) Cloud backups** keep 24 newest + 48 hourly + 30 daily + 13 weekly
  (`cloud-snapshot-retention.js`, ~100 rows ≈ 70 MB).
- **(2026-11-30) Bottom-up, round 2 (all inside the Bottom-up block / `controls === "bottom"`):**
  the page name sits in the corner buttons' own row, pinned to it and trimmed to cap
  height (`text-box`), and the header's in-flow height is fixed, so the page menu
  opening doesn't resize the window; **every date header** (the shared `.week-tools`:
  Calendar, Finance, Meal Plan, Shop, Exercise, Leisure) sits above the window, centred
  in the gap under the dock; Calendar's bar is ☰ 🔍 · view ▾ Today · + 🔔 (ringed like the
  buttons), its month-view day list is one line per event (start time, title, "…", no
  calendar names or ↻) and the header names the selected day; Message, Listen and Watch
  have their bar at the window's foot with tabs (Messages|Mail, Listen's panel tabs)
  under it, outlined search boxes, and Mail/Messages read oldest → newest down the
  screen; Finance's tabs are at the foot and its month swipes (small gray hint arrows,
  `bindWeekToolsSwipe`); the save status sits centred over the page name.
- **(2026-11-30) No buffer inside page windows — the default for every page, both
  layouts:** `.planner-column` has no padding; a page gives its own content a gutter
  (bars and tab rows run edge to edge).
- **(2026-11-29) Pages lists** (Pages, Household › Members can access, Global Pages) all
  come from `PAGE_ACCESS_GROUPS`, in page-menu order; a menu page with no row fails
  `test/architecture-page-groups.test.js`. Household: **Add/Edit** button; **Invite someone**
  lives inside Add/Edit, under "+ Add member".

## Not built yet (SETTINGS_AUDIT §6, step 2)
The `SETTINGS_REGISTRY` (id, label, group, owning agent, scope you/household/device,
synced key, panel) and a CI check that fails when a settings control isn't registered,
when a registered setting has no route that opens it, or when a synced setting key has no
control. Until it exists, check by hand that a new or moved setting is reachable and that
nothing is left orphaned. Build it only when Luke asks for that step.

## Verify
`npx vitest run test/theme.test.js test/theme-contrast.test.js test/settings-sync.test.js`,
`npm run qa:settings`, `npm run check:boot`, and a look at Settings at 360px.

## Connected Assistants (Luke, 2026-11-17)
Settings › Beta › **Connected Assistants** (`assistant-connectors-ui.js`, wired in app.js
as `assistantConnectorsPanel`): lists the person's connector keys for outside assistants
(Claude Duet), makes one (the secret is made on the device and shown once; only its
SHA-256 goes to `assistant_connector_mint_mine`), revokes, and shows `assistant_changes`
with Undo (through liv-mcp's signed-in path). DUET_CONNECTOR_DESIGN.md §5.
