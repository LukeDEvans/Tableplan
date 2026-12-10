// ── Weather proxy (NOAA/NWS authoritative) ───────────────────────────────────
// The NWS API requires an identifying User-Agent that browsers can't reliably
// set, so all NWS traffic is routed through here. This function is the ONLY
// place that speaks raw NOAA: it fetches the point→grid→forecast/observation/
// alert chain, NORMALIZES everything into the app's shared weather model, and
// returns plain JSON. No weather API key is required for NWS.
//
// It holds no secrets and touches no database (weather must never generate DB
// egress), so it does not run the Supabase auth check the data functions use —
// it's origin-restricted and CDN-cacheable instead. Location search is proxied
// too (Open-Meteo geocoding, US-only) so the client has one weather service.
//
// Pure normalization helpers are exported at the bottom for unit tests.

const NWS_BASE = "https://api.weather.gov";
const GEOCODE_BASE = "https://geocoding-api.open-meteo.com/v1/search";
// A real contact belongs in WEATHER_USER_AGENT (URL or email); this dev
// fallback identifies the project without exposing a personal address.
const USER_AGENT = String(process.env.WEATHER_USER_AGENT || "").trim()
  || "LDE Personal App (https://effervescent-malabi-e0af55.netlify.app)";

const ALLOWED_ORIGINS = new Set([
  "https://effervescent-malabi-e0af55.netlify.app",
  "capacitor://localhost", // the iPhone app's web view
  "http://localhost:4174",
  "http://127.0.0.1:4174",
  "http://localhost:5173",
  "http://localhost:5174"
]);

const NWS_PRODUCT_TYPES = ["AFD", "HWO", "LSR", "PNS"];
const { buildGridDetail, snowRangeFromText } = require("./_weather-grid.js");

exports.handler = async (event) => {
  const headers = corsHeaders(event.headers?.origin || event.headers?.Origin);
  const respond = (statusCode, body, cacheSeconds) =>
    jsonResponse(statusCode, body, { ...headers, ...(cacheSeconds ? { "cache-control": `public, max-age=${cacheSeconds}` } : {}) });
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers, body: "" };
  if (event.httpMethod !== "GET") return respond(405, { error: "Method not allowed." });

  const q = event.queryStringParameters || {};
  const action = String(q.action || "snapshot");
  try {
    if (action === "search") {
      const results = await searchLocations(String(q.q || ""));
      return respond(200, { results }, 600); // place names change slowly
    }
    if (action === "product") {
      const product = await getProduct(String(q.office || ""), String(q.type || ""));
      return respond(200, { product }, 600);
    }
    if (action === "radar-frames") {
      const frames = await getRadarFrames();
      return respond(200, frames, 120); // a new frame every 5 minutes
    }
    if (action === "capabilities") {
      const caps = await getRadarCapabilities();
      return respond(200, caps, caps.available ? 3 * 3600 : 120); // GetCapabilities changes slowly; short cache when offline
    }
    // Default: the full normalized snapshot for a coordinate.
    const lat = Number(q.lat), lon = Number(q.lon);
    if (!isFinite(lat) || !isFinite(lon)) return respond(400, { error: "lat and lon are required." });
    const snapshot = await buildSnapshot(lat, lon, q.label ? String(q.label) : null, q.timezone ? String(q.timezone) : null);
    // Forecasts are good for ~10 min; the client layer also caches + dedups.
    return respond(200, snapshot, 600);
  } catch (err) {
    const status = Number(err?.status) || 502;
    return respond(status, { error: String(err?.message || "Weather request failed."), warnings: [String(err?.message || "upstream error")] });
  }
};

