// Liv's memory in the app (assistant-memory.js), against a fake REST layer.
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { loadSodium, sodium } from "../messaging/crypto/sodium.js";
import { toB64 } from "../messaging/crypto/bytes.js";
import { deriveLivKeys, sealFact } from "../assistant-memory-crypto.js";
import { createLivMemory, memoryBlock as recallBlock, MEMORY_TOOLS } from "../assistant-memory.js";
import { classifyTool } from "../assistant-tool-layer.js";

const USER = "11111111-1111-4111-8111-111111111111";
const GROUP = "77777777-4c11-4b20-a1b4-777777777777";
const VAULT = "33333333-3333-4333-8333-333333333333";
let vk, tables, ids, unlockCalls;

function fakeRest() {
  const pick = (path) => path.split("?")[0];
  const q = (path) => new URLSearchParams(path.split("?")[1] || "");
  const eq = (v) => v?.replace(/^eq\./, "");
  return {
    async get(path) {
      const t = tables[pick(path)] || [];
      const p = q(path);
      return t.filter((r) => (!p.get("user_id") || r.user_id === eq(p.get("user_id"))) && (!p.get("group_id") || r.group_id === eq(p.get("group_id"))) && (!p.get("id") || r.id === eq(p.get("id"))))
        .sort((a, b) => (p.get("order")?.startsWith("key_version.desc") ? b.key_version - a.key_version : 0));
    },
    async post(path, row) { const t = (tables[pick(path)] ||= []); const r = { id: row.id || `h${t.length + 1}`, created_at: "2026-12-05T21:00:00Z", ...row }; t.push(r); return [r]; },
    async patch(path, patch) { const id = eq(q(path).get("id")); const r = (tables[pick(path)] || []).find((x) => x.id === id); if (r) Object.assign(r, patch); return []; },
    async del(path) { const id = eq(q(path).get("id")); tables[pick(path)] = (tables[pick(path)] || []).filter((x) => x.id !== id); return []; },
    async upsert(path, row) { const t = (tables[pick(path)] ||= []); const i = t.findIndex((x) => x.id === row.id); if (i >= 0) t[i] = row; else t.push(row); return []; },
  };
}

function keysFor(version = 1) {
  return { userId: USER, scope: `u-${USER}`, vaultId: VAULT, current: version, versions: new Map([[version, deriveLivKeys(vk, { vaultId: VAULT, scope: `u-${USER}`, keyVersion: version })]]) };
}

function memory({ admin = true, unlock = async () => { unlockCalls++; return keysFor(); } } = {}) {
  let n = 0;
  return createLivMemory({
    rest: fakeRest(), userId: USER, groupId: () => GROUP, isHouseholdAdmin: () => admin, unlockKeys: unlock,
    newId: () => `aaaaaaaa-0000-4000-8000-${String(++n + ids).padStart(12, "0")}`, now: () => new Date("2026-12-05T21:00:00Z"),
  });
}

beforeAll(async () => { await loadSodium(); vk = sodium().randombytes_buf(32); });
beforeEach(() => { tables = {}; ids = 0; unlockCalls = 0; });

