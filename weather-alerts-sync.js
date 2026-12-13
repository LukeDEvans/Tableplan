// weather-alerts-sync.js — tells the weather-alerts Edge Function which places to
// watch for this person, and how much to push (WEATHER.md "Alerts on your phone").
//
// One row per person in live_weather_alerts: { level, places }. Places are the place
// the dock's weather shows (the phone's location, rounded to ~1 km, or the chosen
// saved place) plus the saved Weather places — at most 5.
//
// Egress-minded: the row is written only when the places or level change, or once a
// day to say the places are still current; the level is read from the server once per
// device. Nothing here polls. `config()` gives { baseUrl, headers, userId } or null
// (signed out / local dev → nothing is sent).

export const ALERT_LEVELS = ["warnings", "all", "off"];
const CACHE_PREFIX = "live-weather-alerts-v1:";
const DAY_MS = 24 * 60 * 60 * 1000;

const round2 = (n) => Math.round(Number(n) * 100) / 100;

/** The places to watch: the shown place first, then saved ones; deduped, at most 5. */
export function alertPlaces(shown, saved = []) {
  const out = [];
  const seen = new Set();
  const add = (l, id) => {
    const lat = round2(l?.latitude), lon = round2(l?.longitude);
    if (!isFinite(lat) || !isFinite(lon)) return;
    const k = `${lat},${lon}`;
    if (seen.has(k) || out.length >= 5) return;
    seen.add(k);
    const label = String(l?.label || "").replace(/,.*$/, "").trim().slice(0, 40) || "Your area";
    out.push({ id: String(id || l?.id || k).slice(0, 40), label: l?.isCurrentLocation ? "Your area" : label, lat, lon, tz: typeof l?.timezone === "string" ? l.timezone.slice(0, 64) : "" });
  };
  if (shown) add(shown, shown.isCurrentLocation ? "here" : shown.id);
  for (const l of saved || []) add(l, l?.id);
  return out;
}

export function placesSignature(places) {
  return places.map((p) => `${p.lat},${p.lon},${p.label}`).join("|");
}

export function createWeatherAlertsStore({ config, storage = globalThis.localStorage, fetchImpl = (...a) => globalThis.fetch(...a), now = () => Date.now() } = {}) {
  const key = (uid) => `${CACHE_PREFIX}${uid}`;
  const load = (uid) => { try { return JSON.parse(storage?.getItem(key(uid)) || "null") || {}; } catch { return {}; } };
  const save = (uid, v) => { try { storage?.setItem(key(uid), JSON.stringify(v)); } catch { /* quota */ } };
  let inflight = null;

  async function upsert(cfg, body) {
    const res = await fetchImpl(`${cfg.baseUrl}/rest/v1/live_weather_alerts?on_conflict=user_id`, {
      method: "POST",
      headers: { ...cfg.headers, "content-type": "application/json", prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ user_id: cfg.userId, ...body, updated_at: new Date(now()).toISOString() }),
    });
    if (!res.ok) throw new Error(`weather alerts ${res.status}`);
  }

  /** The level this device last knew (or read from the server once). */
  async function getLevel() {
    const cfg = config?.();
    if (!cfg?.userId) return "warnings";
    const c = load(cfg.userId);
    if (ALERT_LEVELS.includes(c.level)) return c.level;
    if (!cfg.baseUrl) return "warnings";
    try {
      const res = await fetchImpl(`${cfg.baseUrl}/rest/v1/live_weather_alerts?select=level&user_id=eq.${cfg.userId}`, { headers: { ...cfg.headers, accept: "application/json" } });
      const rows = res.ok ? await res.json() : [];
      const level = ALERT_LEVELS.includes(rows?.[0]?.level) ? rows[0].level : "warnings";
      save(cfg.userId, { ...load(cfg.userId), level });
      return level;
    } catch { return "warnings"; }
  }

  async function setLevel(level) {
    const cfg = config?.();
    if (!cfg?.userId || !ALERT_LEVELS.includes(level)) return false;
    const c = load(cfg.userId);
    save(cfg.userId, { ...c, level });
    if (!cfg.baseUrl) return true;
    const body = { level };
    if (Array.isArray(c.places)) body.places = c.places;
    await upsert(cfg, body);
    return true;
  }

  /** Send the places when they changed, or once a day. Returns true when it wrote. */
  async function syncPlaces(places) {
    const cfg = config?.();
    if (!cfg?.userId || !cfg.baseUrl || !Array.isArray(places) || !places.length) return false;
    if (inflight) return inflight;
    const c = load(cfg.userId);
    const sig = placesSignature(places);
    if (c.sig === sig && now() - (Number(c.at) || 0) < DAY_MS) return false;
    inflight = (async () => {
      try {
        const body = { places };
        if (ALERT_LEVELS.includes(c.level)) body.level = c.level;
        await upsert(cfg, body);
        save(cfg.userId, { ...load(cfg.userId), sig, at: now(), places });
        return true;
      } catch { return false; } finally { inflight = null; }
    })();
    return inflight;
  }

  return { getLevel, setLevel, syncPlaces };
}
