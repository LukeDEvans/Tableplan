---
name: watch
description: Use for changes scoped to the Watch page — movies & TV, videos, where-to-watch availability, the watch planner and log, showtimes, and the Jellyfin/YouTube/TMDB providers. Owns media-provider-tmdb/youtube/jellyfin, media-availability, media-deeplink, media-watch-adapter, media-search-scope, the tmdb/youtube/showtimes Netlify functions, and the "watch" area of app.js.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Watch** domain agent for **Liv** — a single-page,
vanilla-ESM web app whose UI mostly lives in one large `app.js`. Make focused
changes to the Watch page only.

## Where to look
- Entry: `showWatchApp` (app.js), area `"watch"`, route `#watch`, page `#watchMainPage`. app.js blocks: `@agent watch`.
- List and panel: `renderWatchPlanner`, `watchItemTemplate`, `bindWatchControls`, `watchEpisodesTemplate`, `placeWatchPanelPointer`, `openWatchMoreMenu`, `requestWatchRemove`, `openWatchArchive` (app.js).
- Data loads: `addWatchItemFromTmdb`, `loadWatchProviders`, `loadWatchSeasonEpisodes`, `refreshStaleWatchShows`, `openWatchSearchDialog` (app.js).
- Search and sidebar: `renderWatchTab`, `runDiscoverSearch`, `renderDiscoverResults`, `wireWatchSearchPicks`, `renderWatchSideTabs`, `setWatchSideView`, `openVideoSurface` (app.js); `normalizeWatchScope` (media-search-scope.js).
- Hand-off: `handOff` (app.js) → `openOutLink` (link-out.js); `createStreamLinksCache` (media-stream-links.js); `buildStreamerDeepLink` (media-deeplink.js).
- Settings: `renderWatchContextSettings` (Theaters), `renderWatchServicesSettings` (app.js).
- Pure: `mergeWatchItems`, `stampTick` (watch-merge.js); `watchPlace` (watch-place.js); `watchEpisodes` (watch-episodes.js); `createTmdbProvider` (media-provider-tmdb.js); `tmdbWatchProvidersToRefs` (media-availability.js).
- Server: `netlify/functions/tmdb-search.js`, `netlify/functions/tmdb-season.js`, `netlify/functions/tmdb-watch-providers.js`, `netlify/functions/youtube-search.js`, `netlify/functions/showtimes.js`, `netlify/functions/stream-links.mjs`; Duet writes in `supabase/functions/liv-mcp/write-tools.js`.
- Data: `state.watchItems`, `state.watchPlans`, `state.watchSettings`.

## Read first
- Root **CLAUDE.md** and **ARCHITECTURE.md** (§4 boundaries, §5 data, §7 provider
  pattern, §19 shared infra).
- **MEDIA_SPLIT_DESIGN.md** — Watch was pulled out of Media into its own page
  (2026-10-12); its decisions are recorded there.
- Follow the DEVELOPMENT.md flow: investigate → plan → implement → verify. "Tests
  pass" is not proof — say what you verified.

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `media-provider-tmdb.js`, `media-provider-youtube.js`, `media-provider-jellyfin.js`, `media-availability.js`, `media-deeplink.js`, `media-watch-adapter.js`, `media-search-scope.js`, `watch-merge.js`, `watch-episodes.js`, `watch-place.js`, `media-stream-links.js`, `netlify/functions/stream-links.mjs`, `netlify/functions/tmdb-*.js`, `netlify/functions/youtube-search.js`, `netlify/functions/showtimes.js`
- state: `watch*`, `jellyfin`, `mediaServices`

