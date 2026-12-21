// doc-storage — hands out short-lived upload / download / delete URLs for Documents'
// encrypted blobs (DOCUMENTS_DESIGN.md §5.2) and, with tier "everyday", for everyday
// documents (§25: kept under "p/", not encrypted on the device; deletes checked with
// doc_pblob_deletable), and with tier "photos", for photo thumbnails (PHOTOS_DESIGN.md
// §3: 'ph/<photo id>/thumb', each checked with photo_blob_allowed, which also says
// whether one may be deleted), and with tier "msg", for Messages' encrypted photos
// (MESSAGING_DESIGN.md §20: 'm/<blob id>', checked with msg_blob_claim / msg_blob_readable /
// msg_blob_deletable), and with tier "ambient", for Listen › Ambient's sleep-sound
// recordings (AMBIENT_DESIGN.md: 'ambient/<name>-v<n>.m4a', download only, any signed-in
// user). Supabase Edge Function (Deno).
//
// The store's secret key lives only here (function secrets). A caller gets URLs
// only for scopes they may use, checked by asking Postgres as them
// (doc_can_access through PostgREST with their own token, so row security applies).
// Bytes never pass through this function. Safe blobs are encrypted on the device.
// The one exception is the public "ambient" tier: the first time a recording is asked
// for, the function copies it into the bucket from the repo's ambient-audio/ folder
// (public, CC0 / CC BY sounds — ambient-audio/SOURCES.md), then hands out GET links.
//
// Secrets: DOC_S3_ENDPOINT (https://<account>.r2.cloudflarestorage.com),
//          DOC_S3_BUCKET, DOC_S3_ACCESS_KEY_ID, DOC_S3_SECRET_ACCESS_KEY,
//          DOC_S3_REGION (optional, "auto" for R2),
//          DOCUMENTS_STORAGE_DISABLED=1 to switch it off.
// Provided by Supabase: SUPABASE_URL, SUPABASE_ANON_KEY.
//
// The home server later: point DOC_S3_ENDPOINT at it (Garage / MinIO speak the same API).

import { presignS3 } from "./s3-presign.js";

const PARTS = new Set(["content", "thumb", "text"]);
const EVERYDAY_PARTS = new Set(["content", "thumb"]);
// The word processor's parts, either tier (WORD_PROCESSOR_DESIGN.md §3, §6): version
// slots and images. Keep in step with documents/storage.js EDITOR_PART_RE.
// g: a Safe document's sealed save counter (documents/editor/store-safe.js).
const EDITOR_PART_RE = /^(v(h(0[0-9]|1[0-9]|2[0-3])|d(0[1-9]|[12][0-9]|3[01])|w([0-4][0-9]|5[0-2])|n[0-9a-f]{32})|i[0-9a-f]{32}|g)$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCOPE_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_PART_BYTES = 70 * 1024 * 1024;
const MAX_PHOTO_THUMB_BYTES = 2 * 1024 * 1024;
const MAX_MSG_BLOB_BYTES = 6 * 1024 * 1024; // keep in step with msg_blobs.size and messaging/photos.js
const MAX_MSG_READERS = 33;
const MAX_BATCH = 25;
const EXPIRES = 600;
const METHOD: Record<string, string> = { put: "PUT", get: "GET", delete: "DELETE" };
// Keep in step with ambient-sounds.js AMBIENT_FILE_RE.
const AMBIENT_FILE_RE = /^[a-z0-9-]+-v\d+\.m4a$/;
const AMBIENT_SOURCE = "https://raw.githubusercontent.com/LukeDEvans/tableplan/main/ambient-audio/";
const MAX_AMBIENT_BYTES = 12 * 1024 * 1024;

const ALLOWED_ORIGINS = [
  /^https:\/\/effervescent-malabi-e0af55\.netlify\.app$/,
  /^https:\/\/[a-z0-9-]+--effervescent-malabi-e0af55\.netlify\.app$/,
  /^capacitor:\/\/localhost$/,
  /^http:\/\/localhost:4174$/, // the dev server (npm run dev:local)
  /^http:\/\/127\.0\.0\.1:4174$/,
];

// Other origins get no allow-origin header at all (never "null", which sandboxed
// frames send).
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