// ── NWS fetch with identification, timeout, and bounded retry ─────────────────
async function nwsFetch(url, { accept = "application/geo+json", timeoutMs = 9000, retries = 2 } = {}) {
  let attempt = 0;
  let lastErr = null;
  while (attempt <= retries) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": USER_AGENT, Accept: accept },
        signal: controller.signal
      });
      clearTimeout(timer);
      if (res.status === 429 || res.status >= 500) {
        // Transient — retry with bounded exponential backoff.
        lastErr = httpError(res.status, `NWS ${res.status} for ${shortPath(url)}`);
        if (attempt < retries) { await sleep(300 * Math.pow(2, attempt)); attempt++; continue; }
        throw lastErr;
      }
      if (!res.ok) throw httpError(res.status, `NWS ${res.status} for ${shortPath(url)}`);
      return await res.json();
    } catch (e) {
      clearTimeout(timer);
      if (e?.status && e.status !== 429 && e.status < 500) throw e; // non-transient
      lastErr = e;
      if (attempt < retries) { await sleep(300 * Math.pow(2, attempt)); attempt++; continue; }
      throw e;
    }
  }
  throw lastErr || new Error("NWS request failed");
}

// ── Snapshot orchestration ───────────────────────────────────────────────────
async function buildSnapshot(lat, lon, label, timezone) {
  const fetchedAt = new Date().toISOString();
  const warnings = [];
  const round = (n) => Math.round(n * 10000) / 10000;

  // 1. The point resolves grid, office, zones, and forecast/observation links.
  let point;
  try {
    point = await nwsFetch(`${NWS_BASE}/points/${round(lat)},${round(lon)}`);
  } catch (e) {
    // Outside NWS coverage (non-US) 404s here — surface a clear, typed error.
    throw httpError(e.status || 502, e.status === 404 ? "This location is outside NWS coverage (U.S. only)." : e.message);
  }
  const p = point.properties || {};
  const office = p.cwa || p.gridId || "";
  const tz = timezone || p.timeZone || "America/New_York";
  const relCity = p.relativeLocation?.properties;
  const resolvedLabel = label
    || (relCity ? [relCity.city, relCity.state].filter(Boolean).join(", ") : null)
    || `${round(lat)}, ${round(lon)}`;

  const location = {
    id: `${round(lat)},${round(lon)}`,
    label: resolvedLabel,
    latitude: lat,
    longitude: lon,
    timezone: tz
  };

  // 2. Fetch the dependent resources concurrently; one failure must not blank
  //    the whole page, so each is captured independently.
  const [dailyRes, hourlyRes, obsRes, alertsRes, enrichRes, gridRes] = await Promise.allSettled([
    nwsFetch(p.forecast, { accept: "application/geo+json" }),
    nwsFetch(p.forecastHourly, { accept: "application/geo+json" }),
    fetchLatestObservation(p.observationStations, lat, lon),
    nwsFetch(`${NWS_BASE}/alerts/active?point=${round(lat)},${round(lon)}`, { accept: "application/geo+json" }),
    enrichUvAqi(lat, lon), // optional; failure leaves UV/AQI null
    // The numbers behind the worded forecast (amounts, gusts, sky cover…) for
    // the day detail. Optional: a failure leaves `days` empty, never invented.
    p.forecastGridData ? nwsFetch(p.forecastGridData, { accept: "application/geo+json", retries: 1 }) : Promise.reject(new Error("no grid"))
  ]);

  let daily = [];
  if (dailyRes.status === "fulfilled") daily = normalizeDaily(dailyRes.value?.properties?.periods || []);
  else warnings.push("7-day forecast unavailable.");

  let hourly = [];
  if (hourlyRes.status === "fulfilled") hourly = normalizeHourly(hourlyRes.value?.properties?.periods || []);
  else warnings.push("Hourly forecast unavailable.");

  let current;
  if (obsRes.status === "fulfilled" && obsRes.value) {
    current = obsRes.value;
  } else {
    // Forecast-derived fallback, transparently labeled (never implied as measured).
    current = currentFromForecast(hourly, daily, fetchedAt);
    warnings.push("No recent station observation — showing forecast data.");
  }
  // Sunrise/sunset computed locally from coordinates (NWS doesn't provide them).
  const sun = sunTimes(lat, lon, new Date());
  current.sunrise = sun.sunrise;
  current.sunset = sun.sunset;
  // UV + air quality from the explicitly-labeled enrichment provider.
  if (enrichRes.status === "fulfilled" && enrichRes.value) {
    current.uvIndex = enrichRes.value.uvIndex;
    current.airQualityIndex = enrichRes.value.airQualityIndex;
    current.uvAqiProvenance = { provider: enrichRes.value.provider, fetchedAt: enrichRes.value.fetchedAt };
  }

  // Per-day detail (rain/snow/ice totals, gusts, feels-like, sky) + an hourly
  // series for 7 days, from the gridpoint data, in the location's time zone.
  let detail = { days: [], hourly: [] };
  if (gridRes.status === "fulfilled") {
    try { detail = buildGridDetail(gridRes.value?.properties, tz); } catch { detail = { days: [], hourly: [] }; }
  }
  for (const d of daily) d.snowRange = snowRangeFromText(d.detailedForecast);

  let alerts = [];
  if (alertsRes.status === "fulfilled") alerts = normalizeAlerts(alertsRes.value?.features || []);
  else warnings.push("Active alerts could not be loaded.");

  // Product availability is advertised in the snapshot; the text is fetched on
  // demand (progressive disclosure) via action=product.
  const products = office ? NWS_PRODUCT_TYPES.map((type) => ({ type, office, name: PRODUCT_NAMES[type] })) : [];

  return {
    location,
    office,
    radarStation: p.radarStation || null,
    grid: p.gridId ? { office: p.gridId, x: p.gridX, y: p.gridY } : null,
    zones: { forecast: zoneId(p.forecastZone), county: zoneId(p.county), fire: zoneId(p.fireWeatherZone) },
    current,
    hourly,
    daily,
    days: detail.days,
    gridHourly: detail.hourly,
    alerts,
    products,
    fetchedAt,
    isStale: false,
    warnings
  };
}

