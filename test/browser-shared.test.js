// Liv's browser: bookmark folders shared with the household (browser-sync.js
// createSharedSync; the owner 2026-12-10) and News using the browser's sign-ins.
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadSodium, sodium as getSodium } from "../messaging/crypto/sodium.js";
import { trimForSync, sealShared, openShared, normalizeShared, sharedDigest, createSharedSync } from "../browser-sync.js";

let sodium;
beforeAll(async () => { await loadSodium(); sodium = getSodium(); });

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const GROUP = "aaaaaaaa-0000-0000-0000-000000000001";
const FOLDER = "F0000000-0000-0000-0000-000000000001";
const ALEX = "00000000-0000-0000-0000-000000000001";
const Jamie = "00000000-0000-0000-0000-000000000002";
const copy = () => ({
  folder: { id: FOLDER, name: "Trip ideas", updated: 2, shared: "household" },
  bookmarks: [{ id: "b2", url: "https://b.com", title: "B", updated: 2, folder: FOLDER }, { id: "b1", url: "https://a.com", title: "A", updated: 1, folder: FOLDER }],
});

describe("sealing a shared folder", () => {
  it("opens only for the same household and folder", () => {
    const key = sodium.randombytes_buf(32);
    const blob = sealShared(sodium, key, copy(), { groupId: GROUP, folderId: FOLDER });
    expect(openShared(sodium, key, blob, { groupId: GROUP, folderId: FOLDER }).folder.name).toBe("Trip ideas");
    expect(() => openShared(sodium, key, blob, { groupId: "aaaaaaaa-0000-0000-0000-000000000009", folderId: FOLDER })).toThrow();
    expect(() => openShared(sodium, key, blob, { groupId: GROUP, folderId: "F0000000-0000-0000-0000-000000000002" })).toThrow();
    expect(() => openShared(sodium, sodium.randombytes_buf(32), blob, { groupId: GROUP, folderId: FOLDER })).toThrow();
  });
  it("looks the same whatever the key order, and leaves out who made it", () => {
    const a = copy();
    const b = { bookmarks: [...copy().bookmarks].reverse().map((x) => ({ updated: x.updated, title: x.title, url: x.url, id: x.id, folder: x.folder })), folder: { shared: "household", owner: "Jamie", updated: 2, name: "Trip ideas", id: FOLDER } };
    expect(sharedDigest(a)).toBe(sharedDigest(b));
    expect(normalizeShared(b).folder.owner).toBeUndefined();
    expect(sharedDigest({ ...a, folder: { ...a.folder, name: "Trips" } })).not.toBe(sharedDigest(a));
  });
  it("keeps the person's own folders in their own sync too", () => {
    expect(trimForSync({ folders: [{ id: "f", name: "Recipes", updated: 1 }] }).folders).toHaveLength(1);
  });
});

// Two phones in one household, a pretend table and pretend libraries.
function household() {
  const table = new Map();
  const rows = {
    async list(groupId, since) { return [...table.values()].filter((r) => r.group_id === groupId && r.updated_at > since).sort((x, y) => (x.updated_at < y.updated_at ? -1 : 1)); },
  };
  let clock = 0;
  const phone = (user, name) => {
    const local = { shared: [], merged: [], key: null };
    const storage = new Map();
    const browser = {
      async syncKey({ slot, key, version }) {
        expect(slot).toBe("household");
        if (key) { local.key = { key, version }; return {}; }
        return local.key || {};
      },
      async exportShared() { return { json: JSON.stringify(local.shared) }; },
      async mergeShared({ json, owner }) { local.merged.push({ copy: JSON.parse(json), owner }); },
    };
    const sync = createSharedSync({
      browser, account: () => user, groupId: () => GROUP,
      memberName: (id) => (id === ALEX ? "Alex" : id === Jamie ? "Jamie" : ""),
      sodium: async () => sodium, deriveKey: async () => ({ key: HOUSE_KEY, version: 1 }),
      rows: { list: rows.list, put: async (row) => { clock++; table.set(`${row.group_id}|${row.folder_id}`, { ...row, author: user, updated_at: `2026-12-10T00:00:${String(clock).padStart(2, "0")}Z` }); } },
      storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
      now: () => 10_000_000 + clock * 1000,
    });
    return { local, sync, name };
  };
  return { table, phone };
}
let HOUSE_KEY;
beforeAll(() => { HOUSE_KEY = sodium.to_base64(sodium.randombytes_buf(32), sodium.base64_variants.ORIGINAL); });

