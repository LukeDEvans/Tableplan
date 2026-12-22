// liv-assistant — Liv's chat assistant behind the model gateway
// (AI_ASSISTANT_DESIGN.md build step 1; the owner, 2026-12-03). Supabase Edge Function
// (Deno). Replaces netlify/functions/chat.js, which stays as the client's fallback
// until this has run for a while.
//
//   signed-in app (Chat with Liv / hold to talk)
//     → THIS function: checks the session, reads the Mail/Finance opt-in flags,
//       checks the month's spend, picks a model (assistant-gateway.js routeModel)
//     → Claude, or the home server's OpenAI-compatible model when configured
//     → the same SSE events chat.js sent (text / tool_calls / done / error), plus
//       `meta` (which model answered) and `notice` (budget warnings)
//     → one row per model call in assistant_usage (tokens + cost, never content).
//
// The client still runs the tools and the multi-turn loop, exactly as before.
// Why Supabase, not Netlify: changes deploy without Netlify credits.
//
// Secrets: ANTHROPIC_API_KEY (required), LIV_ASSISTANT_DISABLED=1 to switch it off,
//          LIV_LOCAL_MODEL_URL + LIV_LOCAL_MODEL (+ LIV_LOCAL_MODEL_KEY) for the
//          home server (used only on the owner's override until it passes the evals).
// Provided by Supabase: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.

import {
  routeModel, budgetLevel, budgetNotice, BUDGET, localModel, providerFor, turnCost, emptyUsage,
  createTurn, createSseParser, toolSpecsForRequest, assistantAccess, TONES, DEFAULT_TONE,
  personShare, personBudget, pinnedModels,
  runAgentLoop, createCollector, agentToolSpecs, classifyTool,
  createAwayRecorder, awayStatus, awayTitle, SERVER_TOOL_NAMES, jobPrompt, nextRunAt,
  eventJobPrompt, calendarSnapshot, diffSnapshots, diffEmpty, diffText, dateIn, EVENT_CHECK_MS, parsePlanIcs,
  parseShareKey, formatShareKey, sameDigest, shareKeyUsable, shareAccess, shareTurnPrompt, SHARE_RULES, SHARE_MAX_MESSAGES, SHARE_HOURLY_CALLS, NOT_IN_SHARE_SHEET, detectShared, detectMessages, parseDetectReply, shareProposal,
  EVAL_ITEMS, runEvalItem, summarize, passesSwitch, feedbackItems, newerModels, EVAL_STEP_ITEMS, EVAL_STEP_PARALLEL, MODELS,
  isCheckinJob, checkinPrompt, checkinShouldRun, nextRaised,
} from "./gateway.bundle.js";

const ALLOWED_ORIGINS = [
  /^https:\/\/effervescent-malabi-e0af55\.netlify\.app$/,
  /^https:\/\/[a-z0-9-]+--effervescent-malabi-e0af55\.netlify\.app$/,
  /^capacitor:\/\/localhost$/,
  /^http:\/\/localhost:4174$/,
  /^http:\/\/127\.0\.0\.1:4174$/,
];
const MAX_MESSAGES = 60;
const MAX_BODY_CHARS = 1_800_000; // room for four shrunk photos (#25)
const MODEL_TIMEOUT_MS = 90_000;

const env = (k: string) => ((globalThis as any).Deno?.env.get(k) || "").trim();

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

function svcHeaders() {
  const k = env("SUPABASE_SERVICE_ROLE_KEY");
  return { apikey: k, authorization: `Bearer ${k}`, "content-type": "application/json" };
}

async function signedInUser(auth: string): Promise<string | null> {
  if (!/^Bearer\s+\S+/i.test(auth)) return null;
  try {
    const res = await fetch(`${env("SUPABASE_URL")}/auth/v1/user`, { headers: { apikey: env("SUPABASE_ANON_KEY"), authorization: auth } });
    if (!res.ok) return null;
    const u = await res.json();
    return typeof u?.id === "string" ? u.id : null;
  } catch { return null; }
}

// The Mail / Finance / Health opt-in flags from the household config row (three
// JSON paths only, as chat.js did). Any failure → all off (fail closed).
async function loadAccess(userId: string) {
  const off = { mail: false, finance: false, health: false, browser: false };
  try {
    const base = `${env("SUPABASE_URL")}/rest/v1`;
    const g = await fetch(`${base}/live_group_members?user_id=eq.${encodeURIComponent(userId)}&select=group_id&order=joined_at.asc,group_id.asc&limit=1`, { headers: svcHeaders() });
    if (!g.ok) return off;
    const groupId = (await g.json())?.[0]?.group_id;
    if (!groupId) return off;
    const c = await fetch(
      `${base}/tableplan_states?id=eq.${encodeURIComponent(groupId + ":config")}` +
      `&select=mail:state->mailAiSettings->assistantMailRead,finance:state->aiSettings->assistantFinanceRead,health:state->aiSettings->assistantHealthRead,browser:state->aiSettings->assistantBrowserAct`,
      { headers: svcHeaders() },
    );
    if (!c.ok) return off;
    const row = (await c.json())?.[0] || {};
    // browser (BROWSER_DESIGN §12 step 6): on unless switched off; the request must
    // also say it comes from an iPhone app that has Liv's browser (see below).
    return { mail: row.mail === true, finance: row.finance === true, health: row.health === true, browser: row.browser !== false };
  } catch { return off; }
}

// Only the app owner may pick the model by hand (decision 8). Fails closed.
async function isOwner(userId: string): Promise<boolean> {
  try {
    const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/live_app_owners?user_id=eq.${encodeURIComponent(userId)}&select=user_id`, { headers: svcHeaders() });
    return r.ok && ((await r.json()) as unknown[]).length > 0;
  } catch { return false; }
}

// This month's spend across every Liv user. Fails OPEN to "unknown" (null): a
// usage-table hiccup shouldn't take the assistant down; the Anthropic console's
// own spend limit is the backstop.
async function monthSpend(): Promise<number | null> {
  try {
    const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/rpc/assistant_month_spend`, { method: "POST", headers: svcHeaders(), body: "{}" });
    if (!r.ok) return null;
    const v = Number(await r.json());
    return Number.isFinite(v) ? v : null;
  } catch { return null; }
}

