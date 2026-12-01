import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { handler } = require("../netlify/functions/admin-data.js");

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const GROUP = "33333333-3333-4333-8333-333333333333";

// A fake Supabase: who's an owner, plus a log of writes.
function fakeSupabase({ callerId = OWNER, owners = [OWNER], members = [] } = {}) {
  const calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    calls.push({ url: u, method, body: init.body ? JSON.parse(init.body) : undefined });
    const ok = (json) => ({ ok: true, json: async () => json });
    if (u.endsWith("/auth/v1/user")) return ok({ id: callerId, email: "me@x.com" });
    if (u.includes("live_app_owners")) return ok(owners.includes(callerId) ? [{ user_id: callerId }] : []);
    if (u.includes("/auth/v1/admin/users?")) return ok({ users: [{ id: OWNER, email: "me@x.com" }, { id: OTHER, email: "bro@x.com", banned_until: "2999-01-01T00:00:00Z" }] });
    if (u.includes("live_groups") && method === "GET") return ok([{ id: GROUP, disabled_pages: ["finance"], created_at: "2026-01-01" }]);
    if (u.includes("live_groups") && method === "POST") return ok([{ id: GROUP }]);
    if (u.includes("live_group_members") && method === "GET") return ok(members);
    if (u.includes("live_group_invites") && method === "GET") return ok([]);
    if (u.includes("live_group_invites") && method === "POST") return ok([{ id: "44444444-4444-4444-8444-444444444444" }]);
    return ok(null);
  }));
  return calls;
}

const get = () => handler({ httpMethod: "GET", headers: { authorization: "Bearer t" } });
const post = (body) => handler({ httpMethod: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify(body) });

beforeEach(() => { process.env.SUPABASE_SERVICE_ROLE_KEY = "sk"; delete process.env.RESEND_API_KEY; });
afterEach(() => { vi.unstubAllGlobals(); });

describe("admin-data is for the app owner only (2026-11-30)", () => {
  it("refuses a household admin who isn't an owner", async () => {
    fakeSupabase({ callerId: OTHER, members: [{ user_id: OTHER, group_id: GROUP, role: "admin" }] });
    expect((await get()).statusCode).toBe(403);
    expect((await post({ action: "set-pages", groupId: GROUP, disabledPages: [] })).statusCode).toBe(403);
  });

  it("lists households with members, page access and who's blocked", async () => {
    fakeSupabase({ members: [{ user_id: OWNER, group_id: GROUP, role: "admin" }, { user_id: OTHER, group_id: GROUP, role: "member" }] });
    const res = await get();
    expect(res.statusCode).toBe(200);
    const data = JSON.parse(res.body);
    expect(data.households[0]).toMatchObject({ id: GROUP, disabled_pages: ["finance"], member_count: 2 });
    expect(data.households[0].members.find((m) => m.user_id === OTHER)).toMatchObject({ email: "bro@x.com", blocked: true });
    expect(data.users.find((u) => u.id === OTHER).blocked).toBe(true);
  });
});

describe("admin-data changes", () => {
  it("sets a household's hidden pages, keeping only page keys", async () => {
    const calls = fakeSupabase();
    const res = await post({ action: "set-pages", groupId: GROUP, disabledPages: ["finance", "finance", "Bad Key!", "photos"] });
    expect(res.statusCode).toBe(200);
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch.url).toContain(`live_groups?id=eq.${GROUP}`);
    expect(patch.body).toEqual({ disabled_pages: ["finance", "photos"] });
  });

  it("won't let the owner remove, demote or block themselves", async () => {
    fakeSupabase();
    for (const body of [
      { action: "remove-member", groupId: GROUP, userId: OWNER },
      { action: "set-role", groupId: GROUP, userId: OWNER, role: "member" },
      { action: "block", userId: OWNER, blocked: true },
    ]) expect((await post(body)).statusCode).toBe(400);
  });

  it("blocks someone through the auth admin API", async () => {
    const calls = fakeSupabase();
    expect((await post({ action: "block", userId: OTHER, blocked: true })).statusCode).toBe(200);
    const put = calls.find((c) => c.method === "PUT");
    expect(put.url).toContain(`/auth/v1/admin/users/${OTHER}`);
    expect(put.body.ban_duration).not.toBe("none");
  });

  it("starts a new household when inviting with no household, making them its admin", async () => {
    const calls = fakeSupabase();
    const res = await post({ action: "invite", email: "Mom@X.com" });
    expect(res.statusCode).toBe(200);
    expect(calls.some((c) => c.method === "POST" && c.url.includes("live_groups") && c.body.created_by === OWNER)).toBe(true);
    const invite = calls.find((c) => c.method === "POST" && c.url.includes("live_group_invites"));
    expect(invite.body).toMatchObject({ group_id: GROUP, email: "mom@x.com", role: "admin" });
  });

  it("only deletes an empty household", async () => {
    fakeSupabase({ members: [{ user_id: OTHER }] });
    expect((await post({ action: "delete-household", groupId: GROUP })).statusCode).toBe(400);
  });

  it("rejects ids that aren't ids", async () => {
    fakeSupabase();
    expect((await post({ action: "remove-member", groupId: "x;drop", userId: OTHER })).statusCode).toBe(400);
  });
});
