// Liv's browser: encrypted sync of bookmarks, history and tabs (browser-sync.js).
import { describe, it, expect, beforeAll } from "vitest";
import { loadSodium, sodium as getSodium } from "../messaging/crypto/sodium.js";
import { trimForSync, sealLibrary, openLibrary, createBrowserSync, SYNC_HISTORY_DAYS, PULL_EVERY_MS } from "../browser-sync.js";

let sodium;
beforeAll(async () => { await loadSodium(); sodium = getSodium(); });

const DAY = 24 * 3600 * 1000;
const NOW = Date.UTC(2026, 11, 10);
const ME = "00000000-0000-0000-0000-000000000001";
const PHONE = "11111111-1111-1111-1111-111111111111";
const LAPTOP = "22222222-2222-2222-2222-222222222222";

describe("what syncs", () => {
  it("keeps bookmarks and tabs, and only recent history", () => {
    const lib = { bookmarks: [{ id: "b", url: "https://a.com" }], tabs: [{ id: "t", url: "https://b.com" }],
      history: [{ id: "new", at: NOW - DAY }, { id: "old", at: NOW - (SYNC_HISTORY_DAYS + 1) * DAY }] };
    const t = trimForSync(lib, NOW);
    expect(t.history.map((v) => v.id)).toEqual(["new"]);
    expect(t.bookmarks).toHaveLength(1);
    expect(t.tabs).toHaveLength(1);
  });
});

describe("encryption", () => {
  it("round-trips, and a row can't be passed off as another device's or opened with another key", () => {
    const key = sodium.randombytes_buf(32);
    const lib = { bookmarks: [{ id: "b", url: "https://a.com", title: "A" }], history: [], tabs: [] };
    const blob = sealLibrary(sodium, key, lib, { userId: ME, deviceId: PHONE });
    expect(blob).not.toContain("a.com");
    expect(openLibrary(sodium, key, blob, { userId: ME, deviceId: PHONE })).toEqual(lib);
    expect(() => openLibrary(sodium, key, blob, { userId: ME, deviceId: LAPTOP })).toThrow();
    expect(() => openLibrary(sodium, sodium.randombytes_buf(32), blob, { userId: ME, deviceId: PHONE })).toThrow();
  });
});

describe("the sync runner", () => {
  function setup({ keychainKey = null } = {}) {
    const key = sodium.randombytes_buf(32);
    const b64 = sodium.to_base64(key, sodium.base64_variants.ORIGINAL);
    let stored = keychainKey ? { key: b64, version: 1 } : null;
    const merged = [];
    const table = new Map();
    let t = NOW;
    const store = new Map();
    const sync = createBrowserSync({
      browser: {
        syncKey: async (o) => { if (o.key) { stored = { key: o.key, version: o.version }; return {}; } return stored || {}; },
        exportLibrary: async () => ({ json: JSON.stringify({ bookmarks: [{ id: "mine", url: "https://mine.com", updated: 1 }], history: [], tabs: [] }) }),
        mergeLibrary: async ({ json }) => merged.push(JSON.parse(json)),
      },
      account: () => ME,
      deviceId: () => PHONE,
      sodium: async () => sodium,
      deriveKey: async () => ({ key: b64, version: 1 }),
      rows: {
        list: async (since) => [...table.values()].filter((r) => r.updated_at > since),
        put: async (row) => table.set(row.device_id, { ...row, updated_at: new Date(t).toISOString() }),
      },
      storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
      now: () => t,
    });
    const laptopRow = (lib) => table.set(LAPTOP, { device_id: LAPTOP, kv: 1, blob: sealLibrary(sodium, key, lib, { userId: ME, deviceId: LAPTOP }), updated_at: new Date(t).toISOString() });
    return { sync, table, merged, laptopRow, tick: (ms) => { t += ms; } };
  }

  it("does nothing until turned on (no key on this phone)", async () => {
    const { sync, table } = setup();
    expect(await sync.enabled()).toBe(false);
    expect(await sync.push({ force: true })).toBe(false);
    expect(table.size).toBe(0);
  });

  it("turning on uploads this phone's library, encrypted, and merges the others'", async () => {
    const { sync, table, merged, laptopRow, tick } = setup();
    laptopRow({ bookmarks: [{ id: "lap", url: "https://lap.com", updated: 2 }], history: [], tabs: [] });
    tick(1000);
    await sync.setUp();
    expect(await sync.enabled()).toBe(true);
    expect(merged.map((m) => m.bookmarks[0].id)).toEqual(["lap"]);
    expect(table.get(PHONE).blob).not.toContain("mine.com");
    // A pull soon after does nothing; after the window it reads only newer rows.
    expect(await sync.pull()).toBe(0);
    tick(PULL_EVERY_MS);
    expect(await sync.pull()).toBe(0); // the laptop's row hasn't changed
    laptopRow({ bookmarks: [{ id: "lap2", url: "https://lap2.com", updated: 3 }], history: [], tabs: [] });
    tick(PULL_EVERY_MS);
    expect(await sync.pull()).toBe(1);
  });
});
