// Creating a household invite — shared by send-invite (a household admin
// inviting into their own household) and admin-data (the app owner inviting
// into any household, or starting a new one). An invite carries the role the
// person gets when they accept ("member", or "admin" for a new household).
const SUPABASE_URL = "https://noyocjcltrenwdovqrql.supabase.co";
const DEFAULT_FROM_EMAIL = "Live App <onboarding@resend.dev>";
const INVITE_DAYS = 7;

function svc(serviceKey, extra = {}) {
  return { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, ...extra };
}

function appUrl() {
  return (process.env.APP_URL || process.env.URL || "").replace(/\/$/, "");
}

async function createInvite({ serviceKey, resendKey, groupId, email, role = "member", invitedBy }) {
  email = String(email || "").trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "A valid email is required.", status: 400 };
  role = role === "admin" ? "admin" : "member";

  // Reuse a pending invite to the same address for this household.
  const existingRes = await fetch(
    `${SUPABASE_URL}/rest/v1/live_group_invites?group_id=eq.${encodeURIComponent(groupId)}&email=eq.${encodeURIComponent(email)}&accepted_at=is.null&select=id,expires_at`,
    { headers: svc(serviceKey) }
  );
  if (existingRes.ok) {
    const existing = await existingRes.json();
    const stillValid = existing.find((r) => !r.expires_at || new Date(r.expires_at) > new Date());
    if (stillValid) return { ok: true, inviteId: stillValid.id, inviteUrl: `${appUrl()}/?invite=${stillValid.id}`, reused: true };
  }

  const expiresAt = new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const row = { group_id: groupId, email, invited_by: invitedBy, expires_at: expiresAt };
  // Only send `role` when it isn't the default, so a database without the
  // column (migration 2026-11-30-app-owner.sql not yet run) still takes member invites.
  if (role !== "member") row.role = role;
  const inviteRes = await fetch(`${SUPABASE_URL}/rest/v1/live_group_invites`, {
    method: "POST",
    headers: svc(serviceKey, { "content-type": "application/json", Prefer: "return=representation" }),
    body: JSON.stringify(row),
  });
  if (!inviteRes.ok) return { error: "Could not create invite.", status: 500 };
  const [invite] = await inviteRes.json();

  // Pre-create the auth account (admin API) — public sign-ups are disabled,
  // so sending an invite is the explicit owner approval that creates the
  // profile. Returns 422 if the user already exists, which is fine.
  await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: svc(serviceKey, { "content-type": "application/json" }),
    body: JSON.stringify({ email, email_confirm: true }),
  }).catch(() => {});

  const inviteUrl = `${appUrl()}/?invite=${invite.id}`;
  // Email delivery is best-effort: Resend's test sender can only deliver to
  // the account owner's own address, so invites to other people may bounce.
  // The invite itself is already valid — the link is returned so it can be
  // shared directly (text/AirDrop).
  let emailSent = false;
  if (resendKey) {
    try {
      await sendEmail({
        resendKey, from: DEFAULT_FROM_EMAIL, to: email, subject: "You've been invited to Live",
        html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#1C1917;"><h2 style="color:#92400E;margin-bottom:16px;">You're invited</h2><p style="margin-bottom:24px;">You've been invited to join a family group on <strong>Live</strong>, a personal life-management app.</p><a href="${inviteUrl}" style="display:inline-block;background:#92400E;color:#fff;text-decoration:none;padding:12px 24px;border-radius:8px;font-weight:600;">Accept Invite</a><p style="margin-top:24px;font-size:0.85em;color:#78716c;">If you didn't expect this, you can safely ignore this email.</p></div>`,
      });
      emailSent = true;
    } catch (e) {
      console.error("[invite] email delivery failed (invite still valid):", e.message);
    }
  }
  return { ok: true, inviteId: invite.id, inviteUrl, emailSent };
}

async function sendEmail({ resendKey, from, to, subject, html }) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${resendKey}`, "content-type": "application/json" },
    body: JSON.stringify({ from, to: [to], subject, html }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Email failed (${res.status}): ${JSON.stringify(data).slice(0, 200)}`);
  return data;
}

module.exports = { createInvite };
