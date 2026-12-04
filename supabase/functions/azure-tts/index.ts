// azure-tts — Microsoft Azure neural voices (Emily, Irish English) for Liv.
// Supabase Edge Function (Deno). Three ways in (AZURE_VOICE_STREAMING in
// AI_ASSISTANT_DESIGN / listen agent):
//
//   POST { mode: "file" }    short text (Liv's spoken replies): synthesize now, save
//                            in the public `voice-audio` bucket under the client's
//                            content-addressed cache key, return { urls }.
//   POST { mode: "stream" }  an article: if its whole-article file is already saved,
//                            return it; otherwise park the text privately and
//                            return a signed GET URL that STREAMS the audio as Azure
//                            makes it — playback starts in about a second, and the
//                            same URL works in the web player and the iPhone's
//                            native player (so it keeps reading with the phone
//                            locked). Nothing is synthesized (or counted) until the
//                            URL is actually played. When a stream finishes it is
//                            saved, so later plays are an ordinary file.
//   POST { mode: "prepare" } make the whole-article file ahead of time (a saved
//                            article), only while this month's usage is under
//                            PREPARE_CEILING, so the free allowance stays for live use.
//   GET  ?job=&exp=&sig=     the signed stream (no session: AVPlayer can't send one).
//
// The key never leaves here; the voice is allowlisted; text is never logged.
// Usage (characters sent to Azure) is counted per month in azure_tts_usage.
// Azure's Free F0 tier: 500K characters/month, ~20 requests/minute, and it stops
// at its limit instead of billing — so chunks are large (few requests per article).
//
// Secrets: AZURE_SPEECH_KEY, AZURE_SPEECH_REGION (e.g. "eastus"),
//          AZURE_TTS_DISABLED=1 to switch it off.
// Provided by Supabase: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.

const BUCKET = "voice-audio";        // public; content-addressed paths. Its own bucket so the
                                     // article-audio sweep (tts-cache-cleanup) never deletes it.
const JOB_BUCKET = "tts-jobs";       // private; parked article text for a stream
const FORMAT_VERSION = 1;
const VOICES: Record<string, string> = { "en-IE-EmilyNeural": "en-IE" };
const MAX_TEXT_CHARS = 60000;
const FILE_CHUNK_CHARS = 2500;
const FIRST_STREAM_CHUNK = 500;      // small first request → first sound sooner
const STREAM_CHUNK_CHARS = 5000;     // ≤ ~7 min of audio even at 0.75× (Azure caps at 10)
const OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
const AZURE_TIMEOUT_MS = 60000;
const STREAM_TTL_S = 7 * 24 * 3600;  // a queued item's URL stays playable a week
const MONTHLY_ALLOWANCE = 500000;
const PREPARE_CEILING = 350000;      // stop preparing ahead past this; live use keeps the rest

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
    "access-control-allow-methods": "GET, POST, OPTIONS",
    vary: "origin",
  };
}
function reply(status: number, body: unknown, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...cors(origin) } });
}

const env = (k: string) => (Deno.env.get(k) || "").trim();
const month = () => new Date().toISOString().slice(0, 7);

async function signedInUser(auth: string): Promise<string | null> {
  if (!/^Bearer\s+\S+/i.test(auth)) return null;
  try {
    const res = await fetch(`${env("SUPABASE_URL")}/auth/v1/user`, {
      headers: { apikey: env("SUPABASE_ANON_KEY"), authorization: auth },
    });
    if (!res.ok) return null;
    const u = await res.json();
    return typeof u?.id === "string" ? u.id : null;
  } catch { return null; }
}

