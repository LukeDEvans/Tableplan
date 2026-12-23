# Weather page — implementation notes

U.S.-focused Weather page backed by NOAA/NWS as the authoritative provider,
exposed through one normalized shared service so other modules (sailing,
calendar, briefing, …) reuse the same data without duplicate requests.

## Architecture

- **`netlify/functions/weather.js`** is the *only* code that speaks raw NOAA.
  It sends the required identifying `User-Agent`, fetches the NWS
  point→grid→forecast/observation/alert chain, **normalizes** everything into
  the shared model, and returns plain JSON. It holds no secrets and touches no
  database (weather must never create DB egress), so it is origin-restricted and
  CDN-cacheable instead of running the Supabase auth check the data functions
  use. Location search (Open-Meteo geocoding, U.S.-only) is proxied through the
  same function so the client has a single weather service.
- **Client shared service** (in `app.js`, *increment 2*) — `getWeatherSnapshot()`
  etc. with an in-memory TTL cache, in-flight de-duplication, staleness flags,
  and no-render-loop guarantees. Saved locations live in the existing
  `state` / `STATE_SECTIONS` store — never bulk weather payloads.

Consumers must use the normalized service, never raw NOAA endpoints.

## Environment variable

```
WEATHER_USER_AGENT="LDE Personal App (https://your-contact-url-or-email)"
```

NWS requires an identifying User-Agent with a real contact (URL or email). No
API key is needed. If unset, the function falls back to a project-identifying
string (the Netlify site URL) so development works without exposing a personal
address — set a real contact before relying on it in production.

## Upstream services / endpoints

- NWS points: `GET /points/{lat},{lon}` → forecast, forecastHourly,
  observationStations, office (cwa), grid, forecast/county/fire zones.
- NWS station obs: `/stations/{id}/observations/latest` (nearest valid).
- NWS alerts: `/alerts/active?point={lat},{lon}`.
- NWS products: `/products/types/{AFD|HWO|LSR|PNS}/locations/{office}` (on demand).
- Open-Meteo geocoding: `/v1/search?...&countryCode=US` (U.S.-only search).
- Radar/overlays (Phase 2): NOAA RIDGE2 / IDPGIS OGC + NDFD WMS via GetCapabilities.

## Caching / request safeguards

- Function sets `Cache-Control` so Netlify's CDN + the browser cache repeats
  (forecasts/products ~10 min, search ~10 min). Bounded retry on 429/5xx only
  (≤2, exponential backoff), 9s timeout, typed errors, `Promise.allSettled` so
  one failed subsection never blanks the snapshot.
- Client service (increment 2) adds the TTL query cache, in-flight de-dup,
  cancellation on location change/unmount, 60–120s foreground refresh paused
  when hidden, and a stale indicator when upstream is down. No client-side
  background alert poll.

## Phase 1 checklist

- [x] Server-side NWS client: identification, normalization, caching headers,
      timeout, bounded retry, typed errors (`weather.js`).
- [x] Current station observation with transparent provenance (station id/name/
      distance/age; forecast-derived fallback clearly labeled).
- [x] Normalized model: location, current, hourly (48h), daily (7-day), alerts
      (severity/urgency-sorted), product availability, warnings, provenance.
- [x] Local sunrise/sunset from coordinates (no NWS dependency).
- [x] U.S.-only location search (Open-Meteo) + on-demand NWS products (AFD/HWO/
      LSR/PNS).
- [x] Live-API smoke tests (snapshot / search / product / out-of-coverage).
- [x] Client shared weather service (`getWeatherSnapshot` + selectors, TTL
      cache, in-flight de-dup, stale-on-failure, gen-counter cancellation so no
      runaway loads; 90s foreground refresh paused when hidden/away).
- [x] Weather route/page + nav entry; current-location flow (one-time
      geolocation w/ denied/timeout handling) + U.S. search (debounced) + saved
      locations (add/select/remove, synced in `state.weatherLocations`).
- [x] Dashboard: current conditions w/ provenance, today summary, next-hours
      strip, alert cards (severity-colored + expandable), static radar preview.
