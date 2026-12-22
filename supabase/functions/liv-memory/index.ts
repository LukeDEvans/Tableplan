// liv-memory — Liv's automatic memory pass (AI_ASSISTANT_DESIGN.md decision #13;
// step 4c). Supabase Edge Function (Deno).
//
//   1. submit  (the signed-in app, after a chat goes quiet): the recent transcript and
//      the facts the device already knows → one Message Batches request to Haiku
//      (half price) → a row in assistant_memory_jobs (ids and status only). Neither the
//      chat nor the known facts are stored here — Personal facts are only ever kept
//      sealed (#21).
//   2. collect (pg_cron every 20 minutes, with the key kept in Supabase Vault): ended
//      batches → facts (assistant-memory-pass.js) → Personal facts SEALED to the
//      person's newest Liv public key (the server can add them, never read them —
//      #21), Household facts saved only from the household admin's chats (#14) →
//      usage logged (counts toward the person's share, #20) → the job closed.
//
//   3. server_key (the signed-in app): the public key a device wraps its Liv keys to when
//      its owner turns on "Use my memory when Liv is closed" (owner, 2026-12-22).
//   4. recall  (liv-assistant only, for a standing job or check-in): opens THAT person's
//      facts and past chats, only if they turned it on (assistant_server_access).
//
// Who may call: recall needs the service key itself; submit needs the person's sign-in (aal2 when they have a factor, like
// every function); collect needs `x-memory-key`, checked by Postgres
// (liv_memory_key_ok). The gateway's JWT check is off (pg_cron sends none).
// Secrets: ANTHROPIC_API_KEY; LIV_MEMORY_DISABLED=1 switches it off.

import { batchRequest, parseFacts, routeFacts, passCost, PASS_MODEL, sealFact, openFact, openArchive, deriveServerKeys, openServerAccess, memoryBlock, recallText, cleanArchive, looseEnds, loadSodium, toB64, fromB64 } from "./lib.bundle.js";

const ALLOWED_ORIGINS = [
  /^https:\/\/effervescent-malabi-e0af55\.netlify\.app$/,
  /^https:\/\/[a-z0-9-]+--effervescent-malabi-e0af55\.netlify\.app$/,
  /^capacitor:\/\/localhost$/,
  /^http:\/\/localhost:4174$/,
  /^http:\/\/127\.0\.0\.1:4174$/,
];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY = 200_000;
const MAX_PER_DAY = 20;
const MIN_GAP_MS = 2 * 60 * 1000;
const EXPIRE_MS = 26 * 3600 * 1000;

const env = (k: string) => ((globalThis as any).Deno?.env.get(k) || "").trim();
const enc = encodeURIComponent;

function cors(origin: string | null): Record<string, string> {
  if (!origin || !ALLOWED_ORIGINS.some((re) => re.test(origin))) return {};
  return { "access-control-allow-origin": origin, "access-control-allow-headers": "authorization, content-type, apikey", "access-control-allow-methods": "POST, OPTIONS", vary: "origin" };
}
const json = (status: number, body: unknown, h: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...h } });

function svc() {
  const k = env("SUPABASE_SERVICE_ROLE_KEY");
  const headers = { apikey: k, authorization: `Bearer ${k}`, "content-type": "application/json" };
  const base = `${env("SUPABASE_URL")}/rest/v1/`;
  return {
    async get(path: string) { const r = await fetch(base + path, { headers }); if (!r.ok) throw new Error(`get ${r.status}`); return r.json(); },
    async send(method: string, path: string, body: unknown, prefer = "return=representation") {
      const r = await fetch(base + path, { method, headers: { ...headers, prefer }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`${method} ${r.status}`);
      const t = await r.text();
      return t ? JSON.parse(t) : null;
    },
    async rpc(name: string, args: unknown) { const r = await fetch(`${base}rpc/${name}`, { method: "POST", headers, body: JSON.stringify(args) }); if (!r.ok) throw new Error(`rpc ${r.status}`); return r.json(); },
  };
}

function anthropic(path: string, init: RequestInit = {}) {
  return fetch(`https://api.anthropic.com/v1/${path}`, {
    ...init,
    headers: { "x-api-key": env("ANTHROPIC_API_KEY"), "anthropic-version": "2023-06-01", "content-type": "application/json", ...(init.headers || {}) },
  });
}

function tokenAal(token: string): string {
  try { return JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).aal || ""; } catch { return ""; }
}

