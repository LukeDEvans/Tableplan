// push — iPhone push through Apple (APNs). Supabase Edge Function.
// IOS_NOTIFICATIONS_DESIGN.md §6 (Phase 2) and CALLS_DESIGN.md §2 (call rings).
//
// Lives in Supabase rather than Netlify so its secrets take effect without a Netlify
// deploy. Every call carries the person's sign-in; rows in live_push_subscriptions are
// written here with the service key (the table's own policies let a person read and
// delete only their own rows; anon has no access).
//
// One POST endpoint, body { op, ... }, Authorization: Bearer <sign-in>:
//   register   { platform: "apns" | "apns-voip", token, deviceId, env } — this device's
//              token; replaces an older token for the same device and kind.
//   unregister { deviceId } — this device's rows (sign-out).
//   test       {} — "Test from Liv" to each of my iPhones. At most one every 20 s.
//   notify     { what: "liv_done" | "liv_needs_you" | "liv_failed" } — Liv finished while
//              the app was away (#29); fixed words to each of my iPhones.
//              With the service key instead of a sign-in: { to, what: "household_question" |
//              "household_answer", from } — liv-mcp telling another household member (#31);
//              { to, what: "weather_alert", title, body } — weather-alerts (WEATHER.md).
//   mention    { to: [userId…] } — "<name> mentioned you in a comment." to each person named
//              in a document comment (WORD_PROCESSOR_DESIGN §19), only people who share a
//              household with the caller, at most 5, no document name or text (Safe
//              documents are encrypted). At most one every 20 s per caller.
//   call       { to: [userId ≤ 3], conv, callId, video } — a VoIP ring to the callees'
//              iPhones (CALLS_DESIGN.md §2): only people the caller can message
//              (msg_can_see, asked as the caller); call id, conversation id, the caller's
//              household name and audio/video only. 30 an hour per caller. CALLS_DISABLED=1
//              turns calls off. The Mac app never registers for calls.
//   missed     { to, callId } — "Missed call from <name>" to the same people.
// Replies list what Apple said per device: { sent, results: [{ device, status, reason }] }.
//
// Secrets: APNS_KEY_P8, APNS_KEY_ID, APNS_TEAM_ID, APNS_BUNDLE_ID.
// Provided by Supabase: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
// PUSH_DISABLED=1 switches it off.

import { apnsRequest, alertPayload, isDeadToken, providerToken, ringPayload, TOKEN_RE, type Kind } from "./apns.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEVICE_RE = /^[A-Za-z0-9_-]{8,64}$/;
const COOLDOWN_MS = 20_000;
const NOTIFY_WORDS: Record<string, { title: string; body: string }> = {
  liv_done: { title: "Liv", body: "Your answer is ready." },
  liv_needs_you: { title: "Liv", body: "Liv needs your OK to finish." },
  liv_failed: { title: "Liv", body: "Liv couldn't finish that — open the chat to see why." },
  // Standing jobs (#28)
  liv_job_done: { title: "Liv", body: "A standing job finished." },
  liv_checkin_needs_you: { title: "Liv", body: "Your nightly check-in is ready." },
  liv_job_needs_you: { title: "Liv", body: "A standing job needs your OK." },
  liv_job_failed: { title: "Liv", body: "A standing job didn't finish — open the chat to see why." },
  // Evals (step 11): a model check finished.
  liv_models_done: { title: "Liv", body: "Liv's model check finished — open the chat to see the scores." },
};
// The words for a notify: fixed, apart from a household member's display name
// (letters, spaces, - and ' only, 40 at most).
function notifyWords(what: string, from: string) {
  const name = from.normalize("NFC").replace(/[^\p{L}\p{M} '\-]/gu, "").trim().slice(0, 40) || "Someone";
  if (what === "household_question") return { title: "Liv", body: `${name} asked you something.` };
  if (what === "household_answer") return { title: "Liv", body: `${name} answered your question.` };
  return NOTIFY_WORDS[what] || null;
}

const ALLOWED_ORIGINS = [
  /^https:\/\/effervescent-malabi-e0af55\.netlify\.app$/,
  /^https:\/\/[a-z0-9-]+--effervescent-malabi-e0af55\.netlify\.app$/,
  /^capacitor:\/\/localhost$/,
  /^http:\/\/localhost:4174$/,
  /^http:\/\/127\.0\.0\.1:4174$/,
];
function cors(origin: string | null): Record<string, string> {
  const ok = origin && ALLOWED_ORIGINS.some((re) => re.test(origin));
  return {
    ...(ok ? { "access-control-allow-origin": origin! } : {}),
    "access-control-allow-headers": "authorization, content-type, apikey, x-client-info",
    "access-control-allow-methods": "POST, OPTIONS",
    vary: "origin",
  };
}
function reply(status: number, body: unknown, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...cors(origin) } });
}