- [x] Progressive disclosure: hourly-through-tomorrow, 7-day, detailed grid,
      on-demand NWS product text (AFD/HWO/LSR/PNS).
- [x] Leaflet expanded map (increment 3): theme-aware CARTO base map + one
      stable NOAA base-reflectivity radar layer (discovered via GetCapabilities,
      not hard-coded) + active NWS alert polygons from snapshot geometry +
      reflectivity legend + attribution + radar/alerts toggles + loading and
      radar-offline states. Leaflet is lazy-loaded from CDN on first map open;
      tile/radar hosts are excluded from the service-worker cache (sw.js
      SKIP_HOSTS) so tiles/frames are never stored. Single current frame — no
      time dimension, so no animation yet (Phase 2).
- [x] Tests (**Vitest**) — `npm test` runs 26 tests covering NWS unitCode
      conversion, wind cardinal, zone parsing, station provenance + forecast-
      derived labeling, null measurements, hourly/daily normalization, alert
      sort/geometry/expiration, sun times + timezone/DST formatting, nwsFetch
      retry/timeout/error-typing (mocked), U.S.-only search (mocked), radar
      capability discovery (mocked), and the TTL cache + in-flight de-dup +
      stale-peek behavior. The de-dup/cache logic was extracted to
      `weather-cache.js` so the shipped code is what's tested.
- [x] Production build verified — `npm run build` (vite) passes with the new
      `weather-cache.js` module bundled.

> Note: the repo also has older `test/*.js` files that predate the source being
> ES modules and have no runner; `vitest.config.mjs` scopes `npm test` to
> `test/weather-*.test.js` so this feature's suite stays green. Fixing/removing
> the legacy tests is out of scope for the weather work.

## Phase 2

- [x] **UV + air-quality enrichment adapter** — NWS carries neither, so both come
      from an explicitly-labeled provider (Open-Meteo: free, no key). Fetched in
      parallel inside `buildSnapshot` (failure-isolated → fields stay null, never
      invented), tagged `current.uvAqiProvenance = { provider: "OPEN_METEO" }`,
      and shown with category labels (UV Low/Moderate/…; AQI Good/Moderate/…) plus
      a "via Open-Meteo" note. Unit-tested (mocked) + verified live.
- [x] Radar animation + timeline controls — **done 2026-12-10, see "More depth" below** (Iowa
      Environmental Mesonet frames of NOAA NEXRAD). Original note: **Blocked upstream:** NOAA's current
      IDP radar service exposes only a single live frame (no time dimension /
      `radar_base_reflectivity_time` is gone), so there is no reliable NOAA frame
      source to animate. Revisit if NOAA restores a time-enabled radar WMS, or
      decide to accept a non-NOAA frame provider (e.g. RainViewer).
- [ ] Overlay registry (temperature, precip prob/amount, snowfall, wind/gust,
      cloud cover) from live GetCapabilities. **Thin upstream right now:** the IDP
      `NDFD` folder currently offers essentially only `NDFD_temp` (numbered,
      ambiguous sublayers); precip/wind/gust/sky are not cleanly exposed. Per the
      brief we only expose layers that resolve, so this is deferred until the set
      is worth a discovery-driven registry (temperature + NOHRSC snow are the
      realistic candidates).
- [ ] Alert-notification worker (scheduled Netlify function) after opt-in +
      delivery are defined; dedup by alert id + sent time; minimal state only.
      (App already has VAPID/web-push + a scheduled-function pattern to build on.)
- [ ] Weather-aware sailing/calendar/insight selectors (separate focused changes).
      Note: sailing also needs marine (wave) + cloud-cover %, which the NWS-based
      service doesn't provide — migrating it needs a small design decision (keep
      marine via a separate adapter vs. add those fields), so it's its own change.

## Weather 2.0 — UI redesign (branch `weather-2.0`)

A presentation-layer redesign ("calm card stack") over the SAME `weather.js` +
`getWeatherSnapshot` service — **no backend, model, or provider change to the data
path**. The normalized model was rich enough as-is (the NWS `icon` token + `isDaytime`
+ `shortForecast` drive everything).

