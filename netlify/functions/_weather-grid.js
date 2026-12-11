// ── NWS gridpoint data → per-day forecast detail (pure, no network) ─────────
// The NWS "forecastGridData" endpoint carries the numbers behind the worded
// forecast: precipitation amounts, snowfall, ice, gusts, sky cover, humidity,
// feels-like and chance of thunder, each as a run of ISO-8601 intervals
// ("2026-12-10T18:00:00+00:00/PT6H"). This module turns those runs into small
// per-day summaries plus an hourly series, in the location's own time zone, so
// the Weather page can open any forecast day and say how much rain or snow is
// expected. weather.js fetches; everything here is pure and unit-tested.

const MS_HOUR = 3600000;

// "PT6H", "P1DT3H", "PT30M" → milliseconds.
function parseDuration(text) {
  const m = String(text || "").match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/);
  if (!m) return null;
  const [, d, h, min] = m;
  const ms = ((Number(d) || 0) * 24 + (Number(h) || 0)) * MS_HOUR + (Number(min) || 0) * 60000;
  return ms > 0 ? ms : null;
}

// "start/duration" → { start, end } in ms.
function parseValidTime(validTime) {
  const [startText, durText] = String(validTime || "").split("/");
  const start = Date.parse(startText);
  const dur = parseDuration(durText);
  if (!isFinite(start) || !dur) return null;
  return { start, end: start + dur };
}

// Unit conversion to the app's U.S. units (inches, °F, mph).
function toInches(v, uom) { if (v == null) return null; const u = String(uom || ""); return u.includes("mm") ? v / 25.4 : u.includes(":m") && !u.includes("mm") ? v * 39.3701 : v; }
function toF(v, uom) { if (v == null) return null; return String(uom || "").includes("degF") ? v : (v * 9) / 5 + 32; }
function toMph(v, uom) { if (v == null) return null; const u = String(uom || ""); return u.includes("km_h") ? v * 0.621371 : u.includes("m_s") ? v * 2.236936 : v; }

// One gridpoint field → [{ start, end, value }] in app units.
function series(field, convert) {
  const uom = field?.uom;
  return (field?.values || []).map((v) => {
    const t = parseValidTime(v.validTime);
    if (!t || v.value == null) return null;
    return { ...t, value: convert ? convert(v.value, uom) : v.value };
  }).filter(Boolean);
}

// Local calendar date ("2026-12-10") and hour for an instant, in `tz`.
function localParts(ms, tz) {
  const fmt = localParts._cache[tz] || (localParts._cache[tz] = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }));
  const parts = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24 };
}
localParts._cache = {};

// Value of a series at an instant (the interval that contains it).
function at(runs, ms) { for (const r of runs) if (ms >= r.start && ms < r.end) return r.value; return null; }

// Spread accumulation intervals (precip/snow/ice) into each hour they cover.
function hourlyAccumulation(runs) {
  const byHour = new Map();
  for (const r of runs) {
    const hours = Math.max(1, Math.round((r.end - r.start) / MS_HOUR));
    const per = r.value / hours;
    for (let i = 0; i < hours; i++) {
      const h = r.start + i * MS_HOUR;
      byHour.set(h, (byHour.get(h) || 0) + per);
    }
  }
  return byHour;
}

const round = (n, p = 2) => (n == null ? null : Math.round(n * 10 ** p) / 10 ** p);

/**
 * Build per-day detail from the raw gridpoint `properties`.
 * Returns { days: [...], hourly: [...] } — days in local time, max `maxDays`;
 * hourly is one point per hour from `fromMs` for `maxDays` days.
 */