// Sentence-first chunking: the first chunk may be smaller (faster first sound);
// a monster sentence is hard-split. Pure.
export function chunkText(text: string, maxChars = FILE_CHUNK_CHARS, firstMax = maxChars): string[] {
  const sentences = text.replace(/\s+/g, " ").trim().match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [];
  const chunks: string[] = [];
  let cur = "";
  const limit = () => (chunks.length === 0 ? firstMax : maxChars);
  for (const s of sentences) {
    if (s.length > limit()) {
      if (cur.trim()) { chunks.push(cur.trim()); cur = ""; }
      for (let i = 0; i < s.length; i += limit()) chunks.push(s.slice(i, i + limit()).trim());
      continue;
    }
    if (cur && cur.length + s.length > limit()) { chunks.push(cur.trim()); cur = s; } else cur += s;
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks.filter(Boolean);
}

const xmlEscape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

// speed 1.25 → "+25%"; clamped to 0.5–2.0.
function rate(speed: number): string {
  const s = Math.min(2, Math.max(0.5, Number.isFinite(speed) ? speed : 1));
  const pct = Math.round((s - 1) * 100);
  return `${pct >= 0 ? "+" : ""}${pct}%`;
}

type AzureErr = Error & { code?: string };

// One Azure request. Returns the response (its body streams as Azure makes it).
async function azureRequest(text: string, voice: string, speed: number): Promise<Response> {
  const lang = VOICES[voice];
  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${lang}">` +
    `<voice name="${voice}"><prosody rate="${rate(speed)}">${xmlEscape(text)}</prosody></voice></speak>`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), AZURE_TIMEOUT_MS);
  try {
    const res = await fetch(`https://${env("AZURE_SPEECH_REGION")}.tts.speech.microsoft.com/cognitiveservices/v1`, {
      method: "POST",
      headers: {
        "Ocp-Apim-Subscription-Key": env("AZURE_SPEECH_KEY"),
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": OUTPUT_FORMAT,
        "User-Agent": "liv-azure-tts",
      },
      body: ssml,
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const err = new Error(`azure ${res.status}`) as AzureErr;
      err.code = res.status === 401 || res.status === 403 ? "AZURE_AUTH_FAILED"
        : res.status === 429 ? "AZURE_QUOTA" : "AZURE_SYNTHESIS_FAILED";
      throw err;
    }
    await addUsage(text.length);
    return res;
  } catch (e) {
    const err = e as AzureErr;
    if (!err.code) err.code = err.name === "AbortError" ? "AZURE_TIMEOUT" : "AZURE_UNAVAILABLE";
    throw err;
  } finally { clearTimeout(timer); }
}
async function synthBytes(text: string, voice: string, speed: number): Promise<Uint8Array> {
  return new Uint8Array(await (await azureRequest(text, voice, speed)).arrayBuffer());
}

