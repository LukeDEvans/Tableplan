// weather-ui.js — the Weather domain, extracted from app.js as a PURE STRUCTURAL
// MOVE (no behavior change). The normalized weather service (fetch + cache +
// selectors), the page rendering/handlers, and the lazy Leaflet radar map live
// here; app.js keeps only the thin nav entry `showWeatherApp` and calls into this
// module. The pure tested logic modules (weather-cache/condition/art) are imported
// directly and used unchanged — see WEATHER.md.
//
// Other modules must consume getWeatherSnapshot()/its selectors, never raw NOAA.
//
// Dependencies from the app shell are INJECTED via createWeatherModule(deps):
//   state              shared app-state object (state.weatherLocations, state.weatherActiveLocationId)
//   elements           shared DOM-refs object (elements.weatherPageInner, …)
//   persist            save the state
//   escapeHtml         HTML-escape helper
//   canUseLocalBackend true on localhost dev → hit /api/* instead of /.netlify/functions/*
//   getActiveAppArea   () => activeAppArea — lets loads/refresh bail when the user
//                      has left the Weather page, without importing the nav global
//   ensureLeaflet      SHARED Leaflet CDN loader — kept in app.js because Travel Mode's
//                      map (renderTravelMap) uses it too; injected here, not duplicated
//
// CROSS-DOMAIN: getCurrentConditions() is consumed by Travel Mode
// (travelModeWeather in app.js) to show a trip's current temperature; it is part of
// this module's returned interface for that reason. ensureLeaflet is shared with
// Travel Mode's map (see above).

import { createWeatherCache } from './weather-cache.js';
import { conditionFor, conditionLabel, weatherEmphasis, widgetWeatherPayload } from './weather-condition.js';
import { heroArtSvg, iconSvg } from './weather-art.js';
import { createWeatherAlertsStore, alertPlaces } from './weather-alerts-sync.js';
import { dateKey, amountLabel, dayAmountBadge, skyLabel, buildForecastDays, precipOutlook, radarFrameLabel, fallbackRadarFrames, coldOutlook, frostbiteText, hourDetail } from './weather-detail.js';
import { locationPermission, getDevicePosition } from './device-location.js';

