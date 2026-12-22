// Account-transition safety. On an authenticated sign-out, every localStorage
// entry that holds the CURRENT account's data or account-scoped config must be
// cleared, so a subsequent sign-in — especially a DIFFERENT account signing in
// via email OTP in the same tab, with no page reload — can never read, merge, or
// re-persist the previous account's residue. (The in-memory state, sync flags,
// and module caches are reinitialized by reloading the page after this runs; this
// module owns only the persistent localStorage boundary.)
//
// Membership rule: a key belongs here iff it holds account-specific DATA or
// config that would be wrong for a different account. Device-neutral preferences
// (local-dev flag, push-subscription flag, playback speed, cadence view mode)
// are deliberately EXCLUDED — they are per-device, not per-account, and should
// survive a sign-out. Keep this list in sync with the corresponding key
// constants in app.js (the literals are stable persisted keys and must not drift).

export const ACCOUNT_SCOPED_STORAGE_KEYS = [
  "tableplan-state-v1",      // STORAGE_KEY — the full state mirror (all sections)
  "tableplan-trips-v1",      // TRIP_BACKUP_KEY — travel backup (restored by applyStoredState)
  "live-shadow-sections-v1", // SHADOW_KEY — scope-inactive section rows
  "live-shadow-sections-v2", // SHADOW_KEY_V2 — the same, keyed by scope (views.js)
  "liv-shadow-pending-v1",   // SHADOW_PENDING_KEY — which of those shadows still have an unsent write
  "live-app-owner-v1", // APP_OWNER_CACHE_KEY — last "am I the app owner?" answer (also keyed by user id)
  "live-business-space-v1",  // BUSINESS_SPACE_KEY — the admin's business space id (views.js)
  "live-photos-probe-v1",    // PHOTOS_PROBE_KEY — the last Photos Check: counts and sizes of this person's photo library
  "live-photos-sync-v1",     // PHOTOS_SYNC_KEY — per device, how far this person's library was synced (a re-sync after sign-in is safe)
  "liv-photos-sync-retry-v1", // PHOTOS_RETRY_KEY — photos whose thumbnail didn't go up, retried next sync
  "live-personal-finance-v1", // PERSONAL_FINANCE_KEY — whether this person owns personal finance accounts
  "live-finance-nudge-count", // FINANCE_NUDGE_COUNT_KEY — uncategorized count for the weekly Finance nudge
  "live-podcast-upcoming-v1", // PODCAST_UPCOMING_STORE_KEY — cached "Coming …" rows for this person's saved shows
  "live-section-scopes-v1",  // SCOPE_PREFS_KEY — per-section personal/household scope
  "eat-calendars-v1",        // CALENDAR_CACHE_KEY — linked-calendar events cache
  "live_plan_ics_cache",     // subscribed ICS/Amion events cache
  "live_plan_link_status",   // combined calendars: which of a calendar's links answer (device-local)
  "live-chat-history",       // CHAT_STORAGE_KEY — AI chat history
  "live-chat-history-at",    // when this device's chat last changed (vs the synced, encrypted copy; assistant-memory.js)
  "live-liv-away-expected",  // a Liv turn was cut off: look for her finished reply (#29; assistant-away.js)
  "live-liv-checkin",        // an unanswered nightly check-in, for the Needs you tray (assistant-home.js)
  "live-liv-changes-seen",   // which of Liv's changes were seen, per page (assistant-page.js)
  "live-liv-answered",       // answers already given while replaying a finished job (assistant-home.js)
  "live_watch_search_scope", // WATCH_SCOPE_KEY — watch search scope
  "live-explore-last-trip",  // last-opened trip id (account-owned)
  "live-explore-places-v1",  // Explore's looked-up trip destinations + home (account-owned)
  "live-travel-mode-trip",   // active Travel-Mode trip id (account-owned)
  "live-history-queue-v1",   // HISTORY_QUEUE_KEY (history-log.js) — unsent permanent-history rows
  "live-queue-held-v1",      // QUEUE_HELD_KEY — id of the episode/article last loaded in this device's player
  "live-dock-ticker-v1",     // TICKER_CACHE_KEY (news-ticker.js) — last headlines/scores shown in the dock
  "live-display-v1",         // DISPLAY_CACHE_KEY — this person's last theme, applied before first paint
  "live-view-v1",            // the last view used and this person's view list (views.js)
  "live-receipt-scans-v1",   // RECEIPT_QUEUE_KEY (receipt-scan-queue.js) — receipts sent to be read, with photo refs
  "live-music-show-pos-v1",  // POS_KEY (media-music-show-ui.js) — where each Listen-bell show was left
  "live-music-show-import-v1", // IMPORT_KEY (media-music-show-ui.js) — the mailbox's recent shows were fetched
];

