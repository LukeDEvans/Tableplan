// Post-quantum hybrid sealing (documents/crypto/pq.js, PQ_MIGRATION_DESIGN.md): the
// X-Wing construction itself (rebuilt here from ML-KEM-768, X25519 and SHA3-256 to
// check the library), the seal, hybrid grants, the hybrid recovery key, and that the
// recovery code still derives the same classic keys as before.

import { describe, it, expect, beforeAll } from "vitest";
import { ml_kem768_x25519 as XWING } from "@noble/post-quantum/hybrid.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { shake256, sha3_256 } from "@noble/hashes/sha3.js";
import { loadSodium, sodium } from "../messaging/crypto/sodium.js";
import { concat, utf8, u32 } from "../messaging/crypto/bytes.js";
import { contextBytes } from "../documents/crypto/wrap.js";
import { generateDevice } from "../messaging/crypto/keys.js";
import { generateKemKey, kemPubFromSeed, pqSeal, pqOpen, KEM_PUB_BYTES } from "../documents/crypto/pq.js";
import {
  generateBoxKey, signKemKey, verifyKemKey, createPqGrant, openPqGrant, verifyPqGrantSignature,
  createGrant, generateVaultKey,
} from "../documents/crypto/index.js";
import {
  deriveRecoveryKeys, generateRecoveryCode, newRecoveryParams, parseRecoveryCode, wrapAnchor, sealToRecoveryPq, sealToRecovery, restoreVaultKey,
} from "../documents/crypto/recovery.js";
import { signRecoveryKem, verifyRecoveryKem } from "../documents/crypto/statements.js";
import { rotateVault } from "../documents/crypto/vault.js";

beforeAll(async () => { await loadSodium(); FAST = { ...newRecoveryParams(), ops: 1, memKiB: 8 * 1024 }; });

const VAULT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const DEV = "33333333-3333-4333-8333-333333333333";
const GRANTER_DEV = "44444444-4444-4444-8444-444444444444";
const SCOPE = "u-22222222-2222-4222-8222-222222222222";
let FAST;

describe("X-Wing (the library matches the construction)", () => {
  it("decapsulates to SHA3-256(ss_M ‖ ss_X ‖ ct_X ‖ pk_X ‖ label), keys expanded from the seed with SHAKE256", () => {
    const seed = sodium().randombytes_buf(32);
    const { publicKey } = XWING.keygen(seed);
    const { cipherText, sharedSecret } = XWING.encapsulate(publicKey);
    expect(publicKey.length).toBe(1216);
    expect(cipherText.length).toBe(1120);

    const expanded = shake256(seed, { dkLen: 96 });
    const m = ml_kem768.keygen(expanded.subarray(0, 64));
    const skX = expanded.subarray(64, 96);
    const pkX = x25519.getPublicKey(skX);
    expect(publicKey).toEqual(concat(m.publicKey, pkX));
    const ctM = cipherText.subarray(0, 1088);
    const ctX = cipherText.subarray(1088);
    const ssM = ml_kem768.decapsulate(ctM, m.secretKey);
    const ssX = x25519.getSharedSecret(skX, ctX);
    const label = utf8("\\.//^\\");
    expect(sharedSecret).toEqual(sha3_256(concat(ssM, ssX, ctX, pkX, label)));
    expect(XWING.decapsulate(cipherText, seed)).toEqual(sharedSecret);
  });
});

