# Travel domain (Explore)

Explore is Live's travel workspace. It optimizes for the household's mental model
of a trip — "we're staying here, going there, how do we get between them, what do
we need to know right now?" — not the database's model. It is a **contextual
orchestration layer** over the rest of Live: it references canonical objects
(Calendar events, Watch titles, Media, Shop, Inventory) but never copies them.

## Modules (pure logic, no DOM/network — all unit-tested)

| Module | Owns |
| --- | --- |
| `travel-itinerary.js` | The **day-timeline projection**: turns `trip.days[dateKey][section][]` into an ordered list of STOPS woven with TRANSITIONS. Read-only over the store. |
| `travel-transitions.js` | The **A→B engine**: ranks modes, recommends one + why, computes "leave by" and buffer. Routing is injected (`fetchTimes`). |
| `travel-optimize.js` | **Propose-only** day evaluator: reorder-to-save-time, tight connections, overpacked days, calendar conflicts. Never mutates. |
| `travel-model.js` | Trip **lifecycle** (IDEA→PLANNING→BOOKED→TRAVELING→COMPLETED) derived from stored enum + dates; home sort; ideas→trips migration. |
| `travel-refs.js` | The **association layer**: reference canonical Live objects by id (dedupe, grouping, shop buckets, ranking). Never copies. |
| `travel-geo.js` | **Spatial core**: per-trip geocode cache, day palette, bounds, cached place resolution via an injected geocoder (offline-safe). |
| `travel-mode.js` | The **runtime** NOW/NEXT/LATER snapshot (time-injected). |
| `travel-ingest.js` | **Email → travel info** (pure): normalize interpreter entities, map to `trip.days` items, trip-matching, dedup/update detection, diffs, proposals. |
| `travel-interpret.js` | **Server** thread interpreter (CommonJS): one general Claude prompt → normalized entities with intent/provenance. Sibling of `booking-scan.js`. |

## Send to Explore (email travel-information ingestion)

Parallel to Mail's "Send to Media". A travel email/thread → normalized,
provider-agnostic travel info → matched to a trip → **reviewed** → committed
canonical `trip.days` objects that feed the itinerary/routing engine, with the
original email retained as source. **High extraction, low commitment: AI
proposes, the user commits.** Three concepts stay distinct:

- **Extracted** — normalized `TravelEntity` from the interpreter (ephemeral).
- **Proposed change** — a diff against an already-committed item → `trip.proposals[]`,
  surfaced in the **Explore review inbox** (the `#exploreNotificationsBtn` bell).
- **Committed** — a `trip.days` item with `item.source` provenance.

Flow: mail more-menu **Send to Explore** → `sendMailToExplore` → gmail.js
`interpretThread` (fetches the whole thread server-side, bodies never leave the
server) → `interpretTravelThread` (one prompt, reads the thread as a temporal
sequence: later supersedes earlier; flags `intent` new/modify/cancel) →
`normalizeEntities` → review dialog (`showTravelIngestDialog`) → `matchTrip` →
`commitEntityToTrip`. Re-sent/modified/cancelled reservations are recognized by
`findExistingItem` (confirmation, else provider+date+location) and become
proposals, never duplicates or silent edits. Applied cancellations set
`item.cancelled` (kept as history; `dayItems` filters them from the plan).
Provider-agnostic: **no per-provider parsers** — Airbnb/United/etc. are just test
cases of one general interpreter. Extensible: a new category is a new
`entityToPlacements` branch; the review UI is generic.

New nested trip fields (sync-free): `item.source`, `trip.proposals[]`,
`item.cancelled`. `booking-scan.js` and Move to Media are untouched.

Rendering, dialogs, and provider wiring live in `app.js` and call these modules.

## Data model (non-destructive)

- Canonical store is unchanged: **`trip.days[dateKey][section][]`** (section ∈
  travel/lodging/activities/food). The itinerary UI is a *projection* over it, so
  existing trips keep working and nothing migrates destructively.
- New **nested** trip fields ride inside `state.trips` (already a registered
  `STATE_SECTIONS.travel` key), so they sync for free — no schema change:
  - `trip.saved[]` — lightweight uncategorized capture (Ideas).
  - `trip.refs[]` — typed associations to canonical objects (see `travel-refs`).
  - `trip.geocache{}` — address → {lat,lng} cache for the map.
- **Ideas are trips** with `status:"idea"` (no dates). Legacy
  `state.travelIdeas[]` fold in via `migrateTravelIdeasToTripsOnce` in
  `normalizeState` (idempotent, non-destructive).
- Travel Mode's active trip is an **ephemeral localStorage** id
  (`live-travel-mode-trip`), per-device, never synced.

## UX

- Primary nav: **Itinerary · Ideas · Prepare**; the detail workspaces
  (Transport/Lodging/Activities/Food/Budget/Packing/Notes/Map) live under **More**.
- The **itinerary** is the center of gravity: collapsible day sections (current
  day open), stop cards, first-class transition rows that resolve routing and
  degrade gracefully offline.
- Optimization suggestions are **proposals** with a CURRENT→SUGGESTED diff; they
  only change the plan on Apply.