export function createWeatherModule(deps) {
  const { state, elements, persist, escapeHtml, canUseLocalBackend, isNativeApp, getActiveAppArea, ensureLeaflet, onLocationChosen, onCurrentWeather, alertsConfig, showWeather } = deps;
  // Severe weather alerts on the iPhone: which places the server watches (WEATHER.md).
  const alertsStore = createWeatherAlertsStore({ config: () => alertsConfig?.() || null });

function weatherApiUrl(params) {
  const qs = new URLSearchParams(params).toString();
  if (canUseLocalBackend()) return `/api/weather?${qs}`;
  // The iOS app is served from capacitor://localhost (not http), so it needs the
  // relative path too — app.js's native fetch shim rewrites it to the deployed
  // site. Returning "" there made every search/forecast fetch the app's own HTML.
  if (window.location.protocol.startsWith("http") || isNativeApp?.()) return `/.netlify/functions/weather?${qs}`;
  return "";
}
const WEATHER_TTL = { snapshot: 12 * 60 * 1000, search: 10 * 60 * 1000, product: 12 * 60 * 1000 };
const weatherCache = createWeatherCache(); // TTL cache + in-flight de-dup (tested in weather-cache.test.js)
async function weatherRequest(params, ttl) {
  return weatherCache.request(JSON.stringify(params), ttl, async () => {
    // Bounded: a hung upstream shouldn't leave the page on "Loading…" forever.
    const signal = typeof globalThis.AbortSignal?.timeout === "function" ? globalThis.AbortSignal.timeout(15000) : undefined;
    const res = await fetch(weatherApiUrl(params), { signal });
    if (!res.ok) { const e = new Error(`weather ${res.status}`); e.status = res.status; try { e.body = await res.json(); } catch {} throw e; }
    return res.json();
  });
}
// Shared service (consumed by the page now; sailing/calendar/briefing later).
function snapshotParams(location) {
  const params = { action: "snapshot", lat: location.latitude, lon: location.longitude };
  if (location.label) params.label = location.label;
  if (location.timezone) params.timezone = location.timezone;
  return params;
}
async function getWeatherSnapshot(location, opts = {}) {
  const params = snapshotParams(location);
  try { return await weatherRequest(params, opts.maxAgeMs ?? WEATHER_TTL.snapshot); }
  catch (err) {
    const cached = weatherCache.peek(JSON.stringify(params)); // serve stale on upstream failure
    if (cached) return { ...cached, isStale: true, warnings: [...(cached.warnings || []), "Showing recently cached data."] };
    throw err;
  }
}
async function getCurrentConditions(location) { return (await getWeatherSnapshot(location)).current; }
async function getHourlyForecast(location) { return (await getWeatherSnapshot(location)).hourly; }
async function getDailyForecast(location) { return (await getWeatherSnapshot(location)).daily; }
async function getActiveAlerts(location) { return (await getWeatherSnapshot(location)).alerts; }
async function getWeatherProducts(location) { return (await getWeatherSnapshot(location)).products; }
async function getWeatherProductText(office, type) { return (await weatherRequest({ action: "product", office, type }, WEATHER_TTL.product)).product; }
async function searchWeatherLocations(query) { const q = String(query || "").trim(); if (q.length < 3) return []; return (await weatherRequest({ action: "search", q }, WEATHER_TTL.search)).results || []; }
function getMapLayerCatalog() { return []; } // Phase 2 (WMS GetCapabilities)

// ── Weather page state ────────────────────────────────────────────────────────
let weatherActiveLocation = null;   // WeatherLocation currently displayed
let weatherCurrentGeoLoc = null;    // session-only geolocation result (id "current")
let weatherSnapshot = null;
let weatherStatus = "idle";         // idle | loading | geolocating | ready | error
let weatherErrorMsg = "";
let weatherGenId = 0;               // cancels stale loads on location change / leave
let weatherRefreshTimer = null;
let weatherPickerOpen = false;
let weatherSearchResults = [];
let weatherSearchTimer = null;
let weatherSearchBusy = false;
let weatherSearchNote = "";        // "No matches" / failure line under the search box
let weatherSearchGen = 0;           // separate from weatherGenId so a search never cancels a snapshot load
const weatherExpanded = new Set();  // expanded disclosure section ids
let weatherOpenHour = null;         // the hourly cell opened for details (index), or null
const weatherProductText = new Map(); // `${office}:${type}` -> product | "loading" | "none"
let weatherWired = false;

// Current location is the default: with no place chosen (or "current" chosen)
// the page uses the device's location, asking permission if it hasn't been
// answered yet. A saved place the user picked wins.
function weatherWantsCurrentLocation() {
  const id = state.weatherActiveLocationId;
  return !id || id === "current" || !(state.weatherLocations || []).some((l) => l.id === id);
}

function initWeatherPage() {
  const saved = state.weatherLocations || [];
  const activeId = state.weatherActiveLocationId;
  const loc = saved.find((l) => l.id === activeId) || null;
  if (loc) setWeatherLocation(loc, { persistChoice: false });
  else if (weatherCurrentGeoLoc) setWeatherLocation(weatherCurrentGeoLoc, { persistChoice: false });
  else if (weatherActiveLocation) { renderWeatherPage(); loadWeatherSnapshot(); }
  else { weatherStatus = "idle"; renderWeatherPage(); useCurrentWeatherLocation({ fallbackToSaved: true }); }
  startWeatherRefreshLoop();
}

function currentGeoLoc(pos) {
  return { id: "current", label: "Current location", latitude: pos.latitude, longitude: pos.longitude, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, isCurrentLocation: true };
}

function setWeatherLocation(loc, { persistChoice = true } = {}) {
  weatherActiveLocation = loc;
  if (persistChoice) { state.weatherActiveLocationId = loc.id; persist(); onLocationChosen?.(); }
  weatherSnapshot = null;
  weatherPickerOpen = false;
  loadWeatherSnapshot();
}

async function loadWeatherSnapshot() {
  if (!weatherActiveLocation) { renderWeatherPage(); return; }
  const gen = ++weatherGenId;
  const hadSnapshot = !!weatherSnapshot;
  weatherStatus = hadSnapshot ? "ready" : "loading"; // keep old data visible while refreshing
  weatherErrorMsg = "";
  // Only paint the loading state when there's nothing on screen yet; a background
  // refresh of an existing snapshot re-renders once, after the fetch settles.
  if (!hadSnapshot) renderWeatherPage();
  try {
    const snap = await getWeatherSnapshot(weatherActiveLocation);
    if (gen !== weatherGenId || getActiveAppArea() !== "weather") return; // superseded / left page
    weatherSnapshot = snap;
    weatherStatus = "ready";
  } catch (err) {
    if (gen !== weatherGenId || getActiveAppArea() !== "weather") return;
    weatherErrorMsg = err?.body?.error || (err?.status === 404 ? "This location is outside NWS coverage (U.S. only)." : "Weather is unavailable right now.");
    weatherStatus = weatherSnapshot ? "ready" : "error";
  }
  renderWeatherPage();
}

// Use the device's location (native plugin in the iPhone app, the browser's
// geolocation elsewhere — see device-location.js). `fallbackToSaved`: when it
// can't be had (denied / no fix), show the first saved place instead of an empty page.
function useCurrentWeatherLocation({ fallbackToSaved = false } = {}) {
  weatherStatus = "geolocating"; weatherErrorMsg = ""; renderWeatherPage();
  getDevicePosition().then(
    (pos) => {
      weatherCurrentGeoLoc = currentGeoLoc(pos);
      if (state.weatherActiveLocationId !== "current") { state.weatherActiveLocationId = "current"; persist(); }
      onLocationChosen?.();
      setWeatherLocation(weatherCurrentGeoLoc, { persistChoice: false });
    },
    (err) => {
      const saved = state.weatherLocations || [];
      weatherErrorMsg = err?.denied
        ? (isNativeApp?.()
          ? "Location is off for Liv — turn it on in Settings → Privacy & Security → Location Services → Liv, or search for a place."
          : "Location permission denied — allow it in your browser's site settings, or search for a place.")
        : "Couldn't get your location — search for a place instead.";
      if (fallbackToSaved && !weatherSnapshot && saved.length) {
        setWeatherLocation(saved[0], { persistChoice: false });
        return;
      }
      weatherStatus = weatherSnapshot ? "ready" : "idle";
      weatherPickerOpen = !weatherSnapshot; // open the picker so they can act
      renderWeatherPage();
    },
  );
}

// "Location on by default, with the user's agreement": once per device, if the
// location permission hasn't been answered and the weather is meant to follow
// the device (no saved place picked), ask now — the system prompt is the
// agreement. A "no" is respected (never asked again here); the weather page's
// "Use current location" can still ask. Refreshes the dock's ticker on "yes".
const LOCATION_CONSENT_KEY = "live-location-consent-asked-v1";
async function ensureLocationConsent() {
  if (!weatherWantsCurrentLocation()) return;
  try { if (localStorage.getItem(LOCATION_CONSENT_KEY)) return; } catch { return; }
  const perm = await locationPermission();
  if (perm !== "prompt") return; // already granted (the ticker uses it) or refused
  try { localStorage.setItem(LOCATION_CONSENT_KEY, new Date().toISOString()); } catch { /* storage blocked */ }
  try {
    weatherCurrentGeoLoc = currentGeoLoc(await getDevicePosition());
    onLocationChosen?.();
  } catch { /* declined or no fix — the ticker keeps its "choose a location" state */ }
}

function startWeatherRefreshLoop() {
  stopWeatherRefreshLoop();
  // Foreground-only refresh; paused when the tab is hidden or the user leaves.
  weatherRefreshTimer = setInterval(() => {
    if (getActiveAppArea() !== "weather" || document.hidden || !weatherActiveLocation) return;
    // Don't re-render out from under the user: a refresh rebuilds the page's
    // innerHTML, which wipes the location-search box and its focus.
    if (weatherPickerOpen) return;
    const active = document.activeElement;
    if (active && active !== document.body && elements.weatherPageInner?.contains(active)) return;
    loadWeatherSnapshot();
  }, 90 * 1000);
}
function stopWeatherRefreshLoop() { if (weatherRefreshTimer) { clearInterval(weatherRefreshTimer); weatherRefreshTimer = null; } if (radarMini) clearTimeout(radarMini.timer); }

// ── Formatting helpers ──────────────────────────────────────────────────────
function wxFmt(iso, tz, opts) { try { return new Date(iso).toLocaleString("en-US", { timeZone: tz, ...opts }); } catch { return ""; } }
function wxHourLabel(iso, tz) { return wxFmt(iso, tz, { hour: "numeric" }); }
function wxWeekday(iso, tz) { return wxFmt(iso, tz, { weekday: "short" }); }
function wxClock(iso, tz) { return wxFmt(iso, tz, { hour: "numeric", minute: "2-digit" }); }
function wxTempStr(n) { return n == null ? "—" : `${Math.round(n)}°`; }
function wxNum(n, suffix = "") { return n == null ? "—" : `${n}${suffix}`; }
function wxAgo(iso) { const m = Math.round((Date.now() - new Date(iso)) / 60000); if (!isFinite(m)) return ""; if (m < 1) return "just now"; if (m < 60) return `${m} min ago`; const h = Math.round(m / 60); return `${h} hr ago`; }
function wxUvLabel(uv) { if (uv == null) return "—"; const c = uv < 3 ? "Low" : uv < 6 ? "Moderate" : uv < 8 ? "High" : uv < 11 ? "Very high" : "Extreme"; return `${uv} · ${c}`; }
function wxAqiLabel(aqi) { if (aqi == null) return "—"; const c = aqi <= 50 ? "Good" : aqi <= 100 ? "Moderate" : aqi <= 150 ? "Unhealthy (sensitive)" : aqi <= 200 ? "Unhealthy" : aqi <= 300 ? "Very unhealthy" : "Hazardous"; return `${aqi} · ${c}`; }
const WX_SEVERITY_CLASS = { Extreme: "wx-sev-extreme", Severe: "wx-sev-severe", Moderate: "wx-sev-moderate", Minor: "wx-sev-minor" };

// ── Render ──────────────────────────────────────────────────────────────────
function renderWeatherPage() {
  const el = elements.weatherPageInner;
  if (!el) return;
  wireWeatherPage();
  const loc = weatherActiveLocation;
  const s = weatherSnapshot;
  const tz = s?.location?.timezone || loc?.timezone || "America/New_York";
  const label = s?.location?.label || loc?.label || "Weather";
  const updated = s ? `Updated ${wxAgo(s.fetchedAt)}` : "";
  // The "+" next to the city adds the shown place to the saved list. Hidden once
  // it's saved (or for the live "current" location, which isn't a saved place).
  const savedLocs = state.weatherLocations || [];
  const canSaveActive = !!(loc && loc.id !== "current" && !savedLocs.some((l) => l.id === loc.id));
  const header = `
    <div class="wx-header">
      <div class="wx-header-loc">
        <button class="wx-location-btn" type="button" data-wx-action="toggle-picker" aria-expanded="${weatherPickerOpen}">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>
          <span class="wx-location-name">${escapeHtml(label)}</span>
          <span class="wx-caret">▾</span>
        </button>
        ${canSaveActive ? `<button class="wx-add-btn" type="button" data-wx-action="save-current" title="Add ${escapeHtml(wxShortLoc(label))} to your weather page" aria-label="Add ${escapeHtml(wxShortLoc(label))} to your weather page">+</button>` : ""}
      </div>
      <div class="wx-updated">${s?.isStale ? `<span class="wx-stale">Stale</span> ` : ""}${escapeHtml(updated)}</div>
    </div>`;

  let body;
  if (weatherStatus === "geolocating") body = `<div class="wx-skeleton">Finding your location…</div>`;
  else if (!loc) body = wxEmptyState();
  else if (weatherStatus === "error" && !s) body = `<div class="wx-error">${escapeHtml(weatherErrorMsg || "Weather unavailable.")}</div>`;
  else if (!s) body = `<div class="wx-skeleton">Loading weather…</div>`;
  else body = wxDashboard(s, tz);

  el.innerHTML = header
    + (loc ? wxLocationRail() : "")
    + (weatherPickerOpen ? wxPicker() : "")
    + (weatherErrorMsg && s ? `<div class="wx-inline-warn">${escapeHtml(weatherErrorMsg)}</div>` : "")
    + body;
  if (typeof el.querySelector !== "function") return; // (unit tests' stub page)
  if (s && body.includes("wx-radar-mini-slot")) mountRadarMini(s);
  if (s && pendingScrollDay) {
    const row = el.querySelector(`.wx-day[data-id="day:${CSS.escape(pendingScrollDay)}"]`);
    pendingScrollDay = null;
    row?.scrollIntoView({ block: "start", behavior: "smooth" });
  }
}

function wxShortLoc(label) { return String(label || "").split(",")[0].trim() || "Location"; }
// The saved place with id "home" is Home from the Profile (always first in the list,
// so it's also the fallback when the device's location can't be had).
function wxPlaceName(l, { short = false } = {}) {
  if (l?.id === "home") return short ? "Home" : `Home · ${l.label}`;
  return short ? wxShortLoc(l?.label) : String(l?.label || "");
}

function wxLocationRail() {
  // Just the saved cities (quick-switch). "Current" moved to the search picker
  // ("Use my location"); adding a place is the "+" beside the city name.
  const saved = state.weatherLocations || [];
  if (!saved.length) return "";
  const active = weatherActiveLocation;
  const chips = saved.map((l) => `<button class="wx-loc" type="button" data-wx-action="select-saved" data-id="${escapeHtml(l.id)}" aria-current="${active && active.id === l.id ? "true" : "false"}">${escapeHtml(wxPlaceName(l, { short: true }))}</button>`);
  return `<div class="wx-locrail" role="group" aria-label="Saved locations">${chips.join("")}</div>`;
}

function wxEmptyState() {
  return `
    <div class="wx-empty">
      <p>See current conditions, forecasts, and alerts for any U.S. location.</p>
      <button class="primary-btn" type="button" data-wx-action="use-current">Use my location</button>
      <button class="secondary-btn" type="button" data-wx-action="toggle-picker">Search a place</button>
    </div>`;
}

function wxPicker() {
  const saved = state.weatherLocations || [];
  const savedHtml = saved.length ? saved.map((l) => `
    <div class="wx-saved-row">
      <button class="wx-saved-pick" type="button" data-wx-action="select-saved" data-id="${escapeHtml(l.id)}">${escapeHtml(wxPlaceName(l))}</button>
      <button class="icon-btn wx-saved-remove" type="button" data-wx-action="remove-saved" data-id="${escapeHtml(l.id)}" aria-label="Remove ${escapeHtml(l.label)}">&times;</button>
    </div>`).join("") : `<div class="wx-picker-empty">No saved locations yet.</div>`;
  const results = weatherSearchResults.map((r) => `
    <button class="wx-search-result" type="button" data-wx-action="select-result" data-id="${escapeHtml(r.id)}">${escapeHtml(r.label)}</button>`).join("");
  const canSave = weatherActiveLocation && weatherActiveLocation.id !== "current" && !saved.some((l) => l.id === weatherActiveLocation.id);
  return `
    <div class="wx-picker">
      <button class="wx-picker-current" type="button" data-wx-action="use-current">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg> Use my location
      </button>
      <div class="wx-search-wrap">
        <input type="search" class="wx-search-input" id="wxSearchInput" placeholder="Search a U.S. city…" autocomplete="off" value="" />
        ${weatherSearchBusy ? `<span class="wx-search-busy">…</span>` : ""}
      </div>
      ${results ? `<div class="wx-search-results">${results}</div>` : weatherSearchNote ? `<div class="wx-picker-empty">${escapeHtml(weatherSearchNote)}</div>` : ""}
      <div class="wx-picker-label">Saved</div>
      ${savedHtml}
      ${canSave ? `<button class="secondary-btn wx-save-current" type="button" data-wx-action="save-current">+ Save “${escapeHtml(weatherActiveLocation.label)}”</button>` : ""}
      <div class="wx-attribution">Search by Open-Meteo / GeoNames · Weather by NWS/NOAA</div>
    </div>`;
}

function wxAlertCard(a) {
  const cls = WX_SEVERITY_CLASS[a.severity] || "wx-sev-minor";
  const open = weatherExpanded.has(`alert:${a.id}`);
  const tz = weatherActiveLocation?.timezone || "America/New_York";
  const until = a.expires ? `until ${wxClock(a.expires, tz)}` : "";
  const meta = [a.affectedArea, a.urgency, a.certainty].filter((x) => x && x !== "Unknown").join(" · ");
  return `
    <div class="wx-alert ${cls}">
      <button class="wx-alert-head" type="button" data-wx-action="toggle" data-id="alert:${escapeHtml(a.id)}" aria-expanded="${open}">
        <span class="wx-alert-sev">${escapeHtml(a.severity === "Unknown" ? "Advisory" : a.severity)}</span>
        <span class="wx-alert-event">${escapeHtml(a.event)}</span>
        ${until ? `<span class="wx-alert-meta">${escapeHtml(until)}</span>` : ""}
        <span class="wx-caret" aria-hidden="true">${open ? "▴" : "▾"}</span>
      </button>
      ${open ? `<div class="wx-alert-body">
        ${meta ? `<div class="wx-alert-area">${escapeHtml(meta)}</div>` : ""}
        ${a.headline ? `<div class="wx-alert-headline">${escapeHtml(a.headline)}</div>` : ""}
        <div class="wx-alert-desc">${escapeHtml(a.description || "")}</div>
        ${a.instructions ? `<div class="wx-alert-instr"><b>What to do:</b> ${escapeHtml(a.instructions)}</div>` : ""}
      </div>` : ""}
    </div>`;
}

function wxDashboard(s, tz) {
  const c = s.current || {};
  const nowHour = (s.hourly || [])[0] || {};
  // Prefer the real station observation for the hero condition (so the artwork
  // matches the shown label); fall back to the current forecast hour's icon.
  const hasObs = !!c.description && !c.provenance?.isForecastDerived;
  const cond = conditionFor(hasObs
    ? { description: c.description, sunrise: c.sunrise, sunset: c.sunset, at: c.provenance?.observedAt || s.fetchedAt }
    : { icon: nowHour.icon, shortForecast: nowHour.description, isDaytime: nowHour.isDaytime, sunrise: c.sunrise, sunset: c.sunset, at: s.fetchedAt });
  const emphasis = weatherEmphasis({ conditionKey: cond.key, alerts: s.alerts || [] });
  const alertsHtml = (s.alerts || []).length ? `<div class="wx-alerts">${s.alerts.map(wxAlertCard).join("")}</div>` : "";
  return `
    ${alertsHtml}
    <div class="wx-grid" data-emphasis="${emphasis}">
      ${wxHero(s, c, cond)}
      ${wxHourlyCard(s, tz)}
      <div class="wx-col">
        ${wxDailyCard(s, tz)}
        ${wxRadarCard(s)}
      </div>
      <div class="wx-col">
        ${wxDetailGroups(s, c, tz)}
        ${wxTrendCard(s, tz)}
        ${wxFeedCard(s)}
      </div>
    </div>`;
}

// clear/partly day = open sky (default); cloud/precip day = muted; night/severe = dark.
function wxHeroMood(cond) {
  if (!cond.isDay) return "mood-night";
  if (["thunderstorm", "heavy-rain", "heavy-snow"].includes(cond.key)) return "mood-storm";
  if (["cloudy", "overcast", "rain", "snow", "sleet", "fog", "haze", "wind"].includes(cond.key)) return "mood-cloud";
  return "";
}

function wxHero(s, c, cond) {
  const prov = c.provenance || {};
  const obs = prov.isForecastDerived
    ? "Forecast data — no recent station observation"
    : `${escapeHtml(prov.stationName || prov.stationId || "Nearby station")}${prov.stationDistanceMiles != null ? ` · ${prov.stationDistanceMiles} mi` : ""}${prov.observedAt ? ` · ${escapeHtml(wxAgo(prov.observedAt))}` : ""}`;
  const today = s.daily?.[0];
  const condLabel = c.description || today?.description || conditionLabel(cond.key, cond.isDay);
  // After dark NWS's first period is "Tonight", so the first daytime period is
  // tomorrow — omit the high rather than show tomorrow's as today's.
  const hi = today?.isDaytime ? today.temperatureF : null;
  const lo = s.daily?.find((d) => !d.isDaytime)?.temperatureF;
  const hilo = [hi != null ? `↑ ${Math.round(hi)}°` : "", lo != null ? `↓ ${Math.round(lo)}°` : ""].filter(Boolean).join("  ");
  const summary = today?.detailedForecast || today?.description || "";
  const outlook = precipOutlook(s, s.location?.timezone || "America/New_York");
  const cold = coldOutlook(s, s.location?.timezone || "America/New_York");
  const chips = [
    c.windMph != null ? `🍃 ${c.windMph} mph ${c.windDirectionCardinal || ""}`.trim() : "",
    c.humidityPercent != null ? `💧 ${c.humidityPercent}%` : "",
    c.uvIndex != null ? `☀︎ UV ${wxUvLabel(c.uvIndex)}` : "",
    c.visibilityMiles != null ? `🌫 ${c.visibilityMiles} mi` : "",
  ].filter(Boolean).map((t) => `<span class="wx-chip">${escapeHtml(t)}</span>`).join("");
  return `
    <section class="wx-card wx-hero wx-span ${wxHeroMood(cond)}">
      ${heroArtSvg(cond.key, cond.isDay)}
      <div class="wx-hero-inner">
        <div class="wx-hero-obs">${obs}</div>
        <div class="wx-temp">${c.temperatureF != null ? Math.round(c.temperatureF) : "—"}<sup>°F</sup></div>
        <div class="wx-hero-cond">${escapeHtml(condLabel)}</div>
        <div class="wx-hero-feels">Feels like ${wxTempStr(c.apparentTemperatureF)}</div>
        ${cold ? `<div class="wx-hero-outlook is-cold">❄ ${escapeHtml(cold.text)}</div>` : ""}
        ${outlook ? `<div class="wx-hero-outlook is-${escapeHtml(outlook.kind.toLowerCase().replace(/\s+/g, "-"))}">${escapeHtml(outlook.text)}</div>` : ""}
        ${hilo || summary ? `<div class="wx-hero-hilo">${escapeHtml(hilo)}${hilo && summary ? "  ·  " : ""}${escapeHtml(summary)}</div>` : ""}
        ${chips ? `<div class="wx-hero-chips">${chips}</div>` : ""}
      </div>
    </section>`;
}

function wxHourlyCard(s, tz) {
  const hours = (s.hourly || []).slice(0, 24);
  if (!hours.length) return "";
  if (weatherOpenHour != null && weatherOpenHour >= hours.length) weatherOpenHour = null;
  const cells = hours.map((h, i) => {
    const cond = conditionFor({ icon: h.icon, shortForecast: h.description, isDaytime: h.isDaytime });
    const pop = h.precipProbabilityPercent;
    const wind = [h.windDirectionCardinal, h.windMph].filter((v) => v != null && v !== "").join(" ");
    const open = weatherOpenHour === i;
    return `
      <button type="button" class="wx-hour${i === 0 ? " is-now" : ""}${open ? " is-open" : ""}" role="listitem" data-wx-action="toggle-hour" data-i="${i}" aria-expanded="${open}" aria-label="${escapeHtml(i === 0 ? "Now" : wxHourLabel(h.startTime, tz))} details">
        <span class="wx-hour-hh">${i === 0 ? "Now" : escapeHtml(wxHourLabel(h.startTime, tz))}</span>
        ${iconSvg(cond.key, cond.isDay)}
        <span class="wx-hour-temp">${wxTempStr(h.temperatureF)}</span>
        <span class="wx-hour-pop${pop ? "" : " is-zero"}">💧${pop || 0}%</span>
        <span class="wx-hour-wd">${escapeHtml(wind)}</span>
      </button>`;
  }).join("");
  return `
    <section class="wx-card wx-span">
      <div class="wx-card-hd"><h3>Hourly</h3><span class="wx-sub">tap an hour for details</span></div>
      <div class="wx-rail" role="list" aria-label="Hourly forecast">${cells}</div>
      ${weatherOpenHour != null ? wxHourDetail(s, weatherOpenHour, tz) : ""}
    </section>`;
}

// One hour, opened under the rail: the numbers the cell has no room for.
function wxHourDetail(s, i, tz) {
  const d = hourDetail(s, i);
  if (!d) return "";
  const tile = (k, v) => (v ? `<div class="wx-dd-tile"><span class="wx-dd-k">${escapeHtml(k)}</span><span class="wx-dd-v">${escapeHtml(v)}</span></div>` : "");
  const amount = d.snowIn > 0 ? amountLabel(d.snowIn, { snow: true }) : d.rainIn > 0 ? amountLabel(d.rainIn) : null;
  const wind = d.windMph != null ? `${d.windDir ? d.windDir + " " : ""}${d.windMph} mph` : null;
  const frost = frostbiteText(d.feelsF);
  const when = i === 0 ? "Now" : `${wxWeekday(d.time, tz)} ${wxHourLabel(d.time, tz)}`;
  return `
    <div class="wx-hourdetail" aria-live="polite">
      <div class="wx-hd-head"><span class="wx-hd-when">${escapeHtml(when)}</span><span class="wx-hd-desc">${escapeHtml(d.description)}</span></div>
      <div class="wx-dd-tiles">
        ${tile("Temp", wxTempStr(d.tempF))}
        ${tile("Feels like", d.feelsF != null ? wxTempStr(d.feelsF) : null)}
        ${tile("Chance", d.pop != null ? `${d.pop}%` : null)}
        ${tile(d.snowIn > 0 ? "Snow" : "Rain", amount)}
        ${tile("Wind", wind)}
        ${tile("Gusts", d.gustMph != null && (d.windMph == null || d.gustMph > d.windMph) ? `${d.gustMph} mph` : null)}
        ${tile("Humidity", d.humidity != null ? `${d.humidity}%` : null)}
        ${tile("Dew point", d.dewPointF != null ? wxTempStr(d.dewPointF) : null)}
        ${tile("Sky", d.sky != null ? skyLabel(d.sky) : null)}
      </div>
      ${frost ? `<div class="wx-dd-frost">❄ ${escapeHtml(frost)}</div>` : ""}
    </div>`;
}

// Fold NWS day/night periods into calendar days with a high, low, pop, and condition.
function wxFoldDaily(periods, tz) {
  const keyOf = (iso) => dateKey(iso, tz);
  const order = [];
  const byKey = new Map();
  for (const p of periods || []) {
    if (!p?.startTime) continue;
    const k = keyOf(p.startTime);
    if (!byKey.has(k)) { byKey.set(k, { key: k, periods: [] }); order.push(k); }
    byKey.get(k).periods.push(p);
  }
  const todayKey = keyOf(new Date().toISOString());
  return order.map((k) => {
    const g = byKey.get(k);
    const day = g.periods.find((p) => p.isDaytime);
    const night = g.periods.find((p) => !p.isDaytime);
    const temps = g.periods.map((p) => p.temperatureF).filter((v) => v != null);
    const hi = day ? day.temperatureF : (temps.length ? Math.max(...temps) : null);
    const lo = night ? night.temperatureF : (temps.length ? Math.min(...temps) : null);
    const pop = Math.max(0, ...g.periods.map((p) => p.precipProbabilityPercent || 0));
    const src = day || night || g.periods[0];
    const cond = conditionFor({ icon: src.icon, shortForecast: src.description, isDaytime: true });
    const name = k === todayKey ? "Today" : (() => { try { return new Date(g.periods[0].startTime).toLocaleDateString("en-US", { timeZone: tz, weekday: "short" }); } catch { return g.periods[0].name; } })();
    return { key: k, name, hi, lo, pop, cond };
  });
}

function wxDailyCard(s, tz) {
  const days = wxFoldDaily(s.daily || [], tz).slice(0, 7);
  if (!days.length) return "";
  const details = new Map(buildForecastDays(s, tz).map((d) => [d.key, d]));
  const los = days.map((d) => d.lo).filter((v) => v != null);
  const his = days.map((d) => d.hi).filter((v) => v != null);
  const min = los.length ? Math.min(...los) : 0;
  const max = his.length ? Math.max(...his) : 1;
  const span = Math.max(1, max - min);
  const rows = days.map((d) => {
    const L = d.lo != null ? ((d.lo - min) / span) * 100 : 0;
    const W = (d.lo != null && d.hi != null) ? ((d.hi - d.lo) / span) * 100 : 100;
    const detail = details.get(d.key);
    const badge = dayAmountBadge(detail);
    const id = `day:${d.key}`;
    const open = weatherExpanded.has(id);
    return `
      <div class="wx-dayrow${open ? " is-open" : ""}">
        <button class="wx-day" type="button" data-wx-action="toggle-day" data-id="${escapeHtml(id)}" aria-expanded="${open}" aria-label="${escapeHtml(d.name)} forecast details">
          <span class="wx-day-name">${escapeHtml(d.name)}</span>
          ${iconSvg(d.cond.key, d.cond.isDay)}
          <span class="wx-day-pops">
            <span class="wx-day-pop${d.pop ? "" : " is-zero"}">💧${d.pop}%</span>
            ${badge ? `<span class="wx-day-amt is-${badge.kind}">${badge.kind === "snow" ? "❄" : ""}${escapeHtml(badge.text)}</span>` : ""}
          </span>
          <div class="wx-rangewrap">
            <span class="wx-day-lo">${d.lo != null ? Math.round(d.lo) + "°" : "—"}</span>
            <div class="wx-range"><div class="wx-range-seg" style="left:${L.toFixed(1)}%;width:${Math.max(W, 6).toFixed(1)}%"></div></div>
            <span class="wx-day-hi">${d.hi != null ? Math.round(d.hi) + "°" : "—"}</span>
          </div>
        </button>
        ${open && detail ? wxDayDetail(detail, d, tz) : ""}
      </div>`;
  }).join("");
  return `
    <section class="wx-card">
      <div class="wx-card-hd"><h3>7-Day Forecast</h3><span class="wx-sub">tap a day for details</span></div>
      <div class="wx-daily">${rows}</div>
    </section>`;
}

// One forecast day, opened in place: the amounts first (what the owner asked for),
// then NWS's own words for day and night, a 24-hour chart, and the rest.
function wxDayDetail(det, d, tz) {
  const tiles = [];
  const snowText = det.snowRange || amountLabel(det.snowIn, { snow: true });
  const rainText = amountLabel(det.rainIn);
  const iceText = amountLabel(det.iceIn);
  const hasGrid = det.rainIn != null || det.snowIn != null;
  tiles.push(["Chance", `${d.pop || 0}%`]);
  if (hasGrid && (rainText || !snowText)) tiles.push(["Rain", rainText || "None"]);
  if (snowText) tiles.push(["Snow", snowText]);
  if (iceText) tiles.push(["Ice", iceText]);
  if (det.thunderMax >= 20) tiles.push(["Thunder", `${det.thunderMax}%`]);
  const tileHtml = tiles.map(([k, v]) => `<div class="wx-dd-tile"><span class="wx-dd-k">${escapeHtml(k)}</span><span class="wx-dd-v">${escapeHtml(v)}</span></div>`).join("");
  const words = [det.dayPeriod, det.nightPeriod].filter(Boolean).map((p) => `
    <div class="wx-dd-words"><span class="wx-dd-when">${escapeHtml(p.isDaytime ? "Day" : "Night")}</span><p>${escapeHtml(p.detailedForecast || p.description || "")}</p></div>`).join("");
  const kv = (k, v) => (v ? `<div class="wx-kv"><span class="wx-k">${escapeHtml(k)}</span><span class="wx-v">${escapeHtml(v)}</span></div>` : "");
  const range = (a, b, unit) => (a == null || b == null ? null : a === b ? `${a}${unit}` : `${a}–${b}${unit}`);
  const wind = det.windMax != null ? `Up to ${det.windMax} mph${det.gustMax != null && det.gustMax > det.windMax ? `, gusts ${det.gustMax}` : ""}` : null;
  const frost = frostbiteText(det.feelsMin);
  const stats = kv("Feels like", range(det.feelsMin, det.feelsMax, "°"))
    + (frost ? `<div class="wx-dd-frost">❄ ${escapeHtml(frost)} at the coldest</div>` : "")
    + kv("Wind", wind)
    + kv("Humidity", range(det.humidityMin, det.humidityMax, "%"))
    + kv("Sky", det.skyAvg != null ? `${skyLabel(det.skyAvg)} (${det.skyAvg}% cloud)` : null);
  return `
    <div class="wx-daydetail">
      <div class="wx-dd-tiles">${tileHtml}</div>
      ${wxDayChart(det, tz)}
      ${words}
      ${stats ? `<div class="wx-dd-stats">${stats}</div>` : ""}
      ${hasGrid ? `<div class="wx-g-note">Amounts are NWS forecast totals for the whole day</div>` : ""}
    </div>`;
}

// 24-hour temperature line over precipitation bars for one day. Bars show the
// hour's amount when any is forecast, otherwise its chance.
function wxDayChart(det, tz) {
  const hrs = det.hours || [];
  const temps = hrs.map((h) => h.tempF);
  const valid = temps.filter((v) => v != null);
  if (valid.length < 4) return "";
  const W = 320, H = 140, pad = 16, n = hrs.length;
  const xs = (i) => pad + (i * (W - 2 * pad)) / Math.max(1, n - 1);
  const tmin = Math.min(...valid) - 2, tmax = Math.max(...valid) + 2;
  const base = H - 24, top = 26;
  const ys = (v) => base - ((v - tmin) / Math.max(1, tmax - tmin)) * (base - top);
  const amt = hrs.map((h) => (h.snowIn || 0) / 10 + (h.rainIn || 0)); // snow ≈ 10:1 for bar height
  const maxAmt = Math.max(0.1, ...amt);
  const useAmt = amt.some((a) => a > 0);
  const bw = Math.max(3, (W - 2 * pad) / Math.max(1, n) - 2);
  const bars = hrs.map((h, i) => {
    const frac = useAmt ? amt[i] / maxAmt : (h.pop || 0) / 100;
    if (!(frac > 0)) return "";
    const bh = frac * (base - top);
    const snowy = (h.snowIn || 0) > 0;
    return `<rect x="${(xs(i) - bw / 2).toFixed(1)}" y="${(base - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="1.5" fill="${snowy ? "var(--muted)" : "var(--window-border)"}" opacity="${snowy ? 0.35 : 0.28}"/>`;
  }).join("");
  const pts = temps.map((v, i) => (v == null ? null : `${xs(i).toFixed(1)},${ys(v).toFixed(1)}`)).filter(Boolean).join(" ");
  const hiI = temps.indexOf(Math.max(...valid)), loI = temps.indexOf(Math.min(...valid));
  // High/low labels: larger, in ink, with a halo so they read over the line and bars.
  const anchor = (i) => (xs(i) < pad + 14 ? "start" : xs(i) > W - pad - 14 ? "end" : "middle");
  const mark = (i, below) => (i < 0 ? "" : `<circle cx="${xs(i).toFixed(1)}" cy="${ys(temps[i]).toFixed(1)}" r="3.5" fill="var(--tomato)" stroke="var(--surface)" stroke-width="1.5"/><text class="wx-t-temp" x="${xs(i).toFixed(1)}" y="${(ys(temps[i]) + (below ? 17 : -9)).toFixed(1)}" text-anchor="${anchor(i)}">${Math.round(temps[i])}°</text>`);
  const ticks = hrs.map((h, i) => {
    const hr = Number(new Date(h.time).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" })) % 24;
    if (hr % 6) return "";
    const label = hr === 0 ? "12a" : hr === 12 ? "12p" : hr < 12 ? `${hr}a` : `${hr - 12}p`;
    return `<text class="wx-t-hour" x="${xs(i).toFixed(1)}" y="${H - 6}" text-anchor="${anchor(i)}">${label}</text>`;
  }).join("");
  return `
    <div class="wx-dd-chart">
      <svg class="wx-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Hour-by-hour temperature and ${useAmt ? "precipitation amounts" : "precipitation chance"}">
        ${bars}<polyline points="${pts}" fill="none" stroke="var(--tomato)" stroke-width="2.2" stroke-linejoin="round"/>${mark(hiI)}${loI !== hiI ? mark(loI, ys(temps[loI]) < base - 24) : ""}${ticks}
      </svg>
      <div class="wx-chart-legend"><span class="wx-k"><span class="wx-sw" style="background:var(--tomato)"></span>Temp</span><span class="wx-k"><span class="wx-sw" style="background:var(--window-border);opacity:0.4;height:8px;width:8px"></span>${useAmt ? "Rain/snow amount" : "Chance of precip"}</span></div>
    </div>`;
}

// Sun position along a dawn→dusk arc (dot only; decorative).
function wxSunArc(c) {
  if (!c.sunrise || !c.sunset) return "";
  const rise = +new Date(c.sunrise), set = +new Date(c.sunset), now = Date.now();
  const frac = Math.max(0, Math.min(1, (now - rise) / Math.max(1, set - rise)));
  const x = 60 - 52 * Math.cos(frac * Math.PI);
  const y = 52 - 40 * Math.sin(frac * Math.PI);
  const up = now >= rise && now <= set;
  return `<svg class="wx-arc" viewBox="0 0 120 56" role="img" aria-hidden="true">
    <path d="M8 52 A52 40 0 0 1 112 52" fill="none" stroke="var(--line)" stroke-width="2.5" stroke-dasharray="3 5"/>
    <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5" fill="${up ? "var(--sun,#f1b24e)" : "var(--muted)"}"/></svg>`;
}

function wxDetailGroups(s, c, tz) {
  const deg = c.windDirectionDegrees;
  const dial = `<svg class="wx-dial" viewBox="0 0 100 100" role="img" aria-hidden="true">
    <circle cx="50" cy="50" r="42" fill="none" stroke="var(--line)" stroke-width="2"/>
    <g fill="var(--muted)" font-size="9" font-weight="700"><text x="50" y="14" text-anchor="middle">N</text><text x="88" y="53" text-anchor="middle">E</text><text x="50" y="94" text-anchor="middle">S</text><text x="12" y="53" text-anchor="middle">W</text></g>
    ${deg != null ? `<g transform="rotate(${Math.round(deg)} 50 50)"><path d="M50 20 L44 54 L50 48 L56 54 Z" fill="var(--accent)"/></g>` : ""}
    <circle cx="50" cy="50" r="4" fill="var(--accent-dark)"/></svg>`;
  const g = (title, inner) => `<div class="wx-g"><h4>${title}</h4>${inner}</div>`;
  const kv = (k, v) => `<div class="wx-kv"><span class="wx-k">${escapeHtml(k)}</span><span class="wx-v">${escapeHtml(String(v))}</span></div>`;
  return `
    <div class="wx-groups">
      ${g("🍃 Wind", dial
        + kv("Wind", c.windMph != null ? `${c.windMph} mph ${c.windDirectionCardinal || ""}`.trim() : "—")
        + kv("Gusts", c.windGustMph != null ? `${c.windGustMph} mph` : "—"))}
      ${g("💧 Comfort", kv("Feels like", wxTempStr(c.apparentTemperatureF))
        + kv("Humidity", wxNum(c.humidityPercent, "%"))
        + kv("Dew point", wxTempStr(c.dewPointF))
        + kv("Pressure", c.pressureInHg != null ? `${c.pressureInHg}"` : "—"))}
      ${g("☀︎ Sun & Sky", wxSunArc(c)
        + kv("Sunrise", c.sunrise ? wxClock(c.sunrise, tz) : "—")
        + kv("Sunset", c.sunset ? wxClock(c.sunset, tz) : "—")
        + kv("Visibility", c.visibilityMiles != null ? `${c.visibilityMiles} mi` : "—"))}
      ${g("🌫 Air", kv("UV index", wxUvLabel(c.uvIndex))
        + kv("Air quality", wxAqiLabel(c.airQualityIndex))
        + kv("Precip (1h)", c.precipitationInches != null ? `${c.precipitationInches}"` : "—")
        + (c.uvAqiProvenance ? `<div class="wx-g-note">UV &amp; air quality via Open-Meteo</div>` : ""))}
    </div>`;
}

function wxTrendCard(s, tz) {
  const hrs = (s.hourly || []).slice(0, 12);
  const temps = hrs.map((h) => h.temperatureF);
  if (temps.filter((v) => v != null).length < 3) return "";
  const P = hrs.map((h) => h.precipProbabilityPercent || 0);
  const W = 320, H = 140, pad = 16, n = hrs.length;
  const xs = (i) => pad + (i * (W - 2 * pad)) / (n - 1);
  const valid = temps.filter((v) => v != null);
  const tmin = Math.min(...valid) - 3, tmax = Math.max(...valid) + 3;
  const ys = (v) => H - 24 - ((v - tmin) / Math.max(1, tmax - tmin)) * (H - 50);
  const bars = P.map((p, i) => { if (!p) return ""; const bh = (p / 100) * (H - 44); return `<rect x="${(xs(i) - 6).toFixed(1)}" y="${(H - 24 - bh).toFixed(1)}" width="12" height="${bh.toFixed(1)}" rx="2" fill="var(--window-border)" opacity="0.2"/>`; }).join("");
  const pts = temps.map((v, i) => (v == null ? null : `${xs(i).toFixed(1)},${ys(v).toFixed(1)}`)).filter(Boolean).join(" ");
  const area = `M${xs(0).toFixed(1)},${H - 24} ` + temps.map((v, i) => (v == null ? "" : `L${xs(i).toFixed(1)},${ys(v).toFixed(1)}`)).join(" ") + ` L${xs(n - 1).toFixed(1)},${H - 24} Z`;
  const dots = temps.map((v, i) => (v == null ? "" : `<circle cx="${xs(i).toFixed(1)}" cy="${ys(v).toFixed(1)}" r="2.8" fill="var(--tomato)" stroke="var(--surface)" stroke-width="1.2"/>`)).join("");
  const labels = temps.map((v, i) => { if (v == null || i % 2) return ""; const hh = i === 0 ? "Now" : escapeHtml(wxHourLabel(hrs[i].startTime, tz).replace(/\s*(AM|PM)/i, "")); const anchor = i === 0 ? "start" : i === n - 1 ? "end" : "middle"; return `<text class="wx-t-temp" x="${xs(i).toFixed(1)}" y="${(ys(v) - 8).toFixed(1)}" text-anchor="${anchor}">${Math.round(v)}°</text><text class="wx-t-hour" x="${xs(i).toFixed(1)}" y="${H - 6}" text-anchor="${anchor}">${hh}</text>`; }).join("");
  const svg = `<svg class="wx-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Temperature and precipitation probability for the next 12 hours">
    <defs><linearGradient id="wxTrendFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--tomato)" stop-opacity="0.26"/><stop offset="1" stop-color="var(--tomato)" stop-opacity="0"/></linearGradient></defs>
    ${bars}<path d="${area}" fill="url(#wxTrendFill)"/><polyline points="${pts}" fill="none" stroke="var(--tomato)" stroke-width="2.5" stroke-linejoin="round"/>${dots}${labels}</svg>`;
  return `
    <section class="wx-card">
      <div class="wx-card-hd"><h3>Temperature &amp; Precip · 12h</h3></div>
      <div class="wx-chart-legend"><span class="wx-k"><span class="wx-sw" style="background:var(--tomato)"></span>Temp</span><span class="wx-k"><span class="wx-sw" style="background:var(--window-border);opacity:0.4;height:8px;width:8px"></span>Precip %</span></div>
      <div class="wx-chart-wrap">${svg}</div>
    </section>`;
}

function wxRadarCard(s) {
  const site = s.radarStation;
  const stamp = `Radar · ${escapeHtml(wxAgo(s.fetchedAt))}`;
  // The card plays the last hour on a small still map (mountRadarMini, after render).
  // NOAA's single-site loop image sits underneath until the first frame arrives, and
  // stays if the map can't load.
  const inner = `
       ${site ? `<img class="wx-radar-loopimg" src="https://radar.weather.gov/ridge/standard/${escapeHtml(site)}_loop.gif" alt="" loading="lazy" onerror="this.closest('.wx-radar-preview').classList.add('is-broken')">` : ""}
       <div class="wx-radar-mini-slot"></div>
       <span class="wx-radar-fallback">Open radar map</span>
       <span class="wx-radar-open" aria-hidden="true">⤢ Open full map</span>
       <span class="wx-radar-stamp"><span class="wx-live-dot"></span> <span class="wx-radar-stamp-text">${stamp}</span></span>`;
  return `
    <section class="wx-card wx-radarcard">
      <div class="wx-card-hd"><h3>Radar</h3><span class="wx-sub">the last hour · tap for the full map</span></div>
      <button class="wx-radar-preview${site ? "" : " is-broken"}" type="button" data-wx-action="open-map" aria-label="Open interactive radar map">${inner}</button>
      <div class="wx-radar-legend"><span>Light</span><span class="wx-radar-scale" aria-hidden="true"></span><span>Heavy</span></div>
    </section>`;
}

// ── The radar card's moving preview ─────────────────────────────────────────
// A small Leaflet map with every frame of the last hour as a tile layer (same frames
// as the full map). It survives page re-renders (the element is moved into each new
// card), plays only while it's on screen and the app is in front, and shows just the
// latest frame under Reduce Motion.
let radarMini = null; // { key, el, map, layers, frames, idx, timer, observer, visible }
function stopRadarMini() {
  if (!radarMini) return;
  clearTimeout(radarMini.timer);
  try { radarMini.observer?.disconnect(); } catch {}
  try { radarMini.map?.remove(); } catch {}
  radarMini = null;
}
function radarMiniTick() {
  const m = radarMini;
  if (!m) return;
  clearTimeout(m.timer);
  const playing = m.visible && !document.hidden && getActiveAppArea?.() === "weather" && !m.reduce && m.layers.length > 1;
  if (!playing) return;
  m.idx = (m.idx + 1) % m.layers.length;
  radarMiniShow(m.idx);
  m.timer = setTimeout(radarMiniTick, m.idx === m.layers.length - 1 ? 1600 : 650);
}
function radarMiniShow(i) {
  const m = radarMini;
  if (!m) return;
  m.layers.forEach((l, j) => l.setOpacity(j === i ? 0.75 : 0));
  const label = m.el.closest(".wx-radar-preview")?.querySelector(".wx-radar-stamp-text");
  const f = m.frames[i];
  if (label && f) label.textContent = f.minutesAgo === 0 ? (f.time ? `${radarFrameLabel(f, m.tz)} · Now` : "Now") : radarFrameLabel(f, m.tz);
}
async function mountRadarMini(s) {
  const slot = elements.weatherPageInner?.querySelector(".wx-radar-mini-slot");
  const lat = s?.location?.latitude, lon = s?.location?.longitude;
  if (!slot || lat == null || lon == null) { stopRadarMini(); return; }
  const key = `${lat},${lon}`;
  if (radarMini?.key === key) {
    slot.replaceWith(radarMini.el);
    radarMini.observer?.disconnect();
    radarMini.observer?.observe(radarMini.el);
    if (radarMini.live) radarMini.el.closest(".wx-radar-preview")?.classList.add("has-mini");
    try { radarMini.map.invalidateSize(); } catch {}
    radarMiniShow(radarMini.idx);
    radarMiniTick();
    return;
  }
  stopRadarMini();
  const el = document.createElement("div");
  el.className = "wx-radar-mini";
  el.setAttribute("aria-hidden", "true");
  slot.replaceWith(el);
  const m = radarMini = { key, el, map: null, layers: [], frames: [], idx: 0, timer: null, observer: null, visible: true, live: false, tz: s.location?.timezone || "America/Chicago", reduce: !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches };
  let L;
  try { L = await ensureLeaflet(); } catch { return; }
  if (radarMini !== m || !L) return;
  let frames;
  try { const fr = await weatherRequest({ action: "radar-frames" }, 2 * 60 * 1000); frames = Array.isArray(fr?.frames) && fr.frames.length ? fr.frames : fallbackRadarFrames(); }
  catch { frames = fallbackRadarFrames(); }
  if (radarMini !== m) return;
  const dark = document.documentElement.dataset.theme === "dark"
    || (!document.documentElement.dataset.theme && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  const map = L.map(el, { zoomControl: false, attributionControl: false, dragging: false, touchZoom: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, tap: false, inertia: false, fadeAnimation: false, zoomAnimation: false }).setView([lat, lon], 6);
  m.map = map;
  L.tileLayer(
    dark ? "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"
         : "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    { maxZoom: 16 }
  ).addTo(map);
  L.circleMarker([lat, lon], { radius: 5, color: "#fff", weight: 2, fillColor: "#e4572e", fillOpacity: 1 }).addTo(map);
  m.frames = frames;
  m.idx = frames.length - 1;
  m.layers = frames.map((f, i) => {
    const lyr = L.tileLayer(f.url, { opacity: 0, maxZoom: 18, maxNativeZoom: 12 }).addTo(map);
    if (i === frames.length - 1) lyr.once("load", () => { if (radarMini !== m) return; m.live = true; m.el.closest(".wx-radar-preview")?.classList.add("has-mini"); });
    return lyr;
  });
  radarMiniShow(m.idx);
  if (typeof IntersectionObserver === "function") {
    m.observer = new IntersectionObserver((entries) => {
      const v = entries.some((e) => e.isIntersecting);
      if (v === m.visible) return;
      m.visible = v;
      if (v) radarMiniTick(); else clearTimeout(m.timer);
    });
    m.observer.observe(el);
  }
  // Start on the latest frame, then play from the oldest.
  m.timer = setTimeout(radarMiniTick, 1600);
}
document.addEventListener?.("visibilitychange", () => { if (!document.hidden) radarMiniTick(); });

function wxFeedCard(s) {
  const products = s.products || [];
  const warnings = (s.warnings || []).length ? `<div class="wx-warnings">${s.warnings.map((w) => `• ${escapeHtml(w)}`).join("<br>")}</div>` : "";
  if (!products.length && !warnings) return "";
  const rows = products.map((p) => {
    const id = `prod:${p.office}:${p.type}`;
    const open = weatherExpanded.has(id);
    let inner = "";
    if (open) {
      const cached = weatherProductText.get(`${p.office}:${p.type}`);
      if (cached === "loading" || cached === undefined) inner = `<div class="wx-note">Loading…</div>`;
      else if (cached === "none" || !cached?.text) inner = `<div class="wx-note">Not currently issued for ${escapeHtml(p.office)}.</div>`;
      else inner = `<div class="wx-product-meta">Issued ${escapeHtml(wxClock(cached.issued, s.location.timezone))}</div><div class="wx-product-text">${escapeHtml(cached.text)}</div>`;
    }
    return `
      <div class="wx-frow">
        <button class="wx-disclosure-head" type="button" data-wx-action="product" data-office="${escapeHtml(p.office)}" data-type="${escapeHtml(p.type)}" aria-expanded="${open}">
          <span class="wx-fname">${escapeHtml(p.name)}</span><span class="wx-rm">${open ? "Read less ▴" : "Read more →"}</span>
        </button>
        ${open ? inner : ""}
      </div>`;
  }).join("");
  return `
    <section class="wx-card wx-feed">
      <div class="wx-card-hd"><h3>NWS Forecast Feed</h3><span class="wx-sub">tap to expand</span></div>
      ${rows}${warnings}
    </section>`;
}

// ── Wiring (delegated, bound once) ──────────────────────────────────────────
function wireWeatherPage() {
  if (weatherWired) return;
  weatherWired = true;
  const root = elements.weatherPageInner;
  root.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-wx-action]");
    if (!btn) return;
    const action = btn.dataset.wxAction;
    if (action === "toggle-picker") { weatherPickerOpen = !weatherPickerOpen; renderWeatherPage(); }
    else if (action === "use-current") { weatherPickerOpen = false; useCurrentWeatherLocation(); }
    else if (action === "select-saved") { const l = (state.weatherLocations || []).find((x) => x.id === btn.dataset.id); if (l) setWeatherLocation(l); }
    else if (action === "select-result") { const r = weatherSearchResults.find((x) => x.id === btn.dataset.id); if (r) { weatherSearchResults = []; weatherSearchNote = ""; setWeatherLocation(r); } }
    else if (action === "remove-saved") { state.weatherLocations = (state.weatherLocations || []).filter((x) => x.id !== btn.dataset.id); persist(); renderWeatherPage(); }
    else if (action === "save-current") { const l = weatherActiveLocation; if (l) { state.weatherLocations = [...(state.weatherLocations || []), { id: l.id, label: l.label, latitude: l.latitude, longitude: l.longitude, timezone: l.timezone }]; state.weatherActiveLocationId = l.id; persist(); renderWeatherPage(); } }
    else if (action === "toggle-hour") {
      const i = Number(btn.dataset.i);
      weatherOpenHour = weatherOpenHour === i ? null : i;
      const rail = btn.closest(".wx-rail");
      const left = rail?.scrollLeft || 0;
      renderWeatherPage();
      const nextRail = elements.weatherPageInner?.querySelector(".wx-rail");
      if (nextRail) nextRail.scrollLeft = left; // keep the rail where it was
    }
    else if (action === "toggle-day") {
      // One day open at a time, like an accordion.
      const id = btn.dataset.id;
      const wasOpen = weatherExpanded.has(id);
      for (const k of [...weatherExpanded]) if (k.startsWith("day:")) weatherExpanded.delete(k);
      if (!wasOpen) weatherExpanded.add(id);
      renderWeatherPage();
    }
    else if (action === "toggle") { const id = btn.dataset.id; weatherExpanded.has(id) ? weatherExpanded.delete(id) : weatherExpanded.add(id); renderWeatherPage(); }
    else if (action === "product") { toggleWeatherProduct(btn.dataset.office, btn.dataset.type); }
    else if (action === "open-map") { openWeatherRadarMap(); }
  });
  root.addEventListener("input", (e) => {
    if (!e.target.closest("#wxSearchInput")) return;
    const q = e.target.value;
    clearTimeout(weatherSearchTimer);
    if (q.trim().length < 3) { weatherSearchResults = []; weatherSearchBusy = false; weatherSearchNote = ""; return; }
    weatherSearchTimer = setTimeout(() => runWeatherSearch(q), 350);
  });
}

async function runWeatherSearch(q) {
  const mine = ++weatherSearchGen; // abort superseded searches without touching snapshot loads
  weatherSearchBusy = true;
  try {
    const results = await searchWeatherLocations(q);
    if (mine !== weatherSearchGen || getActiveAppArea() !== "weather") return;
    weatherSearchResults = results;
    weatherSearchNote = results.length ? "" : "No U.S. places match that — try just the city name.";
  } catch {
    if (mine !== weatherSearchGen) return;
    weatherSearchResults = [];
    weatherSearchNote = "Couldn't reach location search — check your connection and try again.";
  }
  weatherSearchBusy = false;
  // Re-render but keep focus/value in the search box.
  const val = document.getElementById("wxSearchInput")?.value || "";
  renderWeatherPage();
  const input = document.getElementById("wxSearchInput");
  if (input) { input.value = val; input.focus(); }
}

async function toggleWeatherProduct(office, type) {
  const id = `prod:${office}:${type}`;
  if (weatherExpanded.has(id)) { weatherExpanded.delete(id); renderWeatherPage(); return; }
  weatherExpanded.add(id);
  const key = `${office}:${type}`;
  if (!weatherProductText.has(key)) {
    weatherProductText.set(key, "loading");
    renderWeatherPage();
    try { const prod = await getWeatherProductText(office, type); weatherProductText.set(key, prod || "none"); }
    catch { weatherProductText.set(key, "none"); }
  }
  if (getActiveAppArea() === "weather") renderWeatherPage();
}

// ── Interactive radar map (Leaflet, lazy-loaded from CDN on first open) ───────
const WX_ALERT_STROKE = { Extreme: "#7b1113", Severe: "#c0392b", Moderate: "#d68910", Minor: "#2e86c1" };
let weatherMapInstance = null;
async function openWeatherRadarMap() {
  const loc = weatherActiveLocation;
  const s = weatherSnapshot;
  if (!loc) return;
  document.getElementById("wxMapOverlay")?.remove();
  const overlay = document.createElement("div");
  overlay.id = "wxMapOverlay";
  overlay.className = "wx-map-overlay";
  overlay.innerHTML = `
    <div class="wx-map-modal" role="dialog" aria-modal="true" aria-label="Weather map">
      <div class="wx-map-bar">
        <span class="wx-map-title">${escapeHtml(s?.location?.label || loc.label)}</span>
        <div class="wx-map-modes" role="group" aria-label="Map layer">
          <button type="button" data-wx-map-mode="radar" aria-pressed="true">Radar</button>
          <button type="button" data-wx-map-mode="satellite" aria-pressed="false">Satellite</button>
        </div>
        <label class="wx-map-toggle" id="wxMapAlertsWrap"><input type="checkbox" id="wxMapAlerts" checked> Warnings</label>
        <button class="wx-map-close" type="button" aria-label="Close weather map"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
      </div>
      <div class="wx-map-canvas" id="wxMapCanvas"><div class="wx-map-msg">Loading map…</div></div>
      <div class="wx-map-timeline" id="wxMapTimeline" hidden>
        <button type="button" class="wx-map-play" id="wxMapPlay" aria-label="Pause radar loop"></button>
        <input type="range" class="wx-map-scrub" id="wxMapScrub" min="0" max="0" step="1" value="0" aria-label="Radar time">
        <span class="wx-map-time" id="wxMapTime"></span>
      </div>
      <div class="wx-map-foot">
        <span class="wx-map-scale" id="wxMapScale" hidden><span>Light</span><span class="wx-radar-scale" aria-hidden="true"></span><span>Heavy</span></span>
        <img class="wx-map-legend" id="wxMapLegend" alt="Radar reflectivity scale" hidden>
        <span class="wx-map-valid" id="wxMapValid"></span>
        <span class="wx-map-attr" id="wxMapAttr"></span>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  let stopLoop = () => {};
  const close = () => { stopLoop(); try { weatherMapInstance?.remove(); } catch {} weatherMapInstance = null; overlay.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  overlay.querySelector(".wx-map-close").addEventListener("click", close);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });

  let L;
  try { L = await ensureLeaflet(); }
  catch { const cv = document.getElementById("wxMapCanvas"); if (cv) cv.innerHTML = `<div class="wx-map-msg">Map couldn't load — check your connection.</div>`; return; }
  if (!document.getElementById("wxMapOverlay")) return; // closed while loading

  const canvas = document.getElementById("wxMapCanvas");
  canvas.innerHTML = "";
  const dark = document.documentElement.dataset.theme === "dark"
    || (!document.documentElement.dataset.theme && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  const map = L.map(canvas, { zoomControl: true, attributionControl: true }).setView([loc.latitude, loc.longitude], 7);
  weatherMapInstance = map;
  // Keyless, theme-aware Esri gray canvas (CARTO's free basemaps now stamp an
  // "API KEY REQUIRED" watermark). Grayscale reads cleanly under radar/satellite.
  L.tileLayer(
    dark ? "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"
         : "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}",
    { attribution: "© Esri", maxZoom: 16 }
  ).addTo(map);
  L.marker([loc.latitude, loc.longitude]).addTo(map);

  const legendEl = document.getElementById("wxMapLegend");
  const validEl = document.getElementById("wxMapValid");
  const attrEl = document.getElementById("wxMapAttr");

  // SATELLITE: NASA GIBS GOES-East GeoColor, latest frame (time="default"). A
  // different provider than NOAA radar — documented in WEATHER.md — chosen because
  // it is authoritative (GOES-derived), reliably tiled, and ~10-min fresh. Not
  // animated: NOAA exposes no reliable historical frames, so no fake timeline.
  const satLayer = L.tileLayer(
    "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/GOES-East_ABI_GeoColor/default/default/GoogleMapsCompatible_Level7/{z}/{y}/{x}.png",
    { maxZoom: 18, maxNativeZoom: 7, opacity: 0.85, attribution: "Imagery: NASA GIBS · NOAA GOES-East", bounds: [[-85, -180], [85, 180]] }
  );
  let satErrored = false;
  satLayer.on("tileerror", () => { if (!satErrored) { satErrored = true; if (currentMode === "satellite" && validEl) validEl.textContent = "Satellite temporarily unavailable"; } });

  // RADAR LOOP: the last ~55 minutes of the U.S. NEXRAD composite, one frame
  // every 5 minutes (Iowa Environmental Mesonet tiles of NOAA radar — WEATHER.md).
  // Every frame is a tile layer on the map at once, so playback only swaps which
  // one is visible (no reloading). Falls back to NOAA's single live frame below.
  const tz = s?.location?.timezone || loc.timezone || "America/New_York";
  const timelineEl = document.getElementById("wxMapTimeline");
  const playBtn = document.getElementById("wxMapPlay");
  const scrubEl = document.getElementById("wxMapScrub");
  const timeEl = document.getElementById("wxMapTime");
  const scaleEl = document.getElementById("wxMapScale");
  let frames = [], frameLayers = [], frameIdx = 0, playing = false, loopTimer = null, loopAttribution = "";
  try {
    const fr = await weatherRequest({ action: "radar-frames" }, 2 * 60 * 1000);
    if (weatherMapInstance !== map) return;
    frames = Array.isArray(fr?.frames) && fr.frames.length ? fr.frames : fallbackRadarFrames();
  } catch { frames = fallbackRadarFrames(); }
  if (weatherMapInstance !== map) return;
  loopAttribution = "Radar: NOAA NEXRAD via Iowa Environmental Mesonet";
  let loopLoads = 0, loopErrors = 0;
  frameLayers = frames.map((f) => {
    const lyr = L.tileLayer(f.url, { opacity: 0, maxZoom: 18, maxNativeZoom: 12, attribution: loopAttribution, className: "wx-radar-frame" });
    lyr.on("tileload", () => { loopLoads++; });
    lyr.on("tileerror", () => { loopErrors++; });
    return lyr;
  });
  const showFrame = (i) => {
    frameIdx = Math.max(0, Math.min(frameLayers.length - 1, i));
    frameLayers.forEach((lyr, j) => lyr.setOpacity(j === frameIdx ? 0.72 : 0));
    if (scrubEl) scrubEl.value = String(frameIdx);
    const f = frames[frameIdx];
    if (timeEl) timeEl.textContent = f ? (f.minutesAgo === 0 && f.time ? `${radarFrameLabel(f, tz)} · Now` : radarFrameLabel(f, tz)) : "";
  };
  const setPlaying = (on) => {
    playing = on;
    clearTimeout(loopTimer);
    if (playBtn) { playBtn.classList.toggle("is-playing", on); playBtn.setAttribute("aria-label", on ? "Pause radar loop" : "Play radar loop"); }
    if (!on) return;
    const tick = () => {
      if (!playing || weatherMapInstance !== map) return;
      const last = frameIdx >= frameLayers.length - 1;
      showFrame(last ? 0 : frameIdx + 1);
      // Hold on the latest frame so "now" reads before the loop restarts.
      loopTimer = setTimeout(tick, frameIdx === frameLayers.length - 1 ? 1600 : 550);
    };
    loopTimer = setTimeout(tick, 550);
  };
  stopLoop = () => { playing = false; clearTimeout(loopTimer); };
  const hasLoop = frameLayers.length > 1;

  // RADAR: NOAA IDP base reflectivity WMS, discovered via GetCapabilities (single
  // current frame). Never leaves a broken toggle — offline disables the mode.
  let radarLayer = null, radarLegendUrl = null, radarOffline = false;
  try {
    const cap = await weatherRequest({ action: "capabilities" }, 3 * 60 * 60 * 1000);
    if (weatherMapInstance !== map) return; // closed/reopened
    if (cap?.available) {
      radarLayer = L.tileLayer.wms(cap.wmsUrl, { layers: cap.layer, format: cap.format, version: cap.version, transparent: true, opacity: 0.75, attribution: cap.attribution });
      radarLegendUrl = cap.legendUrl || null;
    } else radarOffline = true;
  } catch { radarOffline = true; }

  // Active-warning polygons from the snapshot geometry (already normalized).
  const feats = (s?.alerts || []).filter((a) => a.geometry).map((a) => ({ type: "Feature", geometry: a.geometry, properties: { event: a.event, severity: a.severity } }));
  let alertLayer = null;
  if (feats.length) {
    alertLayer = L.geoJSON({ type: "FeatureCollection", features: feats }, {
      style: (f) => ({ color: WX_ALERT_STROKE[f.properties.severity] || "#c0392b", weight: 2, fillOpacity: 0.15 }),
      onEachFeature: (f, lyr) => lyr.bindPopup(`<b>${escapeHtml(f.properties.event)}</b><br>${escapeHtml(f.properties.severity)}`)
    }).addTo(map);
  } else {
    document.getElementById("wxMapAlertsWrap")?.classList.add("is-disabled");
    const ac = document.getElementById("wxMapAlerts"); if (ac) ac.disabled = true;
  }

  let currentMode = "radar";
  let useLoop = hasLoop;
  const reduceMotion = !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (hasLoop) {
    if (scrubEl) scrubEl.max = String(frameLayers.length - 1);
    frameIdx = frameLayers.length - 1; // open on the latest frame
    scrubEl?.addEventListener("input", () => { setPlaying(false); showFrame(Number(scrubEl.value)); });
    playBtn?.addEventListener("click", () => setPlaying(!playing));
    // If the loop's tiles never arrive, drop back to NOAA's live frame.
    setTimeout(() => {
      if (weatherMapInstance !== map || !useLoop || loopLoads > 0 || loopErrors === 0) return;
      useLoop = false;
      stopLoop();
      frameLayers.forEach((lyr) => map.removeLayer(lyr));
      if (timelineEl) timelineEl.hidden = true;
      if (scaleEl) scaleEl.hidden = true;
      if (currentMode === "radar") setMode(radarOffline ? "satellite" : "radar");
    }, 9000);
  }
  const setMode = (mode) => {
    if (mode === "radar" && radarOffline && !useLoop) mode = "satellite";
    currentMode = mode;
    overlay.querySelectorAll("[data-wx-map-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.wxMapMode === mode)));
    if (mode === "radar" && useLoop) {
      map.removeLayer(satLayer);
      if (radarLayer) map.removeLayer(radarLayer);
      frameLayers.forEach((lyr) => { if (!map.hasLayer(lyr)) lyr.addTo(map); });
      showFrame(frameIdx);
      if (timelineEl) timelineEl.hidden = false;
      if (legendEl) legendEl.hidden = true;
      if (scaleEl) scaleEl.hidden = false;
      if (validEl) validEl.textContent = "";
      if (attrEl) attrEl.textContent = "Last hour · NOAA NEXRAD via IEM";
      setPlaying(!reduceMotion);
    } else if (mode === "radar") {
      map.removeLayer(satLayer);
      if (radarLayer && !map.hasLayer(radarLayer)) radarLayer.addTo(map);
      if (legendEl && radarLegendUrl) { legendEl.src = radarLegendUrl; legendEl.hidden = false; }
      if (validEl) validEl.textContent = "Base reflectivity · latest frame";
      if (attrEl) attrEl.textContent = "Radar © NOAA/NWS";
    } else {
      stopLoop();
      frameLayers.forEach((lyr) => map.removeLayer(lyr));
      if (timelineEl) timelineEl.hidden = true;
      if (scaleEl) scaleEl.hidden = true;
      if (radarLayer) map.removeLayer(radarLayer);
      if (!map.hasLayer(satLayer)) satLayer.addTo(map);
      if (legendEl) legendEl.hidden = true;
      if (validEl) validEl.textContent = satErrored ? "Satellite temporarily unavailable" : "GOES-East GeoColor · ~10-min imagery";
      if (attrEl) attrEl.textContent = "Imagery: NASA GIBS · NOAA GOES-East";
    }
    // keep warning polygons on top of whichever layer is active
    if (alertLayer && map.hasLayer(alertLayer)) alertLayer.bringToFront();
  };

  if (radarOffline && !useLoop) {
    const rb = overlay.querySelector('[data-wx-map-mode="radar"]');
    if (rb) { rb.disabled = true; rb.title = "Radar temporarily offline"; }
    setMode("satellite");
  } else {
    setMode("radar");
  }

  overlay.querySelectorAll("[data-wx-map-mode]").forEach((b) => b.addEventListener("click", () => { if (!b.disabled) setMode(b.dataset.wxMapMode); }));
  document.getElementById("wxMapAlerts")?.addEventListener("change", (e) => { if (!alertLayer) return; e.target.checked ? alertLayer.addTo(map) : map.removeLayer(alertLayer); });
  setTimeout(() => { try { map.invalidateSize(); } catch {} }, 60); // correct sizing after the overlay lays out
}

// Assistant read (assistant-queries.js formatWeather shape) for the active saved
// location. Goes through getWeatherSnapshot, so it shares the page's TTL cache and
// in-flight de-dup — an assistant question never adds a polling loop.
async function getAssistantWeatherReport() {
  const saved = state.weatherLocations || [];
  const loc = saved.find((l) => l.id === state.weatherActiveLocationId) || saved[0] || weatherCurrentGeoLoc;
  if (!loc?.latitude || !loc?.longitude) return null;
  const s = await getWeatherSnapshot(loc);
  const c = s?.current || {};
  if (c.temperatureF == null) return null;
  const tz = s?.location?.timezone || loc.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const wind = c.windMph != null ? `${Math.round(c.windMph)} mph${c.windDirectionCardinal ? ` ${c.windDirectionCardinal}` : ""}` : "";
  return {
    location: loc.label || loc.name || s?.location?.label || "",
    current: { temp: c.temperatureF, condition: c.description || "", feelsLike: c.apparentTemperatureF, humidity: c.humidityPercent, wind },
    daily: wxFoldDaily(s.daily || [], tz).slice(0, 5).map((d) => ({ name: d.name, high: d.hi, low: d.lo, condition: d.cond ? conditionLabel(d.cond.key) : "", precipChance: d.pop })),
    alerts: (s.alerts || []).map((a) => a.event || a.headline).filter(Boolean),
  };
}

// ── Forecast on other pages: Calendar days and Explore trips (WEATHER.md) ────
// Both read the same TTL-cached snapshots the page and dock use. A page asks for a
// day's summary synchronously; if the place hasn't been fetched yet, one fetch
// starts and `onReady` re-renders that page once — never a loop (a failed place
// isn't retried for 10 minutes, and NWS covers only the U.S.).
let planLoc = null;                       // the dock's place, used for the Calendar
const dayMaps = new WeakMap();            // snapshot → Map(dateKey → day summary)
const placeFetches = new Map();           // params key → { at, failed }
const CHIP_EMOJI = { clear: "☀️", "partly-cloudy": "⛅", cloudy: "☁️", overcast: "☁️", rain: "🌧️", "heavy-rain": "🌧️", thunderstorm: "⛈️", snow: "❄️", "heavy-snow": "❄️", sleet: "🌨️", fog: "🌫️", haze: "🌫️", wind: "🌬️" };

function daySummaries(snap) {
  if (!snap) return null;
  let m = dayMaps.get(snap);
  if (m) return m;
  const tz = snap.location?.timezone || "America/Chicago";
  const details = new Map(buildForecastDays(snap, tz).map((d) => [d.key, d]));
  m = new Map(wxFoldDaily(snap.daily || [], tz).map((d) => [d.key, { ...d, badge: dayAmountBadge(details.get(d.key)) }]));
  dayMaps.set(snap, m);
  return m;
}
function cachedDays(loc, onReady) {
  if (!loc || loc.latitude == null || loc.longitude == null) return null;
  const key = JSON.stringify(snapshotParams(loc));
  const snap = weatherCache.peek(key);
  if (snap) return daySummaries(snap);
  const f = placeFetches.get(key);
  if (f && (f.pending || Date.now() - f.at < 10 * 60 * 1000)) return null;
  placeFetches.set(key, { at: Date.now(), pending: true });
  getWeatherSnapshot(loc)
    .then(() => { placeFetches.set(key, { at: Date.now() }); onReady?.(); })
    .catch(() => placeFetches.set(key, { at: Date.now(), failed: true }));
  return null;
}
function planPlace() {
  return planLoc || weatherActiveLocation || (state.weatherLocations || [])[0] || weatherCurrentGeoLoc || null;
}
// A small forecast chip for a Calendar day (within the 7-day forecast), or "".
function calendarWeatherChip(dayKey, { onReady } = {}) {
  const d = cachedDays(planPlace(), onReady)?.get(dayKey);
  if (!d || (d.hi == null && d.lo == null)) return "";
  const temps = [d.hi != null ? `${Math.round(d.hi)}°` : "", d.lo != null ? `${Math.round(d.lo)}°` : ""].filter(Boolean).join("/");
  const extra = d.badge ? `${d.badge.kind === "snow" ? "❄" : "💧"}${d.badge.text}` : d.pop >= 30 ? `💧${d.pop}%` : "";
  const label = `Forecast: ${conditionLabel(d.cond.key, d.cond.isDay)}, high ${d.hi ?? "—"}, low ${d.lo ?? "—"}${d.pop ? `, ${d.pop}% chance of precipitation` : ""}. Open the weather for this day.`;
  return `<button type="button" class="wx-cal-chip" data-weather-day="${escapeHtml(dayKey)}" aria-label="${escapeHtml(label)}">${iconSvg(d.cond.key, d.cond.isDay)}<span class="wx-cal-chip-t">${escapeHtml(temps)}</span>${extra ? `<span class="wx-cal-chip-x">${escapeHtml(extra)}</span>` : ""}</button>`;
}
// Short forecast text for a trip near its dates ("❄️ 28° / 14°"), or "".
// Trips under way show today; upcoming ones their first day once it's in the forecast.
function tripWeatherText(place, startKey, endKey, { onReady } = {}) {
  if (!place || !isFinite(place.lat) || !isFinite(place.lng) || !startKey) return "";
  const today = dateKey(new Date().toISOString(), Intl.DateTimeFormat().resolvedOptions().timeZone);
  const last = endKey || startKey;
  if (last < today) return "";
  const day = startKey <= today ? today : startKey;
  const ahead = (Date.parse(day + "T12:00:00") - Date.parse(today + "T12:00:00")) / 86400000;
  if (ahead > 6) return "";
  const loc = { latitude: Math.round(place.lat * 100) / 100, longitude: Math.round(place.lng * 100) / 100 };
  const d = cachedDays(loc, onReady)?.get(day);
  if (!d || (d.hi == null && d.lo == null)) return "";
  const temps = [d.hi != null ? `${Math.round(d.hi)}°` : "", d.lo != null ? `${Math.round(d.lo)}°` : ""].filter(Boolean).join(" / ");
  return `${CHIP_EMOJI[d.cond.key] || ""} ${temps}${d.badge ? ` · ${d.badge.kind === "snow" ? "❄" : "💧"}${d.badge.text}` : ""}`.trim();
}
// A Calendar chip opens Weather on that day, opened in place.
let pendingScrollDay = null;
document.addEventListener?.("click", (e) => {
  const chip = e.target?.closest?.("[data-weather-day]");
  if (!chip) return;
  e.preventDefault();
  e.stopPropagation();
  const key = chip.dataset.weatherDay;
  for (const k of [...weatherExpanded]) if (k.startsWith("day:")) weatherExpanded.delete(k);
  weatherExpanded.add(`day:${key}`);
  pendingScrollDay = key;
  // The Calendar's place is the one Weather should show.
  if (planLoc && planLoc !== weatherActiveLocation && !planLoc.isCurrentLocation && (state.weatherLocations || []).some((l) => l.id === planLoc.id)) state.weatherActiveLocationId = planLoc.id;
  showWeather?.();
});

// ── Bottom-dock weather ticker ──────────────────────────────────────────────
// A one-line summary in the weather page's style (condition art, sky colours,
// temperature, condition, high/low) for the app's bottom dock. Location: the
// weather page's chosen place, else the first saved one, else the device's
// location — but only if that permission was already granted (the ticker never
// pops a permission prompt; tapping it opens the weather page, which can).
// Uses the same TTL-cached snapshot as the page, so re-rendering is cheap.
let tickerGen = 0;
async function tickerQuietGeolocation() {
  if (weatherCurrentGeoLoc) return weatherCurrentGeoLoc;
  if ((await locationPermission()) !== "granted") return null;
  try {
    weatherCurrentGeoLoc = currentGeoLoc(await getDevicePosition({ maximumAgeMs: 30 * 60 * 1000 }));
    return weatherCurrentGeoLoc;
  } catch { return null; }
}
async function tickerLocation() {
  const saved = state.weatherLocations || [];
  if (weatherWantsCurrentLocation()) return (await tickerQuietGeolocation()) || saved[0] || null;
  return saved.find((l) => l.id === state.weatherActiveLocationId) || saved[0] || null;
}
function tickerStats(c) {
  const out = [];
  if (c.windMph != null) {
    const mph = Math.round(c.windMph);
    const dir = mph > 0 && c.windDirectionCardinal ? ` ${c.windDirectionCardinal}` : "";
    out.push(mph > 0
      ? { text: `Wind ${mph} mph${dir}`, spoken: `wind ${mph} miles per hour${dir}` }
      : { text: "Wind calm", spoken: "wind calm" });
  }
  if (c.uvIndex != null) {
    const uv = Math.round(c.uvIndex);
    const level = wxUvLabel(uv).split(" · ")[1];
    out.push({ text: `UV ${uv} ${level}`, spoken: `UV index ${uv}, ${level.toLowerCase()}` });
  }
  return out;
}
async function renderWeatherTicker(el) {
  if (!el) return;
  const gen = ++tickerGen;
  const loc = await tickerLocation();
  if (gen !== tickerGen) return;
  if (loc) planLoc = loc;
  if (!loc) {
    el.className = "dock-slide weather-ticker is-empty";
    el.innerHTML = `<span class="wxt-art">${heroArtSvg("partly-cloudy", true)}</span>
      <span class="wxt-main"><span class="wxt-cond">Weather</span><span class="wxt-sub">Tap to choose your location</span></span>`;
    return;
  }
  if (!el.dataset.loaded) {
    el.className = "dock-slide weather-ticker";
    el.innerHTML = `<span class="wxt-main"><span class="wxt-sub">Loading weather…</span></span>`;
  }
  let snap;
  try { snap = await getWeatherSnapshot(loc); }
  catch {
    if (gen !== tickerGen || el.dataset.loaded) return; // keep the last good summary on a failed refresh
    el.innerHTML = `<span class="wxt-main"><span class="wxt-cond">Weather</span><span class="wxt-sub">Unavailable right now · tap for details</span></span>`;
    return;
  }
  if (gen !== tickerGen) return;
  const c = snap.current || {};
  const nowHour = (snap.hourly || [])[0] || {};
  const hasObs = !!c.description && !c.provenance?.isForecastDerived;
  const cond = conditionFor(hasObs
    ? { description: c.description, sunrise: c.sunrise, sunset: c.sunset, at: c.provenance?.observedAt || snap.fetchedAt }
    : { icon: nowHour.icon, shortForecast: nowHour.description, isDaytime: nowHour.isDaytime, sunrise: c.sunrise, sunset: c.sunset, at: snap.fetchedAt });
  const today = snap.daily?.[0];
  const hi = today?.isDaytime ? today.temperatureF : null;
  const lo = snap.daily?.find((d) => !d.isDaytime)?.temperatureF;
  const hilo = [hi != null ? `↑ ${Math.round(hi)}°` : "", lo != null ? `↓ ${Math.round(lo)}°` : ""].filter(Boolean).join("  ");
  const condLabel = c.description || today?.description || conditionLabel(cond.key, cond.isDay);
  const place = wxShortLoc(snap.location?.label || loc.label || "");
  const alert = (snap.alerts || [])[0];
  // Wind and UV, each left out when the reading is missing (never a made-up value).
  const stats = tickerStats(c);
  // The Lock Screen weather widget shows the same place and reading.
  try {
    const payload = widgetWeatherPayload({ location: snap.location?.latitude != null ? snap.location : loc, temperatureF: c.temperatureF, key: cond.key, isDay: cond.isDay, label: condLabel, at: c.provenance?.observedAt || snap.fetchedAt });
    if (payload) onCurrentWeather?.(payload);
  } catch { /* the widget is a nicety; never break the ticker */ }
  // Keep the alert watcher's places current (written only when they change, or daily).
  try {
    const shown = { ...loc, label: loc.isCurrentLocation ? loc.label : (loc.label || snap.location?.label), timezone: snap.location?.timezone || loc.timezone };
    alertsStore.syncPlaces(alertPlaces(shown, state.weatherLocations || []));
  } catch { /* never break the ticker */ }
  el.dataset.loaded = "1";
  el.className = "dock-slide weather-ticker"; // one colour for every dock slide — no weather mood here
  el.setAttribute("aria-label", `Weather in ${place}: ${c.temperatureF != null ? Math.round(c.temperatureF) + "°, " : ""}${condLabel}${stats.length ? `, ${stats.map((t) => t.spoken).join(", ")}` : ""}. Open the weather page.`);
  el.innerHTML = `
    <span class="wxt-art">${heroArtSvg(cond.key, cond.isDay)}</span>
    <span class="wxt-temp">${c.temperatureF != null ? Math.round(c.temperatureF) : "—"}<sup>°</sup></span>
    <span class="wxt-main">
      <span class="wxt-cond">${escapeHtml(condLabel)}</span>
      <span class="wxt-sub">${escapeHtml(place)}${hilo ? `  ·  ${escapeHtml(hilo)}` : ""}</span>
      ${stats.length ? `<span class="wxt-stats">${escapeHtml(stats.map((t) => t.text).join("  ·  "))}</span>` : ""}
      ${alert ? `<span class="wxt-alert">⚠ ${escapeHtml(alert.event || alert.headline || "Weather alert")}</span>` : ""}
    </span>`;
}

// ── Weather alerts settings (the tools panel's "Weather alerts" while on Weather) ──
let alertsDialog = null;
const ALERT_CHOICES = [
  ["warnings", "Warnings", "Winter storm, wind chill, tornado and other warnings"],
  ["all", "Warnings, watches and advisories", "Also when a storm might come, and smaller hazards"],
  ["off", "Off", "No weather notifications"]
];
async function openWeatherAlertsSettings() {
  if (!alertsDialog) {
    alertsDialog = document.createElement("dialog");
    alertsDialog.className = "recipe-dialog auth-dialog settings-window wx-alerts-dialog";
    alertsDialog.id = "weatherAlertsDialog";
    document.body.appendChild(alertsDialog);
    alertsDialog.addEventListener("click", (e) => { if (e.target.closest("[data-wx-alerts-close]") || e.target === alertsDialog) alertsDialog.close(); });
    alertsDialog.addEventListener("change", async (e) => {
      const level = e.target?.name === "wxAlertLevel" ? e.target.value : null;
      if (!level) return;
      const note = alertsDialog.querySelector(".wx-alerts-status");
      try { await alertsStore.setLevel(level); if (note) note.textContent = ""; }
      catch { if (note) note.textContent = "Couldn't save that — check your connection and try again."; }
    });
  }
  const level = await alertsStore.getLevel();
  const signedIn = !!alertsConfig?.();
  alertsDialog.innerHTML = `<div class="recipe-form wx-alerts-form">
    <div class="dialog-head"><h2>Weather alerts</h2><button class="icon-btn" type="button" data-wx-alerts-close aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
    <div class="wx-alerts-intro info-head"><span>Sent to your iPhone</span><button type="button" class="settings-info-btn" data-settings-info="wx-alerts" aria-expanded="false" aria-controls="settings-info-wx-alerts" aria-label="About weather alerts">i</button></div>
    <div class="settings-info-pop" id="settings-info-wx-alerts" role="note" hidden>From the National Weather Service, for where your phone is (to about a kilometre) and your saved Weather places. Each alert comes once; updates to it don't notify again. Your phone needs notifications allowed for Liv.</div>
    ${signedIn ? "" : `<p class="wx-alerts-status">Sign in to get alerts.</p>`}
    <div class="wx-alerts-choices" role="radiogroup" aria-label="Which alerts">
      ${ALERT_CHOICES.map(([v, label, sub]) => `<label class="wx-alerts-choice"><input type="radio" name="wxAlertLevel" value="${v}"${v === level ? " checked" : ""}${signedIn ? "" : " disabled"}><span><span class="wx-alerts-label">${escapeHtml(label)}</span><span class="wx-alerts-sub">${escapeHtml(sub)}</span></span></label>`).join("")}
    </div>
    <p class="wx-alerts-status" aria-live="polite"></p>
  </div>`;
  if (!alertsDialog.open) alertsDialog.showModal();
}

  return { calendarWeatherChip, tripWeatherText, openWeatherAlertsSettings, initWeatherPage, stopWeatherRefreshLoop, getCurrentConditions, getAssistantWeatherReport, renderWeatherTicker, ensureLocationConsent, searchWeatherLocations };
}