**New pure modules (unit-tested):**
- `weather-condition.js` — interprets the already-normalized `icon`/text/day-night into
  one canonical condition set (+ heavy/severe refinement, text-only fallback for
  observations, `weatherEmphasis()` for the reactive hierarchy). NOT a data source.
- `weather-art.js` — the ARTWORK SKIN: `(condition, isDay) -> inline SVG` hero art +
  forecast icons. Deliberately isolated so the "calm" set can later be swapped for an
  atmospheric/animated set without touching callers.

**UI (all in app.js, `renderWeatherPage` + `wx*` components):** atmospheric hero
(condition + time-of-day artwork, mood-tinted sky, dominant temp, provenance, chips),
horizontal hourly rail, 7-day folded from day/night periods into hi/lo rows with
temp-range bars, grouped detail (Wind dial · Comfort · Sun & Sky arc · Air), 12h temp+
precip trend chart, location rail, progressive NWS feed, upgraded alerts. Two-column
desktop / single-column mobile; light + dark; `minmax(0,…)` grids (no blowout).

**Map (`openWeatherRadarMap`):** RADAR | SATELLITE modes.
- Radar = the existing NOAA IDP base-reflectivity WMS (single frame, discovered via
  GetCapabilities). **Satellite = NASA GIBS GOES-East GeoColor**, latest frame via
  `time=default`, `GoogleMapsCompatible_Level7` (maxNativeZoom 7). This is a deliberate
  **non-NOAA provider** choice — GOES-derived, reliably tiled, ~10-min cadence — the only
  reliable tiled satellite source found; documented here per the brief.
- Base map switched CARTO → **Esri gray canvas** (keyless, theme-aware) because CARTO's
  free basemaps now stamp an "API KEY REQUIRED" watermark.
- Warnings (alert polygons) kept. States: radar-offline disables its mode + falls back to
  satellite; satellite tile errors show "temporarily unavailable"; freshness + attribution
  always shown. `sw.js` SKIP_HOSTS excludes gibs + arcgisonline (tiles never cached).

**NOAA limitations reconfirmed live:** no reliable historical radar frames → **no timeline/
animation** (not faked). NDFD overlays still thin. If radar animation is ever wanted, a
non-NOAA frame provider (e.g. RainViewer) is the explicit future decision.

**Verified (browser, live NWS data):** hero/rails/detail/chart/feed at 360/390/desktop ×
light/dark, 0 horizontal overflow, no render errors; map opens, radar + GIBS satellite
tiles load, mode-switch + freshness labels correct. `weather-*` tests: 49 green.
**Not live-verifiable at build time:** severe/alert + night + stale states (no active US
alerts existed during QA; day everywhere) — covered by unit tests + the design mockup.


## More depth (owner, 2026-12-10)

The owner likes the page's layout and wanted more depth without clutter — radar movement over
time and tapping a forecast day for amounts were his examples.

**Radar loop.** The map's Radar mode now plays the last hour: 12 frames, 5 minutes apart,
from the **Iowa Environmental Mesonet's U.S. NEXRAD composite** (NOAA radar data mosaicked by
Iowa State; free, keyless; tile layers `nexrad-n0q-900913[-mNNm]`). This is the "non-NOAA
frame provider" decision the Phase 2 note left open — chosen over RainViewer because it is
NOAA's own radar data and needs no key. `weather.js` `action=radar-frames` lists the frames and
reads the latest frame's valid time (`n0q_0.json`) so each frame shows its clock time; if that
call fails (or the function is older than this change) `weather-detail.js`
`fallbackRadarFrames()` builds the same list on the device, labelled "−55 min … Now". All
frames sit on the map at once and playback only changes which one is visible. Play/pause,
a scrubber (dragging pauses), a 1.6 s hold on the newest frame, and no autoplay under Reduce
Motion. If no loop tile loads within 9 s the map falls back to NOAA's single live WMS frame.

