// The Mail function and Liv's standing jobs (AI_ASSISTANT_DESIGN.md step 3; the owner,
// 2026-12-06): liv-mcp may run a job's Mail search as its owner with the service key
// and x-liv-user — read only (list, or get with peek). Nothing else gets through.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const gmail = require("../netlify/functions/gmail.js");

const SUPA = "https://noyocjcltrenwdovqrql.supabase.co";
const Jamie = "22222222-2222-4222-8222-222222222222";
const jsonRes = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json" } });
let realFetch, tokenReads, adminChecks, prevKey;

beforeEach(() => {
  prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "netlify-service-key";
  realFetch = global.fetch; tokenReads = []; adminChecks = [];
  vi.spyOn(console, "warn").mockImplementation(() => {});
  global.fetch = vi.fn(async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith(`${SUPA}/auth/v1/admin/users`)) { adminChecks.push(opts.headers.authorization); return opts.headers.authorization === "Bearer edge-service-key-format-2" ? jsonRes({ users: [] }) : jsonRes({}, 401); }
    if (u.startsWith(`${SUPA}/auth/v1/user`)) return opts.headers?.authorization === "Bearer alex-jwt" || opts.headers?.Authorization === "Bearer alex-jwt" ? jsonRes({ id: "alex" }) : jsonRes({}, 401);
    if (u.startsWith(`${SUPA}/rest/v1/tableplan_states?id=eq.gmail_`)) { tokenReads.push(u.match(/gmail_([^&]+)/)[1]); return jsonRes([{ state: { refreshToken: "r", accessToken: "tok", expiresAt: Date.now() + 3600e3 } }]); }
    if (u.includes("gmail.googleapis.com")) return jsonRes({ threads: [], messages: [], historyId: "1" });
    return jsonRes({});
  });
});
afterEach(() => { global.fetch = realFetch; process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey; vi.restoreAllMocks(); });

const ask = (authz, body, liv) => gmail.handler({ httpMethod: "POST", headers: { authorization: authz, ...(liv ? { "x-liv-user": liv } : {}) }, body: JSON.stringify(body) });

describe("Mail function: Liv's standing jobs read only", () => {
  it("a job may search, as its owner", async () => {
    const res = await ask("Bearer netlify-service-key", { action: "list", q: "delta", labelIds: [] }, Jamie);
    expect(res.statusCode).toBe(200);
    expect(tokenReads).toEqual([Jamie]);
  });
  it("…also when the Edge Functions hold the service key in another format", async () => {
    const res = await ask("Bearer edge-service-key-format-2", { action: "list", q: "delta", labelIds: [] }, Jamie);
    expect(res.statusCode).toBe(200);
    expect(tokenReads).toEqual([Jamie]);
  });
  it("refuses anything but search and a peek", async () => {
    for (const body of [{ action: "get", threadId: "abcdef12" }, { action: "send", to: "x@y.z" }, { action: "move", threadId: "abcdef12" }, { action: "disconnect" }]) {
      expect((await ask("Bearer netlify-service-key", body, Jamie)).statusCode).toBe(403);
    }
    expect((await ask("Bearer netlify-service-key", { action: "get", threadId: "abcdef12", peek: true }, Jamie)).statusCode).not.toBe(403);
    expect((await ask("Bearer netlify-service-key", { action: "list" }, "not-a-uuid")).statusCode).toBe(403);
  });
  it("x-liv-user means nothing without the service key", async () => {
    const res = await ask("Bearer alex-jwt", { action: "list", q: "x", labelIds: [] }, Jamie);
    expect(res.statusCode).toBe(200);
    expect(tokenReads).toEqual(["alex"]); // the header is ignored: his own mail
    expect((await ask("Bearer stranger-token-xxxxxxxx", { action: "list" }, Jamie)).statusCode).toBe(401);
  });
});
