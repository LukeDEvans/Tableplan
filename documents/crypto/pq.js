// Post-quantum hybrid sealing for vault keys (PQ_MIGRATION_DESIGN.md, the owner 2026-12-09).
//
// WHY. Vault keys reach each device sealed to that device's key, and the sealed
// copies sit on the server (and in its backups). Until now that seal was X25519
// alone (crypto_box_seal), so anyone who copies those rows today and can break
// X25519 later — a quantum computer, or a mathematical weakness like the ones
// reported in December 2026 — could open the Safe. Everything below the seal (file
// keys, files, names, logins) is XChaCha20-Poly1305 with 256-bit keys and isn't
// affected.
//
// WHAT. X-Wing (draft-connolly-cfrg-xwing-kem): ML-KEM-768 and X25519 combined, so
// an attacker has to break BOTH. @noble/post-quantum's `ml_kem768_x25519` is that
// construction (label "\.//^\", SHA3-256 over ss_M ‖ ss_X ‖ ct_X ‖ pk_X); the test
// suite rebuilds it from the two halves to check. The key pair is a 32-byte seed
// (all that's stored) and a 1,216-byte public key.
//
// SEAL. Encapsulate to the recipient's public key; the 32-byte shared secret is
// stretched with a label (BLAKE2b, keyed) into an XChaCha20-Poly1305 key; the
// payload is sealed with the caller's context as associated data, plus the KEM
// ciphertext, so a seal moved anywhere else — another vault, version, device or
// ciphertext — doesn't open.
//
// Wire: version (1) ‖ KEM ciphertext (1,120) ‖ wrap.js seal (1 ‖ nonce 24 ‖ ct+tag).

import { ml_kem768_x25519 as XWING } from "@noble/post-quantum/hybrid.js";
import { sodium } from "../../messaging/crypto/sodium.js";
import { concat, field, utf8 } from "../../messaging/crypto/bytes.js";
import { seal, open } from "./wrap.js";

export const KEM_PUB_BYTES = XWING.lengths.publicKey;   // 1216
export const KEM_SEED_BYTES = XWING.lengths.seed;       // 32
export const KEM_CT_BYTES = XWING.lengths.cipherText;   // 1120
const PQ_SEAL_VERSION = 1;
const KDF_LABEL = utf8("LiveDocs/pq-seal-key/v1");

export const isKemPub = (b) => b instanceof Uint8Array && b.length === KEM_PUB_BYTES;
export const isKemSeed = (b) => b instanceof Uint8Array && b.length === KEM_SEED_BYTES;

export function requireKemPub(b) {
  if (!isKemPub(b)) throw new Error("pq: not a hybrid public key");
}

// { seed, pub }. The seed is the private key: keep it with the box key, never send it.
export function generateKemKey() {
  const seed = sodium().randombytes_buf(KEM_SEED_BYTES);
  return { seed, pub: kemPubFromSeed(seed) };
}

export function kemPubFromSeed(seed) {
  if (!isKemSeed(seed)) throw new Error("pq: bad seed");
  return XWING.keygen(seed).publicKey;
}

function aeadKey(sharedSecret, kemCt) {
  // Keyed BLAKE2b: the KEM secret is the key, the label and ciphertext the message.
  return sodium().crypto_generichash(32, concat(field(KDF_LABEL), field(kemCt)), sharedSecret);
}

// ad = the caller's context bytes (who it's for, which vault, which version).
export function pqSeal(kemPub, plaintext, ad) {
  requireKemPub(kemPub);
  if (!(plaintext instanceof Uint8Array)) throw new Error("pq: plaintext must be bytes");
  if (!(ad instanceof Uint8Array)) throw new Error("pq: context must be bytes");
  const { cipherText, sharedSecret } = XWING.encapsulate(kemPub);
  const key = aeadKey(sharedSecret, cipherText);
  sharedSecret.fill(0);
  const body = seal(key, plaintext, concat(field(ad), field(kemPub)));
  key.fill(0);
  return concat(Uint8Array.of(PQ_SEAL_VERSION), cipherText, body);
}

// seed = the recipient's KEM seed; kemPub = its public key (checked against the seed).
export function pqOpen(seed, kemPub, sealed, ad) {
  requireKemPub(kemPub);
  if (!(sealed instanceof Uint8Array) || sealed.length < 1 + KEM_CT_BYTES + 1 + 24 + 16) throw new Error("pq: too short");
  if (sealed[0] !== PQ_SEAL_VERSION) throw new Error("pq: unknown version");
  if (!(ad instanceof Uint8Array)) throw new Error("pq: context must be bytes");
  const cipherText = sealed.subarray(1, 1 + KEM_CT_BYTES);
  let sharedSecret;
  try {
    sharedSecret = XWING.decapsulate(cipherText, seed);
  } catch {
    throw new Error("pq: can't open");
  }
  const key = aeadKey(sharedSecret, cipherText);
  sharedSecret.fill(0);
  try {
    return open(key, sealed.subarray(1 + KEM_CT_BYTES), concat(field(ad), field(kemPub)));
  } catch {
    throw new Error("pq: can't open (wrong key or wrong place)");
  } finally {
    key.fill(0);
  }
}
