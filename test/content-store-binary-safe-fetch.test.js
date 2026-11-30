import { describe, it, expect, afterEach } from "vitest";
import { binarySafeFetch, isBinaryBody } from "../binary-safe-fetch.js";

// Capacitor's native HTTP layer reads byte bodies as text, which damaged every
// receipt photo uploaded from the iPhone (FINANCE_EVIDENCE_DESIGN.md §1). Byte
// uploads must go through the web view's own fetch (CapacitorWebFetch).
describe("binary-safe fetch for the Supabase client", () => {
  afterEach(() => { delete globalThis.CapacitorWebFetch; });

  it("tells byte bodies from text ones", () => {
    expect(isBinaryBody(new Uint8Array([0xff, 0xd8]))).toBe(true);
    expect(isBinaryBody(new ArrayBuffer(2))).toBe(true);
    expect(isBinaryBody(new Blob([new Uint8Array([1])]))).toBe(true);
    expect(isBinaryBody(new FormData())).toBe(true);
    expect(isBinaryBody("{\"a\":1}")).toBe(false);
    expect(isBinaryBody(undefined)).toBe(false);
  });

  it("sends byte uploads through CapacitorWebFetch, everything else through the normal fetch", async () => {
    const seen = [];
    globalThis.CapacitorWebFetch = async (url) => { seen.push(["web", url]); return new Response(null); };
    const f = binarySafeFetch(async (url) => { seen.push(["native", url]); return new Response(null); });
    await f("https://x/storage/v1/object/b/p", { method: "POST", body: new Uint8Array([0xff, 0xd8, 0xff]) });
    await f("https://x/rest/v1/t", { method: "POST", body: "{}" });
    await f("https://x/rest/v1/t");
    expect(seen).toEqual([["web", "https://x/storage/v1/object/b/p"], ["native", "https://x/rest/v1/t"], ["native", "https://x/rest/v1/t"]]);
  });

  it("is plain fetch in a browser (no CapacitorWebFetch)", async () => {
    const seen = [];
    const f = binarySafeFetch(async () => { seen.push("base"); return new Response(null); });
    await f("https://x", { method: "POST", body: new Uint8Array([1]) });
    expect(seen).toEqual(["base"]);
  });
});
