// documents/liv-keys.js — Liv's memory keys, taken from the person's Personal Safe
// (AI_ASSISTANT_DESIGN.md step 4; the owner, 2026-12-05: "From their Personal Safe",
// "Face ID once per app session").
//
// Opens Documents' own store the same way the Safe does (Face ID / the passcode on
// the iPhone through DocumentsLock; the passkey lock in a browser when it's on),
// reads the Personal vault's key ring, derives Liv's keys for every version
// (assistant-memory-crypto.js — one-way, like Passwords' logins key), and CLOSES the
// store again. Only the derived Liv keys are returned; the vault keys never leave
// this function, so holding Liv's keys for the app session can't open a document.
//
// The same rules as vaults.keysFor: a vault this device doesn't hold yet, or one
// waiting on a re-key, gives a LOCKED / BEHIND error and Liv runs without Personal
// memory until it's sorted in Document.

import { loadSodium } from "./crypto/index.js";
import { fromB64 } from "../messaging/crypto/bytes.js";
import { createKeystore, idbBackend } from "../messaging/keystore.js";
import { createPasskeyLock, WEB_LOCKED_DB } from "./web-lock.js";
import { deriveLivKeys } from "../assistant-memory-crypto.js";

const DOCUMENTS_DB = "live-documents"; // documents/ui.js DOCUMENTS_DB (a test keeps them equal)

export class LivKeysError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// openStore() → { store, close } where store has get(key). Injected so tests can use
// an in-memory store; the app passes openDocumentsStoreForLiv below.
export async function openLivKeys({ userId, scope, openStore }) {
  if (!userId || !scope) throw new LivKeysError("NO_PERSONAL", "Liv's memory needs a Personal Safe.");
  await loadSodium();
  const { store, close } = await openStore();
  try {
    if ((await store.get("owner")) !== userId) throw new LivKeysError("LOCKED", "Set up your Personal Safe on this device first.");
    const v = await store.get(`vault:${scope}`);
    if (!v?.keys?.[v.settled] || v.settled < (v.floor || 0)) throw new LivKeysError("LOCKED", "This device doesn't hold your Personal Safe yet.");
    if (v.rekeyPending) throw new LivKeysError("BEHIND", "Finish setting up your Personal Safe on this device.");
    const versions = new Map();
    for (const [n, k] of Object.entries(v.keys)) {
      const version = Number(n);
      if (!Number.isInteger(version) || version < 1 || version < (v.floor || 0)) continue;
      versions.set(version, deriveLivKeys(fromB64(k), { vaultId: v.vaultId, scope, keyVersion: version }));
    }
    return { userId, scope, vaultId: v.vaultId, current: v.settled, versions };
  } finally {
    try { await close(); } catch { /* already closed */ }
  }
}

// The real store, opened exactly as documents/ui.js unlock() opens it: the iPhone's
// DocumentsLock (Face ID / passcode), else the browser passkey lock when it's on,
// else the messaging wrap key. Same database name rules, so it reads the same vaults.
export function openDocumentsStoreForLiv(deps) {
  return async () => {
    const userId = deps.userId;
    const nativeLock = deps.nativeDocumentsLock?.() || null;
    const passkey = nativeLock || deps.isNative ? null : createPasskeyLock({ userId, userName: deps.userName || "Live" });
    const lockPlugin = nativeLock || (passkey?.configured() ? passkey : null);
    const keyPlugin = deps.nativeMessagingKeys?.();
    const getRawWrapKey = keyPlugin
      ? async () => { const { key } = await keyPlugin.wrapKey(); return Uint8Array.from(atob(key), (c) => c.charCodeAt(0)); }
      : async () => null;
    const getKey = lockPlugin
      ? async () => { const { key } = await lockPlugin.unlock({ reason: "Unlock Liv's memory" }); return Uint8Array.from(atob(key), (c) => c.charCodeAt(0)); }
      : getRawWrapKey;
    const dbName = !nativeLock && lockPlugin === passkey && passkey ? WEB_LOCKED_DB : DOCUMENTS_DB;
    const backend = await idbBackend({ dbName, getRawWrapKey: getKey });
    return { store: createKeystore(backend), close: () => backend.close() };
  };
}
