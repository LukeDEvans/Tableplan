# Watch page audit — look, experience, reliability

## Decisions (owner, 2026-10-29) — the build list

**Shipping:** build on a branch and ship to the iPhone by **TestFlight**; the web (laptop, the partner) gets it in **one big Netlify deploy later** (deploys are scarce this month). No deploy for this alone.

**Two lists:** a shared **Household** Watch list (the owner + the partner) and the owner's own **Personal** list — the existing per-view rows. The 4 leaked shows stay in Personal; Household starts empty via the #189 row reset, which waits for the big deploy (web tabs must have the marker code first). **Until then: add nothing to Household; Personal is safe to use.** Shared tombstones (ISSUES P1): leave as is after the reset; add a check that fails if the two rows ever share an id again. The owner will set his streaming services himself.

| # | Decision |
|---|---|
| 1 · Phone actions (R1) | **B:** Watched · Tabs · Remove buttons in the tapped poster's panel (right-click stays on the laptop). Panel opens **under the whole row** (row stays put; later posters backfill via `grid-auto-flow: dense`), with a **pointer** on the panel's top edge that **slides** between posters in the same row (like the category-tab underline) and the **ring** on the open poster. Tap again closes; scroll the panel into view. No dimming of other posters. |
| 2 · Episode tracker (L1, R7) | **B:** fix the layout (small checks, number + full title, "Season 3 · 5/8" + thin bar) **plus a "Next: S3 E6 · title [✓ Watched]" line** at the top of the panel (▶ to the episode when the stream link exists). Season open/closed state stays per device, not synced. |
| 3 · Remove (R4) | **A:** delayed remove — vanishes at once, ~6 s "Removed *X* · Undo" toast (Mail's toast); nothing saved/synced until it expires. |
| 4 · Link a plain title (R5) | **A:** "Find the right title" opens the search window prefilled; tap the right result (progress kept). Titles already on the list show "In your list" and can't be picked. (The window no longer adds shows — see 9.) |
| 5 · Concurrent edits (R3) | **Per-tick merge:** each episode tick and tab change carries its own time; two people ticking different episodes both stick. Shared merge infra — tests first. |
| 6 · Sync size (R7) | **Cache extras + trim:** episode lists and showtimes in a device cache (refetched as needed); where-to-watch trimmed to service name + id. |
| 7 · Freshness (R6) | **Refresh on view:** shows on screen older than 7 days refresh a few at a time via the Netlify function; clears stale "In theaters". |
| 8 · Posters (L2) | Keep four a row, **two-line titles**, plus a **grid/list toggle** (per device; list rows: poster, title, service, progress). |
| 9 · Tab bar (L4) | **The add-title "+" is removed** (built 2026-10-29) — the search bar adds shows (revised from "Add" in the search row); **Upcoming / In Theaters show only when non-empty** (not built yet). |
| 15 · Short list (2026-10-29) | **Shows start at the top** of the list, not mid-screen (built; also closes the Movies/TV gap, L7). |
| 16 · Services (2026-10-29) | **No "Your services" / "Other services" headings** in the panel; services outside yours fold into an **"Other services"** button (same look) that opens a window naming them (built). |
| 10 · Archive (L6) | **Keep the window**, fix poster placeholders, add **Watch again · Edit rating/notes · Remove** (reachable on the phone). |
| 11 · Housekeeping | Yes, all: remove dead planner code (leave the `watchPlans` key), keep theater `placeId` (R10), tombstone a pristine un-save from search (R8), theme tokens for the ~40 hard-coded colours (L5), close the Movies/TV gap (L7). |
| 12 · Continue watching (U2) | **Row at the top**, only when something's in progress ("Next: S3 E6 · HBO Max ▶"); tap opens the panel. |
| 13 · Finding (U3) | **Sort** (recently added default, A–Z, year) and **Filter** (on my services; movies / TV). Search stays as is — no "in your list first". |
| 14 · Finishing (U4) | Ticking the last episode **offers "Finished — move to Archive?"** with rating, or "Not yet" for shows still airing. |

**Not doing:** no Paste-a-list import — the owner will add his Notes titles one by one with search. No automatic TMDB matching.

---

Status: **First build (2026-10-29): decisions 1–4 built** (panel, tracker + Next, Remove with Undo, link mode + "In your list"). The rest are agreed and not built. Decisions above supersede the suggestions below. Read from code on `main` @ `c262471`, the live database (read-only), and the page at 390 px in headless Chromium with mocked TMDB (`npm run qa:watch-search` 18/18 still passes). Asked for by the owner before moving his watch list from the Notes app into Watch.

---

## 0. Before you move the Notes list (do these first)

1. **The Household/Personal leak is still in the data.** Today both `<household>:watch` and the owner's `u-…:watch` hold the same 4 shows with the same ids (House of the Dragon, The Wire, Midnight Mass, Breaking Bad). The scope-leak fix is deployed (a888d2a), so no new copies are being made, but the cleanup — the one-time row reset (#189) — is **merged, not deployed**, and the reset rows haven't been written.
2. **Import only after the reset.** The reset empties Household Watch ("start empty", 2026-10-28). Anything imported into Household before the reset rows are written is wiped with it.
3. **Don't delete the 4 duplicates by hand.** Deletions go into one shared tombstone list (ISSUES P1), so removing The Wire in Household also removes it in Personal, and the reverse. The reset is the safe way out.
4. **Decide where the list lives.** Decision 16 says Watch is fully shared in Household; Personal also has its own Watch. If you and the partner watch from one list, import into **Household**; if it's yours alone, **Personal**. Two lists that you both edit will drift.
5. **Mark your services** (Watch › gear › Streaming Services). The saved list is empty today, so every show says "Other services" and nothing is sorted toward what you pay for.

---

## 1. Reliability

| # | Sev | Finding | Evidence | Fix |
|---|---|---|---|---|
| R1 | **P1** | **On the iPhone there's no way to mark something watched, delete it, file it in a tab, or reload it.** Those actions live only in a `contextmenu` menu (`openWatchItemMenu`). iOS doesn't fire `contextmenu` on a long-press, and a long-press on a poster starts a drag instead. Exercise hit the same thing and got its own long-press (`wireWorkoutCardLongPress`); Watch didn't. Same for the Archive (can't edit or un-archive on the phone). | Headless touch long-press: no menu (0/0). Code: no long-press path for `[data-watch-item]`. Confirm on the phone. | Put the actions in the tapped card's detail (see L3), and add a long-press menu like Exercise's. |
| R2 | **P1** | Shared tombstones (already in ISSUES): a delete in one view removes the same id in the other. | ISSUES P1, `recordDeletion` → `config.tombstones` (household row). | Your call (a) per-row tombstones or (b) new ids for the Personal originals. After the reset there are no shared ids, so it stops mattering unless a leak recurs. |
| R3 | P2 | **An edit can be overwritten by another device's older copy of the same show.** Watch items merge whole-item, and "newer" is the whole app's last-change time, not the show's. If the phone ticks S3 E6 and the laptop (still holding the old copy) edits any other show before it refreshes, the laptop's save-conflict merge keeps its stale House of the Dragon and the tick is lost. More likely once you and the partner both use a shared list. | `unionById` (state-sync.js) keeps one side's object; `mergeRemoteSectionRow` / save-conflict pick a side by `stateUpdatedAt`. No `updatedAt` on watch items. | Stamp each item (`updatedAt`) on every change and keep the newer item; union episode ticks rather than replacing them. Shared merge infra — flagged, needs care. |
| R4 | P2 | **Delete has no undo**, and is one tap in a menu. | `deleteWatchItem` | Undo toast (5 s), like other pages. |
| R5 | P2 | **"Find on TMDB" does nothing.** It looks for a results box (`[data-watch-search-results]`) that no longer exists on the page. Any title without a TMDB link can't be linked — this matters for a Notes import. | Button present, tap → nothing (headless). | Reuse the "+" search window to link. |
| R6 | P3 | **Where-to-watch goes stale.** Providers are fetched once when a title is added and never again: House of the Dragon's are from July. "In theaters" / "Upcoming" are set once too, so a movie stays "In theaters" forever. | `providersUpdatedAt` on live rows; `loadWatchProviders` only called on add or Reload. | Refresh on view when older than ~7 days, on the device, a few at a time. |
| R7 | P3 | **The synced row carries device-only and bulky data.** A season's open/closed state (`__expanded`) is saved and synced (the partner would see your seasons open; every tap is a save); showtimes cache and episode lists are synced too. Fine at 4 shows (7 KB), but a 100-title import with overviews, providers and episode lists is ~100–150 KB, re-sent on every tick. | Live row; `toggleWatchSeasonExpand`, `fetchShowtimes`, `loadWatchSeasonEpisodes`. | Keep open/closed in memory; keep episode lists and showtimes in a device cache; trim providers to name + id. |
| R8 | P3 | The "+" window adds duplicates (the page search checks; the window doesn't). Un-saving a pristine video from Discover leaves no tombstone, so another device can bring it back. | `fetchWatchSearchResultsDialog` → `addWatchItemFromTmdb`; `toggleWatchlistSave`. | One `addToWatchList()` that dedupes by TMDB id; record the deletion. |
| R9 | P3 | Leftovers from the old weekly planner: scheduling, day drag-and-drop, `watchPlans` (which can't remove a scheduled show — merges bring it back), plus unused `addWatchItem` and the inline search. | No callers render the planner. | Delete the code; leave the `watchPlans` key in place. |
| R10 | P3 | Saved theaters lose their Google place id on reload, so "already saved" stops working. | `normalizeWatchSettings` keeps only id/name/url. | Keep `placeId`. |

---

## 2. Look

- **L1. The episode tracker is broken on a phone.** The season and episode checkboxes take ~160 px (a site-wide input width rule), so "Season 1" wraps and episode names get ~46 px and disappear. Fix: `width:auto` on these checkboxes (or use the house `live-toggle`/check style). Screenshot in the audit run.
- **L2. Posters are small for a big list.** At four a row each card is 75 px; titles are 11.5 px and cut ("Oppenheime", "A Movie Added Fro…"). Four a row is your decision (2026-10-22), so options: allow two-line titles; or add a **list view** toggle (poster, title, service, progress) that's better for scanning 100 titles.
- **L3. The detail is a strip of controls, not a page for the show.** Tapping a poster opens a full-width panel with service buttons and seasons, but no title (it scrolls away above), no synopsis, and no actions. Suggest a sheet: poster + title + year/runtime, the overview (already stored), **Play** (next episode for TV), progress, and a row of actions: **Watched · Tabs · Remove**.
- **L4. Tab bar:** two "+" buttons side by side (one adds a tab, one adds a title) read the same. Upcoming and In Theaters always show, even empty. Suggest: the add-title "+" moves into the search row (or becomes "Add"), and the two fixed tabs show only when they have something.
- **L5. Colors:** ~40 hard-coded colors in the Watch styles (`#fff` inside `color-mix`), so themes and dark mode don't carry through. Swap for tokens.
- **L6. Archive:** full-screen, poster placeholder is a blank box, no actions on the phone, no "watch again".
- **L7.** A large gap under the Movies row before TV Shows.

---

## 3. Experience

- **U1. Paste a list (the Notes move).** There's no way to add more than one title at a time. Proposal:
  - Watch › Add › **Paste a list**: one title per line; strips bullets, dashes and checklist marks; a trailing "(2019)" or "(TV)" helps matching.
  - Each line is matched through the existing `tmdb-search` function (a few at a time), shown as a review list: best match with poster, a "not this" picker, or **keep as plain title** (linkable later — needs R5).
  - Already on the list (same TMDB id) is skipped; lines ticked off in Notes go straight to the Archive.
  - Where-to-watch loads lazily as cards are seen, not 100 calls at once. Nothing new on Supabase beyond one save.
  - Simpler, no build: copy the note, paste into the page search one title at a time (works today, slow for a long list).
- **U2. Continue watching.** A row at the top for shows with progress: "Next: S3 E6 · HBO Max ▶". The hand-off already knows the next unwatched episode (STREAMING_HANDOFF step 2, once the API key is in).
- **U3. Finding things in a long list.** Sort (recently added, A–Z), filter (on my services, movies/TV); and the search box should show **"In your list"** matches above TMDB results.
- **U4. Finishing.** Ticking the last episode should offer "Finished — move to Archive?"; today a fully watched show stays on the list until you use the (unreachable on the phone) menu.

---

## 4. Suggested order

1. **Data first:** TestFlight + reload web tabs → write the reset rows (UNDEPLOYED) → check next day → pick Household or Personal → set your services.
2. **Phone fixes (TestFlight only):** R1 actions sheet + long-press, L1 episode layout, R5 Find on TMDB, R4 undo, R8 dedupe.
3. **U1 Paste a list** → then move the Notes list.
4. **Reliability:** R3 per-item stamps (shared merge code — careful), R7 slimmer sync, R6 refresh.
5. **Polish:** L2–L7, U2–U4, R9 cleanup.

## 5. Questions for the owner

1. Household or Personal for the list (or both, kept separate)?
2. Keep four posters a row, or add a list view?
3. Tombstones: (a) per row or (b) re-id when needed — or leave it now that the reset removes the shared ids?

## Decision history (moved from .claude/agents/watch.md 2026-12-15)

Moved verbatim from the agent file when it became a code map; the agent keeps only the rules that still constrain a change. Headings below are the agent's original section headings.

## Your scope (edit these)
- **Page:** `#watchMainPage` holding `#watchPagePanel`; `showWatchApp` sets
  `activeAppArea = "watch"`, gated by the `watch` page-access key. Watch **is on the
  landing page and in the page menu**; `#watch` and every existing `showWatchApp`
  caller keep working.
- **Pure modules / providers (tested — extend with tests):**
  `media-provider-tmdb.js` (where can I watch it), `media-availability.js` (the one
  place that maps TMDB watch/providers), `media-provider-youtube.js`,
  `media-provider-jellyfin.js` (the owner's own server — `state.jellyfin` config),
  `media-deeplink.js` (provider-aware deep links into native apps),
  `media-watch-adapter.js` (Watch → canonical media envelope),
  `media-search-scope.js` (Watch's search filter: **Movies & TV and Videos only**),
  `media-stream-links.js` (exact title / next-episode links, a week's device cache).
- **Hand-off (STREAMING_HANDOFF_DESIGN.md, the owner 2026-10-26):** no in-app playback for
  the DRM services (WKWebView won't work and breaks their terms). Every Open goes
  through `handOff()` in app.js → `link-out.js` `openOutLink()` → the iPhone
  `LinkOut` plugin, which opens the service's app (on the exact title when
  `stream-links` has it, else the app's home), else the website. Uninstalled app →
  the website (owner, 2026-10-26), not the App Store.
- **Server:** `netlify/functions/stream-links.mjs` (Streaming Availability API,
  CDN-cached a week, off until `STREAMING_AVAILABILITY_KEY` is set),
  `netlify/functions/tmdb-search.js`, `tmdb-season.js`,
  `tmdb-watch-providers.js`, `youtube-search.js`, `showtimes.js`. API keys stay here.
- **`app.js`:** the Watch sections — `showWatchApp`, `renderWatchTab`,
  `renderWatchPlanner`, the watch log/stars, `renderWatchSettingsMenu`,
  `renderWatchContextSettings`. Search: `showWatchApp`, `renderWatch`, `watchItems`.
- **Data (`watch` section):** `watchItems`, `watchPlans`, `watchSettings`,
  `watchShowtimesData`. Provider config (`jellyfin`, `mediaServices`) is in `config`.

## The owner's decisions (keep them)
- **Streaming lists come in through Liv's browser** (owner, 2026-11-22; built 2026-12-09, BROWSER_DESIGN §9.1): `browser-readers.js` (browser agent) reads a signed-in service's list page in a hidden web view when Watch opens (at most every 4 hours), matches titles to TMDB (`pickTmdbMatch`, exact single match only) and calls `addWatchItemFromTmdb`; unclear titles wait in Watch › Streaming Services › Check these. One sign-in fills one Watch list, chosen in the browser's ⋯ menu on the service's site. Netflix only until each service is tested on the phone.
- **Gear menu (2026-10-15):** **Streaming Services** (`watch-services` panel, laid out
  like News › Sync Settings: one row per service, status, one Add/Remove button, the
  explanation behind an (i); stored in `state.mediaServices`) and **Theaters** (`watch`
  panel: saved theaters as rows with a Website link and remove; a name box that
  searches Google for movie theaters as you type via `google-places`
  `theater-autocomplete`, picking one saves its website from `theater-details`; "+"
  saves a typed name without one). No Watch Tabs in settings: tabs are added from the
  page's own "+" tab.
- **Sidebar (2026-10-15):** a three-bar button left of the search opens `#watchSidebar`
  (the shared article-sidebar: icon rail on wide screens, drawer on a phone) with
  **Watch list** at the top and **Archive** pinned to the bottom. There is no Archive
  button beside the tabs. The category tabs stay on the page because items are filed by
  dragging them onto a tab.
- **List and search (owner, 2026-10-22):** the Watch list is **four posters a row on a
  phone** (`.watch-grid`, `repeat(4, …)` under 640px; auto-fill above). The page's
  search has **no bookmark buttons**: tapping a result adds it to the Watch list (once —
  an existing show just gets "Already in your Watch list."), empties the search box and
  returns to the list (`renderDiscoverResults({ pick: true })` → `wireWatchSearchPicks`
  / `clearWatchSearch`). Play/Open service buttons on a result still do their own job;
  a result with no TMDB id (YouTube) plays when tapped. Listen's search keeps its Save
  buttons.

- **Two lists (owner, 2026-10-29):** a shared **Household** Watch list (the owner + the partner)
  and the owner's own **Personal** list — the existing per-view rows. Household starts empty
  via the #189 row reset, which goes out with the next big deploy.
- **The show panel (owner, 2026-10-29; WATCH_AUDIT.md):** tapping a poster opens its panel
  **under the whole row** — the row stays put (`grid-auto-flow: dense` on `.watch-grid`
  lets later posters fill the row first). A **pointer** on the panel's top edge marks the
  open poster and **slides** when another poster in the same row opens
  (`placeWatchPanelPointer`); the open poster keeps its **ring**; tap again closes; no
  dimming of other posters. The panel holds the full title, a **Next episode** line for TV
  ("NEXT S3 E6" on one line, the title below, a round ✓ with no text — the owner, 2026-10-30; `watchNextEpisode`), services, the season tracker
  and a **⋯ menu** with Watched · Tabs · Remove — the phone's way to do what the laptop's right-click
  menu does (iOS has no right-click; holding a poster starts a drag).
- **Remove waits ~6 s with Undo (2026-10-29):** `requestWatchRemove` hides the show and
  shows the Undo toast; nothing is saved or tombstoned until the toast is gone
  (`watchPendingRemovals`). All removals (panel, right-click, Archive) go through it.
- **The shown season is device state (2026-10-29):** `watchSelectedSeason`, never synced;
  the old `seasonProgress[n].__expanded` is dropped on load.
- **No "+" to add a show (owner, 2026-10-29):** shows are added only from the page's
  search bar; the empty list's button focuses it. The tab "+" stays.
- **"Find the right title" window (2026-10-29)** (`openWatchSearchDialog({ linkId })`, now
  link-only): a show without a TMDB match opens it with its title; the tapped result fills
  in that same show. Results already on the list are tagged **In your list** and can't be
  picked. No Paste-a-list import and no automatic matching (the owner adds titles one by one).
- **Services in the panel (owner, 2026-10-29):** no "Your services" / "Other services"
  headings. Your services are buttons; services outside them fold into one
  **Other services** button (same look) that opens `#watchOtherServicesDialog` naming them
  (each still opens its service).
- **A short list starts at the top (2026-10-29):** `.watch-list-panel`, `.watch-sections`
  and `.watch-section` pack their rows at the top (`align-content: start`); without it the
  stretched grid put a short list mid-screen and pushed Movies and TV Shows apart.
- **The screen stays put on a redraw (owner, 2026-10-29):** `renderWatchPlanner` keeps the
  list's scroll (and each open season's episode-list scroll, `data-watch-eps`) across the
  redraw that follows picking a season or ticking an episode; only a tab switch
  (`watchListScrollReset`) starts at the top. Any new redraw path gets this for free.
- **Season menu (owner, 2026-10-29):** the panel shows one season at a time, picked from a
  `<select>` (`watchSeasonPickerHtml`) with that season's episodes below. Since
  2026-10-30 (owner) the options read only "Season 3" — no progress count, no progress bar,
  and **no way to tick a whole season**: episodes are crossed off one at a time.
  Unpicked it shows the next episode's season (`watchShownSeason`); the pick is device
  state (`watchSelectedSeason`), never saved. Episode rows nearly touch.
- **⋯ menu (owner, 2026-10-29):** Watched · Tabs · Remove live in a ⋯ button at the panel's
  top-right (`openWatchMoreMenu`); there's no button row at the bottom. Tabs opens the Tabs
  popover at the same spot.
- **No scroll bars (owner, 2026-10-29):** the Watch list and its tab strip scroll without a
  visible bar (`scrollbar-width: none` + `::-webkit-scrollbar`), scoped to `#watchPagePanel`.
- **YouTube page (owner, 2026-10-29):** "YouTube" sits under "Watch list" in the sidebar
  (`watchSideView`, device-only). Its search bar searches YouTube only; with no search it
  lists the saved YouTube videos (`state.mediaSaved`, the bookmark on a result); tapping a
  video plays it in the in-app player (`openVideoSurface`). **The Watch list's search leaves
  YouTube out** — YouTube is only on its own page. The search filter is hidden there.
- **No streaming-service bubble on posters (owner, 2026-10-29):** the open panel lists the
  services; "In theaters" / "Upcoming" / "Rent" chips still show.
- **Menu text matches Listen's (2026-10-29):** `#watchSidebar` tabs share `#mediaSidebar`'s
  17px text and 48px rows.
- **The ring isn't clipped (2026-10-29):** `#watchPlannerGrid` reaches 6px into the page's
  side padding and pads back, so the open poster's ring shows at both ends of a row without
  shrinking the posters.
- **Episode lengths (owner, 2026-10-29):** each episode row shows its length
  (`tmdb-season` passes TMDB's `runtime`, minutes, or null) when TMDB has it. A season list
  saved before that has no `runtime` key, so the shown season reloads once per session
  (`ensureWatchShownSeasonRuntimes`); an unchanged reload isn't saved.
- **No TV / M badge on posters (owner, 2026-10-29):** the Movies / TV Shows sections already
  say it.
- **No NEXT box (owner, 2026-10-31):** the panel no longer shows the Next-episode line.
  The code stays (`watchNextEpisodeHtml`) behind `WATCH_SHOW_NEXT_BOX = false` in case he
  wants it back; `watchNextEpisode` still picks the season the panel opens on. While a
  picked season loads, its placeholder keeps the last episode list's height so the
  screen doesn't move.
- **Your place in a show (owner, 2026-11-01):** `watch-place.js`. Your place is the episode
  crossed off most recently (`tickAt`; older saves: the furthest tick). The panel opens on its
  season, "next" (`.is-next`) is the first unticked episode after it — earlier unticked ones
  count as skipped, never missed — and the poster bar is progress through that season. A
  never-started show opens on Season 1, except talk / reality / news (TMDB `showType` or genre
  10763/10764/10767), which open on `lastAiredSeason`. `tmdb-watch-providers` returns
  `showType`, `genreIds`, `lastAiredSeason`; TV shows without `showType` refresh once to get it.
- **Archive on the phone (owner, 2026-11-01; decision 10, part):** tapping an archived show
  or its ⋯ (`data-watch-archive-more`, replaces the TV/M badge there) opens Edit · **Back
  to Watch list** (was "Remove from Archive") · Delete; right-click still works on the laptop.
- **Seasons panel polish (owner, 2026-10-31; second audit S1–S7):** the whole season shows
  (no scroll box inside the list); rows ~30px, one line each (long titles end in "…");
  the next episode to watch gets an accent row (`.is-next`); episodes not out yet show
  their air date and can't be ticked (`.is-upcoming`, `disabled`); a failed load says
  "Couldn't load the episodes." with Try again (`watchSeasonLoadFailed`, device-only).
- **Refresh on view (owner, 2026-10-31; decision 7):** `refreshStaleWatchShows` reloads
  where-to-watch + season counts for shows in the current tab whose `providersUpdatedAt`
  is over 7 days old — two at a time, each once a session, 12 a session; the open show's
  episode list reloads when it's over a week old. Off in local dev unless
  `window.__liveQA.watchRefreshInDev`.
- **Per-tick merge (owner, 2026-10-31; WATCH_AUDIT decision 5):** `watch-merge.js`. Every
  episode tick (`stampTick` → `tickAt["s:e"]`), tab change (`stampTab` → `tabsAt[catId]`) and
  other edit by a person (`touchItem` → `updatedAt`) carries its own time; `mergeStates`
  merges `watchItems` with `mergeWatchItems`, deciding each episode and tab by its own time,
  so two people's ticks both stick. Unstamped (older) data keeps the old newer-side rule.
  Change ticks/tabs only through these helpers.
- **Episode lists are device data (owner, 2026-10-31; D3 / decision 6):** `watch-episodes.js`
  keeps each show's season lists in this device's storage (`live.watchEpisodes.v1`, by
  TMDB id, 80 shows LRU), never in the synced row. `normalizeWatchItems` moves an older
  copy's `episodeData` into the store; `mergeWatchItems` drops it. Read lists with
  `watchEpisodes.get(tmdbId, season)`.
- **No year / season count under posters (owner, 2026-10-30):** a poster shows only its
  title; the open panel keeps the year and season count (`watchCardSub` → `.watch-detail-sub`).
- **Episodes are crossed off, no check boxes (owner, 2026-10-30):** each episode row is a
  button; tapping it marks it watched (struck through, `.is-watched`) or back.
- **Services are links under the year line (owner, 2026-10-31; replaces the 2026-10-30
  right-aligned bubbles):** in the panel the services sit in `.watch-detail-head` right
  under the year / season count, as plain text links in the theme's link colour
  (`--accent-dark`), no bubbles, left-aligned with "Other services" first.
- **Panel colour and season box (owner, 2026-10-31):** the panel is the light `--surface`;
  the season menu is the header of one box with its episodes (a hairline between).
- **Agreed, not built yet (WATCH_AUDIT.md "Decisions"):** per-tick merge of episode ticks
  and tabs; episode lists/showtimes in a device cache and trimmed providers; refresh
  where-to-watch on view after 7 days; two-line titles + grid/list toggle; hide empty
  Upcoming / In Theaters; Archive window actions; Continue
  watching row; Sort + Filter; "Finished — move to Archive?"; housekeeping.
- **(2026-11-30) Bottom-up layout:** the bar (☰, search, filter) pinned along the window's foot, search ringed like the buttons; the ☰ menu stops above it.

## Domain landmines (do NOT change without flagging)
- **Merges:** `watchItems` is an id-keyed union with tombstones (delete through
  `recordDeletion("watchItems", id)`), `watchPlans` merges per week
  (`mergeWatchPlans`). Don't turn either into newest-wins.
- `media-provider.js`, `media-model.js`, `media-search.js`, the playback engine and
  coordinator are **shared** with Listen and music — use them; flag changes.
- `state.mediaServices` is an array that is JSON-serialized and drops named props —
  don't hang new config on it; give it a first-class key.
- Deep links into native apps (and anything played on the TV) only prove out on the
  phone.

## Verify
`npx vitest run` (`media-provider-tmdb`, `-youtube`, `-jellyfin`, `media-deeplink`,
`media-watch-adapter`, `media-watch-merge` (Watch item → Discover availability path),
`media-search-scope`), `npm run check:boot`, `npm run qa:watch-search`,
`npm run qa:watch-panel` (the panel, pointer, actions, Undo, tracker, link mode),
and headless Chromium at phone width against `npm run dev:local` (mock the tmdb/youtube
functions with `page.route`).

## Out of scope — flag, don't touch silently
`app.js` is ONE shared file; other agents may be editing it now. Keep edits in the
Watch sections. Listen (audio, queue, playback) is the **listen** agent's. Changes to
**shared infrastructure** — auth, state+sync (`STATE_SECTIONS`, `mergeStates`,
tombstones), global nav / `activeAppArea` routing, the landing page / page menu, the
shared boot/render scaffolding, notifications/push, the media hub, the settings
framework, or `styles.css` tokens — must be **flagged with rationale, not made
silently.**


## Written from outside: Claude Duet (2026-11-17)
`supabase/functions/liv-mcp/write-tools.js` writes this domain's data directly in its
`tableplan_states` row, with tombstones and stamps, the way a device saves. When you change
this domain's data shape, slot ids, tombstone keys or view rules, update write-tools.js and
its tests (test/assistant-liv-mcp.test.js) in the same PR; then `npm run build:liv-mcp`
and redeploy the liv-mcp Edge Function. DUET_CONNECTOR_DESIGN.md §5.
