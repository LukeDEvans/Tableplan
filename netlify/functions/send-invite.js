const { userGroupQuery } = require("./_group-lookup.js");
const { authUserFetch } = require("./_auth-user.js");
const SUPABASE_URL = "https://noyocjcltrenwdovqrql.supabase.co";
const { createInvite } = require("./_invite.js");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return jsonResponse(405, { error: "Method not allowed." });
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  const resendKey = (process.env.RESEND_API_KEY || "").trim();
  if (!serviceKey || !resendKey) return jsonResponse(503, { error: "Service not configured." });

  const authHeader = event.headers.authorization || event.headers.Authorization || "";
  const accessToken = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!accessToken) return jsonResponse(401, { error: "Not authenticated." });

  const caller = await getCallerUser(accessToken, serviceKey);
  if (!caller) return jsonResponse(401, { error: "Invalid session." });

  const memberRow = await getGroupMembership(caller.id, serviceKey);
  if (!memberRow || memberRow.role !== "admin") return jsonResponse(403, { error: "Only group admins can send invites." });

  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return jsonResponse(400, { error: "Invalid JSON." }); }
  const email = String(body.email || "").trim().toLowerCase();
  if (!email) return jsonResponse(400, { error: "Email is required." });

  const result = await createInvite({ serviceKey, resendKey, groupId: memberRow.group_id, email, role: "member", invitedBy: caller.id });
  if (result.error) return jsonResponse(result.status || 500, { error: result.error });
  return jsonResponse(200, { ok: true, inviteUrl: result.inviteUrl, ...(result.reused ? {} : { emailSent: result.emailSent }) });
};

async function getCallerUser(accessToken, serviceKey) {
  try {
    const res = await authUserFetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: serviceKey, Authorization: `Bearer ${accessToken}` } });
    if (!res.ok) return null;
    return await res.json();
  } catch { return null; }
}

async function getGroupMembership(userId, serviceKey) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${userGroupQuery(userId, "group_id,role")}`,
    { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } });
  if (!res.ok) return null;
  const rows = await res.json();
  return rows[0] || null;
}

function jsonResponse(statusCode, body) {
  return { statusCode, headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify(body) };
}
