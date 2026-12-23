// Settings › Admin › Users and Households — app owner only (owner, 2026-11-30).
// Until 2026-11-30 any household admin passed this check, so the admin of a
// second household (his brothers', his mom's) would have seen every user's
// email. Now only a row in live_app_owners lets a caller in (_app-owner.js).
//
// GET  → { users, households } with members, pending invites and page access.
// POST → one change to a household or a user, by `action`:
//   set-pages      { groupId, disabledPages }   pages hidden for that household's members
//   set-role       { groupId, userId, role }     member ↔ admin
//   remove-member  { groupId, userId }           takes them out of the household
//   invite         { groupId?, email, role? }    no groupId → a new household, they're its admin
//   cancel-invite  { inviteId }
//   block          { userId, blocked }           stop (or allow) someone signing in at all
//   delete-household { groupId }                 only an empty household
// The owner can't remove, demote or block themselves.
const { authUserFetch } = require("./_auth-user.js");
const { isAppOwner } = require("./_app-owner.js");
const { createInvite } = require("./_invite.js");
const SUPABASE_URL = "https://noyocjcltrenwdovqrql.supabase.co";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_KEY = /^[a-z][a-z0-9-]{1,23}$/;
const BLOCK_FOR = "876000h"; // ~100 years; "none" lifts it

exports.handler = async (event) => {
  if (event.httpMethod !== "GET" && event.httpMethod !== "POST") return jsonResponse(405, { error: "Method not allowed." });

  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!serviceKey) return jsonResponse(503, { error: "Service not configured." });

  const authHeader = event.headers.authorization || event.headers.Authorization || "";
  const accessToken = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!accessToken) return jsonResponse(401, { error: "Not authenticated." });

  const caller = await getCallerUser(accessToken, serviceKey);
  if (!caller) return jsonResponse(401, { error: "Invalid session." });
  if (!(await isAppOwner(caller.id, serviceKey))) return jsonResponse(403, { error: "Only the app owner can see this." });

  if (event.httpMethod === "GET") return jsonResponse(200, await overview(serviceKey));

  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return jsonResponse(400, { error: "Invalid JSON." }); }
  try {
    const result = await runAction(body, { caller, serviceKey });
    return jsonResponse(result.status || 200, result.status ? { error: result.error } : { ok: true, ...result });
  } catch (e) {
    console.error("[admin-data]", body?.action, e.message);
    return jsonResponse(500, { error: "That change didn't go through." });
  }
};

// ── Reading ─────────────────────────────────────────────────────────────────
async function overview(serviceKey) {
  const [usersData, groups, memberships, invites] = await Promise.all([
    fetchAllUsers(serviceKey),
    rest(serviceKey, "live_groups?select=id,created_at,created_by,disabled_pages&order=created_at.asc"),
    rest(serviceKey, "live_group_members?select=user_id,group_id,display_name,role,joined_at&order=joined_at.asc"),
    rest(serviceKey, "live_group_invites?accepted_at=is.null&select=*&order=created_at.desc"),
  ]);
  const userById = Object.fromEntries(usersData.map((u) => [u.id, u]));
  const now = Date.now();
  const isBlocked = (u) => Boolean(u?.banned_until && Date.parse(u.banned_until) > now);

  const households = groups.map((g) => {
    const members = memberships.filter((m) => m.group_id === g.id).map((m) => ({
      user_id: m.user_id,
      display_name: m.display_name || userById[m.user_id]?.user_metadata?.full_name || "",
      email: userById[m.user_id]?.email || "",
      role: m.role === "admin" ? "admin" : "member",
      joined_at: m.joined_at || null,
      last_sign_in_at: userById[m.user_id]?.last_sign_in_at || null,
      blocked: isBlocked(userById[m.user_id]),
    }));
    const admin = members.find((m) => m.role === "admin");
    return {
      id: g.id,
      created_at: g.created_at || null,
      disabled_pages: Array.isArray(g.disabled_pages) ? g.disabled_pages : [],
      member_count: members.length,
      admin_name: admin?.display_name || admin?.email || "",
      members,
      invites: invites
        .filter((i) => i.group_id === g.id && (!i.expires_at || Date.parse(i.expires_at) > now))
        .map((i) => ({ id: i.id, email: i.email, role: i.role === "admin" ? "admin" : "member", created_at: i.created_at, expires_at: i.expires_at })),
    };
  });

  const membershipByUserId = {};
  for (const m of memberships) if (!membershipByUserId[m.user_id]) membershipByUserId[m.user_id] = m;
  const users = usersData.map((u) => ({
    id: u.id,
    email: u.email || "",
    display_name: membershipByUserId[u.id]?.display_name || u.user_metadata?.full_name || "",
    dob: u.user_metadata?.dob || "",
    household_id: membershipByUserId[u.id]?.group_id || null,
    created_at: u.created_at || null,
    last_sign_in_at: u.last_sign_in_at || null,
    blocked: isBlocked(u),
  }));

  return { users, households };
}

