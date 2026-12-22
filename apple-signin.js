// Sign in with Apple for Liv itself — iPhone only, the native way (owner, 2026-12-12).
// The iPhone's own Apple sheet (WebAuth plugin's appleSignIn) returns an identity
// token; Supabase checks it with signInWithIdToken. The token carries
// SHA-256(rawNonce), and Supabase is given rawNonce, so a token can't be replayed
// from another sign-in. The Supabase Apple provider lists the bundle id as its
// client id; no client secret, so nothing expires every 6 months.

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

// A random raw nonce and its SHA-256 (hex), the form Apple expects.
export async function makeAppleNonce(cryptoImpl = globalThis.crypto) {
  const raw = hex(cryptoImpl.getRandomValues(new Uint8Array(32)));
  const digest = await cryptoImpl.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return { raw, hashed: hex(new Uint8Array(digest)) };
}

// One attempt per tap. Returns { ok } | { cancelled } | { error } — the caller shows it.
// An app build from before this existed has WebAuth but no appleSignIn (Capacitor
// rejects with UNIMPLEMENTED) → { needsUpdate: true }.
export async function signInWithAppleNative({ webAuth, supabase, cryptoImpl } = {}) {
  if (!webAuth || !supabase) return { needsUpdate: true };
  const nonce = await makeAppleNonce(cryptoImpl);
  let res;
  try {
    res = await webAuth.appleSignIn({ nonce: nonce.hashed });
  } catch (e) {
    if (e?.code === "UNIMPLEMENTED" || /not implemented/i.test(String(e?.message || ""))) return { needsUpdate: true };
    return { error: e?.message || String(e) };
  }
  if (res?.cancelled) return { cancelled: true };
  if (!res?.idToken) return { error: "Apple didn't return a sign-in token." };
  const { error } = await supabase.auth.signInWithIdToken({ provider: "apple", token: res.idToken, nonce: nonce.raw });
  if (error) return { error: error.message };
  // Apple gives the name only on the very first sign-in; keep it on the account.
  const fullName = [res.givenName, res.familyName].filter(Boolean).join(" ").trim();
  if (fullName) { try { await supabase.auth.updateUser({ data: { full_name: fullName } }); } catch { /* not needed to sign in */ } }
  return { ok: true };
}
