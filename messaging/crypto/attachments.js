// Encrypted attachments for Messages (photos; MESSAGING_DESIGN.md §20).
//
// Each attachment gets a fresh random 32-byte key. The stored blob is
//   "LMA1" (4 bytes) ‖ nonce (24 bytes) ‖ XChaCha20-Poly1305 ciphertext
// with the associated data "liv-msg-attachment-v1". The key and the SHA-256 of the
// whole blob travel inside the Double Ratchet envelope, so the store only ever sees
// ciphertext, and a receiver refuses a blob that isn't byte-for-byte the one the
// sender described (checked before decrypting).

import { sodium } from "./sodium.js";
import { concat, toB64, fromB64 } from "./bytes.js";

const MAGIC = new Uint8Array([0x4c, 0x4d, 0x41, 0x31]); // "LMA1"
const AD = new TextEncoder().encode("liv-msg-attachment-v1");
const NONCE_LEN = 24;
export const ATTACHMENT_KEY_LEN = 32;

async function sha256Hex(bytes) {
  const d = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

// plaintext bytes → { blob, key (base64url), sha256 (hex) }
export async function sealAttachment(plaintext) {
  if (!(plaintext instanceof Uint8Array) || !plaintext.length) throw new Error("attachment: nothing to seal");
  const s = sodium();
  const key = s.randombytes_buf(ATTACHMENT_KEY_LEN);
  const nonce = s.randombytes_buf(NONCE_LEN);
  const ct = s.crypto_aead_xchacha20poly1305_ietf_encrypt(plaintext, AD, null, nonce, key);
  const blob = concat(MAGIC, nonce, ct);
  return { blob, key: toB64(key), sha256: await sha256Hex(blob) };
}

// blob + what the envelope said → plaintext bytes. Throws on any mismatch.
export async function openAttachment(blob, { key, sha256 }) {
  if (!(blob instanceof Uint8Array) || blob.length < MAGIC.length + NONCE_LEN + 17) throw new Error("attachment: too short");
  if ((await sha256Hex(blob)) !== String(sha256).toLowerCase()) throw new Error("attachment: hash mismatch");
  for (let i = 0; i < MAGIC.length; i++) if (blob[i] !== MAGIC[i]) throw new Error("attachment: unknown format");
  const k = fromB64(key);
  if (k.length !== ATTACHMENT_KEY_LEN) throw new Error("attachment: bad key");
  const nonce = blob.subarray(MAGIC.length, MAGIC.length + NONCE_LEN);
  const ct = blob.subarray(MAGIC.length + NONCE_LEN);
  try {
    return sodium().crypto_aead_xchacha20poly1305_ietf_decrypt(null, ct, AD, nonce, k);
  } catch {
    throw new Error("attachment: can't decrypt");
  }
}