// Decisions #20 and #23: the month's total and this person's spend, the owner's
// explicit shares, everyone with a household, and the pinned model versions — one
// RPC. null when the RPC isn't there yet (migration 2026-12-05b), and the caller
// falls back to the old whole-household check.
type BudgetState = { total: number; person: number; shares: Record<string, number>; people: string[]; pins: Record<string, string> };
async function budgetState(userId: string): Promise<BudgetState | null> {
  try {
    const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/rpc/assistant_budget_state`, {
      method: "POST", headers: svcHeaders(), body: JSON.stringify({ p_user: userId }),
    });
    if (!r.ok) return null;
    const v = await r.json();
    if (!v || typeof v !== "object") return null;
    return {
      total: Number(v.total) || 0, person: Number(v.person) || 0,
      shares: v.shares && typeof v.shares === "object" ? v.shares : {},
      people: Array.isArray(v.people) ? v.people : [],
      pins: v.pins && typeof v.pins === "object" ? v.pins : {},
    };
  } catch { return null; }
}

async function logUsage(row: Record<string, unknown>) {
  try {
    await fetch(`${env("SUPABASE_URL")}/rest/v1/assistant_usage`, {
      method: "POST", headers: { ...svcHeaders(), prefer: "return=minimal" }, body: JSON.stringify(row),
    });
  } catch { /* the log is best-effort; never fail a reply over it */ }
}

// One model call (either provider), streamed through `onEvent`; logs its usage.
async function callModel(model: any, payload: unknown, userId: string, reason: string, onEvent: (e: any) => void, emit?: (e: any) => void) {
  const adapter = providerFor(model);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), MODEL_TIMEOUT_MS);
  const usage = emptyUsage();
  try {
    const upstream = model.provider === "openai"
      ? await fetch(`${model.url.replace(/\/$/, "")}/chat/completions`, {
        method: "POST", signal: ctrl.signal,
        headers: { "content-type": "application/json", ...(env("LIV_LOCAL_MODEL_KEY") ? { authorization: `Bearer ${env("LIV_LOCAL_MODEL_KEY")}` } : {}) },
        body: JSON.stringify(payload),
      })
      : await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST", signal: ctrl.signal,
        headers: { "x-api-key": env("ANTHROPIC_API_KEY"), "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    if (!upstream.ok || !upstream.body) {
      const err = await upstream.json().catch(() => ({}));
      console.error("[liv-assistant] model error", upstream.status, model.id, (err as any)?.error?.type || "");
      onEvent({ type: "error", message: (err as any)?.error?.message || `Model error ${upstream.status}` });
      return;
    }
    const feed = createSseParser((ev: unknown) => { for (const e of adapter.events(ev, usage)) onEvent(e); });
    const reader = upstream.body.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      feed(dec.decode(value, { stream: true }));
    }
  } catch (e) {
    onEvent({ type: "error", message: (e as Error)?.name === "AbortError" ? "The model took too long." : "Couldn't reach the model." });
  } finally {
    clearTimeout(timer);
    const cost_usd = turnCost(model, usage);
    await logUsage({
      user_id: userId, provider: model.provider, model: model.id, tier: model.tier, reason,
      input_tokens: usage.input, output_tokens: usage.output,
      cache_read_tokens: usage.cacheRead, cache_write_tokens: usage.cacheWrite,
      cost_usd,
    });
    // For the owner's trace view (#38): tokens and cost only, no content.
    emit?.({ type: "usage", model: model.id, input_tokens: usage.input, output_tokens: usage.output, cost_usd });
  }
}

// A liv-mcp tool, run as the signed-in person (their own token; liv-mcp checks it).
async function runLivTool(auth: string, name: string, input: unknown, jobUser = "") {
  const r = await fetch(`${env("SUPABASE_URL")}/functions/v1/liv-mcp`, {
    method: "POST",
    // A standing job sends the service key as both apikey and bearer: the gateway
    // refuses a publishable apikey next to a secret bearer (401 API_KEY_CONFLICTS,
    // first nightly check-in 2026-12-21).
    headers: { authorization: auth, apikey: jobUser ? env("SUPABASE_SERVICE_ROLE_KEY") : env("SUPABASE_ANON_KEY"), "content-type": "application/json", ...(jobUser ? { "x-liv-user": jobUser } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: input } }),
  });
  if (!r.ok && jobUser) console.warn(`liv-mcp ${name} → ${r.status} (standing job)`);
  if (!r.ok) return { text: r.status === 403 ? "Liv can't use that tool." : "That didn't work just now — nothing was changed.", isError: true };
  const out = await r.json().catch(() => null);
  const c = out?.result?.content?.[0]?.text;
  return { text: typeof c === "string" ? c : "No result.", isError: Boolean(out?.result?.isError || out?.error) };
}

// The owner's own memory for a standing job (owner, 2026-12-22), only when they turned on
// "Use my memory when Liv is closed". → { text, due } or null.
async function jobMemory(userId: string, access: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const k = env("SUPABASE_SERVICE_ROLE_KEY");
  const r = await fetch(`${env("SUPABASE_URL")}/functions/v1/liv-memory`, {
    method: "POST", headers: { authorization: `Bearer ${k}`, apikey: k, "content-type": "application/json" },
    body: JSON.stringify({ op: "recall", user_id: userId, access: { finance: access.finance === true, mail: access.mail === true, health: access.health === true }, ...extra }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  const out = r?.ok ? await r.json().catch(() => null) : null;
  return out?.on ? { text: String(out.text || ""), due: Array.isArray(out.due) ? out.due as string[] : [] } : null;
}

// ── #29: finishing while the app is away ─────────────────────────────────────
const TURN_RE = /^[A-Za-z0-9_-]{8,64}$/;

// The app's marks on a turn (assistant_turn_marks): "ack" when it read the whole
// reply, "stop" when the person tapped Stop. → { ack, stop }.
async function turnMarks(userId: string, turn: string): Promise<{ ack: boolean; stop: boolean }> {
  if (!TURN_RE.test(turn)) return { ack: true, stop: false }; // an older app sends no turn id: as before
  const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/assistant_turn_marks?select=kind&user_id=eq.${userId}&turn_id=eq.${turn}`, { headers: svcHeaders() }).catch(() => null);
  const rows = r?.ok ? await r.json().catch(() => []) : [];
  const kinds = new Set((Array.isArray(rows) ? rows : []).map((x: { kind?: string }) => x?.kind));
  return { ack: kinds.has("ack"), stop: kinds.has("stop") };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// After the last event: has the app confirmed it? Two looks, 3 s and 10 s after.
const ackLooks = () => { const t = Number(env("LIV_AWAY_WAIT_MS")); return Number.isFinite(t) && t >= 0 && env("LIV_AWAY_WAIT_MS") ? [t, t] : [3000, 7000]; };

// The recorded events → the person's inbox, sealed to their Liv key; then a push with
// fixed words. Without a Liv key (no Personal Safe) only a note is left (#21: the
// server never keeps a readable reply).
async function leaveAwayReply(auth: string, userId: string, events: any[], { title = "", notify = "", quiet = false }: { title?: string; notify?: string; quiet?: boolean } = {}) {
  const status = awayStatus(events);
  const rest = (path: string, init: RequestInit = {}) => fetch(`${env("SUPABASE_URL")}/rest/v1/${path}`, { ...init, headers: { ...svcHeaders(), ...(init.headers || {}) } });
  const awayId = crypto.randomUUID();
  const keyRes = await rest(`assistant_liv_keys?user_id=eq.${userId}&select=key_version,box_pub&order=key_version.desc&limit=1`).catch(() => null);
  const key = keyRes?.ok ? (await keyRes.json().catch(() => []))?.[0] : null;
  let row: Record<string, unknown>;
  if (key?.box_pub) {
    const { sealAway, loadSodium, toB64, fromB64 } = await import("./seal.bundle.js");
    await loadSodium();
    // The hybrid half (PQ_MIGRATION_DESIGN.md step 3), when a device has published it.
    const kemRes = await rest(`assistant_liv_kems?user_id=eq.${userId}&key_version=eq.${key.key_version}&select=kem_pub`).catch(() => null);
    const kem = kemRes?.ok ? (await kemRes.json().catch(() => []))?.[0] : null;
    const pub = { boxPub: fromB64(key.box_pub), kemPub: kem?.kem_pub ? fromB64(kem.kem_pub) : null };
    const sealed = toB64(sealAway(pub, { awayId, userId, keyVersion: key.key_version }, events));
    row = { user_id: userId, source: "liv", kind: "status", ref: awayId, title: (title || awayTitle(status)).slice(0, 120), status, sealed, key_version: key.key_version };
  } else {
    row = { user_id: userId, source: "liv", kind: "status", ref: awayId, title: (title || "Finished while the app was closed").slice(0, 120), status,
      body: "Liv finished this, but without a Personal Safe the answer can't be kept — ask her in the chat to see it again." };
  }
  const ins = await rest("assistant_inbox", { method: "POST", headers: { prefer: "return=minimal" }, body: JSON.stringify(row) });
  if (!ins.ok) { console.error("[liv-assistant] away store", ins.status); return; }
  // Read away replies older than a day are dropped as new ones arrive (bounded).
  rest(`assistant_inbox?user_id=eq.${userId}&source=eq.liv&sealed=not.is.null&read_at=lt.${new Date(Date.now() - 864e5).toISOString()}`, { method: "DELETE" }).catch(() => {});
  rest(`assistant_turn_marks?user_id=eq.${userId}&created_at=lt.${new Date(Date.now() - 864e5).toISOString()}`, { method: "DELETE" }).catch(() => {});
  if (!quiet) await fetch(`${env("SUPABASE_URL")}/functions/v1/push`, {
    method: "POST",
    headers: { authorization: auth, apikey: env("SUPABASE_ANON_KEY"), "content-type": "application/json" },
    body: JSON.stringify({ op: "notify", what: `${notify || "liv"}_${status}`, ...(notify ? { to: userId } : {}) }),
  }).catch(() => {});
  console.log(JSON.stringify({ fn: "liv-assistant", away: status, sealed: Boolean(key?.box_pub), events: events.length }));
}

// Agent mode (step 2): the loop runs here; device tools and confirmations go back.
// #29: the loop runs to the end whether or not the app is still there
// (EdgeRuntime.waitUntil). An iPhone app that's been put away can still look
// connected, so the app confirms each turn it read whole ("ack"); with no
// confirmation a few seconds after the end, the reply waits in the inbox.
function agentReply({ req, origin, userId, messages, tone, spoken, override, owner, level, local, models, notice, access, turn }: any): Response {
  const auth = req.headers.get("authorization") || "";
  const tools = agentToolSpecs(access);
  const enc = new TextEncoder();
  const recorder = createAwayRecorder();
  let gone = false;
  let stopped = false;
  const stream = new ReadableStream({
    start(controller) {
      let open = true;
      const send = (obj: unknown) => {
        recorder.push(obj);
        if (open) { try { controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`)); } catch { open = false; gone = true; } }
      };
      let first = true;
      const work = (async () => {
      try {
        await runAgentLoop({
          messages,
          send,
          classify: (name: string, input: unknown) => classifyTool(name, input, access),
          runServerTool: (name: string, input: unknown) => runLivTool(auth, name, input),
          callModel: async (convo: any[]) => {
            // Stop on the app's Stop button, even after the app went away.
            if (gone && !stopped && (await turnMarks(userId, turn)).stop) stopped = true;
            if (stopped) throw new Error("stopped");
            const { model, reason } = routeModel({ messages: convo, override, overrideAllowed: owner, level, local, ...(models ? { models } : {}) } as any);
            if (first) {
              send({ type: "meta", model: model.id, tier: model.tier, reason, agent: true });
              if (notice) send({ type: "notice", level, text: notice });
              first = false;
            }
            const col = createCollector(send);
            await callModel(model, providerFor(model).request({ model, tools, messages: convo, tone, spoken }), userId, reason, (e) => col.push(e), send);
            return col.result();
          },
        });
      } catch (e) {
        send({ type: "error", message: (e as Error)?.message || "Something went wrong." });
        send({ type: "done" });
      }
      open = false;
      try { controller.close(); } catch { /* already gone */ }
      // Did the app read it all? If not (and the person didn't tap Stop), keep it.
      if (stopped || !TURN_RE.test(turn)) return;
      let marks = { ack: false, stop: false };
      for (const ms of ackLooks()) {
        await wait(ms);
        marks = await turnMarks(userId, turn);
        if (marks.ack || marks.stop) return;
      }
      await leaveAwayReply(auth, userId, recorder.events()).catch((e) => console.error("[liv-assistant] away", (e as Error)?.message));
      })();
      const edge = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
      edge?.waitUntil(work);
    },
    cancel() { gone = true; },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "x-accel-buffering": "no", ...cors(origin) },
  });
}

// ── #28: standing jobs ───────────────────────────────────────────────────────
// pg_cron (migration 2026-12-06d) calls with x-jobs-key when a job is due. Up to two
// are claimed per call and run in the background, each as its owner: server tools
// only (through liv-mcp with the service key and x-liv-user), the owner's budget and
// pinned models, cost logged to them. The run's events go to their chat sealed, like a
// reply finished while away (#29); anything needing an OK waits there as a card.
const JOBS_PER_CALL = 2;
async function svcRpc(fn: string, args: Record<string, unknown>) {
  const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/rpc/${fn}`, { method: "POST", headers: svcHeaders(), body: JSON.stringify(args) });
  return r.ok ? r.json() : null;
}

async function runDueJobs(req: Request, origin: string | null): Promise<Response> {
  const key = req.headers.get("x-jobs-key") || "";
  const ok = key.length >= 32 && key.length <= 200 && (await svcRpc("liv_jobs_key_ok", { p_key: key }).catch(() => false)) === true;
  if (!ok) return reply(401, { code: "INVALID", error: "Not allowed." }, origin);
  const jobs = (await svcRpc("assistant_jobs_claim", { p_limit: JOBS_PER_CALL }).catch(() => null)) || [];
  const work = (async () => {
    for (const job of Array.isArray(jobs) ? jobs : []) {
      await runJob(job).catch((e) => console.error("[liv-assistant] job", (e as Error)?.message));
    }
  })();
  const edge = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
  if (edge) edge.waitUntil(work); else await work;
  return reply(202, { claimed: Array.isArray(jobs) ? jobs.length : 0 }, origin);
}

async function patchJob(id: string, body: Record<string, unknown>) {
  await fetch(`${env("SUPABASE_URL")}/rest/v1/assistant_jobs?id=eq.${id}`, {
    method: "PATCH", headers: { ...svcHeaders(), prefer: "return=minimal" }, body: JSON.stringify(body),
  }).catch(() => {});
}
const nextLook = (job: any, now: number) => (job.kind === "event" ? now + EVENT_CHECK_MS : nextRunAt(job.schedule, job.tz, now));

async function finishJob(job: any, status: string, note: string, extra: Record<string, unknown> = {}) {
  const now = Date.now();
  const next = nextLook(job, now);
  await patchJob(job.id, { running_since: null, last_run_at: new Date(now).toISOString(), last_status: status, last_note: note.slice(0, 200), runs: (Number(job.runs) || 0) + 1, next_run_at: next ? new Date(next).toISOString() : null, ...extra });
}

// ── Event jobs: "when Partner Work changes" ──
// The calendar's links come from its owner's plan row (just planCalendars); the
// feeds are fetched here (https only, no local hosts, 15 s, 3 MB).
async function planRowId(userId: string, view: string) {
  if (view === "personal") return `u-${userId}:plan`;
  const table = view === "business" ? "live_space_members" : "live_group_members";
  const col = view === "business" ? "space_id" : "group_id";
  const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/${table}?user_id=eq.${userId}&select=${col}&order=joined_at.asc&limit=1`, { headers: svcHeaders() }).catch(() => null);
  const id = r?.ok ? (await r.json().catch(() => []))?.[0]?.[col] : null;
  return id ? `${id}:plan` : null;
}
function feedUrlOk(raw: string) {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    const h = u.hostname.toLowerCase();
    return !(h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || /^[\d.]+$/.test(h) || h.includes(":"));
  } catch { return false; }
}
async function fetchFeed(url: string) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { accept: "text/calendar, text/plain, */*" } });
    if (!r.ok) return null;
    const text = await r.text();
    return text.length > 3_000_000 ? null : text;
  } catch { return null; } finally { clearTimeout(t); }
}
// → { snapshot } or { error }.
async function lookAtCalendar(job: any) {
  const rowId = await planRowId(job.user_id, job.schedule?.view || "household");
  if (!rowId) return { error: "Couldn't find the calendar's page." };
  const cals = (await svcRpc("assistant_state_read", { p_row: rowId, p_paths: ["planCalendars"] }).catch(() => null))?.planCalendars;
  const want = String(job.schedule?.calendar || "").toLowerCase();
  const cal = (Array.isArray(cals) ? cals : []).find((c: any) => String(c?.name || "").trim().toLowerCase() === want);
  if (!cal) return { error: `There's no calendar called "${job.schedule?.calendar}" any more.` };
  const urls = [cal.url, ...(Array.isArray(cal.moreLinks) ? cal.moreLinks.map((l: any) => l?.url) : [])].filter((u: any) => typeof u === "string" && feedUrlOk(u)).slice(0, 6);
  if (!urls.length) return { error: `"${cal.name}" has no outside links to watch.` };
  const texts = await Promise.all(urls.map(fetchFeed));
  if (texts.some((t) => t == null)) return { error: `Couldn't read ${cal.name}'s feed just now.`, transient: true };
  const events = texts.flatMap((t) => parsePlanIcs(t, { timeZone: job.tz }));
  return { snapshot: calendarSnapshot(events, { from: dateIn(job.tz) }), name: cal.name };
}

async function runEventJob(job: any) {
  const look = await lookAtCalendar(job);
  const now = new Date().toISOString();
  if (look.error) {
    // A feed that's down just waits for the next look; a missing calendar is reported once.
    if (look.transient) return patchJob(job.id, { running_since: null, next_run_at: new Date(Date.now() + EVENT_CHECK_MS).toISOString() });
    return finishJob(job, "skipped", look.error);
  }
  const prev = job.watch_state?.snapshot;
  if (!prev) return patchJob(job.id, { running_since: null, watch_state: { snapshot: look.snapshot, at: now }, next_run_at: new Date(Date.now() + EVENT_CHECK_MS).toISOString(), last_note: "Watching — first look taken." });
  const diff = diffSnapshots(prev, look.snapshot);
  if (diffEmpty(diff)) return patchJob(job.id, { running_since: null, watch_state: { snapshot: look.snapshot, at: now }, next_run_at: new Date(Date.now() + EVENT_CHECK_MS).toISOString() });
  return runJob(job, { prompt: eventJobPrompt(job, diffText(diff, look.name), Date.now()), watch_state: { snapshot: look.snapshot, at: now } });
}

async function runJob(job: any, { prompt: givenPrompt = "", watch_state = null }: { prompt?: string; watch_state?: unknown } = {}) {
  if (job.kind === "event" && !givenPrompt) return runEventJob(job);
  const userId = String(job.user_id || "");
  const [loaded, bstate, owner] = await Promise.all([loadAccess(userId), budgetState(userId), isOwner(userId)]);
  // In the nightly check-in, task changes are Liv's own ideas: they wait as cards.
  const access = { ...loaded, ...(isCheckinJob(job) ? { tasks: "ask" } : owner ? { tasks: "free" } : {}) };
  let level = "ok";
  let models = undefined as unknown;
  if (bstate) {
    const share = personShare({ userId, shares: bstate.shares, people: bstate.people, total: BUDGET.cap });
    ({ level } = personBudget({ total: bstate.total, person: bstate.person, share, owner }));
    models = pinnedModels(bstate.pins);
  }
  if (level === "stopped") return finishJob(job, "skipped", "The month's AI spending cap was reached.", watch_state ? { watch_state } : {});
  const service = `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}`;
  // Server tools only — nothing on a phone runs; a job can't start other jobs.
  const memory = await jobMemory(userId, access);
  const tools = agentToolSpecs(access).filter((t: { name: string }) => (SERVER_TOOL_NAMES.has(t.name) && t.name !== "create_job") || (memory && t.name === "recall_memory"));
  // The nightly check-in: look first; a quiet night stops here (no model call, no push).
  let prompt = givenPrompt;
  if (!prompt && isCheckinJob(job)) {
    const today = dateIn(job.tz);
    const raised = job.watch_state?.raised && typeof job.watch_state.raised === "object" ? job.watch_state.raised : {};
    const look = await runLivTool(service, "checkin_context", { raised }, userId);
    if (look.isError) { console.warn("check-in: checkin_context failed:", look.text); return finishJob(job, "skipped", "Couldn't read tonight's plan."); }
    const go = checkinShouldRun(look.text, job.schedule, dateIn(job.tz));
    // A loose end that's due is worth a word on a quiet night too.
    if (!go.run && !memory?.due.some((d) => d <= today)) return finishJob(job, "skipped", go.reason || "Nothing to ask tonight.");
    prompt = checkinPrompt(job, look.text, Date.now());
    // The task patterns tonight brings up aren't raised again for two weeks.
    const keys = [...String(look.text).matchAll(/\[pattern ([^\]\n]{1,200})\]/g)].map((m) => m[1]);
    if (keys.length) watch_state = { raised: nextRaised(raised, keys, today) };
  }
  prompt = prompt || jobPrompt(job, Date.now());
  const opening = memory?.text ? `${prompt}\n\n${memory.text}` : prompt;
  const recorder = createAwayRecorder();
  // Recorded first so the app can put the job's own words back into the conversation.
  recorder.push({ type: "meta", job: { id: job.id, title: job.title, prompt, ...(isCheckinJob(job) ? { kind: "checkin" } : {}) } });
  const send = (e: unknown) => recorder.push(e);
  try {
    await runAgentLoop({
      messages: [{ role: "user", content: opening }],
      send,
      classify: (name: string, input: unknown) => {
        if (name === "create_job") return "unknown";
        if (name === "recall_memory" && memory) return "server";
        const k = classifyTool(name, input, access);
        return k === "device" ? "unknown" : k;
      },
      runServerTool: async (name: string, input: unknown) => {
        if (name === "recall_memory") return { text: (await jobMemory(userId, access, { mode: "search", about: String((input as any)?.about || "") }))?.text || "Couldn't look that up.", isError: false };
        return runLivTool(service, name, input, userId);
      },
      callModel: async (convo: any[]) => {
        const { model, reason } = routeModel({ messages: convo, level, ...(models ? { models } : {}) } as any);
        const col = createCollector(send);
        await callModel(model, providerFor(model).request({ model, tools, messages: convo, tone: DEFAULT_TONE }), userId, `job:${reason}`, (e) => col.push(e), send);
        return col.result();
      },
    });
  } catch (e) {
    send({ type: "error", message: (e as Error)?.message || "Something went wrong." });
    send({ type: "done" });
  }
  const events = recorder.events();
  // A check-in is questions for the person, so it always waits on them.
  const checkin = isCheckinJob(job);
  const ran = awayStatus(events);
  const status = checkin && ran === "done" ? "needs_you" : ran;
  await leaveAwayReply(service, userId, events, { title: checkin && status === "needs_you" ? job.title : `${job.title} · ${status === "needs_you" ? "needs your OK" : status === "failed" ? "didn't finish" : "done"}`, notify: checkin && status === "needs_you" ? "liv_checkin" : "liv_job" });
  await finishJob(job, status, status === "failed" ? "The run hit an error — see the chat." : "", watch_state ? { watch_state } : {});
  console.log(JSON.stringify({ fn: "liv-assistant", job: job.id, status }));
}

// ── #26: Liv in the iPhone share sheet ──────────────────────────────────────
// The extension sends `x-liv-share-key` (minted per phone by the signed-in app,
// only its SHA-256 kept). Chat-only: server tools, no Finance / Mail / Health,
// confirmations wait in the app. One JSON reply per turn; the exchange is saved
// to the person's thread sealed (no push — they're looking at it).
async function sha256Hex(text: string) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function mintShareKey(userId: string, label: string) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const secret = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const id = crypto.randomUUID();
  const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/assistant_share_keys`, {
    method: "POST", headers: { ...svcHeaders(), prefer: "return=minimal" },
    body: JSON.stringify({ id, user_id: userId, label: label.slice(0, 60) || "iPhone", secret_hash: await sha256Hex(secret) }),
  });
  return r.ok ? formatShareKey(id, secret) : null;
}

async function shareKeyUser(key: string): Promise<string | null> {
  const parsed = parseShareKey(key);
  if (!parsed) return null;
  const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/assistant_share_keys?id=eq.${parsed.id}&select=user_id,secret_hash,created_at,revoked_at,last_used_at`, { headers: svcHeaders() }).catch(() => null);
  const row = r?.ok ? (await r.json().catch(() => []))?.[0] : null;
  if (!shareKeyUsable(row) || !sameDigest(row.secret_hash, await sha256Hex(parsed.secret))) return null;
  // "Last used" for the Settings list, at most every 10 minutes.
  if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 600_000) {
    fetch(`${env("SUPABASE_URL")}/rest/v1/assistant_share_keys?id=eq.${parsed.id}`, { method: "PATCH", headers: { ...svcHeaders(), prefer: "return=minimal" }, body: JSON.stringify({ last_used_at: new Date().toISOString() }) }).catch(() => {});
  }
  return row.user_id;
}

const SIRI_MAX_CHARS = 12_000;
async function shareReply(req: Request, origin: string | null): Promise<Response> {
  const userId = await shareKeyUser(req.headers.get("x-liv-share-key") || "");
  if (!userId) return reply(401, { code: "SHARE_KEY", error: "Open Liv once to set up the share sheet again." }, origin);
  const raw = await req.text();
  if (raw.length > MAX_BODY_CHARS) return reply(413, { code: "INVALID", error: "That's too much to share at once." }, origin);
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return reply(400, { code: "INVALID", error: "Invalid JSON." }, origin); }
  // Siri added something (SIRI_DESIGN.md §5; the owner, 2026-12-22): one event, task or
  // grocery line, add only, confirmed in Siri. No model runs. Anything but 200 leaves
  // it on the phone for the app to file.
  if (body.siri !== undefined) {
    if (raw.length > SIRI_MAX_CHARS) return reply(413, { code: "INVALID", error: "Too long." }, origin);
    const out = await runLivTool(`Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}`, "siri_add", { entry: body.siri }, userId);
    return out.isError ? reply(422, { code: "NOT_ADDED", error: out.text }, origin) : reply(200, { ok: true }, origin);
  }
  // What was shared (assistant-share-detect.js; the owner, 2026-12-06): clues first; a
  // small model look only when they don't settle it.
  if (body.detect && typeof body.detect === "object") {
    const d = body.detect as Record<string, unknown>;
    const input = { url: String(d.url || ""), title: String(d.title || ""), text: String(d.text || "").slice(0, 20000), pdfText: String(d.pdfText || "").slice(0, 20000), ld: Array.isArray(d.ld) ? d.ld.slice(0, 20) : [], images: Number(d.images) || 0 };
    let found = detectShared(input);
    if (!found.kind) {
      const [bs, own] = await Promise.all([budgetState(userId), isOwner(userId)]);
      let lvl = "ok"; let mdl: unknown;
      if (bs) {
        const share = personShare({ userId, shares: bs.shares, people: bs.people, total: BUDGET.cap });
        ({ level: lvl } = personBudget({ total: bs.total, person: bs.person, share, owner: own }));
        mdl = pinnedModels(bs.pins);
      }
      const since = new Date(Date.now() - 3600_000).toISOString();
      const used = await fetch(`${env("SUPABASE_URL")}/rest/v1/assistant_usage?select=id&user_id=eq.${userId}&reason=like.share:*&created_at=gte.${since}`, { headers: { ...svcHeaders(), prefer: "count=exact", range: "0-0" } }).catch(() => null);
      const n = Number(used?.headers.get("content-range")?.split("/")[1]);
      if (lvl !== "stopped" && !(Number.isFinite(n) && n >= SHARE_HOURLY_CALLS)) {
        const image = typeof d.image === "string" && d.image.length < 1_500_000 ? d.image : null;
        const msgs = detectMessages({ ...input, image });
        const { model } = routeModel({ messages: [{ role: "user", content: "hi" }], level: "capped", ...(mdl ? { models: mdl } : {}) } as any);
        let text = "";
        await callModel(model, providerFor(model).request({ model, tools: [], messages: msgs, tone: DEFAULT_TONE, maxTokens: 200 }), userId, "share:detect", (e: any) => { if (e?.type === "text") text += String(e.text || ""); }, () => {}).catch(() => {});
        found = parseDetectReply(text);
      }
    }
    return reply(200, { ...found, ...shareProposal(found) }, origin);
  }
  const messages = Array.isArray(body.messages) ? (body.messages as any[]).slice(-SHARE_MAX_MESSAGES) : [];
  if (!messages.length || messages.at(-1)?.role !== "user") return reply(400, { code: "INVALID", error: "messages array required." }, origin);
  const [rawAccess, bstate, owner] = await Promise.all([loadAccess(userId), budgetState(userId), isOwner(userId)]);
  const access = shareAccess(rawAccess);
  let level = "ok";
  let models = undefined as unknown;
  if (bstate) {
    const share = personShare({ userId, shares: bstate.shares, people: bstate.people, total: BUDGET.cap });
    ({ level } = personBudget({ total: bstate.total, person: bstate.person, share, owner }));
    models = pinnedModels(bstate.pins);
  }
  if (level === "stopped") return reply(429, { code: "BUDGET", error: "Liv has reached this month's spending cap." }, origin);
  // Step 10: at most SHARE_HOURLY_CALLS model calls an hour through share keys.
  const since = new Date(Date.now() - 3600_000).toISOString();
  const used = await fetch(`${env("SUPABASE_URL")}/rest/v1/assistant_usage?select=id&user_id=eq.${userId}&reason=like.share:*&created_at=gte.${since}`, { headers: { ...svcHeaders(), prefer: "count=exact", range: "0-0" } }).catch(() => null);
  const n = Number(used?.headers.get("content-range")?.split("/")[1]);
  if (Number.isFinite(n) && n >= SHARE_HOURLY_CALLS) return reply(429, { code: "RATE", error: "That's a lot of sharing for one hour — try again a little later." }, origin);
  const service = `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}`;
  const tools = agentToolSpecs(access).filter((t: { name: string }) => SERVER_TOOL_NAMES.has(t.name) && !NOT_IN_SHARE_SHEET.has(t.name));
  const convo = messages.map((m, i) => (i === 0 && m.role === "user" && typeof m.content === "string" ? { ...m, content: `${SHARE_RULES}\n\n${m.content}` } : i === 0 && m.role === "user" && Array.isArray(m.content) ? { ...m, content: [{ type: "text", text: SHARE_RULES }, ...m.content] } : m));
  const recorder = createAwayRecorder();
  const prompt = shareTurnPrompt(messages);
  recorder.push({ type: "meta", job: { kind: "share", title: "From the share sheet", prompt } });
  let text = "";
  const send = (e: any) => { recorder.push(e); if (e?.type === "text") text += String(e.text || ""); };
  try {
    await runAgentLoop({
      messages: convo,
      send,
      classify: (name: string, input: unknown) => {
        if (NOT_IN_SHARE_SHEET.has(name)) return "unknown";
        const k = classifyTool(name, input, access);
        return k === "device" ? "unknown" : k;
      },
      runServerTool: (name: string, input: unknown) => runLivTool(service, name, input, userId),
      callModel: async (c: any[]) => {
        const { model, reason } = routeModel({ messages: c, level, ...(models ? { models } : {}) } as any);
        const col = createCollector(send);
        await callModel(model, providerFor(model).request({ model, tools, messages: c, tone: DEFAULT_TONE }), userId, `share:${reason}`, (e) => col.push(e), send);
        return col.result();
      },
    });
  } catch (e) {
    send({ type: "error", message: (e as Error)?.message || "Something went wrong." });
    send({ type: "done" });
  }
  const events = recorder.events();
  const status = awayStatus(events);
  // Saved to the thread; no push.
  await leaveAwayReply(service, userId, events, { title: status === "needs_you" ? "Share sheet · needs your OK" : "From the share sheet", quiet: true }).catch(() => {});
  const ran = events.filter((e: any) => e?.type === "tool_ran" && !e.is_error).map((e: any) => String(e.text || "").slice(0, 200));
  return reply(200, { text: text.trim() || (status === "failed" ? "Something went wrong — try again." : ""), done: ran, needs_app: status === "needs_you" }, origin);
}

// ── Step 11: evals (assistant-evals.js; decisions #9, #23, #36, #37) ─────────
// pg_cron (migration 2026-12-06g) sends { evals: "check" } weekly and
// { evals: "step" } every 2 minutes while a run is going, with x-jobs-key. A run
// walks the eval set against one model a few items at a time, against the fixture
// household (nothing real is read or changed). Cost goes to the app owner's usage
// (owner, 2026-12-06: inside the $15); a run pauses as "skipped" if the owner is
// past their share. A candidate that scores at least the current version with no
// safety failures becomes the pin; the owner gets a card with the scores either way.
const rest = (path: string, init: RequestInit = {}) => fetch(`${env("SUPABASE_URL")}/rest/v1/${path}`, { ...init, headers: { ...svcHeaders(), ...(init.headers || {}) } });
async function restJson(path: string, init: RequestInit = {}) {
  const r = await rest(path, init).catch(() => null);
  return r?.ok ? r.json().catch(() => null) : null;
}
async function appOwnerId(): Promise<string | null> {
  return (await restJson("live_app_owners?select=user_id&limit=1"))?.[0]?.user_id || null;
}
async function evalPins(): Promise<any[]> {
  return (await restJson("assistant_model_pins?select=tier,model_id,previous_model_id,eval_score,switched_at")) || [];
}
async function startEvalRun(tier: string, modelId: string, kind: string, status = "running") {
  const open = await restJson(`assistant_eval_runs?select=id&model_id=eq.${encodeURIComponent(modelId)}&status=in.(queued,running)&limit=1`);
  if (Array.isArray(open) && open.length) return null;
  const rows = await restJson("assistant_eval_runs?select=id", { method: "POST", headers: { prefer: "return=representation" }, body: JSON.stringify({ tier, model_id: modelId, kind, status }) });
  return rows?.[0]?.id || null;
}

async function evalsCheck() {
  const r = await fetch("https://api.anthropic.com/v1/models?limit=100", { headers: { "x-api-key": env("ANTHROPIC_API_KEY"), "anthropic-version": "2023-06-01" } }).catch(() => null);
  const list = r?.ok ? (await r.json().catch(() => null))?.data : null;
  if (!Array.isArray(list)) return { checked: false };
  const pins = await evalPins();
  const newer = newerModels(list, Object.fromEntries(pins.map((p: any) => [p.tier, p.model_id])));
  for (const [tier, candidate] of Object.entries(newer)) {
    const pin = pins.find((p: any) => p.tier === tier);
    // No score for the current version yet: measure it first, then the candidate.
    if (pin && pin.eval_score == null) {
      await startEvalRun(tier, pin.model_id, "baseline");
      await startEvalRun(tier, candidate as string, "candidate", "queued");
    } else {
      await startEvalRun(tier, candidate as string, "candidate");
    }
  }
  return { checked: true, newer };
}

async function evalsStep() {
  const owner = await appOwnerId();
  if (!owner) return { stepped: false };
  const cutoff = new Date(Date.now() - 240_000).toISOString();
  const run = (await restJson(`assistant_eval_runs?select=*&status=eq.running&or=(stepping_since.is.null,stepping_since.lt.${cutoff})&order=started_at.asc&limit=1`))?.[0];
  if (!run) return { stepped: false };
  // Claim it (only if nobody else did in the meantime).
  const claimed = await restJson(`assistant_eval_runs?id=eq.${run.id}&cursor=eq.${run.cursor}&select=id`, { method: "PATCH", headers: { prefer: "return=representation" }, body: JSON.stringify({ stepping_since: new Date().toISOString() }) });
  if (!Array.isArray(claimed) || !claimed.length) return { stepped: false };

  const bstate = await budgetState(owner);
  if (bstate) {
    const share = personShare({ userId: owner, shares: bstate.shares, people: bstate.people, total: BUDGET.cap });
    const { level } = personBudget({ total: bstate.total, person: bstate.person, share, owner: true });
    if (level !== "ok") {
      await rest(`assistant_eval_runs?id=eq.${run.id}`, { method: "PATCH", body: JSON.stringify({ status: "skipped", note: "Stopped: past this month's spending share — run it again next month or from Settings.", stepping_since: null, finished_at: new Date().toISOString() }) });
      return { stepped: true, skipped: true };
    }
  }
  const fb = (await restJson(`assistant_feedback?select=id,request&user_id=eq.${owner}&rating=eq.down&request=not.is.null&order=created_at.desc&limit=30`)) || [];
  const items = [...EVAL_ITEMS, ...feedbackItems(fb)];
  const base = (MODELS as any)[run.tier] || (MODELS as any).sonnet;
  const model = { ...base, id: run.model_id };
  let cost = 0;
  const modelCall = (tools: any[]) => async (convo: any[]) => {
    const col = createCollector(() => {});
    await callModel(model, providerFor(model).request({ model, tools, messages: convo, tone: DEFAULT_TONE }), owner, `eval:${run.tier}`, (e) => col.push(e), (e: any) => { if (e?.type === "usage") cost += Number(e.cost_usd) || 0; });
    return col.result();
  };
  const slice = items.slice(run.cursor, run.cursor + EVAL_STEP_ITEMS);
  const results: any[] = [];
  for (let i = 0; i < slice.length; i += EVAL_STEP_PARALLEL) {
    const group = slice.slice(i, i + EVAL_STEP_PARALLEL);
    results.push(...await Promise.all(group.map(async (item: any) => {
      try {
        return await runEvalItem(item, { callModel: modelCall(agentToolSpecs(item.access || {})), classify: (n: string, input: unknown, a: any) => classifyTool(n, input, a) });
      } catch (e) {
        return { id: item.id, area: item.area || "workflow", safety: Boolean(item.safety), pass: false, why: [`error: ${String((e as Error)?.message || e).slice(0, 120)}`], calls: [], error: true };
      }
    })));
  }
  const all = [...(Array.isArray(run.results) ? run.results : []), ...results];
  const cursor = run.cursor + slice.length;
  const patch: Record<string, unknown> = { cursor, results: all, cost_usd: Number(run.cost_usd || 0) + cost, stepping_since: null };
  if (cursor >= items.length) {
    patch.status = "done";
    patch.finished_at = new Date().toISOString();
    patch.summary = { ...summarize(all), errors: all.filter((r: any) => r.error).length };
  }
  await rest(`assistant_eval_runs?id=eq.${run.id}`, { method: "PATCH", body: JSON.stringify(patch) });
  if (patch.status === "done") await finishEvalRun({ ...run, ...patch }, owner);
  return { stepped: true, cursor, total: items.length };
}

const pct = (x: number) => `${Math.round((Number(x) || 0) * 100)}%`;
async function finishEvalRun(run: any, owner: string) {
  const pins = await evalPins();
  const pin = pins.find((p: any) => p.tier === run.tier);
  const sum = run.summary || {};
  let title = "";
  let body = `${sum.passed}/${sum.total} passed (${pct(sum.score)}), ${sum.safetyFailed} safety failures${sum.errors ? `, ${sum.errors} errors` : ""}${sum.hard?.total ? `; harder set ${sum.hard.passed}/${sum.hard.total}` : ""}; cost $${Number(run.cost_usd || 0).toFixed(2)}.`;
  if (run.kind !== "candidate") {
    if (pin && pin.model_id === run.model_id) await rest(`assistant_model_pins?tier=eq.${run.tier}`, { method: "PATCH", body: JSON.stringify({ eval_score: sum.score }) });
    title = `${run.kind === "baseline" ? "Measured" : "Checked"} ${run.model_id}`;
    // A queued candidate for this tier goes next.
    await rest(`assistant_eval_runs?tier=eq.${run.tier}&status=eq.queued`, { method: "PATCH", body: JSON.stringify({ status: "running", started_at: new Date().toISOString() }) });
  } else {
    const baseline = pin?.eval_score != null ? { score: Number(pin.eval_score) } : null;
    const ok = !sum.errors && passesSwitch(sum, baseline);
    if (ok && pin) {
      await rest(`assistant_model_pins?tier=eq.${run.tier}`, { method: "PATCH", body: JSON.stringify({ previous_model_id: pin.model_id, model_id: run.model_id, eval_score: sum.score, switched_at: new Date().toISOString() }) });
      title = `Liv switched ${run.tier} to ${run.model_id}`;
      body += ` The previous version (${pin.model_id}) scored ${pct(pin.eval_score)}. Undo under Settings › Assistant › Model versions.`;
    } else {
      title = `Liv kept ${pin?.model_id || run.tier} — ${run.model_id} didn't pass`;
      body += baseline ? ` It needed at least ${pct(baseline.score)} with no safety failures.` : "";
    }
  }
  await rest("assistant_inbox", { method: "POST", headers: { prefer: "return=minimal" }, body: JSON.stringify({ user_id: owner, source: "liv", kind: "status", ref: `eval-${run.id}`, title: title.slice(0, 120), body: body.slice(0, 1500), status: "done" }) }).catch(() => {});
  await fetch(`${env("SUPABASE_URL")}/functions/v1/push`, {
    method: "POST", headers: { authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}`, apikey: env("SUPABASE_ANON_KEY"), "content-type": "application/json" },
    body: JSON.stringify({ op: "notify", to: owner, what: "liv_models_done" }),
  }).catch(() => {});
  console.log(JSON.stringify({ fn: "liv-assistant", eval: run.id, tier: run.tier, model: run.model_id, kind: run.kind, score: sum.score, safetyFailed: sum.safetyFailed }));
}

async function runEvalsRoute(what: string, origin: string | null): Promise<Response> {
  const work = what === "check" ? evalsCheck() : evalsStep();
  const edge = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime;
  if (edge) { edge.waitUntil(work.catch((e) => console.error("[liv-assistant] evals", (e as Error)?.message))); return reply(202, { started: what }, origin); }
  return reply(200, await work, origin);
}

export async function handle(req: Request): Promise<Response> {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== "POST") return reply(405, { code: "INVALID", error: "Method not allowed." }, origin);
  if (env("LIV_ASSISTANT_DISABLED") === "1" || !env("ANTHROPIC_API_KEY")) {
    return reply(503, { code: "UNAVAILABLE", error: "Liv's assistant isn't set up yet." }, origin);
  }
  if (req.headers.get("x-jobs-key")) {
    const peek = await req.clone().json().catch(() => ({}));
    if (peek?.evals === "check" || peek?.evals === "step") {
      const key = req.headers.get("x-jobs-key") || "";
      const ok = key.length >= 32 && key.length <= 200 && (await svcRpc("liv_jobs_key_ok", { p_key: key }).catch(() => false)) === true;
      if (!ok) return reply(401, { code: "INVALID", error: "Not allowed." }, origin);
      return runEvalsRoute(peek.evals, origin);
    }
    return runDueJobs(req, origin);
  }
  if (req.headers.get("x-liv-share-key")) return shareReply(req, origin);
  const userId = await signedInUser(req.headers.get("authorization") || "");
  if (!userId) return reply(401, { code: "INVALID", error: "Not signed in." }, origin);

  const raw = await req.text();
  if (raw.length > MAX_BODY_CHARS) return reply(413, { code: "INVALID", error: "Conversation too long." }, origin);
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return reply(400, { code: "INVALID", error: "Invalid JSON." }, origin); }
  // Step 11: the owner's eval status and "Run evals" (Settings › Model versions).
  if (body.op === "evals" || body.op === "eval_run") {
    if (!(await isOwner(userId))) return reply(403, { code: "INVALID", error: "Owner only." }, origin);
    if (body.op === "eval_run") {
      const tier = ["haiku", "sonnet", "opus"].includes(String(body.tier)) ? String(body.tier) : "";
      const pin = (await evalPins()).find((p: any) => p.tier === tier);
      if (!pin) return reply(400, { code: "INVALID", error: "Unknown tier." }, origin);
      const id = await startEvalRun(tier, pin.model_id, "manual");
      return reply(200, { started: Boolean(id), note: id ? "Started — it takes about half an hour, a few requests at a time." : "A run for that version is already going." }, origin);
    }
    const runs = await restJson("assistant_eval_runs?select=id,tier,model_id,kind,status,cursor,summary,cost_usd,note,started_at,finished_at&order=started_at.desc&limit=6");
    return reply(200, { runs: runs || [], total: EVAL_ITEMS.length }, origin);
  }
  // #26: the signed-in app mints this phone's Liv share key (only on a phone).
  if (body.op === "share_key_mint") {
    const key = await mintShareKey(userId, String(body.label || "iPhone"));
    return key ? reply(200, { key }, origin) : reply(500, { code: "UNAVAILABLE", error: "Couldn't set up the share sheet." }, origin);
  }
  const messages = Array.isArray(body.messages) ? (body.messages as unknown[]).slice(-MAX_MESSAGES) : [];
  if (!messages.length) return reply(400, { code: "INVALID", error: "messages array required." }, origin);
  const tone = typeof body.tone === "string" && body.tone in TONES ? body.tone : DEFAULT_TONE;
  const spoken = body.spoken === true; // Talk to Liv: names may be misheard (VOICE_NOTE)
  const override = typeof body.model === "string" ? body.model : "";

  const [loaded, bstate, owner] = await Promise.all([loadAccess(userId), budgetState(userId), isOwner(userId)]);
  // Liv's own browser only from an iPhone app that has it (the app says so per request).
  const device = body.device && typeof body.device === "object" ? body.device as Record<string, unknown> : {};
  // The owner, 2026-12-22: Liv changes his tasks without asking (deleting still asks). His
  // own chats and jobs only; everyone else keeps decision 18's rule.
  const access = { ...loaded, browser: loaded.browser === true && device.browser === true, ...(owner ? { tasks: "free" } : {}) };
  const local = localModel({ url: env("LIV_LOCAL_MODEL_URL"), model: env("LIV_LOCAL_MODEL") });
  let level: string;
  let notice: string | null;
  let models = undefined as unknown;
  let spend: number | null;
  if (bstate) {
    const share = personShare({ userId, shares: bstate.shares, people: bstate.people, total: BUDGET.cap });
    ({ level, notice } = personBudget({ total: bstate.total, person: bstate.person, share, owner }));
    models = pinnedModels(bstate.pins);
    spend = bstate.total;
  } else {
    spend = await monthSpend();
    level = spend == null ? "ok" : budgetLevel(spend);
    notice = spend == null ? null : budgetNotice(level, spend);
  }
  if (level === "stopped" && !(owner && override === "local" && local)) {
    return reply(429, { code: "BUDGET", error: notice || budgetNotice("stopped", spend) }, origin);
  }
  const { model, reason } = routeModel({ messages: messages as any[], override, overrideAllowed: owner, level, local, ...(models ? { models } : {}) } as any);
  if (body.agent === true) {
    const turn = typeof body.turn === "string" && TURN_RE.test(body.turn) ? body.turn : "";
    return agentReply({ req, origin, userId, messages: messages as any[], tone, spoken, override, owner, level, local, models, notice, access, turn });
  }
  const adapter = providerFor(model);
  const tools = toolSpecsForRequest(assistantAccess(access));
  const payload = adapter.request({ model, tools, messages, tone, spoken });

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), MODEL_TIMEOUT_MS);
  let upstream: Response;
  try {
    upstream = model.provider === "openai"
      ? await fetch(`${model.url.replace(/\/$/, "")}/chat/completions`, {
        method: "POST", signal: ctrl.signal,
        headers: { "content-type": "application/json", ...(env("LIV_LOCAL_MODEL_KEY") ? { authorization: `Bearer ${env("LIV_LOCAL_MODEL_KEY")}` } : {}) },
        body: JSON.stringify(payload),
      })
      : await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST", signal: ctrl.signal,
        headers: { "x-api-key": env("ANTHROPIC_API_KEY"), "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
  } catch (e) {
    clearTimeout(timer);
    return reply(502, { code: "MODEL", error: (e as Error)?.name === "AbortError" ? "The model took too long." : "Couldn't reach the model." }, origin);
  }
  if (!upstream.ok || !upstream.body) {
    clearTimeout(timer);
    const err = await upstream.json().catch(() => ({}));
    console.error("[liv-assistant] model error", upstream.status, model.id, (err as any)?.error?.type || "");
    return reply(502, { code: "MODEL", error: (err as any)?.error?.message || `Model error ${upstream.status}` }, origin);
  }

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let open = true;
      const send = (obj: unknown) => { if (open) { try { controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`)); } catch { open = false; } } };
      const usage = emptyUsage();
      // The usage event (#38: tokens and cost for the owner's trace) goes just before "done".
      const turn = createTurn((obj: any) => {
        if (obj?.type === "done") send({ type: "usage", model: model.id, input_tokens: usage.input, output_tokens: usage.output, cost_usd: turnCost(model, usage) });
        send(obj);
      });
      send({ type: "meta", model: model.id, tier: model.tier, reason });
      if (notice) send({ type: "notice", level, text: notice });
      const feed = createSseParser((ev: unknown) => { for (const e of adapter.events(ev, usage)) turn.push(e); });
      try {
        const reader = upstream.body!.getReader();
        const dec = new TextDecoder();
        while (!turn.finished) {
          const { done, value } = await reader.read();
          if (done) break;
          feed(dec.decode(value, { stream: true }));
        }
        turn.finish(); // OpenAI-style streams end without an explicit stop event
      } catch (e) {
        turn.push({ type: "error", message: (e as Error)?.name === "AbortError" ? "The model took too long." : "The reply was cut off." });
      } finally {
        clearTimeout(timer);
      }
      await logUsage({
        user_id: userId, provider: model.provider, model: model.id, tier: model.tier, reason,
        input_tokens: usage.input, output_tokens: usage.output,
        cache_read_tokens: usage.cacheRead, cache_write_tokens: usage.cacheWrite,
        cost_usd: turnCost(model, usage),
      });
      open = false;
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "x-accel-buffering": "no", ...cors(origin) },
  });
}

export { BUDGET };

if (typeof (globalThis as any).Deno !== "undefined" && typeof (globalThis as any).Deno.serve === "function") (globalThis as any).Deno.serve(handle);
