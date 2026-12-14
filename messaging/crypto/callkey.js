// A call's own key (CALLS_DESIGN.md §2): 32 random bytes made by the caller and sent
// to each member's devices inside the Double Ratchet ("invite"). Everything on the
// call's Realtime channel — WebRTC offers and answers (which carry the DTLS
// fingerprints), network candidates, hang-ups — is sealed with it, so the server that
// relays the channel can neither read nor forge a signal, and can't sit in the middle
// of the call.
//
// Sealed signal = base64url( nonce (24) ‖ XChaCha20-Poly1305(JSON) ), with the call id
// as associated data, so a signal can't be replayed into another call.

import { sodium } from "./sodium.js";
import { toB64, fromB64, concat, utf8, fromUtf8 } from "./bytes.js";

const NONCE_LEN = 24;
export const CALL_KEY_LEN = 32;
const MAX_SIGNAL_BYTES = 64 * 1024;
const ad = (callId) => utf8(`liv-call-signal-v1|${callId}`);

export function newCallKey() {
  return toB64(sodium().randombytes_buf(CALL_KEY_LEN));
}

function keyOf(b64) {
  const k = fromB64(b64);
  if (k.length !== CALL_KEY_LEN) throw new Error("call: bad key");
  return k;
}

export function sealSignal(callKey, callId, message) {
  const plain = utf8(JSON.stringify(message));
  if (plain.length > MAX_SIGNAL_BYTES) throw new Error("call: signal too large");
  const nonce = sodium().randombytes_buf(NONCE_LEN);
  const ct = sodium().crypto_aead_xchacha20poly1305_ietf_encrypt(plain, ad(callId), null, nonce, keyOf(callKey));
  return toB64(concat(nonce, ct));
}

// → the message, or null for anything that doesn't open with this key and call id.
export function openSignal(callKey, callId, sealed) {
  try {
    if (typeof sealed !== "string" || sealed.length > MAX_SIGNAL_BYTES * 2) return null;
    const b = fromB64(sealed);
    if (b.length < NONCE_LEN + 17) return null;
    const plain = sodium().crypto_aead_xchacha20poly1305_ietf_decrypt(null, b.subarray(NONCE_LEN), ad(callId), b.subarray(0, NONCE_LEN), keyOf(callKey));
    const msg = JSON.parse(fromUtf8(plain));
    return msg && typeof msg === "object" && !Array.isArray(msg) ? msg : null;
  } catch {
    return null;
  }
}
