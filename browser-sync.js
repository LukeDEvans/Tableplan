// browser-sync.js — Liv's browser: bookmarks, history and tabs synced between the
// person's devices, end-to-end encrypted (BROWSER_DESIGN.md §10, step 4).
//
// Each device keeps its own library (LivBrowserLibrary.swift) and uploads the whole of
// it, encrypted, as one row of live_browser_sync (its device id). Other devices' rows
// are pulled when the browser opens (only rows newer than the last pull) and merged on
// the phone: newest edit wins per bookmark, history is the union, other devices' tabs
// show in the tabs sheet. The server holds ciphertext only.
//
// The key: derived from the person's Personal Safe vault key (documents/ui.js
// browserSyncKey), so each device needs the Personal Safe once — turned on from the
// browser's ⋯ › Sync bookmarks & history (Face ID once), then kept in the phone's
// Keychain. XChaCha20-Poly1305, with the person and device as associated data so a row
// can't be passed off as another device's.
//
// Pure helpers + createBrowserSync(deps), whose side effects are all injected.

export const SYNC_HISTORY_DAYS = 90;   // synced history; older stays on the phone (§10)
export const SYNC_HISTORY_MAX = 2000;
export const PUSH_EVERY_MS = 2 * 60 * 1000;
export const PULL_EVERY_MS = 15 * 60 * 1000;
const FORMAT = 1;

// What goes up: the library with history trimmed to the synced window.
export function trimForSync(lib, now = Date.now()) {
  const since = now - SYNC_HISTORY_DAYS * 24 * 3600 * 1000;
  const history = (Array.isArray(lib?.history) ? lib.history : []).filter((v) => Number(v?.at) >= since).slice(0, SYNC_HISTORY_MAX);
  return {
    bookmarks: Array.isArray(lib?.bookmarks) ? lib.bookmarks.slice(0, 5000) : [],
    history,
    tabs: Array.isArray(lib?.tabs) ? lib.tabs.slice(0, 50) : [],
    historyClearedAt: Number(lib?.historyClearedAt) || undefined,
    // Bookmark folders (2026-12-10), the person's own and shared ones (tombstones kept).
    folders: Array.isArray(lib?.folders) ? lib.folders.slice(0, 500) : [],
  };
}

export const syncAd = (userId, deviceId) => `liv-browser-sync|v${FORMAT}|${userId}|${deviceId}`;

// sodium: libsodium (messaging/crypto/sodium.js). key: 32 bytes.
export function sealLibrary(sodium, key, lib, { userId, deviceId }) {
  const plain = sodium.from_string(JSON.stringify({ f: FORMAT, lib }));
  const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const ct = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(plain, sodium.from_string(syncAd(userId, deviceId)), null, nonce, key);
  const out = new Uint8Array(nonce.length + ct.length);
  out.set(nonce, 0);
  out.set(ct, nonce.length);
  return sodium.to_base64(out, sodium.base64_variants.ORIGINAL);
}

export function openLibrary(sodium, key, blob, { userId, deviceId }) {
  const raw = sodium.from_base64(String(blob || ""), sodium.base64_variants.ORIGINAL);
  const n = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;
  if (raw.length <= n) throw new Error("sync: short blob");
  const plain = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, raw.subarray(n), sodium.from_string(syncAd(userId, deviceId)), raw.subarray(0, n), key);
  const obj = JSON.parse(sodium.to_string(plain));
  if (obj?.f !== FORMAT || !obj.lib) throw new Error("sync: unknown format");
  return obj.lib;
}

/**
 * deps:
 *   browser   — nativeBrowser(): exportLibrary, mergeLibrary, syncKey (Keychain get/set)
 *   account   — () => user id
 *   deviceId  — () => this device's id (uuid)
 *   sodium    — async () => libsodium (ready)
 *   deriveKey — async () => { key: base64, version } from the Personal Safe (Face ID)
 *   rows      — { list(sinceIso) → [{device_id, kv, blob, updated_at}], put({device_id, kv, blob}) }
 *   storage, now
 */