async function signedIn(auth: string) {
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token || token === auth) return null;
  const r = await fetch(`${env("SUPABASE_URL")}/auth/v1/user`, { headers: { apikey: env("SUPABASE_ANON_KEY"), authorization: `Bearer ${token}` } });
  if (!r.ok) return null;
  const u = await r.json();
  const factors = Array.isArray(u?.factors) ? u.factors : [];
  if (tokenAal(token) !== "aal2" && factors.some((f: { status?: string }) => f?.status === "verified")) return null;
  return UUID_RE.test(String(u?.id || "")) ? u : null;
}

// ── submit ──
async function submit(req: Request, origin: string | null) {
  const h = cors(origin);
  const user = await signedIn(req.headers.get("authorization") || "");
  if (!user) return json(401, { error: "sign in" }, h);
  const raw = await req.text();
  if (raw.length > MAX_BODY) return json(413, { error: "too large" }, h);
  let body: { op?: string; messages?: unknown[]; known?: unknown[]; name?: string; today?: string };
  try { body = JSON.parse(raw); } catch { return json(400, { error: "json" }, h); }
  if (body.op === "server_key") {
    const k = await serverKeys(svc());
    return k ? json(200, { box_pub: toB64(k.boxPub), kem_pub: toB64(k.kemPub) }, h) : json(503, { error: "not set up" }, h);
  }
  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (messages.length < 2) return json(200, { skipped: "nothing to remember" }, h);
  const s = svc();
  // Bounded: one pass at a time per person, at most MAX_PER_DAY a day, and not past their share.
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const recent = await s.get(`assistant_memory_jobs?user_id=eq.${enc(user.id)}&created_at=gte.${enc(since)}&select=created_at,status&order=created_at.desc&limit=${MAX_PER_DAY}`);
  if (recent.length >= MAX_PER_DAY) return json(200, { skipped: "daily limit" }, h);
  if (recent[0] && Date.now() - Date.parse(recent[0].created_at) < MIN_GAP_MS) return json(200, { skipped: "too soon" }, h);
  try {
    const b = await s.rpc("assistant_budget_state", { p_user: user.id });
    const shares = b?.shares || {};
    const people = Array.isArray(b?.people) ? b.people : [];
    const share = user.id in shares ? Number(shares[user.id]) : Math.max(0, 15 - Object.values(shares).reduce((a: number, v) => a + Number(v), 0)) / Math.max(1, people.filter((p: string) => !(p in shares)).length || 1);
    if (Number(b?.person) >= share) return json(200, { skipped: "budget" }, h);
  } catch { /* budget lookup failed: let the pass run (it costs fractions of a cent) */ }
  const jobId = crypto.randomUUID();
  const known = (Array.isArray(body.known) ? body.known : []).filter((k) => typeof k === "string") as string[];
  const r = await anthropic("messages/batches", { method: "POST", body: JSON.stringify({ requests: [batchRequest({ customId: jobId, name: String(body.name || "").slice(0, 60), messages, known, today: /^\d{4}-\d{2}-\d{2}$/.test(String(body.today || "")) ? body.today : "" })] }) });
  if (!r.ok) { console.error("[liv-memory] batch create", r.status); return json(502, { error: "couldn't start the memory pass" }, h); }
  const batch = await r.json();
  await s.send("POST", "assistant_memory_jobs", { id: jobId, user_id: user.id, batch_id: String(batch.id || ""), status: "pending" }, "return=minimal");
  return json(202, { job: jobId }, h);
}

