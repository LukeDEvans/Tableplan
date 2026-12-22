# Settings audit — what's there, what to cut, how to reorganize

Status: **APPROVED DIRECTION (owner, 2026-10-13). Step 1 (removals + Recently deleted) done 2026-10-14; steps 2–4 not started.** Read from code on `main` @ `bb2bc33` (2026-10-13). Findings are from reading `index.html` / `app.js`, not from tapping through the app, so "unreachable" means *no code path opens it*; a quick look on the phone should confirm before anything is deleted.

---

## 1. How settings are reached today

There are **four separate systems**, which is most of why it feels cumbersome:

1. **The gear menu** (`#appMenu`). Always shows *User* and *Settings*, then 0–4 page-specific items depending on the current page (`updateSettingsMenuOptions`). Those items mix real settings (Meals, Nutrition) with data views (Workout Logs, Receipts & Price History, Queue) and actions (Import/Export contacts). Labels like "Watch", "Accounts", "Checklist", "Meals" only make sense if you know which page you're on.
2. **The Settings dialog** (`contextSettingsDialog`, "General" panel). A flat grid of 15 buttons plus an Admin grid of 5. Every button opens a sub-panel or closes the dialog and opens another dialog.
3. **Stand-alone dialogs** (Meal Plan Settings, Nutrition, Ingredient Options, Grocery Items, Tags, Auto-Fill Rules, Recurring Tasks, Email, Backup Health, …), each with its own Save/Cancel/Done pattern.
4. **In-page gears and sidebars.** Radio has its own gear; News has a "Sync settings" button; Calendars live in the Calendar sidebar; Weather locations and sports favorites live on their pages.

Plus an **orphaned fifth**: the old full-page Settings (`#settingsMainPage`), only reachable by typing `#settings` in the URL.

---

## 2. Things that are broken or lost (fix regardless of reorganization)

| Finding | Evidence | Impact |
|---|---|---|
| **Light / Dark / Auto has no reachable control.** | The only `themeMode` radios are on the orphaned `#settingsMainPage`. The Settings dialog's handler listens for `contextThemeMode`, but nothing renders that input. | Can't change display mode on the phone. |
| **Household / Personal view switch is unreachable.** | `globalScope` radios exist only on `#settingsMainPage`; no other caller of `setAllScopes`. | Can't flip the whole app's view. |
| **Trash is unreachable.** | `openTrashDialog` is wired only to the orphaned page's button; the dialog's `"trash"` action has no button. | Deleted items can't be recovered from the UI. |
| **Movie Theaters panel title says "Settings".** | Kind `"watch"` is missing from the titles map. | Cosmetic. |
| **"AI Notes" holds unrelated settings.** | That panel also contains Daily briefing, Push notifications, "Suggestions in the assistant" and "Assistant can read Finance". | Settings hidden behind a misleading label. |
| **No build/version shown anywhere.** | ISSUES.md (Media queue entry) already asks for a build stamp in Settings. | Can't tell if the phone runs old code. |

---

## 3. Dead code to delete (no route opens it)

- **`#settingsMainPage`** (whole old Settings page, ~170 lines of markup + `showSettingsApp`). Move theme and view first (§2).
- **`calendarsDialog`** (the iCal-URL calendar editor). Superseded by Google Calendar API sync; only opened from the orphaned page. *Check first: are any calendars still on the legacy iCal path?*
- **`articleSyncSettingsDialog`** and its two buttons (`articleSyncSettingsBtn`, `exArticleSyncSettingsBtn`), which are permanently `hidden`. Sync settings now live in the Settings dialog's "read-sync" panel.
- **`doSettingsDialog`** ("Do settings will live here…"). Its opener button doesn't exist.
- **Settings-dialog panels `eat`, `do`, `play`.** Fully built button grids that nothing opens.
- **`familyMembersDialog`.** Duplicates the members list inside the Household panel; only opened from the orphaned page.
- **Duplicate Voice Commands and newspaper-cookie markup** on the orphaned page.
- **Daily briefing + browser push block** (in "AI Notes"). Already scheduled for removal in IOS_NOTIFICATIONS_DESIGN Phase 2.