const SUPABASE_URL = () => Deno.env.get("SUPABASE_URL")!;
const SERVICE = () => Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
async function rest(path: string, init: RequestInit = {}) {
  const res = await fetch(`${SUPABASE_URL()}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SERVICE(), authorization: `Bearer ${SERVICE()}`, "content-type": "application/json", ...(init.headers || {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`rest ${res.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

function tokenAal(auth: string): string {
  try {
    const part = auth.replace(/^Bearer\s+/i, "").split(".")[1] || "";
    return JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))).aal || "";
  } catch { return ""; }
}

// The signed-in person, or null. A sign-in that skipped the authenticator code is refused
// when a factor is verified (the tables' require_mfa_when_enrolled rule; this path is service role).
async function whoIs(auth: string): Promise<string | null> {
  if (!/^Bearer [A-Za-z0-9._-]+$/.test(auth)) return null;
  const who = await fetch(`${SUPABASE_URL()}/auth/v1/user`, { headers: { apikey: Deno.env.get("SUPABASE_ANON_KEY")!, authorization: auth } });
  if (!who.ok) return null;
  const user = await who.json();
  if (tokenAal(auth) !== "aal2" && Array.isArray(user?.factors) && user.factors.some((f: { status?: string }) => f?.status === "verified")) return null;
  return UUID_RE.test(String(user?.id || "")) ? user.id : null;
}

type Row = { id: string; device_id: string | null; platform: string; env: string | null; subscription: { token?: string } };

async function sendTo(rows: Row[], kind: Kind, payload: unknown) {
  const p8 = Deno.env.get("APNS_KEY_P8") || "";
  const keyId = Deno.env.get("APNS_KEY_ID") || "";
  const teamId = Deno.env.get("APNS_TEAM_ID") || "";
  const bundleId = Deno.env.get("APNS_BUNDLE_ID") || "";
  if (!p8 || !keyId || !teamId || !bundleId) throw new Error("APNs secrets missing");
  const jwt = await providerToken(p8, keyId, teamId);
  const results = [];
  for (const row of rows) {
    const token = String(row.subscription?.token || "");
    if (!TOKEN_RE.test(token)) continue;
    const { url, init } = apnsRequest(kind, { bundleId, env: row.env === "sandbox" ? "sandbox" : "production", token, jwt, payload });
    let status = 0, reason = "";
    try {
      const res = await fetch(url, init);
      status = res.status;
      if (status !== 200) { try { reason = (await res.json())?.reason || ""; } catch { /* no body */ } }
    } catch (e) { reason = `network: ${(e as Error).message}`.slice(0, 120); }
    if (isDeadToken(status, reason)) await rest(`live_push_subscriptions?id=eq.${row.id}`, { method: "DELETE" }).catch(() => {});
    results.push({ device: row.device_id, status, reason });
  }
  return { sent: results.filter((r) => r.status === 200).length, results };
}

// One test or ring every COOLDOWN_MS per person; stamps tested_at on their rows.
async function takeCooldown(userId: string): Promise<boolean> {
  const rows: { tested_at: string | null }[] = await rest(`live_push_subscriptions?select=tested_at&user_id=eq.${userId}&tested_at=not.is.null&order=tested_at.desc&limit=1`);
  const last = rows?.[0]?.tested_at ? Date.parse(rows[0].tested_at) : 0;
  if (Date.now() - last < COOLDOWN_MS) return false;
  await rest(`live_push_subscriptions?user_id=eq.${userId}`, { method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify({ tested_at: new Date().toISOString() }) });
  return true;
}

// Mentions: one send every 20 s per caller, kept in memory per instance (best effort;
// the household check above is what keeps it to family).
const lastMention = new Map<string, number>();
async function takeMentionCooldown(userId: string): Promise<boolean> {
  const now = Date.now();
  if (now - (lastMention.get(userId) || 0) < COOLDOWN_MS) return false;
  lastMention.set(userId, now);
  return true;
}

