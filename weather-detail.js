// weather-detail.js — pure helpers for the Weather page's deeper views:
// opening a forecast day (amounts, gusts, feels-like, a 24-hour chart), the
// "what's coming" line in the hero, and radar-frame labels. No DOM, no fetch —
// everything works on the normalized snapshot from weather.js (see WEATHER.md),
// so it is unit-tested in test/weather-detail.test.js.

// Local calendar date ("2026-12-10") of an ISO time in `tz`.
export function dateKey(iso, tz) {
  try {
    return new Date(iso).toLocaleDateString("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  } catch { return String(iso).slice(0, 10); }
}

// Amounts as people say them: "0.32 in", "Under 0.1 in"; snow to tenths.
export function amountLabel(inches, { snow = false } = {}) {
  if (inches == null || !(inches > 0)) return null;
  if (snow) return inches < 0.1 ? "A dusting" : `${inches < 10 ? Math.round(inches * 10) / 10 : Math.round(inches)} in`;
  if (inches < 0.01) return "A trace";
  if (inches < 0.1) return "Under 0.1 in";
  return `${Math.round(inches * 100) / 100} in`;
}

// The short badge under a 7-day row's rain chance, only when it says something:
// NWS's own snow range wins, then the snow total, then the rain total.
export function dayAmountBadge(day) {
  if (!day) return null;
  if (day.snowRange && /\d/.test(day.snowRange)) return { kind: "snow", text: day.snowRange.replace(/\s*in$/, "″") };
  // NWS's words win over the grid's number: "little or no accumulation" / "less
  // than one inch" days get no badge even when the grid totals 0.1 in.
  if (day.snowRange) return day.rainIn >= 0.05 ? { kind: "rain", text: `${Math.round(day.rainIn * 100) / 100}″` } : null;
  if (day.snowIn >= 0.1) return { kind: "snow", text: `${Math.round(day.snowIn * 10) / 10}″` };
  if (day.rainIn >= 0.05) return { kind: "rain", text: `${Math.round(day.rainIn * 100) / 100}″` };
  return null;
}

export function skyLabel(pct) {
  if (pct == null) return null;
  if (pct < 13) return "Clear";
  if (pct < 38) return "Mostly clear";
  if (pct < 63) return "Partly cloudy";
  if (pct < 88) return "Mostly cloudy";
  return "Overcast";
}

// Join NWS day/night periods, gridpoint totals and the hourly series into one
// record per calendar day (the 7-day list's rows, opened in place).
export function buildForecastDays(snapshot, tz, { limit = 7 } = {}) {
  const periods = snapshot?.daily || [];
  const gridDays = new Map((snapshot?.days || []).map((d) => [d.date, d]));
  const hourly = snapshot?.gridHourly || [];
  const order = [];
  const byKey = new Map();
  for (const p of periods) {
    if (!p?.startTime) continue;
    const k = dateKey(p.startTime, tz);
    if (!byKey.has(k)) { byKey.set(k, []); order.push(k); }
    byKey.get(k).push(p);
  }
  return order.slice(0, limit).map((k) => {
    const ps = byKey.get(k);
    const day = ps.find((p) => p.isDaytime) || null;
    const night = ps.find((p) => !p.isDaytime) || null;
    const g = gridDays.get(k) || null;
    const snowRange = day?.snowRange || night?.snowRange || null;
    return {
      key: k,
      dayPeriod: day,
      nightPeriod: night,
      snowRange,
      rainIn: g?.rainIn ?? null,
      snowIn: g?.snowIn ?? null,
      iceIn: g?.iceIn ?? null,
      thunderMax: g?.thunderMax ?? null,
      skyAvg: g?.skyAvg ?? null,
      humidityMin: g?.humidityMin ?? null,
      humidityMax: g?.humidityMax ?? null,
      feelsMin: g?.feelsMin ?? null,
      feelsMax: g?.feelsMax ?? null,
      windMax: g?.windMax ?? null,
      gustMax: g?.gustMax ?? null,
      hours: hourly.filter((h) => dateKey(h.time, tz) === k)
    };
  });
}

const PRECIP_WORDS = [
  [/freezing rain|freezing drizzle/i, "Freezing rain"],
  [/sleet|ice pellets/i, "Sleet"],
  [/snow|flurr|blizzard/i, "Snow"],
  [/thunder|t-storm/i, "Storms"],
  [/rain|shower|drizzle/i, "Rain"]
];
export function precipKind(text) {
  for (const [re, label] of PRECIP_WORDS) if (re.test(String(text || ""))) return label;
  return null;
}

function clock(iso, tz) {
  try { return new Date(iso).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric" }); } catch { return ""; }
}
function dayWord(iso, tz, nowIso) {
  const k = dateKey(iso, tz), today = dateKey(nowIso, tz);
  if (k === today) return "";
  const tomorrow = dateKey(new Date(Date.parse(nowIso) + 86400000).toISOString(), tz);
  if (k === tomorrow) return Number(new Date(iso).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" })) < 5 ? "tonight" : "tomorrow";
  try { return new Date(iso).toLocaleDateString("en-US", { timeZone: tz, weekday: "long" }); } catch { return ""; }
}

/**
 * One line for the hero about precipitation in the next 24 hours, or null when
 * none is likely (no line beats a "no rain" line). Uses the hourly forecast's
 * chance + wording, and the gridpoint amounts when they're there.
 */
export function precipOutlook(snapshot, tz, { now = Date.now(), likely = 40 } = {}) {
  const hours = (snapshot?.hourly || []).filter((h) => Date.parse(h.startTime) + 3600000 > now).slice(0, 24);
  if (!hours.length) return null;
  const wet = (h) => (h.precipProbabilityPercent || 0) >= likely && !!precipKind(h.description);
  const nowIso = new Date(now).toISOString();
  const amountsBetween = (fromIso, toIso) => {
    const a = Date.parse(fromIso), b = Date.parse(toIso);
    let rain = 0, snow = 0;
    for (const g of snapshot?.gridHourly || []) {
      const t = Date.parse(g.time);
      if (t >= a && t < b) { rain += g.rainIn || 0; snow += g.snowIn || 0; }
    }
    return { rain, snow };
  };
  const startIdx = hours.findIndex(wet);
  if (startIdx < 0) return null;
  let endIdx = hours.slice(startIdx).findIndex((h) => !wet(h));
  endIdx = endIdx < 0 ? hours.length : startIdx + endIdx;
  const first = hours[startIdx];
  const kind = precipKind(first.description);
  const endIso = endIdx < hours.length ? hours[endIdx].startTime : new Date(Date.parse(hours[hours.length - 1].startTime) + 3600000).toISOString();
  const { rain, snow } = amountsBetween(first.startTime, endIso);
  const amount = kind === "Snow" ? amountLabel(snow, { snow: true }) : (kind === "Freezing rain" || kind === "Sleet") ? null : amountLabel(rain);
  const at = (iso) => [clock(iso, tz), dayWord(iso, tz, nowIso)].filter(Boolean).join(" ");
  let text;
  if (startIdx === 0) {
    text = endIdx < hours.length ? `${kind} until about ${at(endIso)}` : `${kind} through the next 24 hours`;
  } else {
    text = `${kind} likely from about ${at(first.startTime)}`;
    if (endIdx < hours.length) text += ` to ${at(endIso)}`;
  }
  if (amount && amount !== "A trace") text += ` · ${kind === "Snow" ? "about " : ""}${amount.replace(/^Under/, "under")}`;
  return { kind, text };
}

// Label for a radar frame: its clock time when known, else minutes ago.
export function radarFrameLabel(frame, tz) {
  if (!frame) return "";
  if (frame.time) {
    try { return new Date(frame.time).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }); } catch { /* fall through */ }
  }
  return frame.minutesAgo ? `−${frame.minutesAgo} min` : "Now";
}

// The radar loop's frames when the weather function can't list them (an older
// deploy, or it's down): the same Iowa Environmental Mesonet tile layers, just
// without clock times, so the loop still plays and reads "−55 min … Now".
export function fallbackRadarFrames(count = 12) {
  const frames = [];
  for (let i = count - 1; i >= 0; i--) {
    const ago = i * 5;
    const layer = ago === 0 ? "nexrad-n0q-900913" : `nexrad-n0q-900913-m${String(ago).padStart(2, "0")}m`;
    frames.push({ minutesAgo: ago, time: null, url: `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/${layer}/{z}/{x}/{y}.png` });
  }
  return frames;
}

// Frostbite on exposed skin, from the wind chill, per the National Weather Service's
// wind chill chart (its shaded bands: about 30, 10 and 5 minutes). null above −19°F.
export function frostbiteMinutes(feelsF) {
  if (feelsF == null || !isFinite(feelsF)) return null;
  if (feelsF <= -48) return 5;
  if (feelsF <= -33) return 10;
  if (feelsF <= -19) return 30;
  return null;
}
export function frostbiteText(feelsF) {
  const m = frostbiteMinutes(feelsF);
  return m ? `Frostbite possible on exposed skin in about ${m} minutes` : null;
}

/**
 * Wind chill guidance for the hero: now, or the coldest wind chill coming in the
 * next 24 hours when that reaches frostbite range. null when it's not that cold.
 */
export function coldOutlook(snapshot, tz, { now = Date.now() } = {}) {
  const feelsNow = snapshot?.current?.apparentTemperatureF;
  const nowMin = frostbiteMinutes(feelsNow);
  if (nowMin) return { minutes: nowMin, text: `Wind chill ${Math.round(feelsNow)}° · frostbite on exposed skin in about ${nowMin} min` };
  let low = null;
  for (const g of snapshot?.gridHourly || []) {
    const t = Date.parse(g.time);
    if (!(t >= now - 3600000 && t < now + 24 * 3600000) || g.feelsF == null) continue;
    if (!low || g.feelsF < low.feelsF) low = g;
  }
  const m = low ? frostbiteMinutes(low.feelsF) : null;
  if (!m) return null;
  const nowIso = new Date(now).toISOString();
  const when = [clock(low.time, tz), dayWord(low.time, tz, nowIso)].filter(Boolean).join(" ");
  return { minutes: m, text: `Wind chills near ${Math.round(low.feelsF)}° around ${when} · frostbite in about ${m} min` };
}

// One hour of the hourly forecast with the gridpoint numbers for the same hour
// (feels-like, gusts, amounts, cloud cover), for the hour you tap.
export function hourDetail(snapshot, index) {
  const h = (snapshot?.hourly || [])[index];
  if (!h) return null;
  const t = Date.parse(h.startTime);
  const g = (snapshot?.gridHourly || []).find((x) => Math.abs(Date.parse(x.time) - t) < 30 * 60000) || null;
  return {
    time: h.startTime,
    description: h.description || "",
    tempF: h.temperatureF ?? null,
    feelsF: g?.feelsF ?? null,
    pop: h.precipProbabilityPercent ?? null,
    rainIn: g?.rainIn ?? null,
    snowIn: g?.snowIn ?? null,
    windMph: h.windMph ?? null,
    windDir: h.windDirectionCardinal || "",
    gustMph: g?.gustMph ?? null,
    humidity: h.humidityPercent ?? null,
    dewPointF: h.dewPointF ?? null,
    sky: g?.sky ?? null,
  };
}