// ── collect ──
async function collect() {
  const s = svc();
  const jobs = await s.get(`assistant_memory_jobs?status=eq.pending&select=id,user_id,batch_id,created_at&order=created_at.asc&limit=20`);
  if (!jobs.length) return { jobs: 0 };
  await loadSodium();
  let saved = 0;
  for (const job of jobs) {
    try {
      if (Date.now() - Date.parse(job.created_at) > EXPIRE_MS) { await close(s, job.id, "expired", 0); continue; }
      const st = await anthropic(`messages/batches/${enc(job.batch_id)}`);
      if (!st.ok) continue;
      const batch = await st.json();
      if (batch.processing_status !== "ended" || !batch.results_url) continue;
      const res = await fetch(batch.results_url, { headers: { "x-api-key": env("ANTHROPIC_API_KEY"), "anthropic-version": "2023-06-01" } });
      const lines = (await res.text()).split("\n").filter(Boolean);
      let facts: Array<{ text: string; about: string; area: string | null; topic?: string; core?: boolean; kind?: string; due?: string }> = [];
      let usage = { input_tokens: 0, output_tokens: 0 };
      for (const line of lines) {
        const row = JSON.parse(line);
        if (row?.custom_id !== job.id || row?.result?.type !== "succeeded") continue;
        const msg = row.result.message;
        usage = msg?.usage || usage;
        facts = parseFacts(msg?.content?.find((c: { type: string }) => c.type === "text")?.text || "");
      }
      const member = (await s.get(`live_group_members?user_id=eq.${enc(job.user_id)}&select=group_id,role&order=joined_at.asc,group_id.asc&limit=1`))?.[0];
      const { personal, household } = routeFacts(facts, { isHouseholdAdmin: member?.role === "admin" });
      const key = (await s.get(`assistant_liv_keys?user_id=eq.${enc(job.user_id)}&select=key_version,box_pub&order=key_version.desc&limit=1`))?.[0];
      // The hybrid half (PQ_MIGRATION_DESIGN.md step 3), when a device has published it.
      const kem = key ? (await s.get(`assistant_liv_kems?user_id=eq.${enc(job.user_id)}&key_version=eq.${key.key_version}&select=kem_pub`).catch(() => null))?.[0] : null;
      const at = new Date().toISOString();
      const rows = key ? personal.map((f) => {
        const id = crypto.randomUUID();
        const pub = { boxPub: fromB64(key.box_pub), kemPub: kem?.kem_pub ? fromB64(kem.kem_pub) : null };
        const sealed = sealFact(pub, { factId: id, userId: job.user_id, keyVersion: key.key_version }, { text: f.text, area: f.area, topic: f.topic, core: f.core, kind: f.kind, due: f.due, source: "auto", at });
        return { id, user_id: job.user_id, key_version: key.key_version, sealed: toB64(sealed) };
      }) : [];
      if (rows.length) await s.send("POST", "assistant_memory_personal", rows, "return=minimal");
      if (household.length && member?.group_id) {
        await s.send("POST", "assistant_memory_household", household.map((f) => ({ group_id: member.group_id, text: f.text, source: "auto", created_by: job.user_id })), "return=minimal");
      }
      await s.send("POST", "assistant_usage", {
        user_id: job.user_id, provider: "anthropic", model: PASS_MODEL, tier: "memory", reason: "memory-pass",
        input_tokens: usage.input_tokens || 0, output_tokens: usage.output_tokens || 0, cost_usd: passCost(usage),
      }, "return=minimal");
      saved += rows.length + (household.length && member?.group_id ? household.length : 0);
      await close(s, job.id, "done", rows.length + household.length);
    } catch (e) {
      console.error("[liv-memory] job failed:", (e as Error)?.message || "error");
    }
  }
  return { jobs: jobs.length, saved };
}

async function close(s: ReturnType<typeof svc>, id: string, status: string, facts: number) {
  await s.send("PATCH", `assistant_memory_jobs?id=eq.${enc(id)}`, { status, facts, finished_at: new Date().toISOString() }, "return=minimal");
}