// Calls (CALLS_DESIGN.md §5): at most 30 rings an hour per caller (per running copy of
// this function; a ring that gets through still only reaches people the caller can message).
const callRings = new Map<string, number[]>();
function takeCallRing(userId: string): boolean {
  const now = Date.now();
  const recent = (callRings.get(userId) || []).filter((t) => now - t < 3600_000);
  if (recent.length >= 30) { callRings.set(userId, recent); return false; }
  recent.push(now);
  callRings.set(userId, recent);
  return true;
}
// Can the caller message this person? Asked as the caller (msg_can_see: a contact, or
// someone they share a conversation with), so the database's own rule decides.
async function canSee(auth: string, other: string): Promise<boolean> {
  const res = await fetch(`${SUPABASE_URL()}/rest/v1/rpc/msg_can_see`, {
    method: "POST",
    headers: { apikey: Deno.env.get("SUPABASE_ANON_KEY")!, authorization: auth, "content-type": "application/json" },
    body: JSON.stringify({ p_other: other }),
  });
  return res.ok && (await res.json().catch(() => false)) === true;
}
async function callerName(userId: string): Promise<string> {
  const rows: { display_name: string | null }[] = await rest(`live_group_members?select=display_name&user_id=eq.${userId}&display_name=not.is.null&limit=1`).catch(() => []);
  return (rows[0]?.display_name || "Someone").normalize("NFC").replace(/[^\p{L}\p{M} '\-]/gu, "").trim().slice(0, 40) || "Someone";
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== "POST") return reply(405, { error: "method" }, origin);
  if (Deno.env.get("PUSH_DISABLED") === "1") return reply(503, { error: "disabled" }, origin);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return reply(400, { error: "json" }, origin); }
  const op = typeof body?.op === "string" ? body.op : "";

  try {
    // Service to service (liv-mcp, household questions #31): notify another person.
    const auth = req.headers.get("authorization") || "";
    if (op === "notify" && SERVICE() && auth === `Bearer ${SERVICE()}`) {
      const to = String(body.to || "");
      // weather-alerts: a National Weather Service alert (WEATHER.md). The words are NWS's
      // event name and the place/time, already cleaned there; cleaned again here.
      if (body.what === "weather_alert") {
        const clean = (v: unknown, n: number) => String(v || "").normalize("NFC").replace(/[^\p{L}\p{N} .,:;'’\-–()/&°·]/gu, " ").replace(/\s+/g, " ").trim().slice(0, n);
        const title = clean(body.title, 80), text = clean(body.body, 160);
        if (!UUID_RE.test(to) || !title) return reply(400, { error: "notify" }, origin);
        const targets: Row[] = await rest(`live_push_subscriptions?select=id,device_id,platform,env,subscription&user_id=eq.${to}&platform=eq.apns`);
        if (!targets.length) return reply(200, { sent: 0, results: [] }, origin);
        return reply(200, await sendTo(targets, "alert", alertPayload(title, text, "#weather")), origin);
      }
      const words = notifyWords(String(body.what || ""), String(body.from || ""));
      if (!UUID_RE.test(to) || !words) return reply(400, { error: "notify" }, origin);
      const targets: Row[] = await rest(`live_push_subscriptions?select=id,device_id,platform,env,subscription&user_id=eq.${to}&platform=eq.apns`);
      if (!targets.length) return reply(200, { sent: 0, results: [] }, origin);
      return reply(200, await sendTo(targets, "alert", alertPayload(words.title, words.body, "#liv")), origin);
    }
    const userId = await whoIs(auth);
    if (!userId) return reply(401, { error: "sign in" }, origin);

    if (op === "register") {
      const platform = String(body.platform || "");
      const token = String(body.token || "").toLowerCase();
      const deviceId = String(body.deviceId || "");
      const env = body.env === "sandbox" ? "sandbox" : "production";
      if (!["apns", "apns-voip"].includes(platform) || !TOKEN_RE.test(token) || !DEVICE_RE.test(deviceId)) return reply(400, { error: "token" }, origin);
      const endpoint = `${platform === "apns" ? "apns" : "voip"}:${token}`;
      // An older token for this device and kind is retired first.
      await rest(`live_push_subscriptions?user_id=eq.${userId}&device_id=eq.${deviceId}&platform=eq.${platform}&endpoint=neq.${encodeURIComponent(endpoint)}`, { method: "DELETE" });
      await rest("live_push_subscriptions?on_conflict=endpoint", {
        method: "POST",
        headers: { prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ user_id: userId, endpoint, subscription: { token, env }, platform, device_id: deviceId, env, updated_at: new Date().toISOString() }),
      });
      return reply(200, { ok: true }, origin);
    }

    if (op === "unregister") {
      const deviceId = String(body.deviceId || "");
      if (!DEVICE_RE.test(deviceId)) return reply(400, { error: "device" }, origin);
      await rest(`live_push_subscriptions?user_id=eq.${userId}&device_id=eq.${deviceId}`, { method: "DELETE" });
      return reply(200, { ok: true }, origin);
    }

    if (op === "test") {
      const targets: Row[] = await rest(`live_push_subscriptions?select=id,device_id,platform,env,subscription&user_id=eq.${userId}&platform=eq.apns`);
      if (!targets.length) return reply(200, { sent: 0, results: [], note: "no iPhone has registered for notifications yet" }, origin);
      if (!(await takeCooldown(userId))) return reply(429, { error: "wait a few seconds" }, origin);
      return reply(200, await sendTo(targets, "alert", alertPayload("Test from Liv", "Notifications are working.")), origin);
    }

    // A call (CALLS_DESIGN.md §2): ring the callees' iPhones with a VoIP push holding
    // only the call id, the conversation id, the caller's name and audio/video. The
    // invite itself (with the call's key) is sealed in their inbox. "missed": a plain
    // alert, "Missed call from <name>", once the caller gives up.
    if (op === "call" || op === "missed") {
      if (Deno.env.get("CALLS_DISABLED") === "1") return reply(503, { error: "calls are off" }, origin);
      const to = [...new Set((Array.isArray(body.to) ? body.to : []).map(String))].filter((id) => UUID_RE.test(id) && id !== userId).slice(0, 3);
      const callId = String(body.callId || "");
      if (!to.length || !UUID_RE.test(callId)) return reply(400, { error: "to" }, origin);
      if (op === "call" && !UUID_RE.test(String(body.conv || ""))) return reply(400, { error: "conv" }, origin);
      const allowed: string[] = [];
      for (const id of to) if (await canSee(auth, id)) allowed.push(id);
      if (!allowed.length) return reply(200, { sent: 0, results: [] }, origin);
      if (!takeCallRing(userId)) return reply(429, { error: "too many calls" }, origin); // rings and missed-call alerts share the 30/hour
      const name = await callerName(userId);
      const platform = op === "call" ? "apns-voip" : "apns";
      const targets: Row[] = await rest(`live_push_subscriptions?select=id,device_id,platform,env,subscription&user_id=in.(${allowed.join(",")})&platform=eq.${platform}`);
      if (!targets.length) return reply(200, { sent: 0, results: [] }, origin);
      if (op === "missed") return reply(200, await sendTo(targets, "alert", alertPayload("Liv", `Missed call from ${name}`, "#mail")), origin);
      return reply(200, await sendTo(targets, "voip", { ...ringPayload(callId, name, body.video !== false), conv: String(body.conv) }), origin);
    }

    // Liv finished while the app was away (AI_ASSISTANT_DESIGN.md #29). Fixed words
    // only — the caller picks which, never the text — so nothing private reaches the
    // lock screen. Called by liv-assistant with the person's own sign-in.
    if (op === "mention") {
      const to = [...new Set((Array.isArray(body.to) ? body.to : []).map(String))].filter((id) => UUID_RE.test(id) && id !== userId).slice(0, 5);
      if (!to.length) return reply(400, { error: "to" }, origin);
      const mine: { group_id: string; display_name: string | null }[] = await rest(`live_group_members?select=group_id,display_name&user_id=eq.${userId}`);
      const groups = mine.map((m) => m.group_id).filter((g) => UUID_RE.test(g));
      if (!groups.length) return reply(200, { sent: 0, results: [] }, origin);
      const shared: { user_id: string }[] = await rest(`live_group_members?select=user_id&group_id=in.(${groups.join(",")})&user_id=in.(${to.join(",")})`);
      const allowed = [...new Set(shared.map((r) => r.user_id))];
      if (!allowed.length) return reply(200, { sent: 0, results: [] }, origin);
      if (!(await takeMentionCooldown(userId))) return reply(429, { error: "wait a few seconds" }, origin);
      const name = (mine.find((m) => m.display_name)?.display_name || "Someone").normalize("NFC").replace(/[^\p{L}\p{M} '\-]/gu, "").trim().slice(0, 40) || "Someone";
      const targets: Row[] = await rest(`live_push_subscriptions?select=id,device_id,platform,env,subscription&user_id=in.(${allowed.join(",")})&platform=eq.apns`);
      if (!targets.length) return reply(200, { sent: 0, results: [] }, origin);
      return reply(200, await sendTo(targets, "alert", alertPayload("Liv", `${name} mentioned you in a comment.`, "#documents")), origin);
    }

    if (op === "notify") {
      const words = String(body.what || "").startsWith("liv_") ? notifyWords(String(body.what || ""), "") : null;
      if (!words) return reply(400, { error: "what" }, origin);
      const targets: Row[] = await rest(`live_push_subscriptions?select=id,device_id,platform,env,subscription&user_id=eq.${userId}&platform=eq.apns`);
      if (!targets.length) return reply(200, { sent: 0, results: [] }, origin);
      return reply(200, await sendTo(targets, "alert", alertPayload(words.title, words.body, "#liv")), origin);
    }

    return reply(400, { error: "op" }, origin);
  } catch (e) {
    console.error("push", (e as Error).message);
    return reply(502, { error: (e as Error).message.slice(0, 160) }, origin);
  }
});