// ── Changing ────────────────────────────────────────────────────────────────
async function runAction(body, { caller, serviceKey }) {
  const action = String(body?.action || "");
  const groupId = body.groupId == null ? null : String(body.groupId);
  const userId = body.userId == null ? null : String(body.userId);
  if (groupId && !UUID.test(groupId)) return bad("Unknown household.");
  if (userId && !UUID.test(userId)) return bad("Unknown person.");
  const isSelf = userId && userId === caller.id;

  switch (action) {
    case "set-pages": {
      if (!groupId || !Array.isArray(body.disabledPages)) return bad("Pick a household and its pages.");
      const pages = [...new Set(body.disabledPages.map(String))].filter((p) => PAGE_KEY.test(p)).slice(0, 40);
      await write(serviceKey, `live_groups?id=eq.${groupId}`, "PATCH", { disabled_pages: pages });
      return { disabledPages: pages };
    }
    case "set-role": {
      if (!groupId || !userId) return bad("Pick a household and a person.");
      const role = body.role === "admin" ? "admin" : "member";
      if (isSelf && role !== "admin") return bad("You can't change your own role here.");
      await write(serviceKey, `live_group_members?group_id=eq.${groupId}&user_id=eq.${userId}`, "PATCH", { role });
      return { role };
    }
    case "remove-member": {
      if (!groupId || !userId) return bad("Pick a household and a person.");
      if (isSelf) return bad("You can't remove yourself.");
      await write(serviceKey, `live_group_members?group_id=eq.${groupId}&user_id=eq.${userId}`, "DELETE");
      return {};
    }
    case "invite": {
      let targetGroup = groupId;
      let role = body.role === "admin" ? "admin" : "member";
      if (!targetGroup) {
        // A new household: the person invited becomes its admin.
        const created = await write(serviceKey, "live_groups", "POST", { created_by: caller.id }, "return=representation");
        targetGroup = created?.[0]?.id;
        if (!targetGroup) return { status: 500, error: "Could not start the household." };
        role = "admin";
      }
      const result = await createInvite({
        serviceKey, resendKey: (process.env.RESEND_API_KEY || "").trim(),
        groupId: targetGroup, email: body.email, role, invitedBy: caller.id,
      });
      if (result.error) return { status: result.status || 500, error: result.error };
      return { groupId: targetGroup, inviteUrl: result.inviteUrl, emailSent: Boolean(result.emailSent) };
    }
    case "cancel-invite": {
      const inviteId = String(body.inviteId || "");
      if (!UUID.test(inviteId)) return bad("Unknown invite.");
      await write(serviceKey, `live_group_invites?id=eq.${inviteId}&accepted_at=is.null`, "DELETE");
      return {};
    }
    case "block": {
      if (!userId) return bad("Pick a person.");
      if (isSelf) return bad("You can't block yourself.");
      const blocked = Boolean(body.blocked);
      const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${userId}`, {
        method: "PUT",
        headers: svc(serviceKey, { "content-type": "application/json" }),
        body: JSON.stringify({ ban_duration: blocked ? BLOCK_FOR : "none" }),
      });
      if (!res.ok) throw new Error(`block ${res.status}`);
      return { blocked };
    }
    case "delete-household": {
      if (!groupId) return bad("Pick a household.");
      const members = await rest(serviceKey, `live_group_members?group_id=eq.${groupId}&select=user_id`);
      if (members.length) return bad("Only an empty household can be deleted.");
      await write(serviceKey, `live_group_invites?group_id=eq.${groupId}`, "DELETE");
      await write(serviceKey, `live_groups?id=eq.${groupId}`, "DELETE");
      return {};
    }
    default:
      return bad("Unknown change.");
  }
}

function bad(error) { return { status: 400, error }; }

// ── Supabase helpers (service role) ─────────────────────────────────────────
function svc(serviceKey, extra = {}) {
  return { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, ...extra };
}

async function rest(serviceKey, path) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers: svc(serviceKey) });
  return res.ok ? await res.json() : [];
}

async function write(serviceKey, path, method, body, prefer = "return=minimal") {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method,
    headers: svc(serviceKey, { "content-type": "application/json", Prefer: prefer }),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new Error(`${method} ${path.split("?")[0]} ${res.status}`);
  return prefer.includes("representation") ? res.json() : null;
}

async function fetchAllUsers(serviceKey) {
  const results = [];
  let page = 1;
  while (page < 50) {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users?page=${page}&per_page=1000`, { headers: svc(serviceKey) });
    if (!res.ok) break;
    const data = await res.json();
    const batch = data.users || [];
    results.push(...batch);
    if (batch.length < 1000) break;
    page++;
  }
  return results;
}

async function getCallerUser(accessToken, serviceKey) {
  try {
    const res = await authUserFetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${accessToken}` },
    });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

function jsonResponse(statusCode, body) {
  return { statusCode, headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify(body) };
}
