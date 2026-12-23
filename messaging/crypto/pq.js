// Post-quantum prekeys for PQXDH (Signal's "The PQXDH Key Agreement Protocol",
// rev. 3; PQ_MIGRATION_DESIGN.md step 2, the owner 2026-12-09).
//
// WHY. X3DH's shared secret comes only from X25519. Someone who records the first
// message of a session today (or copies it from the server and its backups) and can
// break X25519 later could rebuild the session key and read what followed. PQXDH
// adds an ML-KEM-1024 encapsulation to the same key derivation, so they'd have to
// break ML-KEM as well.
//
// WHAT. Each device publishes signed ML-KEM-1024 prekeys: one "last resort" key
// (kept, rotated with the signed prekey) and a batch of one-time keys (each used
// once). A one-time key is preferred; the last-resort key is used when they're gone.
// Every PQ prekey is signed by the device's Ed25519 key over a label, its kind, id,
// public key and creation time, so the server can't swap one in.
//
// The private part is kept as the 64-byte ML-KEM seed; the 3,168-byte secret key is
// rebuilt from it when a message arrives. @noble/post-quantum 0.8.0, the same pinned
// library the Safe uses (documents/crypto/pq.js).

import { ml_kem1024 as KEM } from "@noble/post-quantum/ml-kem.js";
import { sodium } from "./sodium.js";
import { concat, field, utf8, u32 } from "./bytes.js";
import { SPK_MAX_AGE_MS } from "./keys.js";

export const PQ_PUB_BYTES = KEM.lengths.publicKey;   // 1568
export const PQ_CT_BYTES = KEM.lengths.cipherText;   // 1568
export const PQ_SEED_BYTES = KEM.lengths.seed;       // 64
export const PQ_KINDS = ["last", "one"];
const PQPK_LABEL = utf8("LiveMsg/pq-prekey/v1");
// A last-resort key is trusted for as long as a signed prekey is (keys.js), and is
// rotated with it; one-time keys sit on the server until used, so they get longer.
export const PQ_LAST_MAX_AGE_MS = SPK_MAX_AGE_MS;
export const PQ_ONE_MAX_AGE_MS = 400 * 24 * 3600 * 1000;

const isSig = (b) => b instanceof Uint8Array && b.length === 64;

function pqpkBytes(kind, id, pub, createdAt) {
  if (!PQ_KINDS.includes(kind)) throw new Error("pq prekey: unknown kind");
  if (!Number.isInteger(id) || id < 0 || id > 0xffffffff) throw new Error("pq prekey: bad id");
  if (!Number.isInteger(createdAt) || createdAt < 0) throw new Error("pq prekey: createdAt must be epoch ms");
  return concat(field(PQPK_LABEL), field(utf8(kind)), u32(id), field(pub), field(utf8(String(createdAt))));
}

// device: { signPriv } (keys.generateDevice). → { kind, id, seed, pub, sig, createdAt }
export function generatePqPrekey(device, kind, id, now = Date.now()) {
  const seed = sodium().randombytes_buf(PQ_SEED_BYTES);
  const { publicKey } = KEM.keygen(seed);
  const sig = sodium().crypto_sign_detached(pqpkBytes(kind, id, publicKey, now), device.signPriv);
  return { kind, id, seed, pub: publicKey, sig, createdAt: now };
}

export function verifyPqPrekey(deviceSignPub, pqpk, now = Date.now()) {
  try {
    if (!(pqpk.pub instanceof Uint8Array) || pqpk.pub.length !== PQ_PUB_BYTES || !isSig(pqpk.sig)) return false;
    const maxAge = pqpk.kind === "last" ? PQ_LAST_MAX_AGE_MS : PQ_ONE_MAX_AGE_MS;
    if (!(now - pqpk.createdAt < maxAge) || pqpk.createdAt > now + 24 * 3600 * 1000) return false;
    return sodium().crypto_sign_verify_detached(pqpk.sig, pqpkBytes(pqpk.kind, pqpk.id, pqpk.pub, pqpk.createdAt), deviceSignPub);
  } catch {
    return false;
  }
}

// → { ct, ss }: the ciphertext travels in the first message; ss joins the key derivation.
export function pqEncapsulate(pub) {
  if (!(pub instanceof Uint8Array) || pub.length !== PQ_PUB_BYTES) throw new Error("pq: bad public key");
  const { cipherText, sharedSecret } = KEM.encapsulate(pub);
  return { ct: cipherText, ss: sharedSecret };
}

export function pqDecapsulate(ct, seed) {
  if (!(ct instanceof Uint8Array) || ct.length !== PQ_CT_BYTES) throw new Error("pq: bad ciphertext");
  if (!(seed instanceof Uint8Array) || seed.length !== PQ_SEED_BYTES) throw new Error("pq: bad seed");
  const { secretKey } = KEM.keygen(seed);
  return KEM.decapsulate(ct, secretKey);
}
