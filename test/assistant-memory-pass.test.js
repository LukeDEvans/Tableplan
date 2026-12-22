// The automatic memory pass (assistant-memory-pass.js + supabase/functions/liv-memory).
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { batchRequest, parseFacts, routeFacts, transcriptText, passCost } from "../assistant-memory-pass.js";
import { bundleLivMemory } from "../scripts/build-liv-memory.mjs";
import { loadSodium, sodium } from "../messaging/crypto/sodium.js";
import { toB64 } from "../messaging/crypto/bytes.js";
import { deriveLivKeys, openFact } from "../assistant-memory-crypto.js";

const URL_BASE = "https://noyocjcltrenwdovqrql.supabase.co";
const ALEX = "11111111-1111-4111-8111-111111111111";
const Jamie = "22222222-2222-4222-8222-222222222222";
const G = "77777777-4c11-4b20-a1b4-777777777777";
const VAULT = "33333333-3333-4333-8333-333333333333";
const KEY = "k".repeat(64);
const jwt = (o) => `x.${Buffer.from(JSON.stringify(o)).toString("base64url")}.y`;

describe("the pass itself", () => {
  it("keeps only what the person and Liv said, without the context snapshot or notes", () => {
    const t = transcriptText([
      { role: "user", content: "CURRENT CONTEXT:\nlots\n\n---\n\nI work 7a-3p on Tuesdays" },
      { role: "assistant", content: [{ type: "text", text: "Got it." }, { type: "tool_use", id: "t", name: "x", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "secret tool output" }] },
      { role: "user", content: "(Alex undid this change: x)" },
    ]);
    expect(t).toBe("PERSON: I work 7a-3p on Tuesdays\nLIV: Got it.");
  });
  it("builds a Haiku batch request with the known facts", () => {
    const r = batchRequest({ customId: "job1", name: "Alex", messages: [{ role: "user", content: "hi" }], known: ["Takes coffee black"] });
    expect(r.custom_id).toBe("job1");
    expect(r.params.model).toBe("claude-haiku-5-5");
    expect(r.params.messages[0].content).toMatch(/KNOWN:\n- Takes coffee black/);
  });
  it("keeps clean, new facts and drops secrets and repeats", () => {
    const reply = 'Sure: {"facts":[{"text":"Alex works 7a–3p on Tuesdays","about":"me","area":null},{"text":"Alex takes his coffee black","about":"me"},{"text":"The Wi-Fi password is hunter2","about":"household"},{"text":"Alex banks with SoFi","about":"me","area":"finance"},{"text":"Dinner is at 6 on weeknights","about":"household","area":null}]}';
    const facts = parseFacts(reply, ["alex takes his coffee black."]);
    expect(facts.map((f) => f.text)).toEqual(["Alex works 7a–3p on Tuesdays", "Alex banks with SoFi", "Dinner is at 6 on weeknights"]);
    expect(parseFacts("nonsense")).toEqual([]);
  });
  it("saves household facts only from the household admin's chats", () => {
    const facts = [{ text: "a fact", about: "me", area: null }, { text: "dinner at 6", about: "household", area: null }];
    expect(routeFacts(facts, { isHouseholdAdmin: true })).toEqual({ personal: [facts[0]], household: [facts[1]] });
    expect(routeFacts(facts, { isHouseholdAdmin: false })).toEqual({ personal: facts, household: [] });
  });
  it("prices at the batch rate", () => {
    expect(passCost({ input_tokens: 1_000_000, output_tokens: 1_000_000 })).toBe(0.3);
  });
});

// ── The Edge Function, end to end with fakes ──
let handle, realFetch, env, jobs, personal, household, usage, keys, batches, members, vk;