async function fetchLatestObservation(stationsUrl, lat, lon) {
  if (!stationsUrl) return null;
  const stations = await nwsFetch(stationsUrl, { accept: "application/geo+json" });
  const feats = stations?.features || [];
  if (!feats.length) return null;
  // observationStations is returned ordered nearest-first; take the first that
  // has a recent, valid temperature reading.
  for (const st of feats.slice(0, 4)) {
    const sp = st.properties || {};
    const stationId = sp.stationIdentifier;
    if (!stationId) continue;
    let obs;
    try {
      obs = await nwsFetch(`${NWS_BASE}/stations/${stationId}/observations/latest`, { accept: "application/geo+json", retries: 1 });
    } catch { continue; }
    const op = obs?.properties;
    if (!op || op.temperature?.value == null) continue;
    const coords = st.geometry?.coordinates; // [lon, lat]
    const distance = coords ? haversineMiles(lat, lon, coords[1], coords[0]) : null;
    return normalizeCurrent(op, { id: stationId, name: sp.name, distanceMiles: distance });
  }
  return null;
}

async function getProduct(office, type) {
  if (!/^[A-Z]{3,4}$/.test(office)) throw httpError(400, "Invalid office."); // WX-5: no path injection into NWS URL
  if (!NWS_PRODUCT_TYPES.includes(type)) throw httpError(400, "Unknown product.");
  const list = await nwsFetch(`${NWS_BASE}/products/types/${type}/locations/${office}`, { accept: "application/ld+json" });
  const first = (list?.["@graph"] || list?.products || [])[0];
  if (!first?.id) return null;
  const full = await nwsFetch(`${NWS_BASE}/products/${first.id}`, { accept: "application/ld+json" });
  return {
    type,
    office,
    name: PRODUCT_NAMES[type] || type,
    issued: full?.issuanceTime || first.issuanceTime || null,
    text: full?.productText || null
  };
}

// ── Optional enrichment adapter: UV index + air quality ──────────────────────
// NWS observations don't carry UV or AQI, so these come from a separate,
// explicitly-labeled provider (Open-Meteo — free, no key, trustworthy). Never
// invented or silently substituted; failures leave the fields null. Kept behind
// this one adapter so the provider can be swapped without touching the model.
async function enrichUvAqi(lat, lon) {
  const round = (n) => Math.round(n * 10000) / 10000;
  const pull = async (url, field) => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return null;
      const v = (await res.json())?.current?.[field];
      return typeof v === "number" ? v : null;
    } catch { return null; }
  };
  const [uv, aqi] = await Promise.all([
    pull(`https://api.open-meteo.com/v1/forecast?latitude=${round(lat)}&longitude=${round(lon)}&current=uv_index&timezone=auto`, "uv_index"),
    pull(`https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${round(lat)}&longitude=${round(lon)}&current=us_aqi&timezone=auto`, "us_aqi")
  ]);
  const uvIndex = uv == null ? null : Math.round(uv * 10) / 10;
  const airQualityIndex = aqi == null ? null : Math.round(aqi);
  if (uvIndex == null && airQualityIndex == null) return null;
  return { uvIndex, airQualityIndex, provider: "OPEN_METEO", fetchedAt: new Date().toISOString() };
}

