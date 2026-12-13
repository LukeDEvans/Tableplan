// Liv's memory keys from the Personal Safe (documents/liv-keys.js).
import { describe, it, expect, beforeAll } from "vitest";
import { loadSodium, sodium } from "../messaging/crypto/sodium.js";
import { toB64 } from "../messaging/crypto/bytes.js";
import { createKeystore, memoryBackend } from "../messaging/keystore.js";
import { openLivKeys } from "../documents/liv-keys.js";
import { deriveLivKeys, sealFact, openFact } from "../assistant-memory-crypto.js";
import { DOCUMENTS_DB } from "../documents/ui.js";

const USER = "11111111-1111-4111-8111-111111111111";
const SCOPE = `u-${USER}`;
const VAULT = "33333333-3333-4333-8333-333333333333";
let k1, k2;

beforeAll(async () => { await loadSodium(); k1 = sodium().randombytes_buf(32); k2 = sodium().randombytes_buf(32); });

async function storeWith(values) {
  const s = createKeystore(memoryBackend());
  for (const [k, v] of Object.entries(values)) await s.set(k, v);
  let closed = 0;
  return { open: async () => ({ store: s, close: () => { closed++; } }), closed: () => closed };
}

describe("openLivKeys", () => {
  it("derives Liv's keys for every version and closes the Safe's store", async () => {
    const st = await storeWith({ owner: USER, [`vault:${SCOPE}`]: { vaultId: VAULT, scope: SCOPE, settled: 2, floor: 1, keys: { 1: toB64(k1), 2: toB64(k2) } } });
    const out = await openLivKeys({ userId: USER, scope: SCOPE, openStore: st.open });
    expect(out.current).toBe(2);
    expect([...out.versions.keys()]).toEqual([1, 2]);
    expect(out.versions.get(2).boxPub).toEqual(deriveLivKeys(k2, { vaultId: VAULT, scope: SCOPE, keyVersion: 2 }).boxPub);
    expect(JSON.stringify(out)).not.toContain(toB64(k2)); // no vault key handed out
    expect(st.closed()).toBe(1);
    // A fact sealed by the server to the published key opens with these keys.
    const ctx = { factId: "44444444-4444-4444-8444-444444444444", userId: USER, keyVersion: 2 };
    const sealed = sealFact(out.versions.get(2).boxPub, ctx, { text: "Likes spicy food", at: "2026-12-05T20:00:00Z" });
    expect(openFact(out.versions.get(2), sealed, ctx).text).toBe("Likes spicy food");
  });

  it("refuses another account's store, a vault this device lacks, or one mid re-key — and still closes", async () => {
    let st = await storeWith({ owner: "someone-else" });
    await expect(openLivKeys({ userId: USER, scope: SCOPE, openStore: st.open })).rejects.toMatchObject({ code: "LOCKED" });
    expect(st.closed()).toBe(1);
    st = await storeWith({ owner: USER });
    await expect(openLivKeys({ userId: USER, scope: SCOPE, openStore: st.open })).rejects.toMatchObject({ code: "LOCKED" });
    st = await storeWith({ owner: USER, [`vault:${SCOPE}`]: { vaultId: VAULT, scope: SCOPE, settled: 1, keys: { 1: toB64(k1) }, rekeyPending: true } });
    await expect(openLivKeys({ userId: USER, scope: SCOPE, openStore: st.open })).rejects.toMatchObject({ code: "BEHIND" });
    await expect(openLivKeys({ userId: USER, scope: null, openStore: st.open })).rejects.toMatchObject({ code: "NO_PERSONAL" });
  });

  it("opens the same database Documents uses", async () => {
    const src = (await import("node:fs")).readFileSync(new URL("../documents/liv-keys.js", import.meta.url), "utf8");
    expect(src).toContain(`const DOCUMENTS_DB = "${DOCUMENTS_DB}"`);
  });
});
