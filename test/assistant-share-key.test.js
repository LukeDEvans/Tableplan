import { describe, it, expect, beforeEach } from "vitest";
import { syncLivShareKey, shareKeyId, LIV_SHARE_OFF_KEY, LIV_SHARE_ID_KEY, REMINT_MS } from "../liv-share-key.js";
import { parseShareKey, sameDigest, shareKeyUsable, shareAccess, shareTurnPrompt, formatShareKey } from "../assistant-share.js";

const ID = "12345678-1234-4123-8123-123456789abc";
const KEY = `lsk1.${ID}.${"a".repeat(43)}`;
function store() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; }
function plugin() {
  const p = { key: null, calls: [] };
  p.statusLiv = async () => ({ present: Boolean(p.key) });
  p.setLiv = async ({ key }) => { p.calls.push("set"); p.key = key; };
  p.clearLiv = async () => { p.calls.push("clear"); p.key = null; };
  return p;
}

describe("this phone's Liv share key (#26)", () => {
  let storage, p, mints;
  beforeEach(() => { storage = store(); p = plugin(); mints = 0; });
  const mint = async () => { mints++; return { key: KEY }; };

  it("mints once, then leaves a fresh key alone", async () => {
    expect(await syncLivShareKey({ plugin: p, mint, storage, signedIn: true, now: 1000 })).toBe("stored");
    expect(p.key).toBe(KEY);
    expect(storage.getItem(LIV_SHARE_ID_KEY)).toBe(ID);
    expect(await syncLivShareKey({ plugin: p, mint, storage, signedIn: true, now: 2000 })).toBe("fresh");
    expect(await syncLivShareKey({ plugin: p, mint, storage, signedIn: true, now: 1000 + REMINT_MS })).toBe("stored");
    expect(mints).toBe(2);
  });
  it("clears on sign-out and when turned off for this phone", async () => {
    await syncLivShareKey({ plugin: p, mint, storage, signedIn: true, now: 1000 });
    expect(await syncLivShareKey({ plugin: p, mint, storage, signedIn: false })).toBe("cleared");
    expect(p.key).toBe(null);
    storage.setItem(LIV_SHARE_OFF_KEY, "1");
    expect(await syncLivShareKey({ plugin: p, mint, storage, signedIn: true })).toBe("cleared");
    expect(mints).toBe(1);
  });
  it("an app build without the Liv methods does nothing (never touches the receipt token)", async () => {
    const old = { status: async () => ({ present: true }), set: async () => { throw new Error("must not be called"); }, clear: async () => {} };
    expect(await syncLivShareKey({ plugin: old, mint, storage, signedIn: true })).toBe("unavailable");
    expect(mints).toBe(0);
  });
  it("refuses a malformed key from the server", async () => {
    expect(await syncLivShareKey({ plugin: p, mint: async () => ({ key: "junk" }), storage, signedIn: true })).toBe("failed");
    expect(p.calls).toEqual([]);
  });
  it("shareKeyId never returns the secret", () => {
    expect(shareKeyId(KEY)).toBe(ID);
    expect(shareKeyId("lsk1.x")).toBe("");
  });
});

describe("share key checks on the server side", () => {
  it("parses only well-formed keys", () => {
    expect(parseShareKey(KEY)).toEqual({ id: ID, secret: "a".repeat(43) });
    expect(parseShareKey(formatShareKey(ID, "b".repeat(43)))?.secret).toBe("b".repeat(43));
    expect(parseShareKey(`lsk2.${ID}.${"a".repeat(43)}`)).toBe(null);
    expect(parseShareKey(`lsk1.not-a-uuid.${"a".repeat(43)}`)).toBe(null);
    expect(parseShareKey(`lsk1.${ID}.short`)).toBe(null);
  });
  it("compares digests and expiry", () => {
    expect(sameDigest("ab12", "ab12")).toBe(true);
    expect(sameDigest("ab12", "ab13")).toBe(false);
    expect(sameDigest("", "")).toBe(false);
    const now = Date.parse("2026-12-06T00:00:00Z");
    expect(shareKeyUsable({ created_at: "2026-12-01T00:00:00Z" }, now)).toBe(true);
    expect(shareKeyUsable({ created_at: "2026-12-01T00:00:00Z", revoked_at: "2026-12-02T00:00:00Z" }, now)).toBe(false);
    expect(shareKeyUsable({ created_at: "2025-01-01T00:00:00Z" }, now)).toBe(false);
  });
  it("is chat-only: Finance, Mail, Health and Liv's browser stay off", () => {
    expect(shareAccess({ finance: true, mail: true, health: true, browser: true, other: 1 })).toEqual({ finance: false, mail: false, health: false, browser: false, other: 1 });
  });
  it("keeps the person's words for the thread, photos as a note", () => {
    expect(shareTurnPrompt([{ role: "user", content: [{ type: "text", text: "Save this recipe" }, { type: "image", source: {} }] }])).toBe("(From the share sheet) Save this recipe\n\n(A photo was shared.)");
  });
});