**Forecast days open in place.** Each 7-day row is a button; one day open at a time. Opened:
tiles for chance, **rain, snow (NWS's own worded range when it gives one, e.g. "1–3 in"),
ice and thunder**; a 24-hour chart (temperature over precipitation-amount bars, or chance bars
when nothing measurable is forecast); NWS's worded Day and Night forecasts; then feels-like
range, wind/gusts, humidity and cloud cover. The row itself shows a small amount badge
(❄1–3″ or 0.42″) only when there's something worth saying.

- Data: `weather.js` now also fetches the point's `forecastGridData` (failure-isolated, one
  retry) and `_weather-grid.js` `buildGridDetail` folds it into `snapshot.days` (per local day:
  rain/snow/ice totals, max chance/thunder, gusts, feels-like, humidity, sky) and
  `snapshot.gridHourly` (7 days hourly). **Rain = liquid in hours with no snow or ice** — NWS's
  precipitation amount is liquid-equivalent, so counting it as rain would report rain in a
  snowstorm. Totals cover the whole local day, including hours already past.
- `daily[].snowRange` is parsed from the worded forecast ("New snow accumulation of 1 to 3
  inches") so the page can show NWS's range word for word.

**What's coming.** The hero shows one line when precipitation is likely (≥40 % with a precip
word) in the next 24 hours — "Snow likely from about 3 PM to 9 PM · about 1.8 in", "Rain until
about 3 PM" — and nothing otherwise (`precipOutlook`).

Pure logic is in `weather-detail.js` + `netlify/functions/_weather-grid.js`, tested in
`test/weather-detail.test.js`. **Needs a Netlify deploy** for the amounts, the outlook amounts
and the radar clock times; before it, days still open (worded forecasts) and the loop still
plays with "−N min" labels.

Ideas not built (to keep the page calm): severe-alert push notifications (the Phase 2 worker),
a future-radar/precip nowcast, temperature/snow-depth map overlays, "warmer than yesterday".

## Alerts and weather elsewhere (owner, 2026-12-11)

The owner picked five follow-ups: alerts on the phone, weather where he plans, tap an hour,
a moving radar preview, and wind chill guidance (Liv already has a weather widget).

**Alerts on your phone.** `supabase/functions/weather-alerts` runs every 10 minutes
(pg_cron → pg_net, Vault key `weather_alerts_key`, only while someone has alerts on). For
each person in `live_weather_alerts` it reads NWS's active alerts for up to 5 places and
pushes new ones through the `push` function (service key, `what: "weather_alert"`). Words:
the NWS event name as the title, "Place · until Fri 6 PM" (or "from … to …") as the body.
Default level **warnings** (anything ending "Warning", or NWS severity Extreme); **all** adds
watches and advisories; statements, tests and cancellations never push. Each alert pushes
once (`live_weather_alerts_sent`, pruned after 14 days); an Update of an alert already sent
doesn't push again unless the event changes (a Watch upgraded to a Warning). At most 3 per
person per run.
- Places: the dock's place — the phone's location rounded to ~1 km, labelled "Your area",
  or the chosen saved place — plus saved Weather places. `weather-alerts-sync.js` writes the
  row only when they change, or once a day; the level is read once per device.
- Settings: on the Weather page, tools panel › **Weather alerts** (Warnings / Warnings,
  watches and advisories / Off).
- Migration `2026-12-11-weather-alerts.sql` (applied 2026-12-11). The function deploys from
  the repo on merge (no JWT check; the job key guards it). `WEATHER_ALERTS_DISABLED=1` stops it.
- Not yet: tapping the notification just opens Liv (the iPhone doesn't route push taps to a
  page yet — the same is true of Liv's other notifications).

**Weather where you plan.** Calendar day headings (the month view's day list — its own line
in Bottom-up — the agenda's dates, and the day view's all-day row) show a forecast chip for
days in the 7-day forecast: icon, high/low, and the rain/snow badge or chance. Tapping it
opens Weather with that day open. Explore trip cards show the destination's forecast (U.S.
places only) once the trip's first day — or today, while traveling — is in range. Both use
the dock's cached snapshot (`calendarWeatherChip` / `tripWeatherText`): one fetch per place,
then one redraw; a failed place isn't retried for 10 minutes.