export function createBrowserSync(deps) {
  const { browser, storage, now = () => Date.now() } = deps;
  const k = (name) => `livBrowserSync:${deps.account()}:${name}`;
  let pushing = false, pulling = false, lastPush = 0, pushTimer = null;

  async function key() {
    const got = await browser.syncKey({ account: deps.account() }).catch(() => null);
    if (!got?.key) return null;
    const sodium = await deps.sodium();
    return { key: sodium.from_base64(got.key, sodium.base64_variants.ORIGINAL), version: Number(got.version) || 1, sodium };
  }

  // Turn sync on for this device: the Safe opens once (Face ID) for the key.
  async function setUp() {
    const d = await deps.deriveKey();
    if (!d?.key) throw new Error("No Personal Safe on this device yet");
    await browser.syncKey({ account: deps.account(), key: d.key, version: d.version });
    await pull({ force: true });
    await push({ force: true });
    return true;
  }

  async function enabled() { return Boolean(await key()); }

  async function push({ force = false } = {}) {
    if (pushing || !deps.account()) return false;
    if (!force && now() - lastPush < PUSH_EVERY_MS) {
      // Coalesce: one push when the window opens.
      if (!pushTimer) pushTimer = setTimeout(() => { pushTimer = null; push(); }, PUSH_EVERY_MS - (now() - lastPush));
      return false;
    }
    pushing = true;
    try {
      const kk = await key();
      if (!kk) return false;
      const { json } = await browser.exportLibrary({ account: deps.account() });
      const lib = trimForSync(JSON.parse(json || "{}"), now());
      const blob = sealLibrary(kk.sodium, kk.key, lib, { userId: deps.account(), deviceId: deps.deviceId() });
      await deps.rows.put({ device_id: deps.deviceId(), kv: kk.version, blob });
      lastPush = now();
      return true;
    } finally {
      pushing = false;
    }
  }

  async function pull({ force = false } = {}) {
    if (pulling || !deps.account()) return 0;
    const last = Number(storage.getItem(k("pulledAt")) || 0);
    if (!force && now() - last < PULL_EVERY_MS) return 0;
    pulling = true;
    try {
      const kk = await key();
      if (!kk) return 0;
      const since = storage.getItem(k("since")) || "1970-01-01T00:00:00Z";
      const rows = await deps.rows.list(since);
      let merged = 0, newest = since;
      for (const r of rows || []) {
        if (!r || r.device_id === deps.deviceId()) continue;
        if (String(r.updated_at) > newest) newest = String(r.updated_at);
        try {
          const lib = openLibrary(kk.sodium, kk.key, r.blob, { userId: deps.account(), deviceId: r.device_id });
          await browser.mergeLibrary({ account: deps.account(), json: JSON.stringify(lib) });
          merged++;
        } catch { /* a row under an older key, or damaged: skipped (its device re-uploads) */ }
      }
      try {
        storage.setItem(k("since"), newest);
        storage.setItem(k("pulledAt"), String(now()));
      } catch { /* full */ }
      return merged;
    } finally {
      pulling = false;
    }
  }

  return { setUp, enabled, push, pull };
}

// ── Shared bookmark folders (owner, 2026-12-10) ────────────────────────────────
// No permanent shared folder: a new folder can be made "shared with household". Each
// shared folder (with its bookmarks, tombstones included) is one row of
// live_browser_shared (group_id, folder_id), sealed with a key derived from the
// Household Safe vault key (documents/ui.js browserSharedKey), with the household and
// folder as associated data. Everyone in the household with the Household Safe on their
// phone sees and edits them; newest edit wins per folder and per bookmark. Sharing with
// one person outside the household waits for Messages' person-to-person keys.
export const sharedAd = (groupId, folderId) => `liv-browser-shared|v${FORMAT}|${groupId}|${folderId}`;

export function sealShared(sodium, key, copy, { groupId, folderId }) {
  const plain = sodium.from_string(JSON.stringify({ f: FORMAT, copy }));
  const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const ct = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(plain, sodium.from_string(sharedAd(groupId, folderId)), null, nonce, key);
  const out = new Uint8Array(nonce.length + ct.length);
  out.set(nonce, 0);
  out.set(ct, nonce.length);
  return sodium.to_base64(out, sodium.base64_variants.ORIGINAL);
}

export function openShared(sodium, key, blob, { groupId, folderId }) {
  const raw = sodium.from_base64(String(blob || ""), sodium.base64_variants.ORIGINAL);
  const n = sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES;
  if (raw.length <= n) throw new Error("shared: short blob");
  const plain = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, raw.subarray(n), sodium.from_string(sharedAd(groupId, folderId)), raw.subarray(0, n), key);
  const obj = JSON.parse(sodium.to_string(plain));
  if (obj?.f !== FORMAT || !obj.copy?.folder?.id || obj.copy.folder.id !== folderId) throw new Error("shared: unknown format");
  return obj.copy;
}

