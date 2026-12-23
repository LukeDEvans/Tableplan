// save-article: the Chrome extension fills in a body the saved copy is missing
// (ISSUES 2026-10-01), never over a kept body or a longer one.
import { describe, it, expect, vi, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

function run(existing, body) {
  let saved = null;
  vi.stubGlobal("fetch", vi.fn(async (url, init = {}) => {
    const u = String(url);
    const ok = (b) => ({ ok: true, status: 200, json: async () => b, text: async () => JSON.stringify(b) });
    if (u.includes("/auth/v1/user")) return ok({ id: "alex" });
    if (u.includes("/rest/v1/live_group_members")) return ok([{ group_id: "home" }]);
    if (u.includes("/rest/v1/tableplan_states") && (init.method || "GET") === "GET") return ok([{ state: { savedArticles: [existing] }, updated_at: "t0" }]);
    if (u.includes("/rest/v1/tableplan_states") && init.method === "PATCH") { saved = JSON.parse(init.body).state; return ok([{ id: "x" }]); }
    throw new Error(`unexpected ${u}`);
  }));
  process.env.SUPABASE_SERVICE_ROLE_KEY = "svc";
  const { handler } = require("../netlify/functions/save-article.js");
  return handler({ httpMethod: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ url: existing.url, ...body }) }).then((res) => ({ res: JSON.parse(res.body), saved }));
}

afterEach(() => vi.unstubAllGlobals());

describe("save-article on an already-saved link", () => {
  const card = { id: "a1", url: "https://www.nytimes.com/2026/10/01/x.html", title: "Headline", text: null };
  it("fills in a missing body", async () => {
    const { res, saved } = await run(card, { text: "Full article text here.", author: "A. Writer" });
    expect(res).toMatchObject({ ok: true, already_saved: true, id: "a1" });
    expect(saved.savedArticles[0]).toMatchObject({ id: "a1", text: "Full article text here.", author: "A. Writer" });
  });
  it("replaces only a much shorter teaser", async () => {
    expect((await run({ ...card, text: "Teaser" }, { text: "Teaser plus the rest of the article." })).saved.savedArticles[0].text).toMatch(/rest/);
    expect((await run({ ...card, text: "A long enough body already" }, { text: "Shorter" })).saved).toBe(null);
  });
  it("never writes over a body kept in the reading-content store", async () => {
    expect((await run({ ...card, bodyRef: { cloud: { bucket: "reading-content", path: "alex/h" } } }, { text: "New body" })).saved).toBe(null);
  });
});