**Tap an hour.** Hourly cells open a panel under the rail (one at a time): temperature,
feels-like, chance, rain/snow amount, wind and gusts, humidity, dew point, sky.

**Moving radar preview.** The Radar card plays the last hour on a small still map (the same
IEM frames as the full map), from the latest frame, then oldest → newest with a hold on
"now". It survives re-renders, plays only while on screen and the app is in front, shows
only the latest frame under Reduce Motion, and NOAA's single-site loop image stays
underneath if the map can't load.

**Wind chill guidance.** NWS's wind chill chart bands: frostbite on exposed skin in about
30 minutes at −19°F, 10 at −33°F, 5 at −48°F. The hero says so now, or for the coldest wind
chill in the next 24 hours; an opened day or hour adds the same line when it reaches that.


## Audit 2026-12-11 (after the 12-11 deploy, against live data)

Checked live in the owner's Chrome and the database:
- **Data:** `weather` returns 7 `days` + 156 `gridHourly` points in 0.9 s / 43 KB; amounts match NWS's
  wording except where NWS says "little or no" (fixed below). `radar-frames` gives 12 frames with
  clock times; IEM tiles load. The hero's "what's coming" line correctly stays away on a dry day.
- **Alerts:** the `weather-alerts` cron ran 35/35 times in 6 h, all 200s; the owner's row exists; none sent
  (no active warning).
- **Hour detail, radar loop on the full map, Calendar/Explore chips, console:** working, no errors.

Fixed in the audit PR:
1. **Radar card was a blank gray square** — `.has-mini img { visibility: hidden }` (meant for NOAA's
   loop image) hid every Leaflet tile, base map and radar alike; only the timestamp moved. Now scoped
   to `img.wx-radar-loopimg`, with a CSS guard test.
2. **The 12-hour "Temperature & Precip" chart's numbers were unreadable** — an inherited dark stroke
   blurred every label (the earlier fix only reached the day chart). `.wx-chart { stroke: none }`
   for every chart; temperatures 13px bold with a halo, hours 11px; legend swatches match the bars.
3. **"Little or no snow accumulation" days showed ❄0.1″** — NWS's words now win:
   `snowRange = "Little or none"` and no snow badge.
4. On a laptop the day chart stretched to the column's full width; capped at 560px.

Left as is (judgement calls): the "tap an hour / a day for details" hints stay as visible hints
rather than (i) text; the laptop layout's wide whitespace beside the hero.

## Decision history (moved from .claude/agents/weather.md 2026-12-15)

The weather agent's scope and contract notes as they stood before it became a short code map. Lines are verbatim; current rules live in the agent.

### Your scope (edit these)
- **More depth (owner, 2026-12-10):** the radar map plays the last hour (IEM NEXRAD frames,
  `action=radar-frames`, device fallback `fallbackRadarFrames`); 7-day rows open in place, one
  at a time, with rain/snow/ice amounts, a 24-hour chart and NWS's worded day/night forecast
  (`snapshot.days` / `gridHourly` from `_weather-grid.js`); the hero shows a "what's coming"
  precip line only when precip is likely in 24 h. Keep additions uncluttered — detail lives
  behind a tap. See WEATHER.md "More depth".
- **Alerts, hour details, radar preview, wind chill, weather elsewhere (owner, 2026-12-11):**
  NWS warnings push to the iPhone (`supabase/functions/weather-alerts`, every 10 min by
  pg_cron, through the `push` function; `live_weather_alerts` per person: level
  warnings/all/off + up to 5 places, current place rounded to ~1 km; `weather-alerts-sync.js`
  writes it only on change or daily). Settings: tools panel › Weather alerts on the Weather
  page. Hourly cells open in place (one at a time); the Radar card plays the last hour on a
  still mini map; frostbite guidance uses NWS's wind chill chart bands (30/10/5 min).
  Calendar day headings (month list, agenda, day view) and Explore trip cards show the
  forecast via `calendarWeatherChip` / `tripWeatherText` — cached snapshots, one fetch
  per place, never a loop. See WEATHER.md "Alerts and weather elsewhere".
