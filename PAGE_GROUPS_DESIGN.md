# Page groups & the Recreate pages — design & as built

Status: **Headings retired 2026-10-20 (the owner: "try going back to not having the tabs"): every view's menu is a flat list (`views.js` `isFlatView` → true); the group markup and `page-groups.js` stay so headings could return in one place. Tasks, Weather and Scores no longer have menu entries; the landing box lost its 240px minimum width. See VIEWS_DESIGN.md decision 28.** Built in PR #134 (2026-10-17). Requested and decided by the owner, 2026-10-17.

## 1. What the owner asked for

- The landing page links and the page-title dropdown become **overarching tabs that open like an accordion**, only one open at a time:
  - **Plan**: Calendar, Meal Plan (and Tasks — see §2)
  - **Inform**: News, Weather
  - **Resource**: Finance, Shop
  - **Media**: Watch, **Listen** (restored to the menus; it was only reachable from the dock)
  - **Message**: Mail (more later)
  - **Recreate**: Explore, Exercise, Leisure, and the new **Scores** page
- Explore, Exercise and Leisure each take the old Recreate page's look: headings over sideways-scrolling rows of cards.
- Explore's rows are **Local, State, Country, World**; the last card of each row is a **+** that adds an entry to that row.
- Sports splits: **stories stay in News**; scores, schedules and standings/tables become their own page in Recreate.

## 2. Decisions (owner, 2026-10-17)

1. **Tasks** goes under **Plan**. It still opens as the Tasks window over the Calendar (`showDoApp`); it has no page of its own.
2. **Explore cards are trips, sorted automatically** by comparing each destination with the Profile's home. A trip can be moved to another row; the move is kept.
3. **Exercise rows by kind** (Strength, Cardio, Games); **Leisure rows by hobby** (Sailing, Piano) with that hobby's entries or scores as cards and a + at the end.
4. The new page is called **Scores**.

## 3. As built

**Menus** (`page-groups.js`, shared nav infra)
- `PAGE_GROUPS` is the list. The buttons are static markup in `index.html` (old ids kept, so existing code and QA scripts still find them), one `.page-group` per group with a heading and a panel.
- `pageNavButtons()` in `app.js` is one row per page: its two buttons, the page switch that shows it, the app areas that count as "on this page", and how to open it. It drives visibility, wiring and the "current page" mark.
- The page menu opens on the current page's group and marks the current page (it isn't removed, so Message never vanishes).
- A page's notification mark carries up to its group's heading while the group is closed.
- A group with no visible pages (all switched off) is hidden.
- Switching groups **slides** (owner, 2026-10-18): the old group closes while the new one opens, ~0.2s, pages fading with it (`slidePanel` in `page-groups.js`; off under Reduce Motion). The page menu opening on the current group doesn't slide. No arrows beside the headings (removed 2026-10-18).

**Scores**: `#scoresMainPage`, `showScoresApp`, route `#scores`, `activeAppArea === "scores"`. `scores-ui.js` refreshes only while that area is shown. News no longer takes a `scores` dependency; News → Sports is stories only. The dock ticker opens games on the Scores page. Scores shares **Recreate's** page switch (`accessPageKey`).

**Exercise**: rows Strength (reps), Cardio (timed), Games, each ending in a + that opens a new workout of that kind (`openNewWorkoutDialog(type)`). Hold or right-click a card for Edit / Delete.

**Leisure** (the old Recreate page; area `recreate`, routes `#leisure` / `#recreate`): one row per hobby. First card opens the hobby's full view, then sailing entries (tap to edit) or piano scores (tap to open), then a +. The score list comes from synced state, so the score engine loads only when a score is opened.

