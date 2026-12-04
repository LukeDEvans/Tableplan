// tax-read — reads one tax form or a filed return into checked JSON (TAX_DESIGN.md
// steps 2 and 6). Supabase Edge Function (Deno): deploys from the repo with no Netlify
// deploy.
//
//   app (Taxes screen) → text read on the device from the PDF or the photo, masked by
//   taxes/mask.js (SSN-1, ACCOUNT-1 …) → THIS function: checks the session, refuses
//   anything that still looks like an SSN, checks the assistant's monthly budget →
//   Claude Sonnet with taxes/read.js's prompt → parseReading() → JSON back.
//
// Nothing is stored here and the text is never logged; one row per call goes in
// assistant_usage (tokens and cost only, reason "tax-read"), so tax reading counts
// toward the same $15 monthly cap as Chat with Liv (AI_ASSISTANT_DESIGN.md).
//
// Secrets: ANTHROPIC_API_KEY (shared with liv-assistant). Provided by Supabase:
// SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.

import { readPrompt, parseReading, READ_KINDS, hasUnmasked, MODELS, budgetLevel, turnCost } from "./lib.bundle.js";

const ALLOWED_ORIGINS = [
  /^https:\/\/effervescent-malabi-e0af55\.netlify\.app$/,
  /^https:\/\/[a-z0-9-]+--effervescent-malabi-e0af55\.netlify\.app$/,
  /^capacitor:\/\/localhost$/,
  /^http:\/\/localhost:4174$/,
  /^http:\/\/127\.0\.0\.1:4174$/,
];
const MAX_TEXT = 60_000;
const TIMEOUT_MS = 60_000;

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
const reply = (status: number, body: unknown, origin: string | null) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...cors(origin) } });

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

async function monthSpend(): Promise<number | null> {
  try {
    const r = await fetch(`${env("SUPABASE_URL")}/rest/v1/rpc/assistant_month_spend`, { method: "POST", headers: svcHeaders(), body: "{}" });
    if (!r.ok) return null;
    const v = Number(await r.json());
    return Number.isFinite(v) ? v : null;
  } catch { return null; }
}

async function logUsage(row: Record<string, unknown>) {
  try {
    await fetch(`${env("SUPABASE_URL")}/rest/v1/assistant_usage`, { method: "POST", headers: { ...svcHeaders(), prefer: "return=minimal" }, body: JSON.stringify(row) });
  } catch { /* best-effort */ }
}

export async function handle(req: Request): Promise<Response> {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." }, origin);
  if (!env("ANTHROPIC_API_KEY")) return reply(503, { error: "Reading isn't set up yet." }, origin);
  const userId = await signedInUser(req.headers.get("authorization") || "");
  if (!userId) return reply(401, { error: "Not signed in." }, origin);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return reply(400, { error: "Invalid JSON." }, origin); }
  const kind = String(body.kind || "");
  const text = typeof body.text === "string" ? body.text : "";
  if (!(READ_KINDS as readonly string[]).includes(kind)) return reply(400, { error: "Unknown form." }, origin);
  if (text.replace(/\s+/g, "").length < 20) return reply(400, { error: "No text to read." }, origin);
  if (text.length > MAX_TEXT) return reply(413, { error: "Too much text." }, origin);
  // Decision 9: the model never sees an SSN. The app masks; this refuses if it didn't.
  if (hasUnmasked(text)) return reply(400, { error: "The text still has an ID number in it." }, origin);

  const spend = await monthSpend();
  if (spend != null && budgetLevel(spend) === "stopped") return reply(429, { error: "Liv's AI budget for the month is used up." }, origin);

  const model = MODELS.sonnet;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", signal: ctrl.signal,
      headers: { "x-api-key": env("ANTHROPIC_API_KEY"), "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: model.id, max_tokens: 2000, system: readPrompt(kind), messages: [{ role: "user", content: text }] }),
    });
  } catch (e) {
    clearTimeout(timer);
    return reply(502, { error: (e as Error)?.name === "AbortError" ? "Reading took too long." : "Couldn't reach the model." }, origin);
  }
  clearTimeout(timer);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error("[tax-read] model error", res.status, (data as any)?.error?.type || "");
    return reply(502, { error: "The model couldn't read it." }, origin);
  }
  const u = (data as any).usage || {};
  const usage = { input: u.input_tokens || 0, output: u.output_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0 };
  await logUsage({ user_id: userId, provider: model.provider, model: model.id, tier: model.tier, reason: "tax-read", input_tokens: usage.input, output_tokens: usage.output, cache_read_tokens: usage.cacheRead, cache_write_tokens: usage.cacheWrite, cost_usd: turnCost(model, usage) });
  const out = parseReading(kind, ((data as any).content || []).map((c: any) => c?.text || "").join(""));
  if (!out) return reply(422, { error: "Liv couldn't make sense of it." }, origin);
  console.log(`[tax-read] ${kind} ${out.confidence}`); // never the content
  return reply(200, out, origin);
}

if (typeof (globalThis as any).Deno !== "undefined" && typeof (globalThis as any).Deno.serve === "function") (globalThis as any).Deno.serve(handle);
