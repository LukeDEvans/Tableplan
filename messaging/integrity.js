// Crypto-chunk integrity check (MESSAGING_DESIGN.md §2, web only).
//
// The build lists the files that hold the encryption code in /crypto-integrity.json
// (vite.config.mjs cryptoIntegrityPlugin), with the CRYPTO_VERSION they were built
// from. This module fetches those files, hashes what the server actually serves, and
// compares that with what this browser ran last time:
//   • first run                       → remembered ("first")
//   • same code                       → nothing to say ("same")
//   • new code and a new version      → an announced update, remembered ("updated")
//   • new code, same version          → "changed": the Messages tab shows a warning
//                                        until the person dismisses it
// It can't stop a malicious deploy (that could bump the version too); it makes a
// silent change to the encryption code visible. The iPhone app ships its code inside
// the app, so it skips the check.

const STORE_KEY = "liv-msg-crypto-integrity-v1";

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

// deps: fetchImpl(url) → Response, storage { getItem, setItem }, subtle (crypto.subtle),
// isNative, base (the site root, default "/").
export async function checkCryptoIntegrity({ fetchImpl = globalThis.fetch, storage = globalThis.localStorage, subtle = globalThis.crypto?.subtle, isNative = false, base = "/" } = {}) {
  if (isNative) return { status: "skipped", reason: "native" };
  if (!fetchImpl || !storage || !subtle) return { status: "skipped", reason: "unsupported" };
  let manifest;
  try {
    const r = await fetchImpl(`${base}crypto-integrity.json`, { cache: "no-store" });
    if (!r.ok) return { status: "skipped", reason: "no-manifest" }; // local dev serves no build
    manifest = await r.json();
  } catch { return { status: "skipped", reason: "no-manifest" }; }
  const files = Array.isArray(manifest?.files) ? manifest.files.filter((f) => typeof f === "string" && /^assets\/[\w.-]+\.js$/.test(f)) : [];
  const version = Number(manifest?.version);
  if (!files.length || !Number.isFinite(version)) return { status: "skipped", reason: "bad-manifest" };

  const parts = [];
  for (const f of [...files].sort()) {
    const r = await fetchImpl(`${base}${f}`);
    if (!r.ok) return { status: "skipped", reason: "fetch-failed" };
    parts.push(new TextEncoder().encode(`${f}\n`), new Uint8Array(await r.arrayBuffer()));
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const all = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; }
  const hash = hex(await subtle.digest("SHA-256", all));

  let seen = null;
  try { seen = JSON.parse(storage.getItem(STORE_KEY) || "null"); } catch { seen = null; }
  const remember = () => { try { storage.setItem(STORE_KEY, JSON.stringify({ hash, version, at: Date.now() })); } catch { /* storage full or blocked */ } };
  const accept = () => remember();

  if (!seen || typeof seen.hash !== "string") { remember(); return { status: "first", hash, version }; }
  if (seen.hash === hash) return { status: "same", hash, version };
  if (Number(seen.version) !== version) { remember(); return { status: "updated", hash, version, from: seen.version }; }
  return { status: "changed", hash, version, accept };
}

export const INTEGRITY_STORE_KEY = STORE_KEY;
