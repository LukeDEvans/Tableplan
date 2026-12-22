// Daily housekeeping (13:00 UTC, netlify.toml [functions."daily-briefing"]).
//
// This used to write a morning briefing with Claude and send it as a web push.
// The owner stopped it on 2026-12-02 (not used; the AI call cost money every day, and
// since the iPhone moved to APNs it couldn't be delivered anyway). What's left is
// the daily clean-up that rode along with it. The function keeps its name so the
// schedule and deploy history don't change; git history has the briefing code.

import { snapshotFinanceBalances } from "./_finance-nightly.js";
// The bank pull, balance history and finance backup live in _finance-nightly.js
// (also run by the Supabase Edge Function finance-nightly). Re-exported for tests.
export { snapshotFinanceBalances };

const SUPABASE_URL = "https://noyocjcltrenwdovqrql.supabase.co";

// TTS audio is a regenerable cache: article MP3s in the article-audio bucket
// are cheap to recreate on demand, so anything older than 30 days is swept
// daily. This bounds the bucket to ~a month of listening instead of growing
// forever toward the storage quota.
async function cleanupOldTtsAudio(serviceKey) {
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "content-type": "application/json" };
  const list = async (prefix) => {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/list/article-audio`, {
      method: "POST", headers,
      body: JSON.stringify({ prefix, limit: 1000, sortBy: { column: "name", order: "asc" } })
    });
    return r.ok ? r.json() : [];
  };
  const cutoff = Date.now() - 30 * 86400000;
  const folders = await list("");
  for (const f of folders) {
    if (f.id) continue; // root-level file, not an article folder
    const files = await list(f.name + "/");
    const paths = files.filter((x) => x.id).map((x) => `${f.name}/${x.name}`);
    if (!paths.length) continue;
    const newest = Math.max(...files.map((x) => new Date(x.updated_at || x.created_at || 0).getTime()));
    if (newest >= cutoff) continue;
    const del = await fetch(`${SUPABASE_URL}/storage/v1/object/article-audio`, {
      method: "DELETE", headers, body: JSON.stringify({ prefixes: paths })
    });
    console.log(`[tts-cleanup] ${f.name}: ${del.ok ? "removed" : "delete failed"} (${paths.length} files)`);
  }
}

// Secure messages (MESSAGING_DESIGN.md §8): drop inbox rows no device fetched in
// 30 days, and prekeys of removed devices. One RPC; returns nothing.
async function pruneMessaging(serviceKey) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/msg_prune`, {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "content-type": "application/json", prefer: "return=minimal" },
    body: "{}",
  });
  if (!r.ok) console.error(`[msg-prune] ${r.status}`);
}

export default async () => {
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!serviceKey) { console.error("[daily-housekeeping] Missing SUPABASE_SERVICE_ROLE_KEY."); return; }
  try { await cleanupOldTtsAudio(serviceKey); }
  catch (e) { console.error("[tts-cleanup] failed:", e.message); }
  // The bank pull, balance history and finance backup no longer run here: they run
  // from Supabase (Edge Function finance-nightly, scheduled by pg_cron;
  // migrations/2026-11-12-finance-nightly.sql). See FINANCE_AUDIT.md A1.
  try { await pruneMessaging(serviceKey); }
  catch (e) { console.error("[msg-prune] failed:", e.message); }
};