// ── Storage + usage (service role) ───────────────────────────────────────────
const svc = () => ({ apikey: env("SUPABASE_SERVICE_ROLE_KEY"), authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}` });
const publicUrl = (path: string) => `${env("SUPABASE_URL")}/storage/v1/object/public/${BUCKET}/${path}`;

async function getJson(bucket: string, path: string) {
  try {
    const res = await fetch(`${env("SUPABASE_URL")}/storage/v1/object/${bucket}/${path}`, { headers: svc() });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}
async function put(bucket: string, path: string, body: Uint8Array | string, type: string): Promise<boolean> {
  const res = await fetch(`${env("SUPABASE_URL")}/storage/v1/object/${bucket}/${path}`, {
    method: "POST",
    headers: { ...svc(), "content-type": type, "x-upsert": "true", "cache-control": "31536000" },
    body,
  });
  return res.ok;
}
async function remove(bucket: string, path: string) {
  try { await fetch(`${env("SUPABASE_URL")}/storage/v1/object/${bucket}/${path}`, { method: "DELETE", headers: svc() }); } catch { /* best effort */ }
}
async function addUsage(chars: number) {
  try {
    await fetch(`${env("SUPABASE_URL")}/rest/v1/rpc/azure_tts_add_usage`, {
      method: "POST", headers: { ...svc(), "content-type": "application/json" },
      body: JSON.stringify({ p_month: month(), p_chars: chars }),
    });
  } catch { /* counting is best effort */ }
}
async function usageThisMonth(): Promise<number> {
  try {
    const res = await fetch(`${env("SUPABASE_URL")}/rest/v1/azure_tts_usage?month=eq.${month()}&select=chars`, { headers: svc() });
    const rows = res.ok ? await res.json() : [];
    return Number(rows?.[0]?.chars) || 0;
  } catch { return 0; }
}

// ── Signed stream URLs ───────────────────────────────────────────────────────
async function hmac(msg: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(`azure-tts:${env("SUPABASE_SERVICE_ROLE_KEY")}`),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(msg)));
  return Array.from(sig.slice(0, 20), (b) => b.toString(16).padStart(2, "0")).join("");
}
async function streamUrl(job: string): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + STREAM_TTL_S;
  return `${env("SUPABASE_URL")}/functions/v1/azure-tts?job=${job}&exp=${exp}&sig=${await hmac(`${job}.${exp}`)}`;
}
async function validStream(job: string, exp: string, sig: string): Promise<boolean> {
  if (!job || !/^\d+$/.test(exp) || Number(exp) < Date.now() / 1000) return false;
  const want = await hmac(`${job}.${exp}`);
  if (want.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}

const sanitizeKey = (k: unknown) => {
  const s = typeof k === "string" ? k.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 120) : "";
  return s.length >= 8 ? s : "";
};
const fullDone = async (prefix: string) => {
  const m = await getJson(BUCKET, `${prefix}/meta.json`);
  return !!(m && m.full && m.version === FORMAT_VERSION);
};
async function saveFull(prefix: string, bytes: Uint8Array) {
  if (await put(BUCKET, `${prefix}/full.mp3`, bytes, "audio/mpeg")) {
    await put(BUCKET, `${prefix}/meta.json`, JSON.stringify({ full: true, version: FORMAT_VERSION, bytes: bytes.length, generatedAt: new Date().toISOString() }), "application/json");
  }
}
function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ── GET: play a parked article as one continuous MP3 ─────────────────────────
async function handleStream(url: URL, origin: string | null): Promise<Response> {
  const job = sanitizeKey(url.searchParams.get("job"));
  if (!(await validStream(job, url.searchParams.get("exp") || "", url.searchParams.get("sig") || ""))) {
    return reply(403, { code: "AZURE_INVALID_REQUEST", error: "Link expired." }, origin);
  }
  if (await fullDone(job)) return Response.redirect(publicUrl(`${job}/full.mp3`), 302);
  const parked = await getJson(JOB_BUCKET, `${job}.json`);
  if (!parked?.text || !VOICES[parked.voice]) return reply(404, { code: "AZURE_INVALID_REQUEST", error: "Nothing to read." }, origin);
  const chunks = chunkText(parked.text, STREAM_CHUNK_CHARS, FIRST_STREAM_CHUNK);
  const speed = Number(parked.speed) || 1;

  // Start the first request before answering, so a failure is a clean error the
  // player can report instead of an empty stream.
  let first: Response;
  try { first = await azureRequest(chunks[0], parked.voice, speed); } catch (e) {
    const code = (e as AzureErr).code || "AZURE_SYNTHESIS_FAILED";
    console.log(JSON.stringify({ status: "error", mode: "stream", code, chunk: 0 }));
    return reply(code === "AZURE_QUOTA" ? 429 : 502, { code }, origin);
  }
  const saved: Uint8Array[] = [];
  let cancelled = false;
  const started = Date.now();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for (let i = 0; i < chunks.length && !cancelled; i++) {
          const res = i === 0 ? first : await azureRequest(chunks[i], parked.voice, speed);
          const reader = res.body!.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done || cancelled) break;
            saved.push(value);
            controller.enqueue(value);
          }
        }
        if (!cancelled) {
          await saveFull(job, concat(saved));
          await remove(JOB_BUCKET, `${job}.json`);
          console.log(JSON.stringify({ status: "ok", mode: "stream", chunks: chunks.length, chars: parked.text.length, ms: Date.now() - started }));
        }
        controller.close();
      } catch (e) {
        console.log(JSON.stringify({ status: "error", mode: "stream", code: (e as AzureErr).code || "AZURE_SYNTHESIS_FAILED" }));
        try { controller.error(e); } catch { /* already closed */ }
      }
    },
    cancel() { cancelled = true; },
  });
  return new Response(body, { status: 200, headers: { "content-type": "audio/mpeg", "cache-control": "no-store", ...cors(origin) } });
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (env("AZURE_TTS_DISABLED") === "1" || !env("AZURE_SPEECH_KEY") || !env("AZURE_SPEECH_REGION")) {
    return reply(503, { code: "AZURE_UNAVAILABLE", error: "The Azure voice isn't set up." }, origin);
  }
  if (req.method === "GET") return handleStream(new URL(req.url), origin);
  if (req.method !== "POST") return reply(405, { code: "AZURE_INVALID_REQUEST", error: "Method not allowed" }, origin);
  if (!(await signedInUser(req.headers.get("authorization") || ""))) {
    return reply(401, { code: "AZURE_INVALID_REQUEST", error: "Not signed in." }, origin);
  }

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return reply(400, { code: "AZURE_INVALID_REQUEST", error: "Invalid JSON" }, origin); }
  const text = typeof body.text === "string" ? body.text.trim() : "";
  const voice = typeof body.providerVoiceId === "string" ? body.providerVoiceId : "";
  const speed = Number(body.speed) || 1;
  const mode = body.mode === "stream" || body.mode === "prepare" ? body.mode : "file";
  if (!text) return reply(400, { code: "AZURE_INVALID_REQUEST", error: "No text" }, origin);
  if (text.length > MAX_TEXT_CHARS) return reply(400, { code: "AZURE_INVALID_REQUEST", error: "Text too long" }, origin);
  if (!VOICES[voice]) return reply(400, { code: "AZURE_UNSUPPORTED_VOICE", error: "Unsupported voice" }, origin);
  const prefix = sanitizeKey(body.cacheKey) || `azure-${crypto.randomUUID()}`;

  // ── An article: the saved file, or a stream that starts at once ────────────
  if (mode === "stream" || mode === "prepare") {
    if (await fullDone(prefix)) return reply(200, { urls: [publicUrl(`${prefix}/full.mp3`)], timings: null, cached: true }, origin);
    if (mode === "prepare") {
      const used = await usageThisMonth();
      if (used + text.length > PREPARE_CEILING) return reply(200, { skipped: "allowance", used, allowance: MONTHLY_ALLOWANCE }, origin);
      const started = Date.now();
      try {
        const parts: Uint8Array[] = [];
        for (const c of chunkText(text, STREAM_CHUNK_CHARS)) parts.push(await synthBytes(c, voice, speed));
        await saveFull(prefix, concat(parts));
      } catch (e) {
        const code = (e as AzureErr).code || "AZURE_SYNTHESIS_FAILED";
        console.log(JSON.stringify({ status: "error", mode, code }));
        return reply(code === "AZURE_QUOTA" ? 429 : 502, { code, error: "Couldn't prepare the audio." }, origin);
      }
      console.log(JSON.stringify({ status: "ok", mode, chars: text.length, ms: Date.now() - started }));
      return reply(200, { urls: [publicUrl(`${prefix}/full.mp3`)], timings: null, cached: false, prepared: true }, origin);
    }
    if (!(await put(JOB_BUCKET, `${prefix}.json`, JSON.stringify({ text, voice, speed }), "application/json"))) {
      return reply(502, { code: "AZURE_SYNTHESIS_FAILED", error: "Couldn't start the voice." }, origin);
    }
    return reply(200, { urls: [await streamUrl(prefix)], timings: null, cached: false, streaming: true }, origin);
  }

  // ── Short text (Liv's replies): make it now, save it, return the file ──────
  const meta = await getJson(BUCKET, `${prefix}/meta.json`);
  if (meta?.count && meta.version === FORMAT_VERSION) {
    const urls = Array.from({ length: meta.count }, (_, i) => publicUrl(`${prefix}/${i}.mp3`));
    return reply(200, { urls, timings: null, cached: true }, origin);
  }
  const chunks = chunkText(text);
  const urls: string[] = [];
  const started = Date.now();
  for (let i = 0; i < chunks.length; i++) {
    let audio: Uint8Array;
    try { audio = await synthBytes(chunks[i], voice, speed); } catch (e) {
      const code = (e as AzureErr).code || "AZURE_SYNTHESIS_FAILED";
      console.log(JSON.stringify({ status: "error", mode, code, chunk: i, of: chunks.length }));
      return reply(code === "AZURE_QUOTA" ? 429 : 502, { code, error: code === "AZURE_QUOTA" ? "This month's free voice allowance is used up." : "Couldn't make the voice just now." }, origin);
    }
    if (!(await put(BUCKET, `${prefix}/${i}.mp3`, audio, "audio/mpeg"))) {
      return reply(502, { code: "AZURE_SYNTHESIS_FAILED", error: "Couldn't save the audio." }, origin);
    }
    urls.push(publicUrl(`${prefix}/${i}.mp3`));
  }
  await put(BUCKET, `${prefix}/meta.json`, JSON.stringify({ count: chunks.length, version: FORMAT_VERSION, timings: null, generatedAt: new Date().toISOString() }), "application/json");
  console.log(JSON.stringify({ status: "ok", mode, chunks: chunks.length, chars: text.length, ms: Date.now() - started }));
  return reply(200, { urls, timings: null, cached: false }, origin);
});
