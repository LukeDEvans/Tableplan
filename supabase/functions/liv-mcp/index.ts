// liv-mcp — Liv as an MCP server for outside AI assistants (Claude Duet first).
// Supabase Edge Function; plan and decisions in DUET_CONNECTOR_DESIGN.md.
//
// Transport: MCP Streamable HTTP, stateless — POST one JSON-RPC message, get one
// JSON answer (no sessions, no server-sent events). GET/DELETE → 405.
//
// Who may call it: a holder of an assistant connector key "<keyId>.<secret>"
// (migrations/2026-11-17-assistant-connector-keys.sql), sent as either
//   Authorization: Bearer <key>     (claude.ai custom connector › Request headers)
//   x-api-key: <key>
//   …/liv-mcp/k/<key>               (fallback when request headers aren't offered;
//                                    the key then sits in the URL — revoke and
//                                    re-mint if that URL is ever shared)
// The database keeps only the SHA-256 of the secret, checks it, counts the call
// against the key's rate limit (120 per 10 min) and says whose key it is. The
// gateway's JWT check is off for this function (the key isn't a JWT).
//
// What a key can read, and how, is tools.bundle.js (built from tools.js —
// `npm run build:liv-mcp`; a test fails when it's out of date).
//
// Provided by Supabase: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
// Optional secret: LIV_MCP_DISABLED=1 switches it off (every call → 503).
// Writes (a key with the "write" scope) go through makeDb().update and are logged
// in assistant_changes (migrations/2026-11-17d-assistant-changes.sql).

import { handleRpc } from "./tools.bundle.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_BODY = 64 * 1024;

const env = (k: string) => (globalThis as { Deno?: { env: { get(k: string): string | undefined } } }).Deno?.env.get(k);

function json(status: number, body: unknown, extra: Record<string, string> = {}) {
  return new Response(body == null ? null : JSON.stringify(body), {
    status,
    headers: { ...(body == null ? {} : { "content-type": "application/json" }), "cache-control": "no-store", ...extra },
  });
}

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
async function sha256Hex(s: string) {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}

export function keyFrom(req: Request): string {
  const auth = req.headers.get("authorization") || "";
  const m = auth.match(/^Bearer\s+(\S+)$/i);
  if (m) return m[1];
  const x = req.headers.get("x-api-key");
  if (x) return x.trim();
  const p = new URL(req.url).pathname.match(/\/k\/([^/]+)\/?$/);
  return p ? decodeURIComponent(p[1]) : "";
}

