// liv-web — Liv's read-only web (AI_ASSISTANT_DESIGN.md decision 19; the owner,
// 2026-12-05). Supabase Edge Function (Deno), so changes ship without a Netlify
// deploy. All the logic is the pure assistant-web.js (bundled into lib.bundle.js
// by scripts/build-liv-web.mjs); this file only wires it to the network.
//
//   signed-in app (the web_search / read_web_page tools in Liv's chat)
//     → THIS function: checks the session, the monthly AI budget and an hourly
//       per-person cap, then
//       • search → the configured provider (Brave now; SearXNG on the home server)
//       • read   → the page itself, every hop SSRF-checked, no cookies, capped
//     → plain text the model reads (fenced as untrusted web content)
//     → one row per call in assistant_usage (tier "web"; the query and the URL
//       are never logged), so search costs count toward the $15 budget.
//
// Read-only by construction: GET only, no cookies or credentials sent, no forms.
//
// Secrets: BRAVE_SEARCH_API_KEY (search via Brave), LIV_SEARXNG_URL (search via a
//          self-hosted SearXNG — preferred when set), LIV_WEB_SEARCH_PROVIDER
//          ("brave" | "searxng", optional), LIV_WEB_DISABLED=1 to switch it off.
// Provided by Supabase: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.

import * as lib from "./lib.bundle.js";

// The bundle is plain JS; its options objects are typed loosely here.
const { webSearch, readWebPage, WEB_LIMITS, SEARCH_COST, budgetLevel } = lib as any;

const ALLOWED_ORIGINS = [
  /^https:\/\/effervescent-malabi-e0af55\.netlify\.app$/,
  /^https:\/\/[a-z0-9-]+--effervescent-malabi-e0af55\.netlify\.app$/,
  /^capacitor:\/\/localhost$/,
  /^http:\/\/localhost:4174$/,
  /^http:\/\/127\.0\.0\.1:4174$/,
];
const TIME_ZONE = "America/Chicago";

const Deno = (globalThis as any).Deno;
const env = (k: string) => (Deno?.env.get(k) || "").trim();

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

// Same month total liv-assistant uses. Fails open (null): the per-hour cap and
// the provider's own spend limit are the backstops.
async function monthSpend(): Promise<number | null> {
  try {
    const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/rpc/assistant_month_spend`, { method: "POST", headers: svcHeaders(), body: "{}" });
    if (!r.ok) return null;
    const v = Number(await r.json());
    return Number.isFinite(v) ? v : null;
  } catch { return null; }
}

// Web calls this person made in the last hour (a runaway-loop guard). Fails open.
async function recentCalls(userId: string): Promise<number> {
  try {
    const since = new Date(Date.now() - 3600_000).toISOString();
    const r = await fetch(
      `${env("SUPABASE_URL")}/rest/v1/assistant_usage?user_id=eq.${encodeURIComponent(userId)}&tier=eq.web&created_at=gte.${encodeURIComponent(since)}&select=id&limit=${WEB_LIMITS.hourlyActions + 1}`,
      { headers: svcHeaders() },
    );
    return r.ok ? ((await r.json()) as unknown[]).length : 0;
  } catch { return 0; }
}

async function logUsage(row: Record<string, unknown>) {
  try {
    await fetch(`${env("SUPABASE_URL")}/rest/v1/assistant_usage`, {
      method: "POST", headers: { ...svcHeaders(), prefer: "return=minimal" }, body: JSON.stringify(row),
    });
  } catch { /* best-effort */ }
}

// DNS for the SSRF check: the runtime's resolver; if the runtime has none, a
// DNS-over-HTTPS lookup. Any failure → the host is treated as unknown (refused).
async function resolveHost(host: string): Promise<string[]> {
  if (typeof Deno?.resolveDns === "function") {
    try {
      const [a, aaaa] = await Promise.all([
        Deno.resolveDns(host, "A").catch(() => []),
        Deno.resolveDns(host, "AAAA").catch(() => []),
      ]);
      const ips = [...a, ...aaaa];
      if (ips.length) return ips;
    } catch { /* fall through to DoH */ }
  }
  const ips: string[] = [];
  for (const type of ["A", "AAAA"]) {
    const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, { headers: { accept: "application/dns-json" } });
    if (!r.ok) continue;
    const j = await r.json();
    for (const ans of j?.Answer || []) if ((ans.type === 1 || ans.type === 28) && typeof ans.data === "string") ips.push(ans.data);
  }
  return ips;
}

export async function handle(req: Request): Promise<Response> {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." }, origin);
  if (env("LIV_WEB_DISABLED") === "1") return reply(503, { code: "OFF", error: "Liv's web access is switched off." }, origin);
  // A standing job runs as its owner (liv-mcp passes the service key and x-liv-user);
  // the same caps and usage log apply to them.
  const authz = req.headers.get("authorization") || "";
  const jobUser = req.headers.get("x-liv-user") || "";
  const service = env("SUPABASE_SERVICE_ROLE_KEY");
  const userId = service && authz === `Bearer ${service}` && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobUser)
    ? jobUser
    : await signedInUser(authz);
  if (!userId) return reply(401, { error: "Not signed in." }, origin);

  let body: Record<string, unknown>;
  try { body = JSON.parse((await req.text()).slice(0, 10_000)); } catch { return reply(400, { error: "Invalid JSON." }, origin); }
  const action = body.action === "search" ? "search" : body.action === "read" ? "read" : "";
  if (!action) return reply(400, { error: "action must be search or read." }, origin);

  const [spend, recent] = await Promise.all([action === "search" ? monthSpend() : Promise.resolve(null), recentCalls(userId)]);
  if (recent >= WEB_LIMITS.hourlyActions) {
    return reply(429, { code: "RATE", error: `Liv has used the web ${WEB_LIMITS.hourlyActions} times in the last hour, so she's pausing it for a bit.` }, origin);
  }
  if (spend != null && budgetLevel(spend) === "stopped") {
    return reply(429, { code: "BUDGET", error: "This month's AI budget is used up, so web search is paused until the 1st." }, origin);
  }

  const now = () => new Date();
  try {
    if (action === "search") {
      const out = await webSearch(body, {
        fetch,
        now,
        timeZone: TIME_ZONE,
        config: { provider: env("LIV_WEB_SEARCH_PROVIDER"), braveKey: env("BRAVE_SEARCH_API_KEY"), searxngUrl: env("LIV_SEARXNG_URL") },
      });
      await logUsage({ user_id: userId, provider: out.provider, model: "web-search", tier: "web", reason: "search", cost_usd: (SEARCH_COST as any)[out.provider] || 0 });
      console.log(JSON.stringify({ fn: "liv-web", action, provider: out.provider, results: out.count }));
      return reply(200, { text: out.text }, origin);
    }
    const out = await readWebPage(body, { fetch, resolve: resolveHost, now, timeZone: TIME_ZONE });
    await logUsage({ user_id: userId, provider: "liv", model: "web-read", tier: "web", reason: "read", cost_usd: 0 });
    console.log(JSON.stringify({ fn: "liv-web", action, ok: true }));
    return reply(200, { text: out.text, url: out.url }, origin);
  } catch (e) {
    const err = e as { isWebError?: boolean; code?: string; message?: string };
    console.log(JSON.stringify({ fn: "liv-web", action, ok: false, code: err.code || "error" }));
    if (err.isWebError) return reply(200, { error: err.message, code: err.code }, origin); // a normal outcome the model should read
    return reply(500, { error: "The web lookup failed." }, origin);
  }
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") Deno.serve(handle);