function fakeFetch() {
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  return async (url, init = {}) => {
    const u = new URL(url);
    const h = init.headers || {};
    if (u.pathname === "/auth/v1/user") {
      const tok = String(h.authorization || "").replace("Bearer ", "");
      try { const p = JSON.parse(Buffer.from(tok.split(".")[1], "base64url").toString()); return json({ id: p.sub, factors: p.mfa ? [{ status: "verified" }] : [] }); } catch { return json({}, 401); }
    }
    if (u.pathname === "/rest/v1/rpc/liv_memory_key_ok") return json(JSON.parse(init.body).p_key === KEY);
    if (u.pathname === "/rest/v1/rpc/assistant_budget_state") return json({ total: 1, person: 0.1, shares: {}, people: [ALEX, Jamie] });
    if (u.pathname === "/rest/v1/assistant_memory_jobs") {
      if ((init.method || "GET") === "POST") { jobs.push({ created_at: new Date().toISOString(), ...JSON.parse(init.body) }); return new Response("", { status: 201 }); }
      if (init.method === "PATCH") { const id = u.searchParams.get("id").replace("eq.", ""); Object.assign(jobs.find((j) => j.id === id), JSON.parse(init.body)); return new Response("", { status: 204 }); }
      const st = u.searchParams.get("status"); const uid = u.searchParams.get("user_id");
      return json(jobs.filter((j) => (!st || j.status === st.replace("eq.", "")) && (!uid || j.user_id === uid.replace("eq.", ""))));
    }
    if (u.pathname === "/rest/v1/live_group_members") { const uid = u.searchParams.get("user_id").replace("eq.", ""); return json([{ group_id: G, role: members[uid] }]); }
    if (u.pathname === "/rest/v1/assistant_liv_keys") { const uid = u.searchParams.get("user_id").replace("eq.", ""); return json(keys[uid] ? [keys[uid]] : []); }
    if (u.pathname === "/rest/v1/assistant_memory_personal") { personal.push(...JSON.parse(init.body)); return new Response("", { status: 201 }); }
    if (u.pathname === "/rest/v1/assistant_memory_household") { household.push(...JSON.parse(init.body)); return new Response("", { status: 201 }); }
    if (u.pathname === "/rest/v1/assistant_usage") { usage.push(JSON.parse(init.body)); return new Response("", { status: 201 }); }
    if (u.host === "api.anthropic.com" && u.pathname === "/v1/messages/batches" && init.method === "POST") {
      const body = JSON.parse(init.body); const id = `msgbatch_${batches.length + 1}`; batches.push({ id, body, status: "in_progress" }); return json({ id });
    }
    if (u.host === "api.anthropic.com" && u.pathname.startsWith("/v1/messages/batches/")) {
      const b = batches.find((x) => x.id === u.pathname.split("/").pop());
      return json({ id: b.id, processing_status: b.status, results_url: b.status === "ended" ? `https://api.anthropic.com/results/${b.id}` : null });
    }
    if (u.host === "api.anthropic.com" && u.pathname.startsWith("/results/")) {
      const b = batches.find((x) => x.id === u.pathname.split("/").pop());
      return new Response(JSON.stringify({ custom_id: b.body.requests[0].custom_id, result: { type: "succeeded", message: { usage: { input_tokens: 2000, output_tokens: 100 }, content: [{ type: "text", text: b.reply }] } } }) + "\n");
    }
    return json({ message: `unexpected ${url}` }, 500);
  };
}

async function call(body, headers = {}) {
  const res = await handle(new Request(`${URL_BASE}/functions/v1/liv-memory`, { method: "POST", headers: { "content-type": "application/json", origin: "capacitor://localhost", ...headers }, body: JSON.stringify(body) }));
  return { status: res.status, body: await res.json() };
}