// Asks Postgres as the caller (their token, so row security applies).
async function ask(fn: string, args: Record<string, unknown>, auth: string): Promise<boolean> {
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json", apikey: Deno.env.get("SUPABASE_ANON_KEY")!, authorization: auth },
    body: JSON.stringify(args),
  });
  return res.ok && (await res.json()) === true;
}

// A sign-in that skipped the authenticator code (aal1) is refused when the user
// has a verified factor — the same rule as the tables' require_mfa_when_enrolled
// policy, which the security-definer RPCs below don't go through on their own.
function tokenAal(auth: string): string {
  try {
    const part = auth.replace(/^Bearer\s+/i, "").split(".")[1] || "";
    return JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))).aal || "";
  } catch { return ""; }
}
async function meetsMfa(auth: string): Promise<boolean> {
  if (tokenAal(auth) === "aal2") return true;
  try { return await ask("session_meets_mfa", {}, auth); } catch { return false; }
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (req.method !== "POST") return reply(405, { error: "method" }, origin);
  if (Deno.env.get("DOCUMENTS_STORAGE_DISABLED") === "1") return reply(503, { error: "disabled" }, origin);
  const endpoint = Deno.env.get("DOC_S3_ENDPOINT");
  const bucket = Deno.env.get("DOC_S3_BUCKET");
  const accessKeyId = Deno.env.get("DOC_S3_ACCESS_KEY_ID");
  const secretAccessKey = Deno.env.get("DOC_S3_SECRET_ACCESS_KEY");
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return reply(503, { error: "not configured" }, origin);

  const auth = req.headers.get("authorization") || "";
  if (!/^Bearer [A-Za-z0-9._-]+$/.test(auth)) return reply(401, { error: "sign in" }, origin);
  if (!(await meetsMfa(auth))) return reply(401, { error: "authenticator code" }, origin);

  type Item = { scope?: string; fileId?: string; part?: string; size?: number; tier?: string; readers?: string[] };
  let body: { op?: string; items?: Array<Item | null> };
  try { body = await req.json(); } catch { return reply(400, { error: "json" }, origin); }
  const op = (body && typeof body.op === "string" && body.op) || "";
  const items = (Array.isArray(body?.items) ? body.items : []) as Array<Item>;
  if (!METHOD[op] || items.length < 1 || items.length > MAX_BATCH) return reply(400, { error: "request" }, origin);
  for (const it of items) {
    if (!it || typeof it !== "object") return reply(400, { error: "item" }, origin);
    if (it.tier === "ambient") {
      // A sleep-sound recording: download only, named by file.
      if (op !== "get" || it.scope !== undefined || it.fileId !== undefined || !AMBIENT_FILE_RE.test(it.part || "")) return reply(400, { error: "item" }, origin);
      continue;
    }
    if (it.tier === "msg") {
      // A Messages photo: one encrypted blob; an upload names who may read it.
      if (it.scope !== undefined || !UUID_RE.test(it.fileId || "") || it.part !== "blob") return reply(400, { error: "item" }, origin);
      if (op === "put") {
        if (!(Number.isInteger(it.size) && it.size! >= 1 && it.size! <= MAX_MSG_BLOB_BYTES)) return reply(400, { error: "size" }, origin);
        if (!Array.isArray(it.readers) || it.readers.length < 1 || it.readers.length > MAX_MSG_READERS || !it.readers.every((r) => UUID_RE.test(String(r)))) return reply(400, { error: "item" }, origin);
      }
      continue;
    }
    if (it.tier === "photos") {
      // A photo's thumbnail: no scope (a photo can move between scopes), one part.
      if (it.scope !== undefined || !UUID_RE.test(it.fileId || "") || it.part !== "thumb") return reply(400, { error: "item" }, origin);
      if (op === "put" && !(Number.isInteger(it.size) && it.size! >= 1 && it.size! <= MAX_PHOTO_THUMB_BYTES)) return reply(400, { error: "size" }, origin);
      continue;
    }
    if (it.tier !== undefined && it.tier !== "everyday") return reply(400, { error: "item" }, origin);
    const parts = it.tier === "everyday" ? EVERYDAY_PARTS : PARTS;
    if (!SCOPE_RE.test(it.scope || "") || !UUID_RE.test(it.fileId || "") || !(parts.has(it.part || "") || EDITOR_PART_RE.test(it.part || ""))) return reply(400, { error: "item" }, origin);
    if (op === "put" && !(Number.isInteger(it.size) && it.size! >= 1 && it.size! <= MAX_PART_BYTES)) return reply(400, { error: "size" }, origin);
  }

  // Photos: the caller must be able to see each photo (a row exists in a scope they
  // use); deleting also needs it 30 days in Recently deleted.
  const photoIds = [...new Set(items.filter((i) => i.tier === "photos").map((i) => i.fileId!.toLowerCase()))];
  const photoOk = await Promise.all(photoIds.map((id) => ask("photo_blob_allowed", { p_photo: id, p_delete: op === "delete" }, auth)));
  if (photoOk.some((ok) => !ok)) return reply(403, { error: op === "delete" ? "not deletable yet" : "photo" }, origin);
  // Messages photos: an upload claims the id (once, for the named readers); a download
  // needs the caller to be the sender or a reader; a delete needs the sender.
  for (const it of items.filter((i) => i.tier === "msg")) {
    const id = it.fileId!.toLowerCase();
    const ok = op === "put"
      ? await ask("msg_blob_claim", { p_blob: id, p_size: it.size, p_readers: it.readers!.map((r) => String(r).toLowerCase()) }, auth)
      : await ask(op === "get" ? "msg_blob_readable" : "msg_blob_deletable", { p_blob: id }, auth);
    if (!ok) return reply(403, { error: "message photo" }, origin);
  }
  const docItems = items.filter((i) => i.tier !== "photos" && i.tier !== "msg" && i.tier !== "ambient");
  for (const scope of new Set(docItems.map((i) => i.scope!))) {
    if (!(await ask("doc_can_access", { p_scope: scope }, auth))) return reply(403, { error: "scope" }, origin);
  }
  // Blobs go only after 30 days in Recently deleted (or if the upload never got a row).
  if (op === "delete") {
    for (const fileId of new Set(docItems.map((i) => `${i.tier === "everyday" ? "p" : "s"}|${i.scope}|${i.fileId}`))) {
      const [tier, scope, id] = fileId.split("|");
      const fn = tier === "p" ? "doc_pblob_deletable" : "doc_blob_deletable";
      if (!(await ask(fn, { p_scope: scope, p_file: id }, auth))) return reply(403, { error: "not deletable yet" }, origin);
    }
  }

  const region = Deno.env.get("DOC_S3_REGION") || "auto";
  // Ambient recordings: copy any the bucket doesn't have yet from the repo.
  for (const name of new Set(items.filter((i) => i.tier === "ambient").map((i) => i.part!))) {
    const key = `ambient/${name}`;
    const sign = (method: string, headers: Record<string, string> = {}) => presignS3({ method, endpoint, bucket, key, region, accessKeyId, secretAccessKey, expires: 60, headers });
    const head = await fetch(await sign("HEAD"), { method: "HEAD" });
    if (head.ok) continue;
    const src = await fetch(AMBIENT_SOURCE + name);
    if (!src.ok) return reply(404, { error: "no such sound" }, origin);
    const bytes = new Uint8Array(await src.arrayBuffer());
    if (bytes.length < 1 || bytes.length > MAX_AMBIENT_BYTES) return reply(502, { error: "sound size" }, origin);
    const put = await fetch(await sign("PUT", { "content-length": String(bytes.length) }), { method: "PUT", body: bytes });
    if (!put.ok) return reply(502, { error: "store" }, origin);
  }
  const urls = await Promise.all(items.map(async (it) => {
    if (it.tier === "ambient") {
      const url = await presignS3({ method: "GET", endpoint, bucket, key: `ambient/${it.part}`, region, accessKeyId, secretAccessKey, expires: EXPIRES, headers: {} });
      return { url, headers: {} };
    }
    const key = it.tier === "msg"
      ? `m/${it.fileId!.toLowerCase()}`
      : it.tier === "photos"
      ? `ph/${it.fileId!.toLowerCase()}/thumb`
      : `${it.tier === "everyday" ? "p/" : ""}${it.scope}/${it.fileId!.toLowerCase()}/${it.part}`;
    const headers: Record<string, string> = op === "put" ? { "content-length": String(it.size) } : {};
    const url = await presignS3({ method: METHOD[op], endpoint, bucket, key, region, accessKeyId, secretAccessKey, expires: EXPIRES, headers });
    // content-length is set by the browser from the body; it's signed so the size can't change.
    return { url, headers: {} };
  }));
  return reply(200, { urls }, origin);
});
