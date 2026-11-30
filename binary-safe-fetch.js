// binary-safe-fetch.js — the fetch the Supabase client uses in the app.
//
// Capacitor's native HTTP layer (CapacitorHttp, on in capacitor.config.json)
// replaces window.fetch in the iPhone app, and it reads a byte body as UTF-8 text
// before sending it. A JPEG uploaded to Supabase Storage through it arrives with
// every invalid byte sequence replaced, so the stored photo can't be opened.
// That is why every receipt scanned on the phone since Nov 14 failed with
// "Could not process image" (FINANCE_EVIDENCE_DESIGN.md §1; same bug as
// PAPERCUTS 2026-11-16, fixed then only for Document and Photos uploads).
//
// Requests whose body is bytes (typed array, ArrayBuffer, Blob, FormData) go
// through the web view's own fetch, kept by Capacitor as `CapacitorWebFetch`.
// Everything else (JSON, text, no body) keeps the normal fetch. In a browser
// there is no CapacitorWebFetch and this is plain fetch.

export function isBinaryBody(body) {
  if (body == null || typeof body === "string") return false;
  if (typeof ArrayBuffer !== "undefined" && (body instanceof ArrayBuffer || ArrayBuffer.isView(body))) return true;
  if (typeof Blob !== "undefined" && body instanceof Blob) return true;
  if (typeof FormData !== "undefined" && body instanceof FormData) return true;
  return false;
}

export function binarySafeFetch(base = (...a) => globalThis.fetch(...a)) {
  return (input, init) => {
    const web = globalThis.CapacitorWebFetch;
    if (typeof web === "function" && init && isBinaryBody(init.body)) return web(input, init);
    return base(input, init);
  };
}
