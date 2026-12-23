// "Is this user the app owner?" (owner, 2026-11-30). Household admins run their
// own household; only an owner (a row in live_app_owners, written only by the
// service role / SQL editor) sees every user and household, changes Global
// Pages and manages other households. Fails closed: any error means "no".
const SUPABASE_URL = "https://noyocjcltrenwdovqrql.supabase.co";

async function isAppOwner(userId, serviceKey) {
  if (!userId || !serviceKey) return false;
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/live_app_owners?user_id=eq.${encodeURIComponent(userId)}&select=user_id`,
      { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } }
    );
    if (!res.ok) return false;
    const rows = await res.json();
    return Array.isArray(rows) && rows.length > 0;
  } catch {
    return false;
  }
}

module.exports = { isAppOwner };
