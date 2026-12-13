// Liv's Personal memory and chats, encrypted to the person's own devices
// (assistant-memory-crypto.js; decisions #15, #21, #22).
import { describe, it, expect, beforeAll } from "vitest";
import { loadSodium, sodium } from "../messaging/crypto/sodium.js";
import { deriveLivKeys, sealFact, openFact, encryptChat, decryptChat, cleanFact, recallable, sealAway, openAway } from "../assistant-memory-crypto.js";

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const VAULT = "33333333-3333-4333-8333-333333333333";
const FACT = "44444444-4444-4444-8444-444444444444";
const AT = "2026-12-05T20:00:00Z";
let vk, keys;

beforeAll(async () => {
  await loadSodium();
  vk = sodium().randombytes_buf(32);
  keys = deriveLivKeys(vk, { vaultId: VAULT, scope: "personal", keyVersion: 1 });
});

describe("keys", () => {
  it("are derived the same way every time, differ per version, and never equal the vault key", () => {
    const again = deriveLivKeys(vk, { vaultId: VAULT, scope: "personal", keyVersion: 1 });
    expect(again.boxPub).toEqual(keys.boxPub);
    expect(again.chatKey).toEqual(keys.chatKey);
    const v2 = deriveLivKeys(vk, { vaultId: VAULT, scope: "personal", keyVersion: 2 });
    expect(v2.boxPub).not.toEqual(keys.boxPub);
    expect(keys.chatKey).not.toEqual(vk);
  });
});

describe("facts (sealed boxes)", () => {
  const ctx = { factId: FACT, userId: USER, keyVersion: 1 };
  it("the server seals with the public key alone; only the device opens", () => {
    const sealed = sealFact(keys.boxPub, ctx, { text: "Prefers dinners under 40 minutes on weeknights", at: AT });
    expect(openFact(keys, sealed, ctx)).toEqual({ text: "Prefers dinners under 40 minutes on weeknights", area: null, source: "auto", at: AT });
    const stranger = deriveLivKeys(sodium().randombytes_buf(32), { vaultId: VAULT, scope: "personal", keyVersion: 1 });
    expect(() => openFact(stranger, sealed, ctx)).toThrow(/doesn't open/);
  });
  it("refuses a fact moved onto another row, person or version", () => {
    const sealed = sealFact(keys.boxPub, ctx, { text: "Banks with U.S. Bank", area: "finance", at: AT });
    expect(() => openFact(keys, sealed, { ...ctx, factId: "55555555-5555-4555-8555-555555555555" })).toThrow(/somewhere else/);
    expect(() => openFact(keys, sealed, { ...ctx, userId: OTHER })).toThrow(/somewhere else/);
    expect(() => openFact(keys, sealed, { ...ctx, keyVersion: 2 })).toThrow(/somewhere else/);
  });
  it("cleans the shape both ways", () => {
    expect(() => cleanFact({ text: "x", at: AT })).toThrow();
    expect(() => cleanFact({ text: "fine fact", area: "secrets", at: AT })).toThrow(/area/);
    expect(cleanFact({ text: "  line\none  ", at: AT, source: "nope" })).toEqual({ text: "line one", area: null, source: "auto", at: AT });
  });
  it("gates Finance / Mail / Health facts on their switches (#22)", () => {
    const facts = [{ text: "a", area: null }, { text: "b", area: "finance" }, { text: "c", area: "health" }];
    expect(recallable(facts, {}).map((f) => f.text)).toEqual(["a"]);
    expect(recallable(facts, { finance: true }).map((f) => f.text)).toEqual(["a", "b"]);
  });
});

describe("chats", () => {
  const ctx = { userId: USER, chatId: "66666666-6666-4666-8666-666666666666", keyVersion: 1 };
  it("round-trips, binds to the chat and keeps only role + content", () => {
    const wrapped = encryptChat(keys.chatKey, ctx, [{ role: "user", content: "hi", at: 1 }, { role: "system", content: "x" }, { role: "assistant", content: [{ type: "text", text: "Hello!" }] }]);
    expect(decryptChat(keys.chatKey, wrapped, ctx)).toEqual([{ role: "user", content: "hi" }, { role: "assistant", content: [{ type: "text", text: "Hello!" }] }]);
    expect(() => decryptChat(keys.chatKey, wrapped, { ...ctx, chatId: "77777777-7777-4777-8777-777777777777" })).toThrow();
  });
});

describe("post-quantum seals (PQ_MIGRATION_DESIGN.md step 3)", () => {
  const ctx = { factId: FACT, userId: USER, keyVersion: 1 };
  const pub = () => ({ boxPub: keys.boxPub, kemPub: keys.kemPub });
  it("derives a stable X-Wing key per version", () => {
    expect(keys.kemPub).toHaveLength(1216);
    expect(deriveLivKeys(vk, { vaultId: VAULT, scope: "personal", keyVersion: 1 }).kemPub).toEqual(keys.kemPub);
    expect(deriveLivKeys(vk, { vaultId: VAULT, scope: "personal", keyVersion: 2 }).kemPub).not.toEqual(keys.kemPub);
  });
  it("seals the hybrid way when given the X-Wing key; the device opens it", () => {
    const sealed = sealFact(pub(), ctx, { text: "Allergic to nothing, hates cilantro", at: AT });
    expect([sealed[0], sealed[1]]).toEqual([0x4c, 0x51]);
    expect(openFact(keys, sealed, ctx).text).toBe("Allergic to nothing, hates cilantro");
  });
  it("still opens classic (v1) facts", () => {
    const sealed = sealFact(keys.boxPub, ctx, { text: "Classic fact", at: AT });
    expect(openFact(keys, sealed, ctx).text).toBe("Classic fact");
  });
  it("a hybrid seal moved to another row, person or version doesn't open", () => {
    const sealed = sealFact(pub(), ctx, { text: "Moved fact", at: AT });
    expect(() => openFact(keys, sealed, { ...ctx, factId: "55555555-5555-4555-8555-555555555555" })).toThrow();
    expect(() => openFact(keys, sealed, { ...ctx, userId: OTHER })).toThrow();
    const stranger = deriveLivKeys(sodium().randombytes_buf(32), { vaultId: VAULT, scope: "personal", keyVersion: 1 });
    expect(() => openFact(stranger, sealed, ctx)).toThrow(/doesn't open/);
  });
  it("a hybrid seal can't be opened with the X25519 key alone", () => {
    const sealed = sealFact(pub(), ctx, { text: "Needs both halves", at: AT });
    expect(() => openFact({ boxPub: keys.boxPub, boxPriv: keys.boxPriv }, sealed, ctx)).toThrow(/doesn't open/);
  });
  it("away replies seal and open the same way", () => {
    const actx = { awayId: "away-1", userId: USER, keyVersion: 1 };
    const sealed = sealAway(pub(), actx, [{ type: "text", text: "Done" }]);
    expect([sealed[0], sealed[1]]).toEqual([0x4c, 0x51]);
    expect(openAway(keys, sealed, actx)).toEqual([{ type: "text", text: "Done" }]);
    expect(openAway(keys, sealAway(keys.boxPub, actx, [{ type: "text", text: "Old" }]), actx)).toEqual([{ type: "text", text: "Old" }]);
  });
});