- **Travel Mode** is a low-density runtime overlay (NEXT card + leave-by + start
  route, today's ✓/→/○ checklist, best-effort weather). Explicit entry as the
  trip nears/enters its dates; always-available Exit.

## Extensibility

- Routing (`fetchTimes`) and geocoding (`geocode`) are injected provider
  functions — swap Google/OSM without touching the logic or the UI.
- Refs are typed and generic; new canonical sources (books, events) are new
  `REF_KINDS` + a ranked "bring it along" section.
- Real-time disruption handling (delays, closures) can hook the same
  propose-only suggestion surface used by the optimizer.

## Decision history (moved from .claude/agents/travel.md 2026-12-15)

The Travel agent's scope and dated decisions as they stood before the agent became a code map (verbatim).

**App links (owner, 2026-10-27; APP_LINKS_DESIGN.md):** the trip's destination chip opens Maps (Apple Maps on the iPhone, Google Maps on the web); a flight, stay or rental's detail offers **Open <airline / hotel / rental company>**, recognised from the flight number prefix or the name (`out-catalog.js` `travelPlaceFor`).

- **Trip pictures (owner, 2026-10-27):** a trip may carry `trip.image`, a storage path in
  the public `recipe-photos` bucket (`<user>/trips/<trip>/trip-<ts>.png`, PNG so
  transparent pictograms stay transparent; new name per upload, cached forever by the
  service worker). It replaces the row's default picture on that trip's card; trips
  without one, and every row's **New trip** card, show the row's picture
  (`explore-scope.js` `tripCardImageUrl`). Set from the trip header's 🖼️ chip or the
  card's hold menu. **New trip is the first card in each row** (2026-10-27).

## Your scope (edit these)
- **Modules:** `travel-geo.js`, `travel-ingest.js`, `travel-interpret.js`,
  `travel-itinerary.js`, `travel-mode.js`, `travel-model.js` (canonical),
  `travel-optimize.js`, `travel-refs.js`, `travel-transitions.js`.
- **`app.js`:** the Travel/Explore sections — `activeAppArea === "explore"`. Search:
  `travel`, `itinerary`, `explore`.
- **Data:** `state.travel*`; the canonical travel shapes live in `travel-model.js`.
- **Where it lives:** **Explore** is listed only in the **Household** view (owner,
  2026-10-22; `views.js` `VIEW_PAGES`), so everyone in the household has it. Its markup
  still sits in the Recreate group (`page-groups.js`). Its notifications underline its
  menu buttons.
- **Shared trips (owner, 2026-10-22):** the trips are the **household's** — `scopeForView`
  returns `household` for the `travel` section in every view, so booking emails, the
  Calendar's trip bars and Explore all use one list. People's own travel rows are left
  as they were (the household row was set to the owner's newest copies once, by SQL).
- **Explore sections (owner, 2026-10-17):** the page opens on four rows of trip cards —
  **Local, Regional, National, Global** (renamed from Local / State / Country / World,
  The owner 2026-10-22; keys stay `local` / `state` / `country` / `world` so saved
  `trip.scope` values keep working) (`#exploreLanding`, `renderExploreLanding`) — each
  ending in a **+** that starts a trip in that row. Trips are sorted **automatically** by
  comparing the destination with the Profile's home (`explore-scope.js`, pure: Local =
  within 100 km, then same state, same country, else World); a trip with no destination
  or no match shows under **Not sorted yet**. Hold / right-click a card to **move** it;
  the choice is saved as `trip.scope` and wins over the sorting ("Sort by distance"
  clears it). Destinations and home are looked up with Nominatim, one a second, cached
  **on the device only** (`live-explore-places-v1`, account-scoped) — never synced state.
  Each row's trip cards show that row's picture (`explore-<name>.png`, listed as `icon`
  in `EXPLORE_SCOPES` and copied to `dist` by `vite.config.mjs`); Not sorted yet keeps
  the plain travel icon.
- **No trips list (owner, 2026-10-22):** the **rows are the only way between trips**. The
  "All trips" button, the trips sidebar, its search and the empty state are gone. A card
  opens that one trip (`#exploreTripsShell`, back arrow + bell only); back returns to the
  rows. **Edit trip** and **Delete trip** live on the card's hold / right-click menu
  (`openExploreScopeMenu`, `deleteExploreTrip`). After a change on Explore call
  `refreshExploreTrips()` (redraws the rows, or the open trip) — it never jumps from the
  rows into a trip; `showExploreTrips(id)` opens one. Don't bring a trips list back.
## Domain landmines (do NOT change without flagging)
- **Cross-domain flows go through documented interfaces, not internals.**
  "Send-to-Explore" from other domains (e.g. media/watch → a trip idea) and the
  itinerary↔calendar projection are the seams — don't reach into another domain's
  modules or state directly; use the shared model / documented interface (§4).
- Booking ingestion uses the shared scan/import seams (`booking-scan.js`,
  `travel-ingest.js`) — don't fork the scanner.

## Written from outside: Claude Duet (2026-11-17)
`supabase/functions/liv-mcp/write-tools.js` writes this domain's data directly in its
`tableplan_states` row, with tombstones and stamps, the way a device saves. When you change
this domain's data shape, slot ids, tombstone keys or view rules, update write-tools.js and
its tests (test/assistant-liv-mcp.test.js) in the same PR; then `npm run build:liv-mcp`
and redeploy the liv-mcp Edge Function. DUET_CONNECTOR_DESIGN.md §5.
