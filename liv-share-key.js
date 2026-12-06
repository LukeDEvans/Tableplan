// liv-share-key.js — keeps this phone's Liv share key (AI_ASSISTANT_DESIGN.md
// #26; assistant-share.js) in step with sign-in, like receipt-share-token.js does
// for receipts. The key lives in the keychain group the app shares with its Share
// Extension (ShareToken plugin: setLiv / clearLiv / statusLiv — an app build
// without them simply has no Liv share sheet yet).
//
// • signed in, share sheet on → mint once per phone (and again after REMINT_MS)
// • signed out                → clear it
// • turned off for this phone → clear it and don't mint (Settings › Assistant)
// Runs once per app start / sign-in; never loops.

export const LIV_SHARE_STAMP_KEY = "live_liv_share_key_at";
export const LIV_SHARE_OFF_KEY = "live_liv_share_off";
export const LIV_SHARE_ID_KEY = "live_liv_share_key_id";
export const REMINT_MS = 300 * 24 * 3600 * 1000;

let inFlight = null;

export function syncLivShareKey(opts) {
  if (inFlight) return inFlight;
  inFlight = run(opts).finally(() => { inFlight = null; });
  return inFlight;
}

const get = (storage, k) => { try { return storage?.getItem(k) ?? null; } catch { return null; } };
const set = (storage, k, v) => { try { storage?.setItem(k, v); } catch { /* storage blocked */ } };
const del = (storage, k) => { try { storage?.removeItem(k); } catch { /* storage blocked */ } };

// The key's id (the middle part of "lsk1.<id>.<secret>") — so Settings can say
// which key is this phone's. Never the secret.
export function shareKeyId(key) {
  const parts = String(key || "").split(".");
  return parts.length === 3 && parts[0] === "lsk1" ? parts[1] : "";
}

async function run({ plugin, mint, storage, signedIn, now = Date.now() }) {
  if (!plugin || typeof plugin.statusLiv !== "function") return "unavailable";
  if (!signedIn || get(storage, LIV_SHARE_OFF_KEY) === "1") {
    try { await plugin.clearLiv(); } catch { return "unavailable"; }
    del(storage, LIV_SHARE_STAMP_KEY);
    del(storage, LIV_SHARE_ID_KEY);
    return "cleared";
  }
  let present = false;
  try { present = (await plugin.statusLiv())?.present === true; } catch { return "unavailable"; }
  const last = Number(get(storage, LIV_SHARE_STAMP_KEY)) || 0;
  if (present && last && now - last >= 0 && now - last < REMINT_MS) return "fresh";
  let data = null;
  try { data = await mint(); } catch { return "failed"; }
  if (!shareKeyId(data?.key)) return "failed";
  try { await plugin.setLiv({ key: data.key }); } catch { return "failed"; }
  set(storage, LIV_SHARE_STAMP_KEY, String(now));
  set(storage, LIV_SHARE_ID_KEY, shareKeyId(data.key));
  return "stored";
}