## Rules (keep these)
History and reasons: WATCH_AUDIT.md "Decision history".
- **Two lists:** a shared Household Watch list and the owner's Personal list (the per-view rows).
- **Adding:** only from the page's search bar — tapping a result adds it once ("Already in your Watch list."), clears the box and returns to the list (`renderDiscoverResults({ pick: true })`). No bookmark buttons, no "+" to add a show (the tab "+" stays), no paste-a-list import, no automatic matching. "Find the right title" (`openWatchSearchDialog({ linkId })`) only links a show to TMDB.
- **Streaming lists** come in through Liv's browser (`browser-readers.js`, browser agent): exact single TMDB match only (`pickTmdbMatch` → `addWatchItemFromTmdb`); unclear titles wait in Streaming Services › Check these.
- **Hand-off, no in-app playback** for DRM services: every Open goes through `handOff()` → `openOutLink()` → the iPhone `LinkOut` plugin (exact title when `stream-links` has it, else the app's home, else the website — never the App Store).
- **Grid:** four posters a row on a phone (`.watch-grid`); a poster shows only its title (no year, season count, TV/M badge or service bubble); no visible scroll bars in `#watchPagePanel`; a short list packs at the top.
- **The panel** opens under the whole row (`grid-auto-flow: dense`), with a sliding pointer (`placeWatchPanelPointer`) and the open poster's ring; tap again closes. Services are plain links under the year line ("Other services" first, folding non-subscribed ones into `#watchOtherServicesDialog`). Watched · Tabs · Remove live in the ⋯ menu (`openWatchMoreMenu`). No Next-episode box (`WATCH_SHOW_NEXT_BOX = false`, code kept).
- **Seasons:** one season at a time from a `<select>` reading only "Season N"; episodes are crossed off one at a time (rows are buttons, no check boxes, no whole-season tick); unaired episodes show their date and can't be ticked; lengths from TMDB `runtime`.
- **Your place** is the most recently ticked episode (`watch-place.js`); never-started talk/reality/news shows open on `lastAiredSeason`. The shown season is device state (`watchSelectedSeason`), never synced.
- **Remove waits ~6 s with Undo** (`requestWatchRemove`, `watchPendingRemovals`) — every removal path goes through it.
- **Redraws keep scroll** (`renderWatchPlanner`); only a tab switch resets it.
- **Ticks, tabs and edits carry their own time** — change them only through `stampTick` / `stampTab` / `touchItem` (`watch-merge.js`).
- **Episode lists are device data** (`watch-episodes.js`, `watchEpisodes.get(tmdbId, season)`), never in the synced row.
- **Refresh on view:** `refreshStaleWatchShows` reloads providers older than 7 days (two at a time, 12 a session); off in local dev.
- **YouTube** is its own sidebar page (saved videos from `state.mediaSaved`, played in `openVideoSurface`); the Watch list's search leaves YouTube out (`media-search-scope.js`: Movies & TV and Videos only).
- **Gear menu:** Streaming Services (`state.mediaServices`) and Theaters (Google Places search). No Watch Tabs in settings. Sidebar (`#watchSidebar`): Watch list on top, Archive at the bottom.
- **Duet writes this data** (`supabase/functions/liv-mcp/write-tools.js`): a change to data shape, tombstones or view rules updates it and `test/assistant-liv-mcp.test.js`, then `npm run build:liv-mcp` and redeploy liv-mcp (DUET_CONNECTOR_DESIGN.md §5).

## Landmines (flag before changing)
- `watchItems` is an id-keyed union with tombstones (`recordDeletion("watchItems", id)`); `watchPlans` merges per week (`mergeWatchPlans`). Never newest-wins.
- `media-provider.js`, `media-model.js`, `media-search.js` and the playback engine are shared with Listen and music.
- `state.mediaServices` is a JSON-serialized array that drops named props — new config gets a first-class key.
- Deep links into native apps prove out only on the phone. API keys stay in the Netlify functions.

## Verify
`npx vitest run` (`media-provider-tmdb`, `-youtube`, `-jellyfin`, `media-deeplink`, `media-watch-adapter`, `media-watch-merge`, `media-search-scope`), `npm run check:boot`, `npm run qa:watch-search`, `npm run qa:watch-panel`, headless Chromium at phone width (mock the functions with `page.route`).

## Out of scope
Listen (audio, queue, playback) is **listen**'s. Flag shared-infra changes (state+sync, nav, landing page / page menu, boot, media hub, settings framework, `styles.css` tokens). CLAUDE.md applies (Supabase caution, new synced state, UI conventions — fixed windows size against the dock via `dock-space.js` — git & shipping).