function buildGridDetail(props, tz, { fromMs = Date.now(), maxDays = 7 } = {}) {
  if (!props) return { days: [], hourly: [] };
  const temp = series(props.temperature, toF);
  const feels = series(props.apparentTemperature, toF);
  const pop = series(props.probabilityOfPrecipitation);
  const thunder = series(props.probabilityOfThunder);
  const sky = series(props.skyCover);
  const rh = series(props.relativeHumidity);
  const wind = series(props.windSpeed, toMph);
  const gust = series(props.windGust, toMph);
  const liquid = hourlyAccumulation(series(props.quantitativePrecipitation, toInches));
  const snow = hourlyAccumulation(series(props.snowfallAmount, toInches));
  const ice = hourlyAccumulation(series(props.iceAccumulation, toInches));
  // NWS's precipitation amount is the LIQUID total, snow and ice included
  // (melted). Counting it as rain in a snowy hour would report "0.3 in of
  // rain" for a snowstorm, so rain is the liquid of hours with no snow or ice.
  const qpf = new Map();
  for (const [h, v] of liquid) if (!(snow.get(h) > 0) && !(ice.get(h) > 0)) qpf.set(h, v);

  const startHour = Math.floor(fromMs / MS_HOUR) * MS_HOUR;
  const firstDate = localParts(startHour, tz).date;
  const hourly = [];
  const dayMap = new Map();
  const order = [];
  for (let i = 0; i < maxDays * 24 + 24; i++) {
    const h = startHour + i * MS_HOUR;
    const { date, hour } = localParts(h, tz);
    if (!dayMap.has(date)) {
      if (order.length >= maxDays) break;
      dayMap.set(date, []);
      order.push(date);
    }
    const point = {
      time: new Date(h).toISOString(),
      hour,
      tempF: round(at(temp, h), 0),
      feelsF: round(at(feels, h), 0),
      pop: at(pop, h),
      thunder: at(thunder, h),
      sky: at(sky, h),
      humidity: at(rh, h),
      windMph: round(at(wind, h), 0),
      gustMph: round(at(gust, h), 0),
      rainIn: qpf.get(h) ?? 0,
      snowIn: snow.get(h) ?? 0,
      iceIn: ice.get(h) ?? 0
    };
    dayMap.get(date).push(point);
    hourly.push(point);
  }

  // Accumulation for the WHOLE local day (including hours already past today),
  // so "today" reports the day's total, not just what's left.
  const fullDayTotal = (byHour, date) => {
    let sum = 0;
    for (const [h, v] of byHour) if (localParts(h, tz).date === date) sum += v;
    return sum;
  };

  const days = order.map((date) => {
    const pts = dayMap.get(date);
    const nums = (k) => pts.map((p) => p[k]).filter((v) => v != null);
    const max = (k) => { const a = nums(k); return a.length ? Math.max(...a) : null; };
    const min = (k) => { const a = nums(k); return a.length ? Math.min(...a) : null; };
    const avg = (k) => { const a = nums(k); return a.length ? Math.round(a.reduce((s, v) => s + v, 0) / a.length) : null; };
    return {
      date,
      isPartial: date === firstDate,
      rainIn: round(fullDayTotal(qpf, date)),
      snowIn: round(fullDayTotal(snow, date), 1),
      iceIn: round(fullDayTotal(ice, date)),
      popMax: max("pop"),
      thunderMax: max("thunder"),
      skyAvg: avg("sky"),
      humidityMin: min("humidity"),
      humidityMax: max("humidity"),
      feelsMin: min("feelsF"),
      feelsMax: max("feelsF"),
      windMax: max("windMph"),
      gustMax: max("gustMph")
    };
  });

  // Trim hourly payload: only what the page draws.
  const slimHourly = hourly.map((p) => ({
    time: p.time, tempF: p.tempF, feelsF: p.feelsF, pop: p.pop, sky: p.sky,
    windMph: p.windMph, gustMph: p.gustMph,
    rainIn: round(p.rainIn), snowIn: round(p.snowIn, 1), iceIn: round(p.iceIn)
  }));
  return { days, hourly: slimHourly };
}

// "New snow accumulation of 1 to 3 inches possible." → "1–3 in" — NWS's own
// range in the worded forecast, kept so the page can show it word for word.
function snowRangeFromText(text) {
  const t = String(text || "");
  let m = t.match(/(?:snow|ice)\s+accumulation[^.]*?(?:of\s+)?(?:around\s+)?(\d+(?:\.\d+)?)\s+to\s+(\d+(?:\.\d+)?)\s+inch/i);
  if (m) return `${m[1]}–${m[2]} in`;
  m = t.match(/(?:snow|ice)\s+accumulation[^.]*?(less than (?:one|half an?) inch|around (?:one|\d+(?:\.\d+)?) inch(?:es)?)/i);
  if (m) return m[1].replace(/^./, (c) => c.toUpperCase());
  if (/little or no (?:new )?(?:snow|ice) accumulation/i.test(t)) return "Little or none";
  return null;
}

module.exports = { buildGridDetail, snowRangeFromText, parseDuration, parseValidTime, hourlyAccumulation, localParts };