describe("pqSeal / pqOpen", () => {
  const ad = utf8("context");
  it("opens with the right seed and context only", () => {
    const k = generateKemKey();
    expect(k.pub.length).toBe(KEM_PUB_BYTES);
    expect(kemPubFromSeed(k.seed)).toEqual(k.pub);
    const msg = sodium().randombytes_buf(32);
    const sealed = pqSeal(k.pub, msg, ad);
    expect(sealed.length).toBe(1 + 1120 + 1 + 24 + 32 + 16);
    expect(pqOpen(k.seed, k.pub, sealed, ad)).toEqual(msg);
    expect(() => pqOpen(k.seed, k.pub, sealed, utf8("other"))).toThrow(/can't open/);
    const other = generateKemKey();
    expect(() => pqOpen(other.seed, other.pub, sealed, ad)).toThrow(/can't open/);
    expect(() => pqOpen(k.seed, other.pub, sealed, ad)).toThrow(/can't open/);
  });

  it("any flipped byte — version, KEM ciphertext or body — fails", () => {
    const k = generateKemKey();
    const sealed = pqSeal(k.pub, sodium().randombytes_buf(32), ad);
    for (const at of [0, 1, 500, 1119, 1121, 1130, sealed.length - 1]) {
      const bad = sealed.slice();
      bad[at] ^= 1;
      expect(() => pqOpen(k.seed, k.pub, bad, ad)).toThrow();
    }
    expect(() => pqOpen(k.seed, k.pub, sealed.subarray(0, 100), ad)).toThrow(/too short/);
  });

  it("refuses a wrong-size public key", () => {
    expect(() => pqSeal(new Uint8Array(32), new Uint8Array(32), ad)).toThrow(/hybrid public key/);
  });
});

describe("hybrid grants", () => {
  const setup = () => {
    const granter = { userId: USER, deviceId: GRANTER_DEV, device: generateDevice() };
    const box = generateBoxKey();
    const kem = generateKemKey();
    const ctx = { vaultId: VAULT, scope: SCOPE, keyVersion: 3, recipientUserId: USER, recipientDeviceId: DEV, recipientKemPub: kem.pub };
    return { granter, box, kem, ctx, vaultKey: generateVaultKey() };
  };

  it("the device's KEM key signature binds the user, device and box key", () => {
    const { box, kem } = setup();
    const dev = generateDevice();
    const sig = signKemKey(dev, { userId: USER, deviceId: DEV, boxPub: box.pub, kemPub: kem.pub });
    expect(verifyKemKey(dev.signPub, { userId: USER, deviceId: DEV, boxPub: box.pub, kemPub: kem.pub }, sig)).toBe(true);
    expect(verifyKemKey(dev.signPub, { userId: USER, deviceId: GRANTER_DEV, boxPub: box.pub, kemPub: kem.pub }, sig)).toBe(false);
    expect(verifyKemKey(dev.signPub, { userId: USER, deviceId: DEV, boxPub: generateBoxKey().pub, kemPub: kem.pub }, sig)).toBe(false);
    expect(verifyKemKey(dev.signPub, { userId: USER, deviceId: DEV, boxPub: box.pub, kemPub: generateKemKey().pub }, sig)).toBe(false);
    expect(verifyKemKey(generateDevice().signPub, { userId: USER, deviceId: DEV, boxPub: box.pub, kemPub: kem.pub }, sig)).toBe(false);
  });

  it("round trip; the signature and the context both hold", () => {
    const { granter, kem, ctx, vaultKey } = setup();
    const g = createPqGrant({ granter, vaultKey, ctx, removedDeviceIds: [] });
    expect(verifyPqGrantSignature({ grant: g, ctx, granterSignPub: granter.device.signPub })).toBe(true);
    expect(openPqGrant({ grant: g, ctx, kem, granterSignPub: granter.device.signPub, removedDeviceIds: [] })).toEqual(vaultKey);
    // another version / device / scope
    for (const change of [{ keyVersion: 4 }, { recipientDeviceId: GRANTER_DEV }, { scope: "u-x" }]) {
      expect(() => openPqGrant({ grant: g, ctx: { ...ctx, ...change }, kem, granterSignPub: granter.device.signPub, removedDeviceIds: [] })).toThrow();
    }
    // another granter key
    expect(() => openPqGrant({ grant: g, ctx, kem, granterSignPub: generateDevice().signPub, removedDeviceIds: [] })).toThrow(/bad signature/);
    // removed devices
    expect(() => openPqGrant({ grant: g, ctx, kem, granterSignPub: granter.device.signPub, removedDeviceIds: [GRANTER_DEV] })).toThrow(/removed/);
    expect(() => createPqGrant({ granter, vaultKey, ctx, removedDeviceIds: [DEV] })).toThrow(/removed/);
    // a seed that doesn't belong to the public key
    expect(() => openPqGrant({ grant: g, ctx, kem: { seed: generateKemKey().seed, pub: kem.pub }, granterSignPub: granter.device.signPub, removedDeviceIds: [] })).toThrow(/KEM key/);
  });

  it("sealed bytes moved under a valid signature for another place still don't open (the seal's own context)", () => {
    const { granter, kem, ctx, vaultKey } = setup();
    const g = createPqGrant({ granter, vaultKey, ctx, removedDeviceIds: [] });
    // A granter (or anyone holding its key) re-signs the same sealed bytes for version 4.
    const ctx4 = { ...ctx, keyVersion: 4 };
    const resigned = createPqGrant({ granter, vaultKey, ctx: ctx4, removedDeviceIds: [] });
    const moved = { ...resigned, sealed: g.sealed };
    const sigOnly = sodiumSign(granter, ctx4, moved.sealed);
    expect(() => openPqGrant({ grant: { ...moved, sig: sigOnly }, ctx: ctx4, kem, granterSignPub: granter.device.signPub, removedDeviceIds: [] })).toThrow(/can't open/);
  });

  it("a classic grant can't pass for a hybrid one (different labels)", () => {
    const { granter, box, kem, ctx, vaultKey } = setup();
    const classic = createGrant({ granter, vaultKey, ctx: { ...ctx, recipientBoxPub: box.pub }, removedDeviceIds: [] });
    expect(verifyPqGrantSignature({ grant: classic, ctx, granterSignPub: granter.device.signPub })).toBe(false);
    expect(() => openPqGrant({ grant: classic, ctx, kem, granterSignPub: granter.device.signPub, removedDeviceIds: [] })).toThrow();
  });
});

// Signs sealed bytes for ctx exactly as createPqGrant does (to build a moved grant).
function sodiumSign(granter, ctx, sealed) {
  const label = (l) => { const b = utf8(l); return concat(u32(b.length), b); };
  const f = (b) => concat(u32(b.length), b);
  const context = concat(
    contextBytes("LiveDocs/vault-pq-grant/v1", [["vaultId", ctx.vaultId], ["scope", ctx.scope], ["keyVersion", ctx.keyVersion], ["recipientUserId", ctx.recipientUserId], ["recipientDeviceId", ctx.recipientDeviceId]]),
    f(ctx.recipientKemPub),
  );
  const msg = concat(label("LiveDocs/vault-pq-grant-sig/v1"), f(context), f(utf8(granter.userId)), f(utf8(granter.deviceId)), f(sealed));
  return sodium().crypto_sign_detached(msg, granter.device.signPriv);
}

describe("the hybrid recovery key", () => {
  it("a code still derives the same anchor and X25519 keys as before hybrid keys existed", () => {
    const code = generateRecoveryCode();
    const keys = deriveRecoveryKeys(code, FAST);
    const s = sodium();
    const out = s.crypto_pwhash(64, utf8(parseRecoveryCode(code)), FAST.salt, FAST.ops, FAST.memKiB * 1024, s.crypto_pwhash_ALG_ARGON2ID13);
    const kp = s.crypto_box_seed_keypair(out.subarray(32, 64));
    expect(keys.anchorKey).toEqual(out.slice(0, 32));
    expect(keys.recoveryPub).toEqual(kp.publicKey);
    expect(keys.kemPub.length).toBe(KEM_PUB_BYTES);
    expect(deriveRecoveryKeys(code, FAST).kemPub).toEqual(keys.kemPub); // deterministic
    expect(deriveRecoveryKeys(generateRecoveryCode(), FAST).kemPub).not.toEqual(keys.kemPub);
  });

  it("the identity's statement binds the KEM key to the recovery key and generation", () => {
    const keys = deriveRecoveryKeys(generateRecoveryCode(), FAST);
    const id = generateDevice();
    const st = { userId: USER, recoveryPub: keys.recoveryPub, kemPub: keys.kemPub, generation: 2 };
    const sig = signRecoveryKem(id, st);
    expect(verifyRecoveryKem(id.signPub, st, sig)).toBe(true);
    expect(verifyRecoveryKem(id.signPub, { ...st, generation: 3 }, sig)).toBe(false);
    expect(verifyRecoveryKem(id.signPub, { ...st, recoveryPub: generateBoxKey().pub }, sig)).toBe(false);
    expect(verifyRecoveryKem(id.signPub, { ...st, kemPub: generateKemKey().pub }, sig)).toBe(false);
    expect(verifyRecoveryKem(generateDevice().signPub, st, sig)).toBe(false);
  });

  it("restore uses hybrid-sealed newer keys (proven down to the anchor), alone or beside classic ones", () => {
    const code = generateRecoveryCode();
    const keys = deriveRecoveryKeys(code, FAST);
    const base = { userId: USER, vaultId: VAULT, scope: SCOPE };
    const k1 = generateVaultKey();
    const anchor = { keyVersion: 1, wrapped: wrapAnchor(keys.anchorKey, k1, { ...base, keyVersion: 1 }) };
    const r2 = rotateVault({ vaultId: VAULT, scope: SCOPE, key: k1, version: 1 });
    const r3 = rotateVault({ vaultId: VAULT, scope: SCOPE, key: r2.key, version: 2 });
    const oldRows = [r2.oldRow, r3.oldRow];
    const pqSealed = [{ keyVersion: 3, sealed: sealToRecoveryPq(keys.kemPub, r3.key, { ...base, keyVersion: 3 }) }];
    const sealed = [{ keyVersion: 2, sealed: sealToRecovery(keys.recoveryPub, r2.key, { ...base, keyVersion: 2 }) }];

    const out = restoreVaultKey({ keys, base, anchor, sealed, pqSealed, oldRows });
    expect(out).toMatchObject({ version: 3, complete: true });
    expect(out.key).toEqual(r3.key);
    expect(restoreVaultKey({ keys, base, anchor, pqSealed, oldRows }).key).toEqual(r3.key);

    // A hybrid wrap moved to another version, or made to someone else's key, is rejected.
    const moved = [{ keyVersion: 2, sealed: pqSealed[0].sealed }];
    expect(restoreVaultKey({ keys, base, anchor, pqSealed: moved, oldRows })).toMatchObject({ version: 1, rejected: [2] });
    const stranger = deriveRecoveryKeys(generateRecoveryCode(), FAST);
    const foreign = [{ keyVersion: 3, sealed: sealToRecoveryPq(stranger.kemPub, r3.key, { ...base, keyVersion: 3 }) }];
    expect(restoreVaultKey({ keys, base, anchor, pqSealed: foreign, oldRows })).toMatchObject({ version: 1, rejected: [3] });
  });
});