beforeAll(async () => {
  await loadSodium();
  vk = sodium().randombytes_buf(32);
  realFetch = globalThis.fetch;
  globalThis.Deno = { env: { get: (k) => env[k] } };
  // The function imports npm:libsodium-wrappers-sumo (Deno); here it gets the copy
  // this test already loaded, so its random source is Node's.
  globalThis.__testSodium = (await import("libsodium-wrappers-sumo")).default;
  const out = await build({
    entryPoints: [fileURLToPath(new URL("../supabase/functions/liv-memory/index.ts", import.meta.url))], bundle: true, format: "esm", write: false, platform: "neutral", logLevel: "silent",
    plugins: [{ name: "npm-sodium", setup(b) {
      b.onResolve({ filter: /^npm:libsodium/ }, () => ({ path: "sodium", namespace: "shim" }));
      b.onLoad({ filter: /.*/, namespace: "shim" }, () => ({ contents: "export default globalThis.__testSodium;", loader: "js" }));
    } }],
  });
  ({ handle } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`));
});
afterAll(() => { globalThis.fetch = realFetch; delete globalThis.Deno; });
beforeEach(() => {
  env = { SUPABASE_URL: URL_BASE, SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "svc", ANTHROPIC_API_KEY: "sk" };
  jobs = []; personal = []; household = []; usage = []; batches = [];
  members = { [ALEX]: "admin", [Jamie]: "member" };
  const pub = deriveLivKeys(vk, { vaultId: VAULT, scope: `u-${ALEX}`, keyVersion: 1 }).boxPub;
  keys = { [ALEX]: { key_version: 1, box_pub: toB64(pub) } };
  globalThis.fetch = fakeFetch();
});

describe("liv-memory", () => {
  const chat = [{ role: "user", content: "I work 7a-3p on Tuesdays" }, { role: "assistant", content: "Noted!" }, { role: "user", content: "and dinner's always at 6" }];
  it("submit starts a batch and stores only ids — no chat, no facts", async () => {
    const r = await call({ messages: chat, known: ["Takes coffee black"] }, { authorization: `Bearer ${jwt({ sub: ALEX, aal: "aal1" })}` });
    expect(r.status).toBe(202);
    expect(batches[0].body.requests[0].params.messages[0].content).toMatch(/7a-3p/);
    expect(JSON.stringify(jobs)).not.toMatch(/7a-3p|coffee/);
    expect(jobs[0]).toMatchObject({ user_id: ALEX, batch_id: "msgbatch_1", status: "pending" });
  });
  it("refuses a missing sign-in, one that skipped the authenticator code, and a second pass too soon", async () => {
    expect((await call({ messages: chat })).status).toBe(401);
    expect((await call({ messages: chat }, { authorization: `Bearer ${jwt({ sub: ALEX, aal: "aal1", mfa: true })}` })).status).toBe(401);
    await call({ messages: chat }, { authorization: `Bearer ${jwt({ sub: ALEX })}` });
    expect((await call({ messages: chat }, { authorization: `Bearer ${jwt({ sub: ALEX })}` })).body.skipped).toBe("too soon");
  });
  it("collect seals Personal facts the server can't read back and saves Household ones from the admin", async () => {
    await call({ messages: chat }, { authorization: `Bearer ${jwt({ sub: ALEX })}` });
    batches[0].status = "ended";
    batches[0].reply = '{"facts":[{"text":"Alex works 7a–3p on Tuesdays","about":"me","area":null},{"text":"Dinner is at 6 every night","about":"household","area":null}]}';
    expect((await call({}, { "x-memory-key": "wrong".repeat(10) })).status).toBe(401);
    const r = await call({}, { "x-memory-key": KEY });
    expect(r.body).toEqual({ jobs: 1, saved: 2 });
    expect(JSON.stringify(personal)).not.toMatch(/Tuesdays/);
    const keysL = deriveLivKeys(vk, { vaultId: VAULT, scope: `u-${ALEX}`, keyVersion: 1 });
    const f = personal[0];
    expect(openFact(keysL, Uint8Array.from(Buffer.from(f.sealed, "base64")), { factId: f.id, userId: ALEX, keyVersion: 1 }).text).toBe("Alex works 7a–3p on Tuesdays");
    expect(household).toEqual([{ group_id: G, text: "Dinner is at 6 every night", source: "auto", created_by: ALEX }]);
    expect(usage[0]).toMatchObject({ user_id: ALEX, tier: "memory", reason: "memory-pass", cost_usd: 0.000125 });
    expect(jobs[0].status).toBe("done");
  });
  it("a member's household-flavoured fact stays their own; no Liv key means no Personal facts saved", async () => {
    keys = {};
    await call({ messages: chat }, { authorization: `Bearer ${jwt({ sub: Jamie })}` });
    batches[0].status = "ended";
    batches[0].reply = '{"facts":[{"text":"Dinner is at 6 every night","about":"household","area":null}]}';
    await call({}, { "x-memory-key": KEY });
    expect(household).toEqual([]);
    expect(personal).toEqual([]);
    expect(jobs[0].status).toBe("done");
  });
  it("leaves batches still running for the next collection", async () => {
    await call({ messages: chat }, { authorization: `Bearer ${jwt({ sub: ALEX })}` });
    expect((await call({}, { "x-memory-key": KEY })).body).toEqual({ jobs: 1, saved: 0 });
    expect(jobs[0].status).toBe("pending");
  });
});

describe("the bundle", () => {
  it("is up to date", async () => {
    expect(readFileSync(new URL("../supabase/functions/liv-memory/lib.bundle.js", import.meta.url), "utf8")).toBe(await bundleLivMemory());
  });
});
