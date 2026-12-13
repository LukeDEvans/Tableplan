// liv-web: who may call it (AI_ASSISTANT_DESIGN.md step 3). The person's own sign-in,
// or — for a standing job — the service key with x-liv-user, whose usage is that
// person's. Anything else is refused.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const URL_BASE = "https://example.supabase.co";
const MJ = "22222222-2222-4222-8222-222222222222";
const LUKE = "11111111-1111-4111-8111-111111111111";
let handle, realFetch, usageQueries, logged;

beforeAll(async () => {
  realFetch = globalThis.fetch;
  globalThis.Deno = { env: { get: (k) => ({ SUPABASE_URL: URL_BASE, SUPABASE_SERVICE_ROLE_KEY: "svc-key", SUPABASE_ANON_KEY: "anon", BRAVE_SEARCH_API_KEY: "brave" })[k] } };
  const out = await build({ entryPoints: [fileURLToPath(new URL("../supabase/functions/liv-web/index.ts", import.meta.url))], bundle: true, format: "esm", write: false, platform: "neutral", logLevel: "silent" });
  ({ handle } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`));
});
afterAll(() => { globalThis.fetch = realFetch; delete globalThis.Deno; });
beforeEach(() => {
  usageQueries = []; logged = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "content-type": "application/json" } });
    if (u.pathname === "/auth/v1/user") return init.headers.authorization === "Bearer luke-jwt" ? json({ id: LUKE }) : json({}, 401);
    if (u.pathname === "/rest/v1/assistant_usage" && (init.method || "GET") === "GET") { usageQueries.push(u.searchParams.get("user_id")); return json([]); }
    if (u.pathname === "/rest/v1/assistant_usage") { logged.push(JSON.parse(init.body)); return new Response(null, { status: 201 }); }
    if (u.pathname === "/rest/v1/rpc/assistant_month_spend") return json(1);
    if (u.hostname === "api.search.brave.com") return json({ web: { results: [{ title: "Science Museum", url: "https://smm.org", description: "Hours" }] } });
    return json({ error: `unexpected ${u}` }, 500);
  };
});
const ask = (headers) => handle(new Request(`${URL_BASE}/functions/v1/liv-web`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ action: "search", query: "museum hours" }) }));

describe("liv-web callers", () => {
  it("the person's own sign-in", async () => {
    const r = await ask({ authorization: "Bearer luke-jwt" });
    expect(r.status).toBe(200);
    expect(usageQueries).toEqual([`eq.${LUKE}`]);
    expect(logged[0]).toMatchObject({ user_id: LUKE, tier: "web" });
  });
  it("a standing job: the service key with x-liv-user, counted as that person", async () => {
    const r = await ask({ authorization: "Bearer svc-key", "x-liv-user": MJ });
    expect(r.status).toBe(200);
    expect(logged[0]).toMatchObject({ user_id: MJ, tier: "web" });
  });
  it("refuses x-liv-user without the service key, and the service key without a person", async () => {
    expect((await ask({ authorization: "Bearer luke-jwt", "x-liv-user": MJ })).status).toBe(200);
    expect(logged[0].user_id).toBe(LUKE); // the header is ignored
    expect((await ask({ authorization: "Bearer svc-key" })).status).toBe(401);
    expect((await ask({ authorization: "Bearer nope", "x-liv-user": MJ })).status).toBe(401);
  });
});