describe("unlocking", () => {
  it("asks once per app session and publishes the public key", async () => {
    const m = memory();
    await m.unlock(); await m.unlock(); await m.load();
    expect(unlockCalls).toBe(1);
    expect(tables.assistant_liv_keys).toEqual([expect.objectContaining({ user_id: USER, key_version: 1, box_pub: toB64(keysFor().versions.get(1).boxPub) })]);
  });
  it("a cancelled Face ID leaves memory locked but can be tried again", async () => {
    let tries = 0;
    const m = memory({ unlock: async () => { tries++; if (tries === 1) throw new Error("cancel"); return keysFor(); } });
    expect(await m.unlock()).toBe(null);
    expect(m.unlocked).toBe(false);
    expect((await m.load()).personal).toEqual([]); // no prompt from a plain load
    expect(tries).toBe(1);
    expect(await m.unlock()).not.toBe(null);
  });
  it("publishes the hybrid (post-quantum) key once, and seals new facts with it", async () => {
    const m = memory();
    await m.unlock(); await m.unlock();
    expect(tables.assistant_liv_kems).toEqual([expect.objectContaining({ user_id: USER, key_version: 1, kem_pub: toB64(keysFor().versions.get(1).kemPub) })]);
    await m.addPersonal("Alex takes his coffee black", { source: "told" });
    const raw = tables.assistant_memory_personal[0].sealed;
    expect(Buffer.from(raw, "base64").subarray(0, 2).toString()).toBe("LQ"); // v2 seal
    const again = memory();
    expect((await again.load({ prompt: true })).personal.map((f) => f.text)).toEqual(["Alex takes his coffee black"]);
  });
  it("warns when the published hybrid key isn't ours", async () => {
    tables.assistant_liv_keys = [{ user_id: USER, key_version: 1, box_pub: toB64(keysFor().versions.get(1).boxPub) }];
    tables.assistant_liv_kems = [{ user_id: USER, key_version: 1, kem_pub: toB64(sodium().randombytes_buf(1216)) }];
    const m = memory();
    await m.unlock();
    expect(m.warning).toMatch(/doesn't match your Safe/);
    expect(tables.assistant_liv_kems).toHaveLength(1);
  });
  it("warns, and doesn't overwrite, when the published key isn't ours", async () => {
    tables.assistant_liv_keys = [{ user_id: USER, key_version: 1, box_pub: toB64(sodium().randombytes_buf(32)) }];
    const m = memory();
    await m.unlock();
    expect(m.warning).toMatch(/doesn't match your Safe/);
    expect(tables.assistant_liv_keys).toHaveLength(1);
  });
});

describe("facts", () => {
  it("saves Personal facts sealed (no plain text on the server) and reads them back", async () => {
    const m = memory();
    await m.addPersonal("Alex takes his coffee black", { source: "told" });
    expect(JSON.stringify(tables.assistant_memory_personal)).not.toMatch(/coffee/);
    const again = memory();
    tables.assistant_liv_keys = tables.assistant_liv_keys || [];
    const { personal } = await again.load({ prompt: true });
    expect(personal.map((f) => f.text)).toEqual(["Alex takes his coffee black"]);
  });
  it("opens facts the server's memory pass sealed with only the public key", async () => {
    const id = "bbbbbbbb-0000-4000-8000-000000000001";
    const sealed = sealFact(keysFor().versions.get(1).boxPub, { factId: id, userId: USER, keyVersion: 1 }, { text: "Prefers Aldi for staples", at: "2026-12-05T20:00:00Z" });
    tables.assistant_memory_personal = [{ id, user_id: USER, key_version: 1, sealed: toB64(sealed) }];
    const m = memory();
    expect((await m.load({ prompt: true })).personal[0]).toMatchObject({ text: "Prefers Aldi for staples", source: "auto" });
  });
  it("edits, forgets and matches", async () => {
    const m = memory();
    const { fact } = await m.addPersonal("Off work on Fridays");
    await m.editPersonal(fact.id, "Off work on Fridays and Mondays");
    expect((await memory().load({ prompt: true })).personal[0].text).toBe("Off work on Fridays and Mondays");
    expect(m.matching("forget the fridays thing")[0].fact.id).toBe(fact.id);
    await m.forgetPersonal(fact.id);
    expect(tables.assistant_memory_personal).toEqual([]);
  });
  it("only the household admin changes Household memory (#14)", async () => {
    expect((await memory({ admin: false }).addHousehold("Dinner is at 6")).ok).toBe(false);
    const m = memory();
    await m.addHousehold("Dinner is at 6");
    expect((await memory({ admin: false }).load()).household.map((f) => f.text)).toEqual(["Dinner is at 6"]);
  });
});

describe("recall and chats", () => {
  it("recalls area facts only with their switch on (#22)", () => {
    const facts = { personal: [{ text: "Coffee black" }, { text: "Banks with SoFi", area: "finance" }], household: [{ text: "Dinner at 6" }] };
    expect(recallBlock(facts, {})).toMatch(/Coffee black[\s\S]*Dinner at 6/);
    expect(recallBlock(facts, {})).not.toMatch(/SoFi/);
    expect(recallBlock(facts, { finance: true })).toMatch(/SoFi/);
    expect(recallBlock({}, {})).toBe("");
  });
  it("syncs the chat encrypted, across devices", async () => {
    const phone = memory();
    await phone.unlock();
    await phone.saveChat([{ role: "user", content: "what's for dinner?" }, { role: "assistant", content: "Tacos!" }]);
    expect(tables.assistant_chats[0].enc).not.toMatch(/Tacos/);
    const laptop = memory();
    await laptop.unlock();
    expect((await laptop.loadChat()).messages.at(-1)).toEqual({ role: "assistant", content: "Tacos!" });
  });
  it("memory tools run on the device", () => {
    for (const t of MEMORY_TOOLS) expect(classifyTool(t.name, {})).toBe("device");
  });
});