// Some account-scoped keys are DYNAMIC (a stable prefix + a variable suffix), so
// they can't be listed literally. Any key starting with one of these prefixes is
// account data and gets swept too.
export const ACCOUNT_SCOPED_STORAGE_KEY_PREFIXES = [
  "briefing_ai_", // per-day home AI briefing, derived from the account's data
];

// Enumerate a Web Storage's keys via the standard length/key(i) API (used only
// for the prefix sweep). Defensive: returns [] if the store can't be enumerated.
function storageKeys(storage) {
  const out = [];
  try {
    if (typeof storage.length === "number" && typeof storage.key === "function") {
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k != null) out.push(k);
      }
    }
  } catch { /* not enumerable — skip the prefix sweep */ }
  return out;
}

// Classify an auth-state change for one tab, given the account identity whose data
// is currently in memory (`prevId`) and the incoming Supabase `session`. This is the
// core of multi-tab account isolation: it separates a genuine account TRANSITION
// (which must reset the tab's account boundary) from routine token-refresh noise.
//
//   'none'    no session now, and none was established — nothing to do.
//   'first'   a session appeared and no account was established yet — hydrate it.
//   'refresh' same account, new token (or an unidentifiable session while an account
//             is established) — do NOT re-hydrate or reload (avoids spurious reloads
//             on the ~hourly TOKEN_REFRESHED event and on malformed refreshes).
//   'changed' a DIFFERENT account is now authenticated (e.g. another tab signed in as
//             account B while this tab holds account A) — reset the boundary + reload.
//   'signout' the account signed out (possibly in another tab) — reset + reload to gate.
//
// Identity is the Supabase user id (stable UUID), falling back to email. When a
// session is present but unidentifiable we return 'refresh', never 'changed', so a
// malformed event can never trigger a destructive reset.
export function accountTransitionKind(prevId, session) {
  const hasSession = !!session?.access_token;
  const newId = session?.user?.id || session?.user?.email || null;
  if (!hasSession) return prevId ? "signout" : "none";
  if (!prevId) return "first";
  if (!newId) return "refresh";
  return newId === prevId ? "refresh" : "changed";
}

// Remove every account-scoped key (exact + prefix-matched). Best-effort and
// defensive: a missing key is a no-op, and a throwing store (private mode, quota,
// a stubbed environment) never aborts the rest — clearing as much as possible is
// always safer than bailing.
export function clearLocalAccountState(storage) {
  if (!storage || typeof storage.removeItem !== "function") return;
  for (const key of ACCOUNT_SCOPED_STORAGE_KEYS) {
    try { storage.removeItem(key); } catch { /* private mode / quota — best effort */ }
  }
  if (ACCOUNT_SCOPED_STORAGE_KEY_PREFIXES.length) {
    // Snapshot keys first, then remove — never mutate mid-enumeration.
    for (const key of storageKeys(storage)) {
      if (ACCOUNT_SCOPED_STORAGE_KEY_PREFIXES.some((p) => key.startsWith(p))) {
        try { storage.removeItem(key); } catch { /* best effort */ }
      }
    }
  }
}

// Was this sign-out the person's own (the Sign out button, in this tab or another)?
// The explicit sign-out stamps SIGN_OUT_INTENT_KEY just before it signs out; a
// sign-out without a recent stamp came from elsewhere: another device ended this
// session (removing a device signs out the others, the owner 2026-11-03) or it expired.
// Only the person's own sign-out deletes this device's secure messages and
// Documents keys; a remote one keeps them, so signing in again picks up where it
// was (those stores still wipe themselves if a DIFFERENT account signs in).
export const SIGN_OUT_INTENT_KEY = "live_signed_out_explicitly";
export const SIGN_OUT_INTENT_WINDOW_MS = 2 * 60 * 1000;
export function signOutWasExplicit(storage, now = Date.now()) {
  let stamp = null;
  try { stamp = storage?.getItem?.(SIGN_OUT_INTENT_KEY) ?? null; } catch { return false; }
  const t = Date.parse(stamp || "");
  return Number.isFinite(t) && now - t >= -5000 && now - t <= SIGN_OUT_INTENT_WINDOW_MS;
}
