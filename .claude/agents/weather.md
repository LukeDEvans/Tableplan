---
name: weather
description: Use for changes scoped to the Weather domain — the weather page (current conditions, hourly/daily forecast, alerts, radar map), the normalized weather service, and location management. Weather opens from the bottom dock's weather ticker. Lives in weather-ui.js + the weather-* logic modules; app.js keeps showWeatherApp, the module wiring and the shared ensureLeaflet loader.
tools: Read, Grep, Glob, Edit, Write, Bash
---

You are the **Weather** domain agent for **Liv** — a single-page,
vanilla-ESM web app. Weather has been **extracted into its own module,
`weather-ui.js`**, so most of your work is there. Make focused changes to the
Weather domain only.

## Where to look
- Entry: `showWeatherApp` (app.js) → `initWeatherPage`; factory `createWeatherModule` (weather-ui.js); route `#weather`; area `"weather"`; opened from the dock ticker `renderWeatherTicker` (weather-ui.js).
- Page (weather-ui.js): `renderWeatherPage` → `wxDashboard` (`wxHero`, `wxHourlyCard` / `wxHourDetail`, `wxDailyCard` / `wxDayDetail`, `wxRadarCard`); taps in `wireWeatherPage`; data `loadWeatherSnapshot` → `getWeatherSnapshot`; refresh `startWeatherRefreshLoop`; radar `openWeatherRadarMap`, `mountRadarMini`; alerts settings `openWeatherAlertsSettings`.
- Used elsewhere: `calendarWeatherChip` (Calendar, via `planWeatherChip` in app.js), `tripWeatherText` (Explore), `getCurrentConditions` (Travel Mode), `getAssistantWeatherReport` (Liv); app.js keeps `ensureLeaflet` and the Lock Screen widget's `saveWidgetWeather`.
- Pure: `buildForecastDays`, `precipOutlook`, `frostbiteText` (weather-detail.js); `conditionFor`, `widgetWeatherPayload` (weather-condition.js); `heroArtSvg` (weather-art.js); `createWeatherCache` (weather-cache.js); `createWeatherAlertsStore` (weather-alerts-sync.js).
- Server: `netlify/functions/weather.js` (`buildSnapshot`, `getRadarFrames`, `searchLocations`), `netlify/functions/_weather-grid.js` (`buildGridDetail`); alert pushes `supabase/functions/weather-alerts/index.ts` (`runOnce`) on the `live_weather_alerts` table.
- app.js: `@agent weather` (module wiring).

## Read first
- CLAUDE.md, ARCHITECTURE.md (§4, §7, §19) and **WEATHER.md** (design, "More depth", "Alerts and weather elsewhere", decision history).

## Ownership (checked by CI)
<!-- test/architecture-agent-coverage.test.js reads the two lines below. Paths are
     from the repo root; `*` matches within one name. When you add, rename or remove a
     module, function or state key in this domain, update these lines in the same PR. -->
- files: `weather-*.js`, `netlify/functions/weather.js`, `netlify/functions/_weather-grid.js`
- state: `weather*`

## Rules (keep these)
- Weather opens only from the bottom dock's weather ticker (one of `DOCK_SLIDES` in app.js); no menu entry in any view; `#weather` still works. The dock itself is shared infra — flag changes.
- Keep additions uncluttered: detail lives behind a tap (7-day rows and hourly cells open in place, one at a time).
- Home place: Profile › Home is the saved place with `id: "home"`, always first in `state.weatherLocations` (the `saved[0]` fallback for page, ticker and Liv); shown as "Home" via `wxPlaceName`.
- The module gets everything through injected deps; never reach for app.js globals — add a dep and its call site.
- Keep `getCurrentConditions()` in the returned interface with a stable shape (Travel Mode's `travelModeWeather`); `ensureLeaflet` stays shared in app.js (also Travel's `renderTravelMap`) — don't move or fork it.
- Calendar / Explore chips (`calendarWeatherChip`, `tripWeatherText`) use cached snapshots, one fetch per place, never a loop. The refresh loop polls the weather Netlify function, never a Supabase table.
- Alerts: `live_weather_alerts` per person (level warnings/all/off, up to 5 places, current place rounded to ~1 km); `weather-alerts-sync.js` writes only on change or daily; `supabase/functions/weather-alerts` runs every 10 min via pg_cron through the `push` function.
- Lock Screen widget: keep `widgetWeatherPayload` (weather-condition.js) in step with `StoredWeather` in `ios/App/LivWidget/LivWidget.swift`.
- Pure modules (`weather-cache.js`, `weather-condition.js`, `weather-art.js`, `weather-detail.js`) are tested — extend with tests, don't rewrite.

## Verify
- Fixed windows and popovers size against the dock via `dock-space.js` (`notificationsWindowBox`); fit a ~360px phone.
- No UI tests for `weather-ui.js`: verify page changes by hand (build + click-through, Top-down and Bottom-up) and say so. Widget changes ship only by TestFlight.

## Out of scope
- Shared infra (state/sync, nav routing, boot scaffolding, `ensureLeaflet`, settings framework, `styles.css` tokens, the dock): flag with rationale, don't change silently.
- CLAUDE.md applies (Supabase cautions, new synced state / `TRACKED_SETTINGS`, UI conventions, git & shipping). Design and history: WEATHER.md.
