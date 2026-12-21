// The doc-storage Edge Function (supabase/functions/doc-storage/index.ts), run in Node:
// TypeScript stripped by esbuild, Deno.serve and Deno.env stood in, and Postgres's
// access answer (doc_can_access over PostgREST) mocked per scope.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const ENV = {
  SUPABASE_URL: "https://proj.supabase.co", SUPABASE_ANON_KEY: "anon",
  DOC_S3_ENDPOINT: "https://acct.r2.cloudflarestorage.com", DOC_S3_BUCKET: "liv-documents",
  DOC_S3_ACCESS_KEY_ID: "AK", DOC_S3_SECRET_ACCESS_KEY: "SK",
};
let handler;
let env = { ...ENV };
let allowed = new Set();
let deletable = new Set();
const realFetch = globalThis.fetch;
let mfaChecks = 0;
let msgAllow = new Set();
let msgCalls = [];
let r2Objects = new Map(); // ambient/<file> → bytes
let r2Calls = [];
let repoFiles = new Map([["rain-v1.m4a", new Uint8Array([1, 2, 3, 4])]]);

beforeAll(async () => {
  globalThis.Deno = { env: { get: (k) => env[k] }, serve: (h) => { handler = h; } };
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/rest/v1/rpc/doc_can_access")) {
      const scope = JSON.parse(init.body).p_scope;
      const ok = init.headers.authorization === "Bearer good.token" && allowed.has(scope);
      return new Response(JSON.stringify(ok), { status: 200 });
    }
    if (String(url).endsWith("/rest/v1/rpc/doc_blob_deletable")) {
      const { p_scope, p_file } = JSON.parse(init.body);
      return new Response(JSON.stringify(deletable.has(`${p_scope}/${p_file}`)), { status: 200 });
    }
    if (String(url).endsWith("/rest/v1/rpc/photo_blob_allowed")) {
      const { p_photo, p_delete } = JSON.parse(init.body);
      const ok = init.headers.authorization === "Bearer good.token" && (p_delete ? deletable.has(`ph/${p_photo}`) : allowed.has(`photo:${p_photo}`));
      return new Response(JSON.stringify(ok), { status: 200 });
    }
    if (String(url).endsWith("/rest/v1/rpc/doc_pblob_deletable")) {
      const { p_scope, p_file } = JSON.parse(init.body);
      return new Response(JSON.stringify(deletable.has(`p/${p_scope}/${p_file}`)), { status: 200 });
    }
    if (/\/rest\/v1\/rpc\/msg_blob_(claim|readable|deletable)$/.test(String(url))) {
      const fn = String(url).split("/").pop();
      const b = JSON.parse(init.body);
      msgCalls.push({ fn, ...b });
      const ok = init.headers.authorization === "Bearer good.token" && msgAllow.has(`${fn}:${b.p_blob}`);
      return new Response(JSON.stringify(ok), { status: 200 });
    }
    if (String(url).endsWith("/rest/v1/rpc/session_meets_mfa")) {
      mfaChecks++;
      return new Response(JSON.stringify(init.headers.authorization !== "Bearer enrolled.token"), { status: 200 });
    }
    if (String(url).startsWith("https://acct.r2.cloudflarestorage.com/")) {
      const key = decodeURIComponent(new URL(url).pathname.replace(/^\/liv-documents\//, ""));
      const method = init?.method || "GET";
      r2Calls.push({ method, key });
      if (method === "HEAD") return new Response(null, { status: r2Objects.has(key) ? 200 : 404 });
      if (method === "PUT") { r2Objects.set(key, init.body); return new Response(null, { status: 200 }); }
    }
    if (String(url).startsWith("https://raw.githubusercontent.com/LukeDEvans/tableplan/main/ambient-audio/")) {
      const name = String(url).split("/").pop();
      return repoFiles.has(name) ? new Response(repoFiles.get(name), { status: 200 }) : new Response("nope", { status: 404 });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const out = await build({ entryPoints: [fileURLToPath(new URL("../supabase/functions/doc-storage/index.ts", import.meta.url))], bundle: true, format: "esm", write: false, platform: "neutral", logLevel: "silent" });
  await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
});
afterAll(() => { globalThis.fetch = realFetch; delete globalThis.Deno; });

const scope = "7aa1feaf-4c11-4b20-a1b4-234082e90c97";
const fileId = "d0000000-0000-0000-0000-00000000000a";
const call = (body, { auth = "Bearer good.token", origin = "capacitor://localhost", method = "POST" } = {}) =>
  handler(new Request("https://proj.supabase.co/functions/v1/doc-storage", { method, headers: { authorization: auth, origin, "content-type": "application/json" }, body: method === "POST" ? JSON.stringify(body) : undefined }));

describe("doc-storage", () => {
  it("refuses a sign-in that skipped the authenticator code; an aal2 token skips the check", async () => {
    allowed = new Set([scope]);
    const res = await call({ op: "get", items: [{ scope, fileId, part: "content" }] }, { auth: "Bearer enrolled.token" });
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe("authenticator code");
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const before = mfaChecks;
    await call({ op: "get", items: [{ scope, fileId, part: "content" }] }, { auth: `Bearer ${b64({ alg: "HS256" })}.${b64({ aal: "aal2" })}.sig` });
    expect(mfaChecks).toBe(before);
  });

  it("signs uploads for a scope the caller may use, pinning each size", async () => {
    allowed = new Set([scope]);
    const res = await call({ op: "put", items: [{ scope, fileId, part: "content", size: 1234 }, { scope, fileId, part: "thumb", size: 10 }] });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("capacitor://localhost");
    const { urls } = await res.json();
    expect(urls).toHaveLength(2);
    expect(urls[0].url).toMatch(new RegExp(`^https://acct\\.r2\\.cloudflarestorage\\.com/liv-documents/${scope}/${fileId}/content\\?`));
    expect(urls[0].url).toContain("X-Amz-SignedHeaders=content-length%3Bhost");
    expect(urls[0].url).toContain("X-Amz-Expires=600");
  });

  it("refuses scopes the caller can't use, bad tokens, and junk", async () => {
    allowed = new Set();
    expect((await call({ op: "get", items: [{ scope, fileId, part: "content" }] })).status).toBe(403);
    allowed = new Set([scope]);
    expect((await call({ op: "get", items: [{ scope, fileId, part: "content" }] }, { auth: "Bearer other.token" })).status).toBe(403);
    expect((await call({ op: "get", items: [{ scope, fileId, part: "content" }] }, { auth: "" })).status).toBe(401);
    for (const bad of [
      { op: "list", items: [{ scope, fileId, part: "content" }] },
      { op: "get", items: [] },
      { op: "get", items: Array(26).fill({ scope, fileId, part: "content" }) },
      { op: "get", items: [{ scope: "../etc", fileId, part: "content" }] },
      { op: "get", items: [{ scope, fileId: "nope", part: "content" }] },
      { op: "get", items: [{ scope, fileId, part: "index.html" }] },
      { op: "put", items: [{ scope, fileId, part: "content" }] },
      { op: "put", items: [{ scope, fileId, part: "content", size: 71 * 1024 * 1024 }] },
      { op: "get", items: [null] },
      null,
    ]) expect((await call(bad)).status).toBe(400);
  });

  it("answers CORS only for the app's origins, and only POST", async () => {
    allowed = new Set([scope]);
    const pre = await handler(new Request("https://x/doc-storage", { method: "OPTIONS", headers: { origin: "https://evil.example" } }));
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBeNull();
    const sandboxed = await handler(new Request("https://x/doc-storage", { method: "OPTIONS", headers: { origin: "null" } }));
    expect(sandboxed.headers.get("access-control-allow-origin")).toBeNull();
    const otherPort = await handler(new Request("https://x/doc-storage", { method: "OPTIONS", headers: { origin: "http://localhost:9999" } }));
    expect(otherPort.headers.get("access-control-allow-origin")).toBeNull();
    const ok = await handler(new Request("https://x/doc-storage", { method: "OPTIONS", headers: { origin: "https://effervescent-malabi-e0af55.netlify.app" } }));
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://effervescent-malabi-e0af55.netlify.app");
    expect((await call(null, { method: "GET" })).status).toBe(405);
  });

  it("deletes only blobs the database says may go (30 days in Recently deleted)", async () => {
    allowed = new Set([scope]);
    deletable = new Set();
    expect((await call({ op: "delete", items: [{ scope, fileId, part: "content" }] })).status).toBe(403);
    deletable = new Set([`${scope}/${fileId}`]);
    expect((await call({ op: "delete", items: [{ scope, fileId, part: "content" }, { scope, fileId, part: "thumb" }] })).status).toBe(200);
  });

  it("everyday files: kept under p/, only content and thumb, deletes checked against the everyday table", async () => {
    allowed = new Set([scope]);
    const { urls } = await (await call({ op: "get", items: [{ scope, fileId, part: "content", tier: "everyday" }] })).json();
    expect(urls[0].url).toMatch(new RegExp(`/liv-documents/p/${scope}/${fileId}/content\\?`));
    expect((await call({ op: "get", items: [{ scope, fileId, part: "text", tier: "everyday" }] })).status).toBe(400);
    expect((await call({ op: "get", items: [{ scope, fileId, part: "content", tier: "plain" }] })).status).toBe(400);
    allowed = new Set();
    expect((await call({ op: "get", items: [{ scope, fileId, part: "content", tier: "everyday" }] })).status).toBe(403);
    allowed = new Set([scope]);
    deletable = new Set([`${scope}/${fileId}`]); // the Safe's file may go, not the everyday one
    expect((await call({ op: "delete", items: [{ scope, fileId, part: "content", tier: "everyday" }] })).status).toBe(403);
    deletable = new Set([`p/${scope}/${fileId}`]);
    expect((await call({ op: "delete", items: [{ scope, fileId, part: "content", tier: "everyday" }] })).status).toBe(200);
    expect((await call({ op: "delete", items: [{ scope, fileId, part: "content" }] })).status).toBe(403);
  });

  it("word processor parts: version slots and images in either tier, nothing else", async () => {
    allowed = new Set([scope]);
    const hex = "0123456789abcdef".repeat(2);
    for (const part of ["vh00", "vh23", "vd01", "vd31", "vw00", "vw52", `vn${hex}`, `i${hex}`]) {
      for (const tier of [undefined, "everyday"]) {
        const res = await call({ op: "put", items: [{ scope, fileId, part, size: 10, ...(tier ? { tier } : {}) }] });
        expect(res.status, `${part} ${tier}`).toBe(200);
        const { urls } = await res.json();
        expect(urls[0].url).toContain(`/${tier ? "p/" : ""}${scope}/${fileId}/${part}?`);
      }
    }
    for (const part of ["vh24", "vd00", "vw53", "vn123", `i${hex}0`, "v", "iABC", `vn${hex.toUpperCase()}`]) {
      expect((await call({ op: "get", items: [{ scope, fileId, part, tier: "everyday" }] })).status, part).toBe(400);
    }
  });

  it("photo thumbnails: ph/<photo id>/thumb, only for photos the caller can see, no scope, small", async () => {
    const p1 = "a0000000-0000-0000-0000-000000000001";
    const p2 = "a0000000-0000-0000-0000-000000000002";
    allowed = new Set([`photo:${p1}`, `photo:${p2}`]);
    const res = await call({ op: "put", items: [{ tier: "photos", fileId: p1, part: "thumb", size: 30000 }, { tier: "photos", fileId: p2.toUpperCase(), part: "thumb", size: 900 }] });
    expect(res.status).toBe(200);
    const { urls } = await res.json();
    expect(urls[0].url).toMatch(new RegExp(`^https://acct\\.r2\\.cloudflarestorage\\.com/liv-documents/ph/${p1}/thumb\\?`));
    expect(urls[1].url).toContain(`/ph/${p2}/thumb?`);
    // one photo the caller can't see spoils the batch
    allowed = new Set([`photo:${p1}`]);
    expect((await call({ op: "get", items: [{ tier: "photos", fileId: p1, part: "thumb" }, { tier: "photos", fileId: p2, part: "thumb" }] })).status).toBe(403);
    expect((await call({ op: "get", items: [{ tier: "photos", fileId: p1, part: "thumb" }] }, { auth: "Bearer other.token" })).status).toBe(403);
    // deletes only once the database says so
    expect((await call({ op: "delete", items: [{ tier: "photos", fileId: p1, part: "thumb" }] })).status).toBe(403);
    deletable = new Set([`ph/${p1}`]);
    expect((await call({ op: "delete", items: [{ tier: "photos", fileId: p1, part: "thumb" }] })).status).toBe(200);
    deletable = new Set();
    for (const bad of [
      { op: "get", items: [{ tier: "photos", fileId: p1, part: "content" }] },
      { op: "get", items: [{ tier: "photos", scope, fileId: p1, part: "thumb" }] },
      { op: "get", items: [{ tier: "photos", fileId: "nope", part: "thumb" }] },
      { op: "put", items: [{ tier: "photos", fileId: p1, part: "thumb" }] },
      { op: "put", items: [{ tier: "photos", fileId: p1, part: "thumb", size: 3 * 1024 * 1024 }] },
      { op: "get", items: [{ tier: "videos", fileId: p1, part: "thumb" }] },
    ]) expect((await call(bad)).status).toBe(400);
  });

  it("a batch mixing photos and documents checks both", async () => {
    const p1 = "a0000000-0000-0000-0000-000000000001";
    allowed = new Set([`photo:${p1}`]);
    expect((await call({ op: "get", items: [{ tier: "photos", fileId: p1, part: "thumb" }, { scope, fileId, part: "content" }] })).status).toBe(403);
    allowed = new Set([`photo:${p1}`, scope]);
    expect((await call({ op: "get", items: [{ tier: "photos", fileId: p1, part: "thumb" }, { scope, fileId, part: "content" }] })).status).toBe(200);
  });

  it("is off when switched off or not configured", async () => {
    env = { ...ENV, DOCUMENTS_STORAGE_DISABLED: "1" };
    expect((await call({ op: "get", items: [{ scope, fileId, part: "content" }] })).status).toBe(503);
    env = { ...ENV, DOC_S3_SECRET_ACCESS_KEY: undefined };
    expect((await call({ op: "get", items: [{ scope, fileId, part: "content" }] })).status).toBe(503);
    env = { ...ENV };
  });
});

describe("doc-storage: Messages photos (tier msg)", () => {
  const blob = "e0000000-0000-0000-0000-0000000000b1";
  const reader = "f0000000-0000-0000-0000-0000000000c2";
  it("an upload claims the id for its readers and signs m/<id>", async () => {
    msgAllow = new Set([`msg_blob_claim:${blob}`]); msgCalls = [];
    const res = await call({ op: "put", items: [{ tier: "msg", fileId: blob, part: "blob", size: 1000, readers: [reader] }] });
    expect(res.status).toBe(200);
    const { urls } = await res.json();
    expect(urls[0].url).toContain(`/liv-documents/m/${blob}`);
    expect(msgCalls).toEqual([{ fn: "msg_blob_claim", p_blob: blob, p_size: 1000, p_readers: [reader] }]);
  });
  it("refuses an upload the server won't claim, a missing reader list, a scope, or an oversize blob", async () => {
    msgAllow = new Set();
    expect((await call({ op: "put", items: [{ tier: "msg", fileId: blob, part: "blob", size: 1000, readers: [reader] }] })).status).toBe(403);
    msgAllow = new Set([`msg_blob_claim:${blob}`]);
    expect((await call({ op: "put", items: [{ tier: "msg", fileId: blob, part: "blob", size: 1000 }] })).status).toBe(400);
    expect((await call({ op: "put", items: [{ tier: "msg", scope, fileId: blob, part: "blob", size: 1000, readers: [reader] }] })).status).toBe(400);
    expect((await call({ op: "put", items: [{ tier: "msg", fileId: blob, part: "blob", size: 7 * 1024 * 1024, readers: [reader] }] })).status).toBe(400);
    expect((await call({ op: "put", items: [{ tier: "msg", fileId: blob, part: "content", size: 10, readers: [reader] }] })).status).toBe(400);
  });
  it("a download needs msg_blob_readable, a delete msg_blob_deletable", async () => {
    msgAllow = new Set([`msg_blob_readable:${blob}`]);
    expect((await call({ op: "get", items: [{ tier: "msg", fileId: blob, part: "blob" }] })).status).toBe(200);
    expect((await call({ op: "delete", items: [{ tier: "msg", fileId: blob, part: "blob" }] })).status).toBe(403);
    msgAllow = new Set([`msg_blob_deletable:${blob}`]);
    expect((await call({ op: "get", items: [{ tier: "msg", fileId: blob, part: "blob" }] })).status).toBe(403);
    expect((await call({ op: "delete", items: [{ tier: "msg", fileId: blob, part: "blob" }] })).status).toBe(200);
    expect((await call({ op: "get", items: [{ tier: "msg", fileId: blob, part: "blob" }] }, { auth: "Bearer bad.token" })).status).toBe(403);
  });

  it("ambient: any signed-in user gets download links; the first ask copies the file into R2 from the repo", async () => {
    allowed = new Set();
    r2Objects = new Map(); r2Calls = [];
    const res = await call({ op: "get", items: [{ tier: "ambient", part: "rain-v1.m4a" }] });
    expect(res.status).toBe(200);
    const { urls } = await res.json();
    expect(urls[0].url).toMatch(/^https:\/\/acct\.r2\.cloudflarestorage\.com\/liv-documents\/ambient\/rain-v1\.m4a\?/);
    expect(urls[0].url).toMatch(/X-Amz-Expires=600/);
    expect(r2Calls.map((c) => c.method)).toEqual(["HEAD", "PUT"]);
    expect([...r2Objects.get("ambient/rain-v1.m4a")]).toEqual([1, 2, 3, 4]);
    // Already there: no copy.
    r2Calls = [];
    expect((await call({ op: "get", items: [{ tier: "ambient", part: "rain-v1.m4a" }] })).status).toBe(200);
    expect(r2Calls.map((c) => c.method)).toEqual(["HEAD"]);
  });

  it("ambient: download only, file names only, and a file the repo doesn't have is 404", async () => {
    expect((await call({ op: "put", items: [{ tier: "ambient", part: "rain-v1.m4a", size: 4 }] })).status).toBe(400);
    expect((await call({ op: "delete", items: [{ tier: "ambient", part: "rain-v1.m4a" }] })).status).toBe(400);
    for (const part of ["../p/x", "rain.m4a", "Rain-v1.m4a", "rain-v1.mp3", "a/b-v1.m4a"]) {
      expect((await call({ op: "get", items: [{ tier: "ambient", part }] })).status).toBe(400);
    }
    expect((await call({ op: "get", items: [{ tier: "ambient", part: "rain-v1.m4a", scope }] })).status).toBe(400);
    expect((await call({ op: "get", items: [{ tier: "ambient", part: "fan-v1.m4a" }] })).status).toBe(404);
    expect((await call({ op: "get", items: [{ tier: "ambient", part: "rain-v1.m4a" }] }, { auth: "" })).status).toBe(401);
  });
});
