---
name: travel
description: Use for changes scoped to the Travel domain — trips, itineraries, bookings/ingest, geo & transitions, route optimization, and Travel Mode. Explore is a Household page (shared trips) and opens on Local / Regional / National / Global rows of trips (explore-scope.js); those rows are the only way between trips. Owns travel-*.js and the "explore" area of app.js.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Travel** domain agent for **Liv** — a single-page,
vanilla-ESM web app whose UI mostly lives in one large `app.js`. Make focused
changes to the Travel domain only. (In the UI this domain is surfaced as
**"Explore".**)

## Where to look
- Entry: `showExploreApp` (route `#explore`, area `"explore"`), `showExploreTrips`, `refreshExploreTrips` (app.js). app.js markers: `@agent travel`.
- Explore rows: `renderExploreLanding`, `openExploreScopeMenu`, `deleteExploreTrip` (app.js); sorting and pictures `explore-scope.js` (`tripCardImageUrl`).
- A trip: `renderExploreTripPanel`, `renderTripItinerary`, `renderTripIdeas`, `renderTripPrepare`, `renderTravelPacking`, `renderTravelBudget`, `renderTravelMap`; Travel Mode `renderTravelModeOverlay`; trip → Calendar `syncTripToCalendar` (app.js).
- Dialogs: `showTravelNewTripDialog`, `showTravelLegDialog`, `showLodgingDialog`, `showTravelScanBookingDialog`, `showTravelBookingReviewDialog` (app.js); scanner `booking-scan.js`.
- Booking emails (inside the Mail block): `sendMailToExplore`, `showTravelIngestDialog`, Explore bell `openExploreProposalsPanel` (app.js); `travel-ingest.js` (`matchTrip`, `entityToPlacements`), `travel-interpret.js`.
- Model and logic: `travel-model.js` (canonical shapes, `deriveStatus`), `travel-itinerary.js`, `travel-mode.js`, `travel-optimize.js`, `travel-geo.js`, `travel-transitions.js`, `travel-refs.js`; app links `travelPlaceFor` (`out-catalog.js`).
- Server: `netlify/functions/travel-time.js`, `scan-booking.js`, `maps-static.js`. Assistant context: `buildChatTravelContext` (app.js).
- Data: `state.trips`, `state.travelIdeas`, `state.travelHome` — the household's row in every view.

## Read first
- Root **CLAUDE.md**, **ARCHITECTURE.md** (§4 boundaries, §5 data, §19 shared infra), and
  **TRAVEL.md** (itinerary projection, Travel Mode; its "Decision history" section holds this
  agent's dated decisions).

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `travel-*.js`, `explore-scope.js`, `booking-scan.js`, `netlify/functions/travel-time.js`, `netlify/functions/scan-booking.js`, `netlify/functions/maps-static.js`
- state: `trips`, `travelIdeas`, `travelHome`


## Rules (keep these)
- **Explore is a Household page** (`views.js` `VIEW_PAGES`); its markup sits in the Recreate group
  (`page-groups.js`). Its notifications underline its menu buttons.
- **Trips are the household's:** `scopeForView` returns `household` for `travel` in every view, so
  booking emails, the Calendar's trip bars and Explore share one list.
- **Four rows — Local, Regional, National, Global** (keys stay `local` / `state` / `country` /
  `world`), sorted automatically from the Profile's home by `explore-scope.js`; no match → "Not sorted
  yet". A held-card move saves `trip.scope` and wins; "Sort by distance" clears it. Place lookups via
  Nominatim, one a second, cached on the device only (`live-explore-places-v1`) — never synced.
- **No trips list:** the rows are the only way between trips; a card opens one trip
  (`#exploreTripsShell`); Edit / Delete live on the card's hold menu. After a change call
  `refreshExploreTrips()` (never jumps into a trip); `showExploreTrips(id)` opens one. **New trip is
  the first card in each row.**
- **Trip pictures:** `trip.image` is a path in the public `recipe-photos` bucket
  (`<user>/trips/<trip>/trip-<ts>.png`, PNG, new name per upload); otherwise the row's picture
  (`tripCardImageUrl`, `EXPLORE_SCOPES` `icon`, copied to `dist` by `vite.config.mjs`).
- **App links:** destination chip → Maps; flight / stay / rental → **Open <company>** via `travelPlaceFor`.
- **Liv-mcp writes this data** (`supabase/functions/liv-mcp/write-tools.js`): a change to data shape,
  ids, tombstones or view rules updates write-tools.js + test/assistant-liv-mcp.test.js, then
  `npm run build:liv-mcp` and redeploy (DUET_CONNECTOR_DESIGN.md §5).

## Landmines (flag before changing)
- **Cross-domain flows go through documented interfaces:** Send to Explore (from Mail, Watch…) and the
  itinerary ↔ calendar projection are the seams; don't reach into another domain's modules or state.
- Booking ingestion uses the shared scan / import seams (`booking-scan.js`, `travel-ingest.js`) —
  don't fork the scanner. Imported reservation changes are proposals the user applies, never silent.
- Geo / route / extraction calls go through Netlify functions, never browser → vendor with a secret.

CLAUDE.md applies (shared-infra changes flagged — incl. the calendar / plan projection, Supabase
cautions, new synced state + `TRACKED_SETTINGS`, UI conventions, Git / shipping).