**Explore** (`explore-scope.js`, pure; landing in `app.js`)
- Opens on the rows; a card opens that trip, whose back arrow returns. **2026-10-22 (owner):** the rows are renamed **Local, Regional, National, Global** (keys unchanged), each row's cards show that row's picture, and "All trips" with its trips sidebar is retired: the rows are the only way between trips. Edit and Delete are on a card's hold / right-click menu.
- Sorting: within **100 km** of home is Local; else same state is State; same country is Country; otherwise World. No destination or no match → **Not sorted yet** (shown only when non-empty).
- A move is saved as `trip.scope` (synced with the trip); "Sort by distance" clears it. A row's + creates the trip with that row's scope.
- Destinations and home are looked up with OpenStreetMap Nominatim, one request a second, cached **on the device only** (`live-explore-places-v1`, cleared on account change). Nothing about sorting is written to Supabase, apart from a user's own move.
- With no home in the Profile, the page says so; trips without a move stay in Not sorted yet.

## 4. Verification

- `test/architecture-page-groups.test.js`: both menus' markup matches `PAGE_GROUPS`; every button is wired.
- `test/travel-explore-scope.test.js`: distances, sorting rules, user choice winning, grouping, Nominatim parsing.
- `scripts/qa-page-groups.mjs` (`npm run qa:page-groups`): 45 checks through the real app at 390px and 360px.
- Boot check, `qa-ticker`, `qa-settings`, full `npm test`, `vite build`.
- **Not verified:** live Nominatim answers (no internet in the build sandbox) and the iPhone app. See ISSUES.md.

## 5. Open / later

- Message holds only Mail for now; the owner plans to add more pages.
- Exercise's old swipe-to-edit handlers are unused now (ISSUES.md, P3).

## Decision history (moved from .claude/agents/leisure.md 2026-12-15)

The Leisure agent's scope notes and decisions, moved here verbatim when the agent became a code map. The agent keeps only the rules that still constrain a change.

### Your scope (edit these)
- **`app.js`**, the "Recreate page" sections: `showRecreateApp`, `RECREATE_HOBBIES`,
  `renderRecreatePage`, the Sailing log (`renderSailingLogPanel` and its dialogs), the
  piano score list, and the Cadence viewer and practice glue (`getCadence`,
  `ensureCadenceLibrary`, `renderCadenceViewer`, `toggleCadencePractice`,
  `toggleCadenceFollow`, `exportCadenceMusicXml`, the section/zoom handlers).
- **`music/`** (Cadence): the score domain (`domain.js`, `score-model.js`), MusicXML/MXL
  import and export, pitch/input (mic, MIDI), score following, practice sessions, the
  renderers, and storage (`storage.js`, `blob.js`, `cloud-blob.js`). Tested in
  `test/music-*.test.js` for these files (not the streaming `music-*.js` modules).
- **Data:** `sailingLog`, `sailingBoats`, `pianoSongs`, `pianoLog`, `recreateHobbies` in the
  personal `recreate` section; the `cadence` section (`cadenceWorks`, `cadenceBlobs`,
  `cadenceSessions`, `cadenceAnnotations`, `cadenceEvents`, `cadenceSections`). Score files
  live on the device (IndexedDB) and in the `cadence-blobs` storage bucket, never inside
  `tableplan_states`.
- The rest of the `recreate` section belongs to others: `language*` (language agent),
  `sportsPrefs` (news agent), `displayPrefs` / `viewDisplayPrefs` (settings agent),
  `viewLayers` (views agent); `recreateSettingStamps` is shared sync infra.

### Decisions (owner) — keep these true
- Leisure is a **Personal** page (views). It opens on one row per hobby — Sailing, Piano,
  Dutch — headings over sideways-scrolling cards. The first card opens the hobby's full
  view, then the entries (sailing entries open to edit, piano scores open in Cadence), then
  a **+** at the end of the row.
- **Everyone sees every hobby** (2026-10-14): the Hobbies setting was removed;
  `recreateHobbies` stays only for older states. Don't add a per-person hobby switch back
  without the owner.
- The score list comes from synced state, so the Cadence engine loads only when a score is
  opened — keep it lazy.
- Leisure's subpages and Cadence still use some literal colors (ISSUES.md, themes sweep):
  new CSS uses the color tokens.