// ── server access ──
const FACTS_MAX = 1500;
const CHATS_MAX = 120;
// The function's own keys, from the seed in Supabase Vault (service role only). null
// until the seed exists: then nobody can turn this on and nothing can be opened.
async function serverKeys(s: ReturnType<typeof svc>) {
  const seed = await s.rpc("liv_memory_access_seed", {}).catch(() => null);
  if (typeof seed !== "string" || !seed) return null;
  await loadSodium();
  const bytes = fromB64(seed);
  return bytes.length === 32 ? deriveServerKeys(bytes) : null;
}

// One person's memory for one run. Nothing opened here is stored or logged.
async function recall(req: Request) {
  const body = await req.json().catch(() => null) as { op?: string; user_id?: string; mode?: string; about?: string; access?: Record<string, boolean> } | null;
  const userId = String(body?.user_id || "");
  if (body?.op !== "recall" || !UUID_RE.test(userId)) return json(400, { error: "bad request" });
  const s = svc();
  const row = (await s.get(`assistant_server_access?user_id=eq.${enc(userId)}&select=wrapped&limit=1`))?.[0];
  if (!row) return json(200, { on: false });
  const own = await serverKeys(s);
  if (!own) return json(200, { on: false });
  let versions: Map<number, any>;
  try { versions = openServerAccess(own, fromB64(row.wrapped), { userId }); } catch { console.warn("[liv-memory] server access doesn't open"); return json(200, { on: false }); }
  const access = { finance: body.access?.finance === true, mail: body.access?.mail === true, health: body.access?.health === true };
  const rows = await s.get(`assistant_memory_personal?user_id=eq.${enc(userId)}&deleted_at=is.null&select=id,key_version,sealed,created_at&order=created_at.desc&limit=${FACTS_MAX}`);
  const personal = rows.reverse().map((r: any) => {
    const v = versions.get(r.key_version);
    try { return v ? { id: r.id, ...openFact(v, fromB64(r.sealed), { factId: r.id, userId, keyVersion: r.key_version }) } : null; } catch { return null; }
  }).filter(Boolean);
  const member = (await s.get(`live_group_members?user_id=eq.${enc(userId)}&select=group_id&order=joined_at.asc,group_id.asc&limit=1`))?.[0];
  const household = member?.group_id ? await s.get(`assistant_memory_household?group_id=eq.${enc(member.group_id)}&deleted_at=is.null&select=text&order=created_at.asc&limit=500`) : [];
  if (body.mode === "search") {
    const chats = (await s.get(`assistant_chat_archive?user_id=eq.${enc(userId)}&select=id,key_version,enc&order=created_at.desc&limit=${CHATS_MAX}`)).map((r: any) => {
      const v = versions.get(r.key_version);
      try { return v ? cleanArchive(openArchive(v.chatKey, fromB64(r.enc), { userId, chatId: r.id, keyVersion: r.key_version })) : null; } catch { return null; }
    }).filter(Boolean);
    return json(200, { on: true, text: recallText({ facts: { personal, household }, chats, about: String(body.about || "").slice(0, 200), access }) });
  }
  return json(200, { on: true, text: memoryBlock({ personal, household }, access), due: looseEnds(personal, access).map((f: any) => f.due).filter(Boolean) });
}

export async function handle(req: Request): Promise<Response> {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== "POST") return json(405, { error: "POST only" });
  if (env("LIV_MEMORY_DISABLED") === "1" || !env("ANTHROPIC_API_KEY")) return json(503, { error: "switched off" }, cors(origin));
  const service = env("SUPABASE_SERVICE_ROLE_KEY");
  if (service && req.headers.get("authorization") === `Bearer ${service}`) return recall(req);
  const key = req.headers.get("x-memory-key") || "";
  if (key) {
    const s = svc();
    const ok = key.length >= 32 && key.length <= 200 && (await s.rpc("liv_memory_key_ok", { p_key: key }).catch(() => false)) === true;
    if (!ok) return json(401, { error: "not allowed" });
    return json(200, await collect());
  }
  return submit(req, origin);
}

if (typeof (globalThis as any).Deno !== "undefined" && typeof (globalThis as any).Deno.serve === "function") (globalThis as any).Deno.serve(handle);