---

## 4. Keep, cut, or move — item by item

**Keep (useful, just regroup):** Profile (name, birthday, home address), Notifications/reminders, Pages, Location Services, Voice (read-aloud voice + speed), Mail Reading, Mail AI, Household members/invites, Global Pages, Users, Households, Backup Health, Restore, Export, Calendars, Meal types, Auto-Fill Rules, Nutrition goals, Ingredient Options, Recipe Tags, Grocery Items, Preferred Stores, Inventory rooms, Recurring Tasks, Finance accounts + alerts, Emergency target, Podcast recent window + ad-block, Radio stations, Watch services/tabs/theaters, Hobbies, Newspaper sign-ins.

**Move out of settings (they're data or actions, not settings):**
- Workout Logs, Log Past Date, Receipts & Price History, Podcast Queue, Publications list, Import/Export contacts, AI Action Log, Import from AI Chat → onto their own pages (or a "…" menu there).

**Cut or demote:**
- **Apple Music developer checklist** (Apple portal steps, Netlify env vars) is shown to every user. Move it to a doc; keep only the on/off + sign-in. *Bigger question: is in-app Apple Music still wanted, given the native iOS player direction?*
- **Cookie-paste instructions** (DevTools → Application → Cookies). Keep as a collapsed "Using a browser instead?" under each paper; the phone's native sign-in is the main path.
- **API Usage** → admin only.
- **Mail AI's recipe toggles** (NYT Cooking, Bon Appétit, vegetarian only) are recipe-intake preferences that happen to arrive by email. Either move them to Meal Plan → Recipe sources, or keep them in Mail AI and link from Meal Plan. *The CLAUDE.md rule says every AI email feature has its toggle in Settings → Mail AI, so this is your call.*
- **Weekly Email** → under AI, not top level.
- **Voice Commands** (Siri/Alexa passphrase). *Still used?* If not, cut; if so, it belongs under Connections.

---

## 5. Proposed structure

**Gear menu → just three items:** *This page* (opens Settings scrolled to the current page's section), *Settings*, *Profile*. Nothing else. No more page-dependent lists of ambiguous labels.

**One Settings screen, list-style (like iOS Settings), six groups:**

1. **You**: Profile & sign-out · Display (Light/Dark/Auto) · Notifications · Voice & read-aloud · Location
2. **Household**: Members & invites · Household / Personal view · Pages I see · *Admin:* Global pages, Users, Households
3. **Connections** (one place to see what's linked and what's broken; the Phase 2 connection alerts land here): Google Calendar · Gmail · Bank (SimpleFIN) · Newspaper sign-ins
4. **Pages** (one row per page, in page-menu order, each opening that page's settings):
   - Calendar: calendars, recurring tasks, reminders
   - Meal Plan: meal types, auto-fill rules, nutrition goals, ingredient options, recipe tags, recipe sources
   - Shop: preferred stores, grocery items, checklist; Inventory rooms
   - Finance: accounts, alerts, emergency target
   - News: publications, sports favorites
   - Listen: podcasts (recent window, ad-block), radio stations
   - Watch: services, tabs, theaters
   - Recreate: hobbies, workouts, workout auto-fill
   - Mail: reading, AI features
5. **AI**: Assistant suggestions · Assistant can read Finance / Email · AI notes · Weekly email · API usage (admin)
6. **Data & safety**: Export · Backup health · Restore · Version (recipe trash lives in the Recipe Box as Recently deleted) (build + "Reload" when newer)

**Conventions for every settings screen:**
- Settings save as you change them (house toggle, `persist()`); no Save/Cancel on preference screens. Keep Save only for forms that edit a list item.
- Back arrow returns to the parent group, not always to the top.
- Every row says in one line what it does; no setup instructions inline.
- Each row shows whose setting it is: **you**, **household**, or **this device** (e.g. reminders and voice are device; meal types are household).
- In-page gears (Radio) open the same Settings page, deep-linked, rather than a separate panel.

---

## 6. A settings agent?

**Yes, one, scoped to the framework and the map, not to page content.** Per-page settings content stays with each domain agent, which already update themselves in every PR (CLAUDE.md "Keeping agents current"). What drifts is the *structure*: orphaned panels, duplicate dialogs, lost controls. One agent plus a registry and a CI check covers that:

- **`SETTINGS_REGISTRY`** (one list): id, label, group, owning page/agent, scope (you / household / device), synced key (ties into `TRACKED_SETTINGS`), and the panel that renders it.
- **CI test, like `architecture-agent-coverage`:** fails when a settings control isn't in the registry, when a registry entry has no route that opens it, or when a synced setting key has no control. That would have caught every §2 and §3 finding.
- **`.claude/agents/settings.md`** owns the settings shell, the registry, the §5 conventions and the CI test. Domain agents add their rows; the settings agent (or the reviewer) checks placement.

Multiple settings agents would overlap with the domain agents. A recurring audit job isn't needed once the CI check exists.

---

## 7. Decisions (owner, 2026-10-13)

1. **Structure (§5): approved.**
2. **Dead code (§3): approved for removal.**
3. **Display:** Light / Dark / Auto comes back soon, together with **festive theming**. Build the Display screen so seasonal themes slot in beside the mode.
4. **Household / Personal view: keep** in some form. The owner is still working out how household and personal overlap, so the capability (`setAllScopes`, section scopes) stays; whether a switch is exposed now waits on that design.
5. **Legacy iCal calendars:** fine to lose; the owner can re-add any that were still on that path. Delete the iCal dialog and fetch path.
6. **Apple Music stays; its settings go.** (Corrected 2026-10-14: the first reading, "drop in-app Apple Music", was a misunderstanding and shipped in #101; #105 restores it.) Apple Music is the app's only streaming service, so it is always on with no switch, and Settings has no Apple Music panel. Sign-in happens in Listen › Music › Discover. Other music subscriptions may come in about a year; handle them then.
7. **Siri / Alexa voice commands: removed** (2026-10-14). Not used; the notes in §9 record what they did, in case they come back.
8. **Trash → "Recently deleted"** (2026-10-14): a small view inside the Recipe Box; deleted recipes are kept 30 days, then purged.
9. **AI Notes: removed** (2026-10-14). The owner doesn't use the assistant yet and will rebuild it fresh. The panel's other settings stay under Settings › Assistant until the new structure gives them a home.

10. **Settings trim (2026-10-14, evening).** Gear menu: "User" is now "User Profile". Settings list: Display, Pages, Household, Mail AI, Voice, Export My Data; Admin: Global Pages, Users, Households, Restore Backup, API Usage, Beta (Assistant, AI Action Log). Every subsection has a back arrow to its parent.
    - **Removed:** Notifications (the reminders switch still lives in the Calendar's Add Calendar window), Email (the weekly review email — not coming back), Mail Reading (email images always load, trackers stripped), Import from AI Chat, Location Services (the phone or browser asks; searches fall back to Home), Backup Health (it only ever worked from the Mac's local helper), App Name (the app is "Live").
    - **Kept:** Restore Backup, under Admin. The app keeps taking cloud snapshots; Restore is the only way to use one.
    - **Mail AI:** each row has an (i) button that opens its write-up in a small window.
    - **Household:** read-only list with an Edit button; names wrap instead of being cut off; small role pills; no App Name; nothing scrolls sideways.
    - **Page lists** (Pages, Household › Members can access, Global Pages) show only real pages, one switch each: Calendar includes Tasks, Mail includes Contacts, Recreate includes Exercise and Explore.

11. **Page settings trim (2026-10-14, late).**
    - **Finance:** no gear-menu items and no Settings panels. The Accounts tab has everything: the Accounts card, the Emergency savings card's "Months of Needs to cover" field, and a new Alerts card.
    - **News:** Publications removed from the gear menu. Sync Settings drops subscriber cookies (cookies already saved still count); the sign-ins write-up opens from an (i). In a browser it points to the iPhone app.
    - **Recreate:** Hobbies setting removed; everyone sees every hobby.
    - **Shop:** gear menu is Preferred Stores, Receipts, Price History. Checklist stays under the list's Configure button. Scan receipt moved into Receipts.
    - Personal Pages switches for admins: left as they are (owner).

Still open: Mail AI recipe toggles (move to Meal Plan, or stay in Mail AI with a link). For admins, the personal Pages switches have no effect (admins always see every page).

## 8. Build order

1. **Delete dead code** (§3) plus the iCal calendar path, and the Apple Music settings panel (Apple Music itself stays, always on).
2. **Registry + CI check + settings agent** (§6).
3. **New structure** (§5), group by group, each domain agent moving its own rows. Remove the misfiled settings from "AI Notes" into their groups.
4. **Display + festive theming** (separate design).

## 9. Background on the decided items (kept for reference)

**Siri voice commands, what they do today.** A Siri Shortcut sends the dictated sentence plus a household passphrase to `voice-command.js`, which runs it through the same assistant as in-app chat (fast model), with the same memory, and replies with one spoken sentence. It can: add or complete a task, add or remove a grocery item, set a meal, log a meal, add an event, add to the watchlist or mark watched, add a book or update its status, log a workout, add a piano song, and write a note. It can't delete anything. Setup is one Shortcut on the phone. Alexa isn't actually built; only the label mentions it. Recommendation: keep it under Connections as "Siri Shortcut", drop "Alexa" from the copy.

**Trash is the recipe trash.** It only holds deleted recipes (`trashedRecipes`), with restore and delete-forever, and nothing ever empties it automatically. Removing just the screen would leave every deleted recipe in synced state forever. Options: (a) delete recipes permanently after a confirm, and drop trash entirely; or (b) a "Recently deleted" view inside the Recipe Box with automatic purge after 30 days. Recommendation: (b) if recipes get deleted by accident ever; otherwise (a).

**AI Notes is the assistant's memory.** The chat assistant and Siri write notes about preferences, app gaps and patterns (`state.aiNotes`) and read them as context on every request. The panel is the only place to see, edit or clear them. Removing the panel leaves the memory working but invisible; removing the feature makes the assistant forget. Recommendation: keep the memory, and keep a small "What the assistant remembers" row under AI; move the four misfiled settings out.

## Decision history (moved from .claude/agents/settings.md 2026-12-15)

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

## Decisions (owner) — keep these true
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
- **Page settings live on their pages** where the owner moved them: Finance has none in Settings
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
  default). The owner keeps improving Bottom-up but must always be able to go back, so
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
nothing is left orphaned. Build it only when the owner asks for that step.

## Verify
`npx vitest run test/theme.test.js test/theme-contrast.test.js test/settings-sync.test.js`,
`npm run qa:settings`, `npm run check:boot`, and a look at Settings at 360px.

## Connected Assistants (owner, 2026-11-17)
Settings › Beta › **Connected Assistants** (`assistant-connectors-ui.js`, wired in app.js
as `assistantConnectorsPanel`): lists the person's connector keys for outside assistants
(Claude Duet), makes one (the secret is made on the device and shown once; only its
SHA-256 goes to `assistant_connector_mint_mine`), revokes, and shows `assistant_changes`
with Undo (through liv-mcp's signed-in path). DUET_CONNECTOR_DESIGN.md §5.
