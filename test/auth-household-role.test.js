// Household role changes (owner, 2026-10-26): only the admin, only for someone else in
// the same household, only admin/member, and the household always keeps an admin.
import { describe, it, expect, vi, afterEach } from "vitest";
import mod from "../netlify/functions/household-role.js";

const { checkRoleChange, handler } = mod;
const admin = { id: "alex" };
const members = [{ user_id: "alex", role: "admin" }, { user_id: "jamie", role: "member" }];

describe("checkRoleChange", () => {
  const base = { caller: admin, callerMembership: { group_id: "g1", role: "admin" }, members };
  it("lets the admin promote or demote another member", () => {
    expect(checkRoleChange({ ...base, targetUserId: "jamie", newRole: "admin" })).toEqual({ ok: true });
    const two = [{ user_id: "alex", role: "admin" }, { user_id: "jamie", role: "admin" }];
    expect(checkRoleChange({ ...base, members: two, targetUserId: "jamie", newRole: "member" })).toEqual({ ok: true });
  });
  it("refuses anyone who isn't the admin", () => {
    expect(checkRoleChange({ ...base, caller: { id: "jamie" }, callerMembership: { group_id: "g1", role: "member" }, targetUserId: "alex", newRole: "member" }).status).toBe(403);
    expect(checkRoleChange({ ...base, callerMembership: null, targetUserId: "jamie", newRole: "admin" }).status).toBe(403);
    expect(checkRoleChange({ ...base, caller: null, targetUserId: "jamie", newRole: "admin" }).status).toBe(401);
  });
  it("refuses your own role, people outside the household, and other roles", () => {
    expect(checkRoleChange({ ...base, targetUserId: "alex", newRole: "member" }).status).toBe(400);
    expect(checkRoleChange({ ...base, targetUserId: "stranger", newRole: "admin" }).status).toBe(404);
    expect(checkRoleChange({ ...base, targetUserId: "jamie", newRole: "hoh" }).status).toBe(400);
    expect(checkRoleChange({ ...base, targetUserId: "jamie", newRole: "owner" }).status).toBe(400);
    expect(checkRoleChange({ ...base, targetUserId: "", newRole: "admin" }).status).toBe(400);
  });
  it("never leaves the household without an admin", () => {
    // A stale admin view of the members (the caller is listed as a member) can't demote the last admin.
    const stale = [{ user_id: "alex", role: "member" }, { user_id: "jamie", role: "admin" }];
    expect(checkRoleChange({ ...base, members: stale, targetUserId: "jamie", newRole: "member" }).status).toBe(400);
  });
  it("never changes the household's creator", () => {
    const two = [{ user_id: "alex", role: "admin" }, { user_id: "jamie", role: "admin" }];
    // The partner, promoted to admin, can't demote the owner, who created the household.
    expect(checkRoleChange({ caller: { id: "jamie" }, callerMembership: { group_id: "g1", role: "admin" }, members: two, targetUserId: "alex", newRole: "member", ownerId: "alex" }).status).toBe(403);
    expect(checkRoleChange({ caller: admin, callerMembership: { group_id: "g1", role: "admin" }, members: two, targetUserId: "jamie", newRole: "member", ownerId: "alex" })).toEqual({ ok: true });
  });
  it("treats a no-op as done", () => {
    expect(checkRoleChange({ ...base, targetUserId: "jamie", newRole: "member" })).toEqual({ ok: true, unchanged: true });
  });
});

describe("household-role handler", () => {
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.SUPABASE_SERVICE_ROLE_KEY; });
  const call = (body, token = "tok") => handler({ httpMethod: "POST", headers: token ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) });

  function stubSupabase({ callerId = "alex", callerRole = "admin", groupMembers = members, patchOk = true } = {}) {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "svc";
    const calls = [];
    vi.stubGlobal("fetch", vi.fn(async (url, opts = {}) => {
      calls.push({ url, method: opts.method || "GET", body: opts.body });
      if (url.endsWith("/auth/v1/user")) return { ok: Boolean(callerId), json: async () => ({ id: callerId }) };
      if (url.includes("live_group_members?user_id=eq.")) return { ok: true, json: async () => [{ group_id: "g1", role: callerRole }] };
      if (url.includes("live_group_members?group_id=eq.g1&select=")) return { ok: true, json: async () => groupMembers };
      if (url.includes("live_groups?id=eq.g1")) return { ok: true, json: async () => [{ created_by: "alex" }] };
      if (opts.method === "PATCH") return { ok: patchOk, json: async () => ({}) };
      return { ok: false, json: async () => ({}) };
    }));
    return calls;
  }

  it("writes only the role, scoped to the caller's household and the target", async () => {
    const calls = stubSupabase();
    const res = await call({ userId: "jamie", role: "admin" });
    expect(res.statusCode).toBe(200);
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch.url).toContain("live_group_members?group_id=eq.g1&user_id=eq.jamie");
    expect(JSON.parse(patch.body)).toEqual({ role: "admin" });
  });

  it("refuses a member and writes nothing", async () => {
    const calls = stubSupabase({ callerId: "jamie", callerRole: "member" });
    const res = await call({ userId: "alex", role: "member" });
    expect(res.statusCode).toBe(403);
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("refuses to change the creator, even for another admin", async () => {
    const calls = stubSupabase({ callerId: "jamie", groupMembers: [{ user_id: "alex", role: "admin" }, { user_id: "jamie", role: "admin" }] });
    const res = await call({ userId: "alex", role: "member" });
    expect(res.statusCode).toBe(403);
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("needs a session", async () => {
    stubSupabase();
    expect((await call({ userId: "jamie", role: "admin" }, "")).statusCode).toBe(401);
    stubSupabase({ callerId: "" });
    expect((await call({ userId: "jamie", role: "admin" })).statusCode).toBe(401);
  });
});