// What's shared: the folder (without who-made-it, which each phone fills in itself) and
// its bookmarks, in a fixed order so the same folder always looks the same.
export function normalizeShared(copy) {
  const { owner, ...folder } = copy?.folder || {};
  const bookmarks = (Array.isArray(copy?.bookmarks) ? copy.bookmarks : [])
    .filter((b) => b?.id && b?.url)
    .map((b) => ({ ...b, folder: folder.id }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, 2000);
  return { folder: { ...folder, shared: "household" }, bookmarks };
}

const stable = (v) => Array.isArray(v) ? `[${v.map(stable).join(",")}]`
  : v && typeof v === "object" ? `{${Object.keys(v).sort().filter((k) => v[k] !== undefined && v[k] !== null).map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`
  : JSON.stringify(v);

// A short fingerprint of a folder's copy, so only folders that changed are sent.
export function sharedDigest(copy) {
  const s = stable(normalizeShared(copy));
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `${s.length}:${(h >>> 0).toString(36)}`;
}

/**
 * deps:
 *   browser   — nativeBrowser(): exportShared, mergeShared, syncKey({ slot: "household" })
 *   account   — () => user id;  groupId — () => household id (or "")
 *   memberName — (userId) => display name
 *   sodium    — async () => libsodium (ready)
 *   deriveKey — async () => { key: base64, version } from the Household Safe (Face ID)
 *   rows      — { list(groupId, sinceIso) → [{folder_id, author, kv, blob, updated_at}],
 *                 put({ group_id, folder_id, kv, blob }) }
 *   storage, now
 */
export function createSharedSync(deps) {
  const { browser, storage, now = () => Date.now() } = deps;
  const k = (name) => `livBrowserShared:${deps.account()}:${deps.groupId()}:${name}`;
  let pushing = false, pulling = false;

  async function key({ interactive = false } = {}) {
    let got = await browser.syncKey({ account: deps.account(), slot: "household" }).catch(() => null);
    if (!got?.key && interactive) {
      const d = await deps.deriveKey();
      if (!d?.key) return null;
      await browser.syncKey({ account: deps.account(), slot: "household", key: d.key, version: d.version });
      got = d;
    }
    if (!got?.key) return null;
    const sodium = await deps.sodium();
    return { key: sodium.from_base64(got.key, sodium.base64_variants.ORIGINAL), version: Number(got.version) || 1, sodium };
  }

  function digests() { try { return JSON.parse(storage.getItem(k("sent")) || "{}") || {}; } catch { return {}; } }

  // Sends each shared folder that changed. interactive: allowed to open the Household
  // Safe (Face ID) for the key — when the person has just made or changed a shared folder.
  async function push({ interactive = false } = {}) {
    if (pushing || !deps.account() || !deps.groupId()) return 0;
    pushing = true;
    try {
      const { json } = await browser.exportShared({ account: deps.account() });
      const copies = JSON.parse(json || "[]").filter((c) => c?.folder?.id).map(normalizeShared);
      const sent = digests();
      const changed = copies.filter((c) => sent[c.folder.id] !== sharedDigest(c));
      if (!changed.length) return 0;
      const kk = await key({ interactive });
      if (!kk) return 0;
      let n = 0;
      for (const copy of changed) {
        const blob = sealShared(kk.sodium, kk.key, copy, { groupId: deps.groupId(), folderId: copy.folder.id });
        await deps.rows.put({ group_id: deps.groupId(), folder_id: copy.folder.id, kv: kk.version, blob });
        sent[copy.folder.id] = sharedDigest(copy);
        n++;
      }
      try { storage.setItem(k("sent"), JSON.stringify(sent)); } catch { /* full */ }
      return n;
    } finally {
      pushing = false;
    }
  }

  async function pull({ force = false } = {}) {
    if (pulling || !deps.account() || !deps.groupId()) return 0;
    const last = Number(storage.getItem(k("pulledAt")) || 0);
    if (!force && now() - last < PULL_EVERY_MS) return 0;
    pulling = true;
    try {
      const kk = await key();
      if (!kk) return 0;
      const since = storage.getItem(k("since")) || "1970-01-01T00:00:00Z";
      const rows = await deps.rows.list(deps.groupId(), since);
      let merged = 0, newest = since;
      const sent = digests();
      for (const r of rows || []) {
        if (!r?.folder_id) continue;
        if (String(r.updated_at) > newest) newest = String(r.updated_at);
        try {
          const copy = openShared(kk.sodium, kk.key, r.blob, { groupId: deps.groupId(), folderId: r.folder_id });
          await browser.mergeShared({ account: deps.account(), json: JSON.stringify(copy), owner: r.author === deps.account() ? "" : (deps.memberName(r.author) || "") });
          sent[r.folder_id] = sharedDigest(copy); // what's there now; a later local edit differs and goes up
          merged++;
        } catch { /* sealed under another household key, or damaged: skipped */ }
      }
      try {
        storage.setItem(k("since"), newest);
        storage.setItem(k("pulledAt"), String(now()));
        storage.setItem(k("sent"), JSON.stringify(sent));
      } catch { /* full */ }
      return merged;
    } finally {
      pulling = false;
    }
  }

  async function setUp() {
    const kk = await key({ interactive: true });
    if (!kk) return false;
    await pull({ force: true });
    await push();
    return true;
  }

  return { push, pull, setUp, hasKey: async () => Boolean(await key()) };
}