// ── Radar layer discovery (NOAA IDP WMS GetCapabilities) ─────────────────────
// The drawable layer id is read from the service's own LegendURL rather than
// hard-coded, per the brief. National quality-controlled base reflectivity;
// single current frame (no time dimension → no animation this phase).
const RADAR_WMS = "https://mapservices.weather.noaa.gov/eventdriven/services/radar/radar_base_reflectivity/MapServer/WMSServer";
async function getRadarCapabilities() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`${RADAR_WMS}?service=WMS&version=1.3.0&request=GetCapabilities`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return { available: false };
    const xml = await res.text();
    if (!/GetMap/i.test(xml)) return { available: false };
    const legendHref = decodeURIComponent(xml.match(/<LegendURL[^>]*>[\s\S]*?href="([^"]+)"/i)?.[1] || "");
    const layer = legendHref.match(/[?&]layer=([^&]+)/i)?.[1] || "1";
    return {
      available: true,
      wmsUrl: RADAR_WMS,
      layer,
      format: "image/png",
      version: "1.3.0",
      legendUrl: `${RADAR_WMS}?request=GetLegendGraphic&version=1.3.0&format=image/png&layer=${layer}`,
      attribution: "Radar © NOAA/NWS"
    };
  } catch { return { available: false }; }
}

// ── Radar frames for the animation (Iowa Environmental Mesonet) ─────────────
// NOAA's own radar service has only the live frame, so the loop uses the Iowa
// Environmental Mesonet's U.S. NEXRAD composite (NOAA radar data, mosaicked by
// Iowa State; free, no key). It keeps the latest frame and one every 5 minutes
// back 55 minutes, as map tiles. This reads when the latest frame is valid so
// the page can label each frame with its clock time; if it can't, the page
// labels frames "−50 min … Now" instead.
const IEM_TILES = "https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0";
function radarFrameList(validIso, count = 12) {
  const valid = Date.parse(validIso);
  const frames = [];
  for (let i = count - 1; i >= 0; i--) {
    const ago = i * 5;
    const layer = ago === 0 ? "nexrad-n0q-900913" : `nexrad-n0q-900913-m${String(ago).padStart(2, "0")}m`;
    frames.push({
      minutesAgo: ago,
      time: isFinite(valid) ? new Date(valid - ago * 60000).toISOString() : null,
      url: `${IEM_TILES}/${layer}/{z}/{x}/{y}.png`
    });
  }
  return frames;
}
async function getRadarFrames() {
  let valid = null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const res = await fetch("https://mesonet.agron.iastate.edu/data/gis/images/4326/USCOMP/n0q_0.json", { signal: controller.signal });
    clearTimeout(timer);
    if (res.ok) valid = (await res.json())?.meta?.valid || null;
  } catch { /* labels fall back to minutes ago */ }
  return { provider: "IEM", attribution: "Radar: NOAA NEXRAD via Iowa Environmental Mesonet", valid, frames: radarFrameList(valid) };
}