function svc() {
  const url = env("SUPABASE_URL")!;
  const key = env("SUPABASE_SERVICE_ROLE_KEY")!;
  const headers = { apikey: key, authorization: `Bearer ${key}`, accept: "application/json" };
  async function get(path: string) {
    const res = await fetch(`${url}/rest/v1/${path}`, { headers });
    if (!res.ok) throw new Error(`read ${res.status}`);
    return res.json();
  }
  // x-live-writer: the enforce_live_writer trigger refuses section writes without it.
  async function send(method: string, path: string, body: unknown, prefer = "return=representation") {
    const res = await fetch(`${url}/rest/v1/${path}`, { method, headers: { ...headers, "content-type": "application/json", Prefer: prefer, "x-live-writer": "liv-mcp" }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method.toLowerCase()} ${res.status}`);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  async function rpc(fn: string, args: Record<string, unknown>) {
    const res = await fetch(`${url}/rest/v1/rpc/${fn}`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(args) });
    if (!res.ok) throw new Error(`rpc ${fn} ${res.status}`);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  return { get, rpc, send };
}

// Only columns that exist in prod — asking PostgREST for a missing column is a
// 400. prep_time / cook_time were added to prod 2026-11-17 (migration 20261117200000).
const RECIPE_COLUMNS = "id,name,time,prep_time,cook_time,servings,source_url,ingredients,steps,tags";

type Mutate = (state: Record<string, unknown>) => { changed?: boolean } | Promise<{ changed?: boolean }>;
const enc = encodeURIComponent;

// The one database surface tools.js / write-tools.js see.
// Where the weather proxy lives (the Weather page's own; no key, no database).
const SITE_URL = () => env("LIV_SITE_URL") || "https://effervescent-malabi-e0af55.netlify.app";

function makeDb(s: ReturnType<typeof svc>, who: { keyId: string; userId: string; auth?: { token: string; jobUser?: string } }) {
  return {
    // liv-web as the same person (its hourly cap and usage log apply): their own
    // sign-in, or — for a standing job — the service key with x-liv-user.
    async web(payload: Record<string, unknown>) {
      if (!who.auth?.token) throw new Error("no sign-in");
      const res = await fetch(`${env("SUPABASE_URL")}/functions/v1/liv-web`, {
        method: "POST",
        // A job's service key goes in apikey too (the gateway refuses mixed keys).
        headers: { "content-type": "application/json", apikey: who.auth.jobUser ? who.auth.token : env("SUPABASE_ANON_KEY")!, authorization: `Bearer ${who.auth.token}`, ...(who.auth.jobUser ? { "x-liv-user": who.auth.jobUser } : {}) },
        body: JSON.stringify(payload),
      });
      return res.json().catch(() => ({ error: `error ${res.status}` }));
    },
    async weather(params: Record<string, unknown>) {
      const q = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
      const res = await fetch(`${SITE_URL()}/.netlify/functions/weather?${q}`, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`weather ${res.status}`);
      return res.json();
    },
    // The person's own Apple Health copies (HEALTH_DESIGN.md; never Household).
    async appleHealth({ userId, start, end }: { userId: string; start: string; end: string }) {
      const from = `${start}T00:00:00-06:00`; const to = `${end}T23:59:59-06:00`;
      const [days, workouts] = await Promise.all([
        s.get(`live_health_days?user_id=eq.${enc(userId)}&day=gte.${start}&day=lte.${end}&select=day,move_kcal,move_goal,exercise_min,exercise_goal,stand_h,stand_goal&order=day.asc`),
        s.get(`live_health_workouts?user_id=eq.${enc(userId)}&started_at=gte.${enc(from)}&started_at=lte.${enc(to)}&select=started_at,activity,indoor,duration_s,distance_m,energy_kcal,hr_avg&order=started_at.asc&limit=60`),
      ]);
      return { days, workouts };
    },
    // Gmail through the Mail page's own server function: the person's sign-in, or —
    // for a standing job — the service key + x-liv-user, which that function lets
    // only search and read (owner, 2026-12-06).
    async gmail(body: Record<string, unknown>) {
      if (!who.auth?.token) return { unavailable: "Mail needs you to be signed in." };
      const res = await fetch(`${SITE_URL()}/.netlify/functions/gmail`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${who.auth.token}`, ...(who.auth.jobUser ? { "x-liv-user": who.auth.jobUser } : {}) },
        body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok && who.auth.jobUser && (res.status === 401 || res.status === 403)) return { unavailable: "Mail can't be read from a standing job until the next app update goes out — it works while you're chatting with Liv." };
      return res.ok ? data : { error: data?.error || `error ${res.status}` };
    },
    // Everyday documents in the person's own scopes (doc_scope_allows' rule; never
    // the Safe's doc_ vault tables). A search returns names only — the text comes
    // with read_document, one file at a time (egress: CLAUDE.md Supabase cautions).
    documents({ scopes, query, limit }: { scopes: string[]; query: string; limit: number }) {
      const inList = `(${scopes.map((x) => `"${x.replace(/["\\]/g, "")}"`).join(",")})`;
      const like = enc(`*${query.replace(/[*,()]/g, " ")}*`);
      return s.get(`doc_pfiles?scope=in.${enc(inList)}&deleted_at=is.null&or=(name.ilike.${like},body_text.ilike.${like})&select=id,scope,name,kind,doc_date,tags,page_count&order=updated_at.desc&limit=${Math.min(20, Math.max(1, limit))}`);
    },
    async document({ id, scopes }: { id: string; scopes: string[] }) {
      if (!UUID_RE.test(id)) return null;
      const rows = await s.get(`doc_pfiles?id=eq.${enc(id)}&deleted_at=is.null&select=id,scope,name,doc_date,body_text`);
      const row = rows?.[0];
      return row && scopes.includes(row.scope) ? row : null;
    },
    // Finance for query_transactions: one finance row (household or the person's
    // own), its stored ledger from `since` on (the asked range plus a margin for
    // matching), and the household's receipts. Once per question — never on a loop.
    async financeData({ rowId, groupKey, groceryRow, since }: { rowId: string; groupKey: string; groceryRow: string; since?: string }) {
      const from = since && /^\d{4}-\d{2}-\d{2}$/.test(since) ? `&posted=gte.${enc(since)}` : "";
      const [fin, rows, groc] = await Promise.all([
        s.get(`tableplan_states?id=eq.${enc(rowId)}&select=state`),
        s.get(`finance_transactions?group_id=eq.${enc(groupKey)}${from}&select=id,group_id,origin,account_id,posted,amount,description,pending,status,superseded_by,import_label,import_batch,updated_at&order=updated_at.asc,id.asc&limit=50000`),
        s.get(`tableplan_states?id=eq.${enc(groceryRow)}&select=receipts:state->receipts`),
      ]);
      return { state: fin?.[0]?.state || null, rows: Array.isArray(rows) ? rows : [], receipts: groc?.[0]?.receipts || [] };
    },
    // The person's own News page rows (never anyone else's).
    news({ userId, query, section, unread, limit }: { userId: string; query: string; section: string; unread: boolean; limit: number }) {
      const like = (v: string) => enc(`*${v.replace(/[*,()]/g, " ")}*`);
      const f = [query ? `&title=ilike.${like(query)}` : "", section ? `&section=ilike.${like(section)}` : "", unread ? "&read_at=is.null" : ""].join("");
      return s.get(`news_articles?user_id=eq.${enc(userId)}&hidden_at=is.null${f}&select=title,paper,section,url,published_at,read_at&order=published_at.desc.nullslast&limit=${Math.min(25, Math.max(1, limit))}`);
    },
    // Read-change-write one section row, the way a phone saves (app.js section
    // writes): only if updated_at still matches what was read, retried; the new
    // stateUpdatedAt makes this copy the newer one in the app's merge.
    async update(id: string, mutate: Mutate) {
      for (let attempt = 0; attempt < 4; attempt++) {
        const rows = await s.get(`tableplan_states?id=eq.${enc(id)}&select=state,updated_at`);
        const row = rows?.[0];
        const state = (row?.state && typeof row.state === "object") ? structuredClone(row.state) : {};
        const out = await mutate(state);
        if (!out?.changed) return out;
        const now = new Date().toISOString();
        const body = { state: { ...state, stateUpdatedAt: now }, updated_at: now };
        if (!row) {
          const ins = await s.send("POST", `tableplan_states?on_conflict=id&select=updated_at`, { id, ...body }, "return=representation,resolution=ignore-duplicates");
          if (Array.isArray(ins) && ins.length) return out;
          continue; // someone created it meanwhile — read again
        }
        const upd = await s.send("PATCH", `tableplan_states?id=eq.${enc(id)}&updated_at=eq.${enc(row.updated_at)}&select=updated_at`, body);
        if (Array.isArray(upd) && upd.length) return out;
        await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
      }
      throw new Error("row busy");
    },
    async log(entry: { tool: string; summary: string; undo: unknown }) {
      const rows = await s.send("POST", "assistant_changes?select=id", { key_id: who.keyId, user_id: who.userId, tool: entry.tool, summary: entry.summary, undo: entry.undo ?? null });
      return rows?.[0] || null;
    },
    changes: (limit: number) => s.get(`assistant_changes?user_id=eq.${enc(who.userId)}&select=id,tool,summary,undo,undone_at,created_at&order=created_at.desc&limit=${Math.min(30, Math.max(1, limit))}`),
    async change(id: string) {
      if (!UUID_RE.test(id)) return null;
      const rows = await s.get(`assistant_changes?id=eq.${enc(id)}&user_id=eq.${enc(who.userId)}&select=id,tool,summary,undo,undone_at,created_at`);
      return rows?.[0] || null;
    },
    // True only for the call that marked it (the row must still be not undone).
    async markUndone(id: string) {
      const rows = await s.send("PATCH", `assistant_changes?id=eq.${enc(id)}&undone_at=is.null&select=id`, { undone_at: new Date().toISOString() });
      return Array.isArray(rows) && rows.length > 0;
    },
    unmarkUndone: (id: string) => s.send("PATCH", `assistant_changes?id=eq.${enc(id)}`, { undone_at: null }, "return=minimal"),
    row: (id: string, keys: string[]) => s.rpc("assistant_state_read", { p_row: id, p_paths: keys }),
    health: (userId: string) => s.rpc("assistant_health", { p_user: userId }),
    // Liv's improvement log (AI_ASSISTANT_DESIGN.md); the tools check for the admin.
    improvements({ status, kind, limit }: { status: string; kind: string; limit: number }) {
      const filters = [status === "all" ? "" : `&status=eq.${status === "done" ? "done" : "open"}`, kind ? `&kind=eq.${enc(kind)}` : ""].join("");
      return s.get(`assistant_improvements?select=id,created_at,source,kind,summary,detail,priority,status,done_note${filters}&order=priority.asc,created_at.asc&limit=${Math.min(100, Math.max(1, limit))}`);
    },
    // The shared Household layer of Liv's memory (step 4; Duet sees only this).
    householdMemory: (groupId: string) => UUID_RE.test(groupId)
      ? s.get(`assistant_memory_household?group_id=eq.${enc(groupId)}&deleted_at=is.null&select=text&order=created_at.asc&limit=200`)
      : Promise.resolve([]),
    // Status cards in the person's Liv chat (decision #30): one card per job, updated in place.
    async postInbox(card: { ref: string; title: string; status: string; body: string | null }) {
      const rows = await s.send("POST", "assistant_inbox?on_conflict=user_id,source,ref&select=id",
        { user_id: who.userId, source: who.keyId === LIV_APP_KEY_ID ? "liv" : "duet", kind: "status", ref: card.ref, title: card.title, status: card.status, body: card.body, updated_at: new Date().toISOString(), read_at: null },
        "return=representation,resolution=merge-duplicates");
      return rows?.[0] || null;
    },
    // Household questions (decision #31; write-tools.js askHousehold / answerHouseholdQuestion).
    newId: () => crypto.randomUUID(),
    householdMembers: (groupId: string) => UUID_RE.test(groupId)
      ? s.get(`live_group_members?group_id=eq.${enc(groupId)}&select=user_id,display_name`)
      : Promise.resolve([]),
    async openQuestionsFrom(userId: string) {
      const rows = await s.get(`assistant_inbox?from_user=eq.${enc(userId)}&kind=eq.question&answered_at=is.null&select=id&limit=20`);
      return Array.isArray(rows) ? rows.length : 0;
    },
    async insertInbox(row: Record<string, unknown>) {
      const rows = await s.send("POST", "assistant_inbox?select=id", { ...row, updated_at: new Date().toISOString() });
      return rows?.[0] || null;
    },
    async inboxRow(id: string) {
      if (!UUID_RE.test(id)) return null;
      const rows = await s.get(`assistant_inbox?id=eq.${enc(id)}&select=id,user_id,kind,title,from_user,answer,answered_at`);
      return rows?.[0] || null;
    },
    // True only for the call that answered it.
    async answerQuestion(id: string, answer: string) {
      const now = new Date().toISOString();
      const rows = await s.send("PATCH", `assistant_inbox?id=eq.${enc(id)}&answered_at=is.null&select=id`, { answer, answered_at: now, read_at: now, status: "done", updated_at: now });
      return Array.isArray(rows) && rows.length > 0;
    },
    // A push with fixed words (supabase/functions/push op notify), service to service.
    async notify(userId: string, what: string, from: string) {
      await fetch(`${env("SUPABASE_URL")}/functions/v1/push`, {
        method: "POST",
        headers: { authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}`, apikey: env("SUPABASE_ANON_KEY")!, "content-type": "application/json" },
        body: JSON.stringify({ op: "notify", to: userId, what, from }),
      }).catch(() => {});
    },
    // Standing jobs (decision #28; write-tools.js createJob …), always the person's own.
    async countJobs(userId: string) {
      const rows = await s.get(`assistant_jobs?user_id=eq.${enc(userId)}&select=id&limit=50`);
      return Array.isArray(rows) ? rows.length : 0;
    },
    jobsFor: (userId: string) => s.get(`assistant_jobs?user_id=eq.${enc(userId)}&select=id,title,instruction,schedule,tz,paused,next_run_at,last_status,last_run_at&order=created_at.asc&limit=20`),
    async job(id: string, userId: string) {
      if (!UUID_RE.test(id)) return null;
      const rows = await s.get(`assistant_jobs?id=eq.${enc(id)}&user_id=eq.${enc(userId)}&select=id,title,instruction,schedule,tz,paused`);
      return rows?.[0] || null;
    },
    async insertJob(row: Record<string, unknown>) {
      const rows = await s.send("POST", "assistant_jobs?select=id", row);
      return rows?.[0] || null;
    },
    async patchJob(id: string, userId: string, patch: Record<string, unknown>) {
      const rows = await s.send("PATCH", `assistant_jobs?id=eq.${enc(id)}&user_id=eq.${enc(userId)}&select=id`, patch);
      return rows?.[0] || null;
    },
    async deleteJob(id: string, userId: string) {
      if (!UUID_RE.test(id)) return null;
      const rows = await s.send("DELETE", `assistant_jobs?id=eq.${enc(id)}&user_id=eq.${enc(userId)}&select=id,title`, undefined);
      return rows?.[0] || null;
    },
    async addImprovement(row: Record<string, unknown>) {
      const rows = await s.send("POST", "assistant_improvements?select=id", row);
      return rows?.[0] || null;
    },
    async closeImprovement(id: string, { status, note, at }: { status: string; note: string; at: string }) {
      const rows = await s.send("PATCH", `assistant_improvements?id=eq.${enc(id)}&status=eq.open&select=id,summary`, { status, done_note: note, done_at: at });
      return rows?.[0] || null;
    },
    async recipes(ids: string[] | null) {
      if (ids && !ids.length) return [];
      const filter = ids ? `&id=in.(${ids.map((i) => `"${String(i).replace(/["\\]/g, "")}"`).join(",")})` : "";
      return s.get(`eat_recipes?select=${RECIPE_COLUMNS}${filter}&order=name.asc`);
    },
    // The nightly check-in's cook feedback (recipe-cook-feedback.js): just the cook log.
    async recipeCookLogs(ids: string[]) {
      if (!ids?.length) return [];
      const filter = `&id=in.(${ids.slice(0, 20).map((i) => `"${String(i).replace(/["\\]/g, "")}"`).join(",")})`;
      return s.get(`eat_recipes?select=id,name,cook_log${filter}`);
    },
    async setRecipeCookLog(id: string, log: unknown[]) {
      const rows = await s.send("PATCH", `eat_recipes?id=eq.${enc(String(id))}&select=id`, { cook_log: log, updated_at: new Date().toISOString() });
      return Array.isArray(rows) && rows.length > 0;
    },
    // Just what search needs (UNIVERSAL_SEARCH_DESIGN.md): no steps, no times.
    recipeIndex: () => s.get(`eat_recipes?select=id,name,tags,ingredients&order=name.asc`),
  };
}

async function contextFor(s: ReturnType<typeof svc>, userId: string, scopes: string[]) {
  const enc = encodeURIComponent(userId);
  const [groups, spaces] = await Promise.all([
    s.get(`live_group_members?user_id=eq.${enc}&select=group_id,role&order=joined_at.asc,group_id.asc&limit=1`),
    s.get(`live_space_members?user_id=eq.${enc}&select=space_id&order=joined_at.asc&limit=1`),
  ]);
  const g = groups?.[0];
  if (!g?.group_id) return null;
  return { userId, groupId: g.group_id, role: g.role || "member", spaceId: spaces?.[0]?.space_id || "", scopes };
}

// Liv itself, signed in as the person (AI_ASSISTANT_DESIGN.md step 2: liv-mcp is
// the one tool layer). The liv-assistant gateway runs Liv's tools here with the
// person's own sign-in, and the app runs the ones it confirmed (decision 18). Every
// tool except the diagnostics and the coding log; changes are logged under
// LIV_APP_KEY_ID (assistant-tool-layer.js — a test keeps the two equal), and an undo
// stays with the key that made the change. Same rule as every function: a sign-in
// below aal2 is refused when the person has a verified factor.
const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
export const LIV_APP_KEY_ID = "00000000-0000-4000-8000-0000000011a0";
const NOT_SIGNED_IN_TOOLS = new Set(["liv_health", "list_improvements", "mark_improvement_done"]);
const ALLOWED_ORIGINS = [
  /^https:\/\/effervescent-malabi-e0af55\.netlify\.app$/,
  /^https:\/\/[a-z0-9-]+--effervescent-malabi-e0af55\.netlify\.app$/,
  /^capacitor:\/\/localhost$/,
  /^http:\/\/localhost:4174$/,
  /^http:\/\/127\.0\.0\.1:4174$/,
];
function cors(origin: string | null): Record<string, string> {
  if (!origin || !ALLOWED_ORIGINS.some((re) => re.test(origin))) return {};
  return { "access-control-allow-origin": origin, "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "POST, OPTIONS", vary: "origin" };
}
function tokenAal(token: string): string {
  try { return JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).aal || ""; } catch { return ""; }
}

async function handleSignedIn(req: Request, token: string, origin: string | null): Promise<Response> {
  const h = cors(origin);
  const raw = await req.text();
  if (raw.length > MAX_BODY) return json(413, { error: "too large" }, h);
  let msg: { jsonrpc?: string; id?: unknown; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } };
  try { msg = JSON.parse(raw); } catch { return json(400, { error: "json" }, h); }
  const name = msg?.params?.name || "";
  if (msg?.method !== "tools/call" || !name || NOT_SIGNED_IN_TOOLS.has(name)) return json(403, { error: "Not a tool Liv can run." }, h);
  let user: { id?: string };
  // A standing job (decision #28): liv-assistant runs it as its owner with the service
  // key and x-liv-user — the same tools and logging as the person's own sign-in.
  const service = env("SUPABASE_SERVICE_ROLE_KEY");
  const jobUser = req.headers.get("x-liv-user") || "";
  if (service && token === service && UUID_RE.test(jobUser)) {
    user = { id: jobUser };
  } else {
    const res = await fetch(`${env("SUPABASE_URL")}/auth/v1/user`, { headers: { apikey: env("SUPABASE_ANON_KEY")!, authorization: `Bearer ${token}` } });
    if (!res.ok) {
      if (jobUser) console.warn("liv-mcp: a standing job's key didn't match this function's service key");
      return json(401, { error: "sign in" }, h);
    }
    const who = await res.json();
    const factors = Array.isArray(who?.factors) ? who.factors : [];
    if (tokenAal(token) !== "aal2" && factors.some((f: { status?: string }) => f?.status === "verified")) return json(401, { error: "authenticator code" }, h);
    user = who;
  }
  if (!UUID_RE.test(String(user?.id || ""))) return json(401, { error: "sign in" }, h);
  const s = svc();
  // An undo is logged against the key that made the change.
  let keyId = LIV_APP_KEY_ID;
  const changeId = String(msg.params?.arguments?.change_id || "");
  if (name === "undo_change" && changeId) {
    if (!UUID_RE.test(changeId)) return json(400, { error: "change_id" }, h);
    const rows = await s.get(`assistant_changes?id=eq.${enc(changeId)}&user_id=eq.${enc(user.id)}&select=key_id`);
    keyId = rows?.[0]?.key_id || "";
    if (!keyId) return json(404, { error: "No such change." }, h);
  }
  let ctx;
  try { ctx = await contextFor(s, user.id, ["read", "write"]); } catch { return json(502, { error: "Couldn't load the account." }, h); }
  if (!ctx) return json(403, { error: "Not in a household." }, h);
  ctx = { ...ctx, liv: true }; // Liv in the app: gets the Liv-only tools (contacts)
  const auth = jobUser && token === service ? { token, jobUser } : { token };
  // Added by voice (siriAdd): only liv-assistant, for a checked share key's owner.
  if (service && token === service && jobUser) ctx = { ...ctx, siri: true };
  const out = await handleRpc(msg, { db: makeDb(s, { keyId, userId: user.id, auth }), ctx, now: new Date() });
  return json(out.status, out.body, h);
}

export async function handle(req: Request): Promise<Response> {
  if (env("LIV_MCP_DISABLED") === "1") return json(503, { error: "disabled" });
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return json(204, null, { allow: "POST, OPTIONS", ...cors(origin) });
  if (req.method !== "POST") return json(405, { error: "POST only" }, { allow: "POST, OPTIONS" });

  const key = keyFrom(req);
  const [keyId, secret] = key.split(".");
  const unauthorized = () => json(401, { error: "A valid Liv connector key is required." });
  if (!UUID_RE.test(keyId || "") || !SECRET_RE.test(secret || "")) {
    // A standing job sends the service key, which isn't a JWT when the project uses
    // the newer secret-key format (first nightly check-in, 2026-12-21: 401 here).
    const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
    if (JWT_RE.test(key) || (serviceKey && key === serviceKey)) return handleSignedIn(req, key, origin);
    if (req.headers.get("x-liv-user")) console.warn("liv-mcp: a standing job's key wasn't accepted");
    return unauthorized();
  }

  const raw = await req.text();
  if (raw.length > MAX_BODY) return json(413, { error: "too large" });
  let msg: unknown;
  try { msg = JSON.parse(raw); } catch { return json(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
  if (Array.isArray(msg)) return json(400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Batches aren't supported" } });

  const s = svc();
  let who: { user_id: string; scopes: string[]; limited: boolean } | undefined;
  try {
    const rows = await s.rpc("assistant_connector_check", { p_key: keyId, p_secret_hash: await sha256Hex(secret) });
    who = Array.isArray(rows) ? rows[0] : undefined;
  } catch {
    return json(502, { error: "Couldn't check the key." });
  }
  if (!who) return unauthorized();
  if (who.limited) return json(429, { error: "Too many calls — try again in a few minutes." }, { "retry-after": "600" });

  let ctx;
  try { ctx = await contextFor(s, who.user_id, who.scopes || []); } catch { return json(502, { error: "Couldn't load the account." }); }
  if (!ctx) return json(403, { error: "This key's owner isn't in a household." });

  const { status, body } = await handleRpc(msg, { db: makeDb(s, { keyId, userId: who.user_id }), ctx, now: new Date() });
  return json(status, body);
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") Deno.serve(handle);
