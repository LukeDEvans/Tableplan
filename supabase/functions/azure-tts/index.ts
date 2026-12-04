// azure-tts — Microsoft Azure neural voices (Emily, Irish English) for Liv.
// Supabase Edge Function (Deno). Mirrors netlify/functions/kokoro-tts.mjs:
//
//   signed-in app (VoiceService → azure provider)
//     → THIS function (checks the caller's session)
//     → Azure Speech REST (key + region from function secrets)
//     → MP3 chunks in the public `article-audio` bucket, under the client's
//       content-addressed cache key (provider/voice/speed are folded into it)
//     → { urls, timings: null, cached } — the shape the playback engine plays.
//
// Why Supabase, not Netlify: no deploy credits, and the key never leaves here.
// The voice is allowlisted, text is capped, and text is never logged. On any
// failure it returns a typed error; the client never swaps to another provider.
//
// Secrets: AZURE_SPEECH_KEY, AZURE_SPEECH_REGION (e.g. "eastus"),
//          AZURE_TTS_DISABLED=1 to switch it off.
// Provided by Supabase: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
// Cost: the Speech resource is on the Free F0 tier (500K characters/month), which
// stops at its limit instead of billing. Cached audio is never re-synthesized.

const BUCKET = "article-audio";
const FORMAT_VERSION = 1;
const VOICES: Record<string, string> = { "en-IE-EmilyNeural": "en-IE" };
const MAX_TEXT_CHARS = 60000;
const MAX_CHUNK_CHARS = 2500;
const OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
const AZURE_TIMEOUT_MS = 30000;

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

const env = (k: string) => (Deno.env.get(k) || "").trim();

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

// Sentence-first chunking (a monster sentence is hard-split). Pure.
export function chunkText(text: string, maxChars = MAX_CHUNK_CHARS): string[] {
  const sentences = text.replace(/\s+/g, " ").trim().match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [];
  const chunks: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (s.length > maxChars) {
      if (cur.trim()) chunks.push(cur.trim());
      cur = "";
      for (let i = 0; i < s.length; i += maxChars) chunks.push(s.slice(i, i + maxChars).trim());
      continue;
    }
    if (cur.length + s.length > maxChars) { chunks.push(cur.trim()); cur = s; } else cur += s;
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

async function synth(text: string, voice: string, speed: number): Promise<Uint8Array> {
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
      const err = new Error(`azure ${res.status}`) as Error & { code?: string };
      err.code = res.status === 401 || res.status === 403 ? "AZURE_AUTH_FAILED"
        : res.status === 429 ? "AZURE_QUOTA" : "AZURE_SYNTHESIS_FAILED";
      throw err;
    }
    return new Uint8Array(await res.arrayBuffer());
  } catch (e) {
    const err = e as Error & { code?: string };
    if (!err.code) err.code = err.name === "AbortError" ? "AZURE_TIMEOUT" : "AZURE_UNAVAILABLE";
    throw err;
  } finally { clearTimeout(timer); }
}

const storageHeaders = () => ({ apikey: env("SUPABASE_SERVICE_ROLE_KEY"), authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}` });
const publicUrl = (path: string) => `${env("SUPABASE_URL")}/storage/v1/object/public/${BUCKET}/${path}`;

async function getMeta(prefix: string) {
  try {
    const res = await fetch(`${env("SUPABASE_URL")}/storage/v1/object/${BUCKET}/${prefix}/meta.json`, { headers: storageHeaders() });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}
async function upload(path: string, body: Uint8Array | string, type: string): Promise<boolean> {
  const res = await fetch(`${env("SUPABASE_URL")}/storage/v1/object/${BUCKET}/${path}`, {
    method: "POST",
    headers: { ...storageHeaders(), "content-type": type, "x-upsert": "true", "cache-control": "31536000" },
    body,
  });
  return res.ok;
}

const sanitizeKey = (k: unknown) => {
  const s = typeof k === "string" ? k.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 120) : "";
  return s.length >= 8 ? s : "";
};

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== "POST") return reply(405, { code: "AZURE_INVALID_REQUEST", error: "Method not allowed" }, origin);
  if (env("AZURE_TTS_DISABLED") === "1" || !env("AZURE_SPEECH_KEY") || !env("AZURE_SPEECH_REGION")) {
    return reply(503, { code: "AZURE_UNAVAILABLE", error: "The Azure voice isn't set up." }, origin);
  }
  if (!(await signedInUser(req.headers.get("authorization") || ""))) {
    return reply(401, { code: "AZURE_INVALID_REQUEST", error: "Not signed in." }, origin);
  }

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return reply(400, { code: "AZURE_INVALID_REQUEST", error: "Invalid JSON" }, origin); }
  const text = typeof body.text === "string" ? body.text.trim() : "";
  const voice = typeof body.providerVoiceId === "string" ? body.providerVoiceId : "";
  const speed = Number(body.speed) || 1;
  if (!text) return reply(400, { code: "AZURE_INVALID_REQUEST", error: "No text" }, origin);
  if (text.length > MAX_TEXT_CHARS) return reply(400, { code: "AZURE_INVALID_REQUEST", error: "Text too long" }, origin);
  if (!VOICES[voice]) return reply(400, { code: "AZURE_UNSUPPORTED_VOICE", error: "Unsupported voice" }, origin);

  const prefix = sanitizeKey(body.cacheKey) || `azure-${crypto.randomUUID()}`;
  const meta = await getMeta(prefix);
  if (meta?.count && meta.version === FORMAT_VERSION) {
    const urls = Array.from({ length: meta.count }, (_, i) => publicUrl(`${prefix}/${i}.mp3`));
    return reply(200, { urls, timings: null, cached: true }, origin);
  }

  const chunks = chunkText(text);
  const urls: string[] = [];
  const started = Date.now();
  for (let i = 0; i < chunks.length; i++) {
    let audio: Uint8Array;
    try { audio = await synth(chunks[i], voice, speed); } catch (e) {
      const code = (e as { code?: string }).code || "AZURE_SYNTHESIS_FAILED";
      console.log(JSON.stringify({ status: "error", code, chunk: i, of: chunks.length }));
      return reply(code === "AZURE_QUOTA" ? 429 : 502, { code, error: code === "AZURE_QUOTA" ? "This month's free voice allowance is used up." : "Couldn't make the voice just now." }, origin);
    }
    if (!(await upload(`${prefix}/${i}.mp3`, audio, "audio/mpeg"))) {
      return reply(502, { code: "AZURE_SYNTHESIS_FAILED", error: "Couldn't save the audio." }, origin);
    }
    urls.push(publicUrl(`${prefix}/${i}.mp3`));
  }
  await upload(`${prefix}/meta.json`, JSON.stringify({ count: chunks.length, version: FORMAT_VERSION, timings: null, generatedAt: new Date().toISOString() }), "application/json");
  console.log(JSON.stringify({ status: "ok", voice, chunks: chunks.length, chars: text.length, ms: Date.now() - started }));
  return reply(200, { urls, timings: null, cached: false }, origin);
});