// ── Location search (Open-Meteo geocoding, U.S. only) ────────────────────────
// Open-Meteo matches the place NAME only — "Portland, OR" or "Austin Texas"
// returns nothing. So search on the part before the comma and use the rest
// (a state name or postal code) to narrow the results.
const US_STATES = { AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", PR: "Puerto Rico" };
function splitPlaceQuery(query) {
  const raw = String(query || "").trim().replace(/\s+/g, " ").replace(/,?\s*(usa|us|united states)$/i, "");
  const comma = raw.indexOf(",");
  if (comma >= 0) return { name: raw.slice(0, comma).trim(), state: stateName(raw.slice(comma + 1)) };
  // "Austin TX" / "Saint Paul Minnesota" — a trailing state with no comma.
  const words = raw.split(" ");
  for (let n = Math.min(3, words.length - 1); n >= 1; n--) {
    const st = stateName(words.slice(-n).join(" "));
    if (st) return { name: words.slice(0, -n).join(" "), state: st };
  }
  return { name: raw, state: null };
}
function stateName(text) {
  const t = String(text || "").trim().replace(/\./g, "");
  if (!t) return null;
  if (US_STATES[t.toUpperCase()]) return US_STATES[t.toUpperCase()];
  return Object.values(US_STATES).find((v) => v.toLowerCase() === t.toLowerCase()) || null;
}

async function searchLocations(query) {
  const { name, state } = splitPlaceQuery(query);
  if (name.length < 3) return [];
  const url = `${GEOCODE_BASE}?name=${encodeURIComponent(name)}&count=10&language=en&format=json&countryCode=US`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  let data;
  try {
    const res = await fetch(url, { headers: { Accept: "application/json" }, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) throw httpError(res.status, "Location search failed.");
    data = await res.json();
  } finally { clearTimeout(timer); }
  const us = (data?.results || []).filter((r) => r.country_code === "US" && isFinite(r.latitude) && isFinite(r.longitude));
  const inState = state ? us.filter((r) => String(r.admin1 || "").toLowerCase() === state.toLowerCase()) : us;
  return (inState.length ? inState : us)
    .map((r) => ({
      id: String(r.id ?? `${r.latitude},${r.longitude}`),
      label: [r.name, r.admin1, r.country_code === "US" ? "USA" : r.country].filter(Boolean).join(", "),
      latitude: r.latitude,
      longitude: r.longitude,
      timezone: r.timezone || "America/New_York"
    }));
}

// ── Normalization (pure — exported for tests) ────────────────────────────────
const PRODUCT_NAMES = { AFD: "Area Forecast Discussion", HWO: "Hazardous Weather Outlook", LSR: "Local Storm Report", PNS: "Public Information Statement" };

function zoneId(url) {
  if (!url) return null;
  const m = String(url).match(/\/zones\/[^/]+\/([A-Z0-9]+)$/);
  return m ? m[1] : null;
}

// Convert an NWS measured value {value, unitCode} to the app's U.S. unit.
function conv(measure, kind) {
  if (!measure || measure.value == null) return null;
  const v = measure.value;
  const u = String(measure.unitCode || "");
  switch (kind) {
    case "tempF": return round1(u.includes("degF") ? v : cToF(v));
    case "mph": return round1(u.includes("km_h") ? v * 0.621371 : u.includes("m_s") || u.endsWith("m/s") ? v * 2.236936 : v);
    case "inHg": return round2(u.includes("Pa") ? v * 0.0002953 : v);
    case "miles": return round1(u.includes("m") && !u.includes("mi") ? v / 1609.344 : v);
    case "inches": return round2(u.includes("mm") ? v / 25.4 : v);
    case "percent": return Math.round(v);
    case "degrees": return Math.round(v);
    default: return v;
  }
}

function normalizeCurrent(op, station) {
  const windDir = op.windDirection?.value ?? null;
  return {
    temperatureF: conv(op.temperature, "tempF"),
    apparentTemperatureF: conv(op.heatIndex, "tempF") ?? conv(op.windChill, "tempF") ?? conv(op.temperature, "tempF"),
    description: op.textDescription || null,
    humidityPercent: conv(op.relativeHumidity, "percent"),
    dewPointF: conv(op.dewpoint, "tempF"),
    windDirectionDegrees: windDir == null ? null : Math.round(windDir),
    windDirectionCardinal: windDir == null ? null : cardinal(windDir),
    windMph: conv(op.windSpeed, "mph"),
    windGustMph: conv(op.windGust, "mph"),
    visibilityMiles: conv(op.visibility, "miles"),
    pressureInHg: conv(op.barometricPressure ?? op.seaLevelPressure, "inHg"),
    precipitationInches: conv(op.precipitationLastHour, "inches"),
    snowDepthInches: null,
    uvIndex: null,            // NWS obs don't carry UV — never invented
    airQualityIndex: null,    // requires a separate configured source
    sunrise: null,
    sunset: null,
    provenance: {
      provider: "NWS",
      observedAt: op.timestamp || null,
      fetchedAt: new Date().toISOString(),
      stationId: station.id,
      stationName: station.name || station.id,
      stationDistanceMiles: station.distanceMiles == null ? null : round1(station.distanceMiles),
      isForecastDerived: false
    }
  };
}

// Transparent fallback when no station observation is available.
function currentFromForecast(hourly, daily, fetchedAt) {
  const h = hourly[0] || {};
  return {
    temperatureF: h.temperatureF ?? null,
    apparentTemperatureF: h.temperatureF ?? null,
    description: h.description ?? (daily[0]?.description ?? null),
    humidityPercent: h.humidityPercent ?? null,
    dewPointF: h.dewPointF ?? null,
    windDirectionDegrees: h.windDirectionDegrees ?? null,
    windDirectionCardinal: h.windDirectionCardinal ?? null,
    windMph: h.windMph ?? null,
    windGustMph: null,
    visibilityMiles: null,
    pressureInHg: null,
    precipitationInches: null,
    snowDepthInches: null,
    uvIndex: null,
    airQualityIndex: null,
    sunrise: null,
    sunset: null,
    provenance: { provider: "NWS", fetchedAt: fetchedAt, isForecastDerived: true }
  };
}

function normalizeHourly(periods) {
  return (periods || []).slice(0, 48).map((p) => ({
    startTime: p.startTime,
    isDaytime: !!p.isDaytime,
    temperatureF: p.temperatureUnit === "F" ? p.temperature : (p.temperature ?? null),
    description: p.shortForecast || null,
    precipProbabilityPercent: p.probabilityOfPrecipitation?.value ?? null,
    windMph: parseWindMph(p.windSpeed),
    windDirectionCardinal: p.windDirection || null,
    windDirectionDegrees: cardinalToDegrees(p.windDirection),
    humidityPercent: p.relativeHumidity?.value ?? null,
    dewPointF: p.dewpoint?.value != null ? round1(cToF(p.dewpoint.value)) : null,
    icon: p.icon || null
  }));
}

function normalizeDaily(periods) {
  return (periods || []).map((p) => ({
    name: p.name,
    startTime: p.startTime,
    isDaytime: !!p.isDaytime,
    temperatureF: p.temperature ?? null,
    temperatureTrend: p.temperatureTrend || null,
    description: p.shortForecast || null,
    detailedForecast: p.detailedForecast || null,
    precipProbabilityPercent: p.probabilityOfPrecipitation?.value ?? null,
    windSpeed: p.windSpeed || null,
    windDirection: p.windDirection || null,
    icon: p.icon || null
  }));
}

// Sort by severity → urgency → soonest expiry (never alphabetical).
const SEVERITY_RANK = { Extreme: 0, Severe: 1, Moderate: 2, Minor: 3, Unknown: 4 };
const URGENCY_RANK = { Immediate: 0, Expected: 1, Future: 2, Past: 3, Unknown: 4 };
function normalizeAlerts(features) {
  return (features || []).map((f) => {
    const a = f.properties || {};
    return {
      id: a.id || f.id,
      event: a.event || "Weather Alert",
      headline: a.headline || a.event || "",
      description: a.description || "",
      instructions: a.instruction || null,
      severity: a.severity || "Unknown",
      urgency: a.urgency || "Unknown",
      certainty: a.certainty || "Unknown",
      onset: a.onset || a.effective || null,
      expires: a.expires || a.ends || null,
      affectedArea: a.areaDesc || null,
      geometry: f.geometry || null
    };
  }).sort((x, y) =>
    (SEVERITY_RANK[x.severity] ?? 4) - (SEVERITY_RANK[y.severity] ?? 4)
    || (URGENCY_RANK[x.urgency] ?? 4) - (URGENCY_RANK[y.urgency] ?? 4)
    || (new Date(x.expires || 0) - new Date(y.expires || 0))
  );
}

// ── Small pure utilities ─────────────────────────────────────────────────────
const CARDINALS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
function cardinal(deg) { return CARDINALS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16]; }
function cardinalToDegrees(c) { const i = CARDINALS.indexOf(String(c || "").toUpperCase()); return i < 0 ? null : i * 22.5; }
function parseWindMph(s) { const m = String(s || "").match(/(\d+)/); return m ? Number(m[1]) : null; }
function cToF(c) { return (c * 9) / 5 + 32; }
function round1(n) { return n == null ? null : Math.round(n * 10) / 10; }
function round2(n) { return n == null ? null : Math.round(n * 100) / 100; }
function haversineMiles(lat1, lon1, lat2, lon2) {
  const R = 3958.8, toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// NOAA sunrise/sunset (UTC ISO strings) for a date at a coordinate.
function sunTimes(lat, lon, date) {
  const rad = Math.PI / 180;
  const dayMs = 86400000;
  // Use the LOCAL SOLAR date, not the UTC calendar date (WX-1): a US evening is
  // already "tomorrow" in UTC, which returned tomorrow's sunrise/sunset and made
  // the hero show night while the sun was still up.
  const local = new Date(date.getTime() + (lon / 360) * dayMs);
  const start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const n = Math.floor((start - Date.UTC(2000, 0, 1)) / dayMs) + 0.0009 - lon / 360;
  const solarNoon = 2451545 + n + 0.0053 * Math.sin(rad * (357.5291 + 0.98560028 * n))
    - 0.0069 * Math.sin(2 * rad * (280.147 + 0.98564736 * n));
  const M = (357.5291 + 0.98560028 * (n)) % 360;
  const C = 1.9148 * Math.sin(rad * M) + 0.02 * Math.sin(2 * rad * M) + 0.0003 * Math.sin(3 * rad * M);
  const L = (M + C + 180 + 102.9372) % 360;
  const decl = Math.asin(Math.sin(rad * L) * Math.sin(rad * 23.44));
  const cosH = (Math.sin(rad * -0.833) - Math.sin(rad * lat) * Math.sin(decl)) / (Math.cos(rad * lat) * Math.cos(decl));
  if (cosH > 1) return { sunrise: null, sunset: null };   // polar night
  if (cosH < -1) return { sunrise: null, sunset: null };  // midnight sun
  const H = Math.acos(cosH) / rad;
  const J = 2451545 + n + 0.0053 * Math.sin(rad * M) - 0.0069 * Math.sin(2 * rad * L);
  const jToIso = (j) => new Date((j - 2440587.5) * dayMs).toISOString();
  return { sunrise: jToIso(J - H / 360), sunset: jToIso(J + H / 360) };
}

// The allowlist only keeps OTHER websites' pages from using this from a browser
// (a browser always sends their Origin). A request with no Origin gets "*":
// that's the iPhone app, whose requests iOS replays natively (CapacitorHttp)
// without an Origin and then still checks this header, and non-browser callers,
// which CORS never restricted anyway.
function corsHeaders(origin) {
  const o = String(origin || "");
  const allowed = !o ? "*" : ALLOWED_ORIGINS.has(o) ? o : "";
  return {
    ...(allowed ? { "access-control-allow-origin": allowed } : {}),
    "access-control-allow-methods": "GET, OPTIONS",
    "access-control-allow-headers": "authorization, content-type",
    vary: "Origin"
  };
}
function jsonResponse(statusCode, body, extraHeaders = {}) {
  return { statusCode, headers: { "content-type": "application/json", ...extraHeaders }, body: JSON.stringify(body) };
}
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
function shortPath(url) { try { return new URL(url).pathname; } catch { return url; } }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// Exported for unit tests (Vitest or node) — pure, no network.
module.exports._test = { conv, normalizeCurrent, currentFromForecast, normalizeHourly, normalizeDaily, normalizeAlerts, cardinal, cardinalToDegrees, parseWindMph, cToF, haversineMiles, sunTimes, zoneId, nwsFetch, getProduct, searchLocations, splitPlaceQuery, getRadarCapabilities, enrichUvAqi, radarFrameList };
