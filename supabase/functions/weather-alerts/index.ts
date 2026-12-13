// weather-alerts — push National Weather Service warnings to each person's iPhone.
// Supabase Edge Function (Deno), called every 10 minutes by pg_cron through pg_net
// (migrations/2026-12-11-weather-alerts.sql), only while someone has alerts on.
// WEATHER.md "Alerts on your phone".
//
// Per run: read live_weather_alerts (level + up to 5 places per person), read the
// active alerts for each place from api.weather.gov (one request per distinct place,
// shared between people), push each new one through the `push` function, and record
// it in live_weather_alerts_sent so it's pushed once. Updates of an alert already
// pushed aren't pushed again (pick.js isRepeat). Sent rows older than 14 days are pruned.
//
// Who may call it: only a caller holding the Vault key `weather_alerts_key` (checked by
// weather_alerts_key_ok). The gateway's JWT check is off because pg_net sends none.
// A second call within MIN_INTERVAL_MS is skipped.
//
// Provided by Supabase: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
// Optional secret: WEATHER_ALERTS_DISABLED=1 switches it off.

import { shouldPush, isRepeat, alertWords, placesOf } from "./pick.js";

const MIN_INTERVAL_MS = 4 * 60 * 1000;
const MAX_PUSHES_PER_PERSON = 3; // per run — a burst of alerts still can't flood the phone
const NWS_UA = "Liv family app (weather alerts; https://effervescent-malabi-e0af55.netlify.app)";
let lastRun = 0; // per warm instance

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Ctx = { url: string; key: string };
async function rest(c: Ctx, path: string, init: RequestInit = {}) {
  const res = await fetch(`${c.url}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: c.key, authorization: `Bearer ${c.key}`, "content-type": "application/json", accept: "application/json", ...(init.headers || {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`rest ${res.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

async function keyOk(c: Ctx, key: string) {
  if (key.length < 32) return false;
  try { return (await rest(c, "rpc/weather_alerts_key_ok", { method: "POST", body: JSON.stringify({ p_key: key }) })) === true; } catch { return false; }
}

async function activeAlerts(lat: number, lon: number) {
  const res = await fetch(`https://api.weather.gov/alerts/active?point=${lat},${lon}`, {
    headers: { "user-agent": NWS_UA, accept: "application/geo+json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`nws ${res.status}`);
  const data = await res.json();
  return (data?.features || []).map((f: { properties?: Record<string, unknown> }) => f?.properties).filter(Boolean);
}

async function push(c: Ctx, to: string, title: string, body: string) {
  const res = await fetch(`${c.url}/functions/v1/push`, {
    method: "POST",
    headers: { authorization: `Bearer ${c.key}`, "content-type": "application/json" },
    body: JSON.stringify({ op: "notify", to, what: "weather_alert", title, body }),
  });
  return res.ok ? await res.json().catch(() => ({})) : { sent: 0, error: res.status };
}

async function runOnce(c: Ctx) {
  const people = await rest(c, "live_weather_alerts?select=user_id,level,places&level=neq.off") as { user_id: string; level: string; places: unknown }[];
  const since = new Date(Date.now() - 14 * 86400000).toISOString();
  const sentRows = await rest(c, `live_weather_alerts_sent?select=user_id,alert_id,event&sent_at=gt.${since}`) as { user_id: string; alert_id: string; event: string | null }[];
  const sentBy = new Map<string, Set<string>>();
  const eventOf = new Map<string, string>();
  for (const r of sentRows || []) {
    if (!sentBy.has(r.user_id)) sentBy.set(r.user_id, new Set());
    sentBy.get(r.user_id)!.add(r.alert_id);
    if (r.event) eventOf.set(r.alert_id, r.event);
  }
  const byPoint = new Map<string, Promise<Record<string, unknown>[]>>();
  const out = { people: people?.length || 0, points: 0, pushed: 0, failedPoints: 0 };
  for (const person of people || []) {
    const sent = sentBy.get(person.user_id) || new Set<string>();
    let pushes = 0;
    const seenThisRun = new Set<string>();
    for (const place of placesOf(person)) {
      const k = `${place.lat},${place.lon}`;
      if (!byPoint.has(k)) { byPoint.set(k, activeAlerts(place.lat, place.lon)); out.points++; }
      let alerts: Record<string, unknown>[] = [];
      try { alerts = await byPoint.get(k)!; } catch { out.failedPoints++; continue; }
      for (const p of alerts) {
        const id = String(p.id || "");
        if (!id || sent.has(id) || seenThisRun.has(id)) continue;
        if (!shouldPush(p, person.level)) continue;
        seenThisRun.add(id);
        // Record first, so a crash mid-push can't make it push twice.
        await rest(c, "live_weather_alerts_sent?on_conflict=user_id,alert_id", {
          method: "POST", headers: { prefer: "resolution=ignore-duplicates,return=minimal" },
          body: JSON.stringify({ user_id: person.user_id, alert_id: id, event: String(p.event || "").slice(0, 80) }),
        });
        const repeat = isRepeat(p, sent, eventOf);
        sent.add(id);
        eventOf.set(id, String(p.event || ""));
        if (repeat || pushes >= MAX_PUSHES_PER_PERSON) continue;
        const words = alertWords(p, place.label, place.tz);
        const r = await push(c, person.user_id, words.title, words.body);
        if (r?.sent) { pushes++; out.pushed++; }
      }
    }
  }
  await rest(c, `live_weather_alerts_sent?sent_at=lt.${since}`, { method: "DELETE", headers: { prefer: "return=minimal" } }).catch(() => {});
  return out;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "POST only" });
  if (Deno.env.get("WEATHER_ALERTS_DISABLED") === "1") return json(503, { error: "switched off" });
  const c: Ctx = { url: (Deno.env.get("SUPABASE_URL") || "").replace(/\/+$/, ""), key: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "" };
  if (!c.url || !c.key) return json(500, { error: "not configured" });
  if (!(await keyOk(c, req.headers.get("x-job-key") || ""))) return json(401, { error: "not allowed" });
  if (Date.now() - lastRun < MIN_INTERVAL_MS) return json(200, { skipped: "ran recently" });
  lastRun = Date.now();
  try {
    return json(200, await runOnce(c));
  } catch (e) {
    console.error("[weather-alerts]", String(e).slice(0, 300));
    return json(502, { error: String(e).slice(0, 160) });
  }
});