describe("the household's channel", () => {
  it("sends a new shared folder once, sealed, and Jamie's phone gets it with who made it", async () => {
    const h = household();
    const alex = h.phone(ALEX, "Alex"), jamie = h.phone(Jamie, "Jamie");
    alex.local.shared = [copy()];
    expect(await alex.sync.push()).toBe(0); // no household key yet, and not allowed to ask
    expect(await alex.sync.push({ interactive: true })).toBe(1);
    expect(await alex.sync.push({ interactive: true })).toBe(0); // nothing changed
    const row = [...h.table.values()][0];
    expect(row.blob).not.toContain("Trip ideas");
    expect(await jamie.sync.setUp()).toBe(true);
    expect(jamie.local.merged).toHaveLength(1);
    expect(jamie.local.merged[0]).toMatchObject({ owner: "Alex", copy: { folder: { name: "Trip ideas", shared: "household" } } });
  });
  it("doesn't bounce a folder straight back after receiving it", async () => {
    const h = household();
    const alex = h.phone(ALEX, "Alex"), jamie = h.phone(Jamie, "Jamie");
    alex.local.shared = [copy()];
    await alex.sync.push({ interactive: true });
    await jamie.sync.setUp();
    jamie.local.shared = [{ ...jamie.local.merged[0].copy, folder: { ...jamie.local.merged[0].copy.folder, owner: "Alex" } }];
    expect(await jamie.sync.push()).toBe(0);
  });
  it("sends Jamie's edit back to the household", async () => {
    const h = household();
    const alex = h.phone(ALEX, "Alex"), jamie = h.phone(Jamie, "Jamie");
    alex.local.shared = [copy()];
    await alex.sync.push({ interactive: true });
    await jamie.sync.setUp();
    const edited = jamie.local.merged[0].copy;
    edited.bookmarks.push({ id: "b3", url: "https://c.com", title: "C", updated: 5, folder: FOLDER });
    jamie.local.shared = [edited];
    expect(await jamie.sync.push()).toBe(1);
    expect(await alex.sync.pull({ force: true })).toBeGreaterThan(0);
    const got = alex.local.merged.at(-1);
    expect(got.owner).toBe("Jamie");
    expect(got.copy.bookmarks.map((b) => b.id)).toContain("b3");
  });
});

describe("in the app and on the phone", () => {
  it("shares folders with the household, never one person yet", () => {
    const lib = read("ios/App/App/LivBrowserLibrary.swift");
    expect(lib).toContain('"Create, shared with household"');
    expect(lib).toContain("var folders: [LivBookmarkFolder]?"); // optional: old libraries still read
    expect(lib).toContain("func mergeShared(json: String, owner: String?)");
    const plugin = read("ios/App/App/LivBrowserPlugin.swift");
    expect(plugin).toContain('CAPPluginMethod(name: "exportShared"');
    expect(plugin).toContain('call.getString("slot") == "household"');
    expect(read("documents/ui.js")).toContain('"LiveDocs/browser-shared/v1"');
    expect(read("migrations/2026-12-10-browser-shared.sql")).toContain("require_mfa_when_enrolled");
  });
  it("News reads, signs in and checks papers with the browser's sign-ins", () => {
    const app = read("app.js");
    const uses = app.split("\n").filter((l) => !l.startsWith("import ") && l.includes("nativeArticleReader()"));
    expect(uses).toHaveLength(1); // only inside newsArticleReader
    expect(app).toContain("function newsArticleReader()");
    const reader = read("ios/App/App/ArticleReaderPlugin.swift");
    expect(reader).toContain('CAPPluginMethod(name: "useBrowserAccount"');
    expect(reader).toContain("LivBrowserStore.dataStore(account: a)");
    // The reader, the sign-in sheet and the hidden email-and-password sign-in (PaperSignInJob).
    expect((reader.match(/config\.websiteDataStore = ArticleReaderPlugin\.store\(\)/g) || []).length).toBe(3);
  });
});