- **Home place (owner, 2026-10-13):** Profile → Home stores its picked city as the saved place
  with `id: "home"`, always first in `state.weatherLocations`, so it's the fallback wherever the
  page/ticker/assistant use `saved[0]`. Shown as "Home" (`wxPlaceName`). The module also returns
  `searchWeatherLocations` for the Profile's city search. Removing it in Weather clears Home's
  coordinates; that's expected.
- **`weather-ui.js`** — the whole domain: the normalized service (`weatherRequest`,
  `getWeatherSnapshot`, `getCurrentConditions`, `searchWeatherLocations`), page
  rendering (`renderWeatherPage` + the `wx*` builders), handlers (`wireWeatherPage`,
  `runWeatherSearch`, `toggleWeatherProduct`), location logic
  (`setWeatherLocation`, `useCurrentWeatherLocation`, the refresh loop), and the
  lazy Leaflet **radar map** (`openWeatherRadarMap`). It's a dependency-injected
  factory: `createWeatherModule(deps)` returns
  `{ initWeatherPage, stopWeatherRefreshLoop, getCurrentConditions }`.
- **Pure logic modules (tested — extend with tests, don't rewrite):**
  `weather-cache.js` (TTL cache + in-flight de-dup), `weather-condition.js`
  (`conditionFor`/`conditionLabel`/`weatherEmphasis`), `weather-art.js`
  (`heroArtSvg`/`iconSvg`). Server side: `netlify/functions/weather.js`.
- **`app.js` (minimal, shared-glue only):** `showWeatherApp` (nav/router entry —
  mutates `activeAppArea`, mirrors every other `show*App`), the
  `createWeatherModule({...})` instantiation + destructure (above `render()`), and
  the shared `ensureLeaflet` loader. Touch these only when the module's public
  interface changes, and keep them thin.
- **Data:** `state.weatherLocations`, `state.weatherActiveLocationId` (JSONB config).
- **Where it lives:** **only from the bottom
  dock's weather ticker** — no menu entry in any view (owner, 2026-10-20) (`renderWeatherTicker`, one of `DOCK_SLIDES` in app.js; route
  `#weather` still works). The dock itself (colors `--dock-bg1/2`, `--dock-ink`, slides) is
  shared infra — flag changes to it. Travel Mode reads `getCurrentConditions()`.
### Module contract & shared touchpoints (preserve)
- `weather-ui.js` receives injected deps: `state`, `elements`, `persist`,
  `escapeHtml`, `canUseLocalBackend`, `getActiveAppArea`, `ensureLeaflet`. Don't
  reach for app.js globals from the module — add a dep to the injected object (and
  its call site in app.js) instead.
- **Cross-domain (do not break):** `getCurrentConditions()` is consumed by **Travel
  Mode** (`travelModeWeather` in app.js) to show a trip's current temperature — keep
  it in the returned interface with a stable shape. `ensureLeaflet` (the Leaflet CDN
  loader) is **shared infra in app.js**, also used by Travel Mode's map
  (`renderTravelMap`) — don't move or fork it; the module uses the injected copy.
- **No test coverage for the UI glue:** the 4 weather test files cover the pure
  logic modules (cache/condition/art/normalize), **not** `weather-ui.js`. Verify UI
  changes by hand (build + click-through) and say so.
- The refresh loop uses `setInterval` against the **weather API** (a Netlify
  function), not a Supabase table — that's fine; do NOT add short-cadence polling of
  Supabase tables (see CLAUDE.md).

- **Lock Screen weather widget (owner, 2026-12-05):** the dock ticker hands its place and reading to the iPhone widget through the injected `onCurrentWeather` (`widgetWeatherPayload` in weather-condition.js → app.js `saveWidgetWeather` → LivWidget plugin). The widget (`ios/App/LivWidget/LivWidget.swift`, `LivWeather`) refreshes from NWS itself between app visits. Keep the payload's shape in step with `StoredWeather` there.
