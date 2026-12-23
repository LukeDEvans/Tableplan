import { describe, it, expect, vi } from "vitest";
import { createHash, webcrypto } from "node:crypto";
import { makeAppleNonce, signInWithAppleNative } from "../apple-signin.js";

const sha = (s) => createHash("sha256").update(s).digest("hex");

describe("Sign in with Apple (native)", () => {
  it("the nonce sent to Apple is the SHA-256 of the one given to Supabase", async () => {
    const n = await makeAppleNonce(webcrypto);
    expect(n.raw).toMatch(/^[0-9a-f]{64}$/);
    expect(n.hashed).toBe(sha(n.raw));
    expect((await makeAppleNonce(webcrypto)).raw).not.toBe(n.raw);
  });

  it("hands Apple's token and the raw nonce to Supabase", async () => {
    let sentHash = "";
    const webAuth = { appleSignIn: vi.fn(async ({ nonce }) => { sentHash = nonce; return { idToken: "tok", givenName: "Alex", familyName: "Rivera" }; }) };
    const supabase = { auth: { signInWithIdToken: vi.fn(async () => ({ error: null })), updateUser: vi.fn(async () => ({})) } };
    const r = await signInWithAppleNative({ webAuth, supabase, cryptoImpl: webcrypto });
    expect(r).toEqual({ ok: true });
    const arg = supabase.auth.signInWithIdToken.mock.calls[0][0];
    expect(arg.provider).toBe("apple");
    expect(arg.token).toBe("tok");
    expect(sha(arg.nonce)).toBe(sentHash);
    expect(supabase.auth.updateUser).toHaveBeenCalledWith({ data: { full_name: "Alex Rivera" } });
  });

  it("cancel, an old build and errors come back without signing in", async () => {
    const supabase = { auth: { signInWithIdToken: vi.fn(), updateUser: vi.fn() } };
    expect(await signInWithAppleNative({ webAuth: { appleSignIn: async () => ({ cancelled: true }) }, supabase, cryptoImpl: webcrypto })).toEqual({ cancelled: true });
    expect(await signInWithAppleNative({ webAuth: { appleSignIn: async () => { const e = new Error("x"); e.code = "UNIMPLEMENTED"; throw e; } }, supabase, cryptoImpl: webcrypto })).toEqual({ needsUpdate: true });
    expect(await signInWithAppleNative({ webAuth: null, supabase })).toEqual({ needsUpdate: true });
    expect((await signInWithAppleNative({ webAuth: { appleSignIn: async () => ({}) }, supabase, cryptoImpl: webcrypto })).error).toMatch(/token/);
    expect(supabase.auth.signInWithIdToken).not.toHaveBeenCalled();
  });
});
