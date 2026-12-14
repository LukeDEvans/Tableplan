// Photos in Messages (MESSAGING_DESIGN.md §20): shrink on the device, encrypt with a
// fresh key (crypto/attachments.js), upload the ciphertext to R2 through doc-storage
// (tier "msg", 'm/<blob id>'), and send the key + hash inside the ratchet envelope.
//
// The store is told who may download each blob (the conversation's members) and
// keeps it 30 days at most (bucket lifecycle rule on 'm/'); a device that has
// downloaded a photo keeps it with the message until the message goes.
//
// deps: storage — createPhotoStorage(...) below or a stand-in with
//   put(blobId, bytes, readers), get(blobId).

import { sealAttachment, openAttachment } from "./crypto/attachments.js";
import { LIMITS } from "./envelope.js";

export const MAX_SIDE = 1600;          // longest side sent, in pixels
export const JPEG_QUALITY = 0.82;
export const PREVIEW_SIDE = 24;        // the blurred placeholder inside the envelope
export const MAX_INPUT_BYTES = 40 * 1024 * 1024; // a picked file larger than this is refused
const MAX_BLOB = LIMITS.photoBytes;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class PhotoError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Size to fit within maxSide, keeping the shape.
export function fitSize(w, h, maxSide = MAX_SIDE) {
  if (!(w > 0 && h > 0)) throw new PhotoError("BAD_IMAGE", "That picture couldn't be read.");
  const k = Math.min(1, maxSide / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

function canvasOf(w, h) {
  if (typeof OffscreenCanvas === "function") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  return c;
}

async function canvasJpeg(canvas, quality) {
  const blob = typeof canvas.convertToBlob === "function"
    ? await canvas.convertToBlob({ type: "image/jpeg", quality })
    : await new Promise((res) => canvas.toBlob(res, "image/jpeg", quality));
  if (!blob) throw new PhotoError("BAD_IMAGE", "That picture couldn't be prepared.");
  return new Uint8Array(await blob.arrayBuffer());
}

const b64 = (bytes) => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

// A picked File/Blob → { bytes (JPEG), w, h, preview (base64 JPEG) }. Re-encoding drops
// the original's metadata (location, camera), which is wanted here.
export async function preparePhoto(file, { maxSide = MAX_SIDE, quality = JPEG_QUALITY } = {}) {
  if (!file || typeof file.size !== "number") throw new PhotoError("BAD_IMAGE", "Pick a picture to send.");
  if (file.size > MAX_INPUT_BYTES) throw new PhotoError("TOO_LARGE", "That picture is too large to send.");
  let bitmap;
  try { bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }); } catch {
    throw new PhotoError("BAD_IMAGE", "That picture couldn't be read. Try a JPEG or PNG.");
  }
  try {
    let { w, h } = fitSize(bitmap.width, bitmap.height, maxSide);
    let bytes;
    for (let q = quality, tries = 0; ; q -= 0.12, tries++) {
      if (tries > 12) throw new PhotoError("TOO_LARGE", "That picture is too large to send.");
      const c = canvasOf(w, h);
      c.getContext("2d").drawImage(bitmap, 0, 0, w, h);
      bytes = await canvasJpeg(c, Math.max(0.5, q));
      if (bytes.length + 64 <= MAX_BLOB) break;
      if (q <= 0.5) { ({ w, h } = fitSize(w, h, Math.round(Math.max(w, h) * 0.75))); q = quality + 0.12; }
    }
    const p = fitSize(w, h, PREVIEW_SIDE);
    const pc = canvasOf(p.w, p.h);
    pc.getContext("2d").drawImage(bitmap, 0, 0, p.w, p.h);
    const preview = b64(await canvasJpeg(pc, 0.5));
    return { bytes, w, h, preview: preview.length <= LIMITS.preview ? preview : null };
  } finally {
    bitmap.close?.();
  }
}

// Encrypt and upload a prepared photo for these readers; returns the envelope body.
export async function uploadPhoto(prepared, { storage, readers, caption = null, newId = () => crypto.randomUUID() }) {
  const sealed = await sealAttachment(prepared.bytes);
  if (sealed.blob.length > MAX_BLOB) throw new PhotoError("TOO_LARGE", "That picture is too large to send.");
  const blob = String(newId()).toLowerCase();
  if (!UUID_RE.test(blob)) throw new Error("photos: bad blob id");
  await storage.put(blob, sealed.blob, readers);
  return {
    blob, key: sealed.key, sha256: sealed.sha256, mime: "image/jpeg",
    size: sealed.blob.length, w: prepared.w, h: prepared.h,
    preview: prepared.preview || null, caption: caption && String(caption).trim() ? String(caption).slice(0, LIMITS.text) : null,
  };
}

// The photo's JPEG bytes for a received (or sent) message body: from the device's
// copy if there is one, else downloaded, checked against the envelope and decrypted.
// cache: { get(blobId) → bytes|null, set(blobId, bytes) }.
export async function loadPhoto(body, { storage, cache }) {
  const have = await cache.get(body.blob);
  if (have) return have;
  let blob;
  try { blob = await storage.get(body.blob); } catch (e) {
    if (e?.status === 404 || e?.status === 403 || e?.code === "MISSING" || e?.code === "FORBIDDEN") throw new PhotoError("GONE", "This photo is no longer available.");
    throw new PhotoError("DOWNLOAD", "The photo couldn't be downloaded. Try again.");
  }
  if (blob.length !== body.size) throw new PhotoError("TAMPERED", "This photo didn't match what was sent, so it wasn't opened.");
  let bytes;
  try { bytes = await openAttachment(blob, { key: body.key, sha256: body.sha256 }); } catch {
    throw new PhotoError("TAMPERED", "This photo didn't match what was sent, so it wasn't opened.");
  }
  await cache.set(body.blob, bytes);
  return bytes;
}

// doc-storage for tier "msg". presign(op, items) → [{ url, headers }] (documents/storage.js
// edgePresigner); putFetch must send raw bytes (bytesUploadFetch on the iPhone).
export function createPhotoStorage({ presign, fetchImpl = (...a) => globalThis.fetch(...a), putFetch = fetchImpl }) {
  const item = (blob, extra = {}) => ({ tier: "msg", fileId: blob, part: "blob", ...extra });
  return {
    async put(blob, bytes, readers) {
      const [signed] = await presign("put", [item(blob, { size: bytes.length, readers })]);
      const res = await putFetch(signed.url, { method: "PUT", headers: signed.headers || {}, body: bytes });
      if (!res.ok) throw new PhotoError("UPLOAD", `The photo couldn't be uploaded (${res.status}).`);
    },
    async remove(blob) {
      const [signed] = await presign("delete", [item(blob)]);
      const res = await fetchImpl(signed.url, { method: "DELETE", headers: signed.headers || {} });
      if (!res.ok && res.status !== 404) throw new PhotoError("DELETE", `The photo couldn't be deleted (${res.status}).`);
    },
    async get(blob) {
      const [signed] = await presign("get", [item(blob)]);
      const res = await fetchImpl(signed.url, { method: "GET", headers: signed.headers || {} });
      if (!res.ok) { const e = new Error(`download ${res.status}`); e.status = res.status; throw e; }
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}
