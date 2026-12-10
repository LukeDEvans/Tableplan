// Hybrid (post-quantum) vault keys across devices (documents/vaults.js,
// PQ_MIGRATION_DESIGN.md), end to end against Postgres with the real migrations and
// row security: new devices get hybrid grants only, devices set up by an older build
// are upgraded and their classic grants retired, a server can't quietly downgrade a
// device, forged hybrid grants are ignored, and the recovery sheet moves to a hybrid
// key with the next code.

import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { loadSodium } from "../messaging/crypto/sodium.js";
import { createMessagingServer } from "../messaging/server.js";
import { createKeystore, memoryBackend } from "../messaging/keystore.js";
import { createMessagingAccount } from "../messaging/account.js";
import { toB64 } from "../messaging/crypto/bytes.js";
import { generateDevice } from "../messaging/crypto/keys.js";
import { createDocumentsServer } from "../documents/server.js";
import { createDocumentsVaults } from "../documents/vaults.js";
import { generateVaultKey, createPqGrant } from "../documents/crypto/index.js";
import { createDocumentsDatabase, pgliteTransport, USERS, GROUP } from "./documents-pglite-harness.js";

let db;
beforeAll(async () => { await loadSodium(); });
beforeEach(async () => { db = await createDocumentsDatabase(); }, 60_000);

const members = [USERS.luke, USERS.wife];
const scopeMembers = async (scope) => (scope === GROUP ? members : []);
const PERSONAL = `u-${USERS.luke}`;
const asOwner = (sql, params = []) => db.query(sql, params);
const count = async (sql, params = []) => Number((await asOwner(sql, params)).rows[0].n);

// The Documents server as an app build from before hybrid keys saw it.
const PQ_METHODS = ["kems", "removeKem", "addKem", "myPqGrants", "pqGrantsAt", "addPqGrants", "removeClassicGrants",
  "recoveryKem", "addRecoveryKem", "replaceRecoveryKem", "recoveryPqWraps", "addRecoveryPqWrap", "removeRecoveryPqWraps", "removeClassicSealedWraps"];
// …and as an updated build sees a database where the hybrid tables don't exist yet.
function missingTablesServer(server) {
  const out = { ...server };
  for (const m of PQ_METHODS) out[m] = async () => { throw new Error("documents: 404 relation does not exist"); };
  return out;
}
function legacyServer(server) {
  const out = { ...server };
  for (const m of PQ_METHODS) delete out[m];
  return out;
}

// A device whose app can be "updated": same keystores and messaging account, new code.
function device(userKey, { legacy = false } = {}) {
  const userId = USERS[userKey];
  const transport = pgliteTransport(db, userId);
  const account = createMessagingAccount({ server: createMessagingServer(transport), store: createKeystore(memoryBackend()), userId });
  const fullServer = createDocumentsServer(transport);
  const store = createKeystore(memoryBackend());
  const d = { userId, account, store, server: fullServer };
  d.build = (isLegacy) => {
    const server = isLegacy === "missing" ? missingTablesServer(fullServer) : isLegacy ? legacyServer(fullServer) : fullServer;
    d.vaults = createDocumentsVaults({ server, store, account, userId, scopeMembers });
    return d;
  };
  return d.build(legacy);
}

async function phone(userKey, opts) {
  const d = device(userKey, opts);
  await d.account.setupPhone();
  return d;
}

async function linkedBrowser(ph, opts) {
  const b = device("luke", opts);
  const code = await b.account.startLink({ label: "Chrome" });
  await ph.account.approveLink(code);
  await b.account.finishLink();
  return b;
}

async function verify(a, b) {
  await a.account.resolveDevices([b.userId]);
  await a.account.markVerified(b.userId);
}

const keyOf = async (d, scope) => (await d.vaults.keysFor(scope)).key;
const deviceOf = async (d) => (await d.account.me()).deviceId;
const classicFor = (deviceId) => count(`select count(*)::int as n from public.doc_vault_grants where device_id = $1`, [deviceId]);
const pqFor = (deviceId, v) => count(`select count(*)::int as n from public.doc_vault_pq_grants where device_id = $1${v ? ` and key_version = ${v}` : ""}`, [deviceId]);

describe("new devices", () => {
  it("get hybrid grants only, publish a hybrid key, and open their vaults", async () => {
    const luke = await phone("luke");
    await luke.vaults.createVault(PERSONAL);
    await luke.vaults.createVault(GROUP);
    const her = await phone("wife");
    await her.vaults.ensureBox();
    await verify(luke, her);
    await verify(her, luke);
    const br = await linkedBrowser(luke);
    await br.vaults.ensureBox();
    await luke.vaults.grantPending(PERSONAL);
    await luke.vaults.grantPending(GROUP);
    expect(await her.vaults.open(GROUP)).toMatchObject({ state: "ready", version: 1 });
    expect(await br.vaults.open(PERSONAL)).toMatchObject({ state: "ready", version: 1 });
    expect(await keyOf(her, GROUP)).toEqual(await keyOf(luke, GROUP));
    expect(await keyOf(br, PERSONAL)).toEqual(await keyOf(luke, PERSONAL));

    expect(await count(`select count(*)::int as n from public.doc_vault_grants`)).toBe(0);
    for (const d of [luke, her, br]) expect(await pqFor(await deviceOf(d))).toBeGreaterThan(0);
    expect(await count(`select count(*)::int as n from public.doc_device_kems`)).toBe(3);

    // A rotation keeps it that way.
    await luke.vaults.rotate(GROUP);
    expect(await her.vaults.open(GROUP)).toMatchObject({ state: "ready", version: 2 });
    expect(await keyOf(her, GROUP)).toEqual(await keyOf(luke, GROUP));
    expect(await count(`select count(*)::int as n from public.doc_vault_grants`)).toBe(0);
  });
});

describe("devices set up by an older build", () => {
  async function legacyHousehold() {
    const luke = await phone("luke", { legacy: true });
    await luke.vaults.createVault(PERSONAL);
    await luke.vaults.createVault(GROUP);
    const her = await phone("wife", { legacy: true });
    await her.vaults.ensureBox();
    await verify(luke, her);
    await verify(her, luke);
    const br = await linkedBrowser(luke, { legacy: true });
    await br.vaults.ensureBox();
    await luke.vaults.grantPending(PERSONAL);
    await luke.vaults.grantPending(GROUP);
    await her.vaults.open(GROUP);
    await br.vaults.open(PERSONAL);
    await br.vaults.open(GROUP);
    expect(await count(`select count(*)::int as n from public.doc_vault_pq_grants`)).toBe(0);
    expect(await count(`select count(*)::int as n from public.doc_device_kems`)).toBe(0);
    return { luke, her, br };
  }

  // What the Safe page does on every open: open, then grantPending.
  const visit = async (d, scope) => { const r = await d.vaults.open(scope); await d.vaults.grantPending(scope); return r; };

  it("are upgraded in place: same keys, hybrid grants added, then their classic grants deleted", async () => {
    const { luke, her, br } = await legacyHousehold();
    const keys = { p: await keyOf(luke, PERSONAL), g: await keyOf(luke, GROUP) };
    for (const d of [luke, her, br]) d.build(false);

    // First visits: each device publishes its hybrid key; grantPending gives hybrid
    // grants (to the others it sees, and to itself).
    for (const [d, scopes] of [[luke, [PERSONAL, GROUP]], [her, [GROUP]], [br, [PERSONAL, GROUP]]]) for (const s of scopes) await visit(d, s);
    for (const [d, scopes] of [[luke, [PERSONAL, GROUP]], [her, [GROUP]], [br, [PERSONAL, GROUP]]]) for (const s of scopes) await visit(d, s);

    for (const d of [luke, her, br]) {
      const id = await deviceOf(d);
      expect(await pqFor(id, 1)).toBeGreaterThan(0);
      expect(await classicFor(id)).toBe(0);
    }
    expect(await keyOf(luke, PERSONAL)).toEqual(keys.p);
    expect(await keyOf(br, PERSONAL)).toEqual(keys.p);
    expect(await keyOf(her, GROUP)).toEqual(keys.g);

    // A fresh device of Marijane's, after the upgrade, gets in with hybrid grants alone.
    const herLaptop = device("wife");
    const code = await herLaptop.account.startLink({ label: "Chrome" });
    await her.account.approveLink(code);
    await herLaptop.account.finishLink();
    await herLaptop.vaults.ensureBox();
    await verify(herLaptop, luke); // each device keeps its own verified list
    await luke.vaults.grantPending(GROUP);
    expect(await herLaptop.vaults.open(GROUP)).toMatchObject({ state: "ready", version: 1 });
    expect(await classicFor(await deviceOf(herLaptop))).toBe(0);
  });

  it("an older build still running elsewhere keeps working: it opens classic grants, and gets them for itself", async () => {
    const { luke, her } = await legacyHousehold();
    luke.build(false); // Luke's phone updated; Marijane's still old
    await visit(luke, GROUP);
    await luke.vaults.rotate(GROUP);
    expect(await pqFor(await deviceOf(her), 2)).toBe(0);
    expect(await her.vaults.open(GROUP)).toMatchObject({ state: "ready", version: 2 });
    expect(await keyOf(her, GROUP)).toEqual(await keyOf(luke, GROUP));
  });
});

describe("an updated build before the migration is applied", () => {
  it("works exactly like an older build (classic grants and recovery), then upgrades once the tables exist", async () => {
    const luke = await phone("luke", { legacy: "missing" });
    expect(await luke.vaults.createVault(PERSONAL)).toMatchObject({ state: "ready" });
    const br = await linkedBrowser(luke, { legacy: "missing" });
    await br.vaults.ensureBox();
    await luke.vaults.grantPending(PERSONAL);
    expect(await br.vaults.open(PERSONAL)).toMatchObject({ state: "ready", version: 1 });
    const { code } = await luke.vaults.newRecoveryCode([PERSONAL]);
    expect(code).toBeTruthy();
    await luke.vaults.rotate(PERSONAL);
    expect(await br.vaults.open(PERSONAL)).toMatchObject({ state: "ready", version: 2 });
    expect(await count(`select count(*)::int as n from public.doc_vault_pq_grants`)).toBe(0);

    for (const d of [luke, br]) d.build(false);
    for (let i = 0; i < 2; i++) for (const d of [luke, br]) { await d.vaults.open(PERSONAL); await d.vaults.grantPending(PERSONAL); }
    for (const d of [luke, br]) {
      expect(await pqFor(await deviceOf(d), 2)).toBeGreaterThan(0);
      expect(await classicFor(await deviceOf(d))).toBe(0);
    }
    expect(await keyOf(br, PERSONAL)).toEqual(await keyOf(luke, PERSONAL));
  });
});

describe("a server that lies", () => {
  async function household() {
    const luke = await phone("luke");
    await luke.vaults.createVault(GROUP);
    const her = await phone("wife");
    await her.vaults.ensureBox();
    await verify(luke, her);
    await verify(her, luke);
    await luke.vaults.grantPending(GROUP);
    await her.vaults.open(GROUP);
    return { luke, her };
  }

  it("dropping a device's hybrid key doesn't get it a classic grant without a yes", async () => {
    const { luke, her } = await household();
    const herDevice = await deviceOf(her);
    await asOwner(`delete from public.doc_device_kems where device_id = $1`, [herDevice]);
    await luke.vaults.rotate(GROUP);
    expect(await classicFor(herDevice)).toBe(0);
    expect(await pqFor(herDevice, 2)).toBe(0);
    expect(await luke.vaults.pendingApprovals(GROUP)).toEqual([expect.objectContaining({ deviceId: herDevice })]);
    // Her own visit republishes the key; then she's granted hybrid as usual.
    await her.vaults.ensureBox();
    await luke.vaults.grantPending(GROUP);
    expect(await pqFor(herDevice, 2)).toBe(1);
    expect(await her.vaults.open(GROUP)).toMatchObject({ state: "ready", version: 2 });
  });

  it("a hybrid key the server pairs with another device's box (or re-signs) isn't used", async () => {
    const { luke, her } = await household();
    const herDevice = await deviceOf(her);
    const lukeDevice = await deviceOf(luke);
    // Swap her KEM row for Luke's public key (signature then doesn't verify).
    const lukeKem = (await asOwner(`select kem_pub from public.doc_device_kems where device_id = $1`, [lukeDevice])).rows[0].kem_pub;
    await asOwner(`update public.doc_device_kems set kem_pub = $2 where device_id = $1`, [herDevice, lukeKem.slice(0, -1) + (lukeKem.endsWith("A") ? "B" : "A")]);
    await luke.vaults.rotate(GROUP);
    expect(await pqFor(herDevice, 2)).toBe(0);
    expect(await classicFor(herDevice)).toBe(0); // treated like a dropped key: waits for a yes
  });

  it("a hybrid grant made up by the server (signed by an unknown device) is ignored", async () => {
    const { luke, her } = await household();
    await luke.vaults.rotate(GROUP);
    const herDevice = await deviceOf(her);
    await asOwner(`delete from public.doc_vault_pq_grants where device_id = $1 and key_version = 2`, [herDevice]);
    const box = await her.store.get("box");
    const vault = await luke.server.vault(GROUP);
    const g = createPqGrant({
      granter: { userId: USERS.luke, deviceId: await deviceOf(luke), device: generateDevice() }, vaultKey: generateVaultKey(),
      ctx: { vaultId: vault.id, scope: GROUP, keyVersion: 2, recipientUserId: USERS.wife, recipientDeviceId: herDevice, recipientKemPub: box.kemPub },
      removedDeviceIds: [],
    });
    await asOwner(`insert into public.doc_vault_pq_grants (vault_id, key_version, device_id, sealed, granter_user_id, granter_device_id, granter_sig) values ($1, 2, $2, $3, $4, $5, $6)`,
      [vault.id, herDevice, toB64(g.sealed), USERS.luke, g.granterDeviceId, toB64(g.sig)]);
    expect(await her.vaults.open(GROUP)).toMatchObject({ state: "waiting", version: 2 });
    expect(await luke.vaults.grantPending(GROUP)).toBe(1);
    expect(await her.vaults.open(GROUP)).toMatchObject({ state: "ready", version: 2 });
    expect(await keyOf(her, GROUP)).toEqual(await keyOf(luke, GROUP));
  });

  it("row security: a stranger can't read or write hybrid keys or grants", async () => {
    const { luke } = await household();
    const stranger = pgliteTransport(db, USERS.stranger);
    expect(await stranger.select("doc_device_kems", "select=device_id")).toEqual([]);
    expect(await stranger.select("doc_vault_pq_grants", "select=id")).toEqual([]);
    expect(await stranger.select("doc_recovery_kems", "select=user_id")).toEqual([]);
    const vault = await luke.server.vault(GROUP);
    await expect(stranger.insert("doc_vault_pq_grants", [{ vault_id: vault.id, key_version: 1, device_id: await deviceOf(luke), sealed: "A".repeat(1592), granter_user_id: USERS.stranger, granter_device_id: await deviceOf(luke), granter_sig: "A".repeat(86) }])).rejects.toThrow();
    await expect(stranger.insert("doc_recovery_kems", [{ user_id: USERS.luke, generation: 1, kem_pub: "A".repeat(1622), sig: "A".repeat(86) }])).rejects.toThrow();
  });
});

describe("the recovery sheet", () => {
  it("a code from before hybrid keys asks for a new one; the new one seals to the hybrid key, and restore uses it", async () => {
    const luke = await phone("luke", { legacy: true });
    await luke.vaults.createVault(PERSONAL);
    const { code: oldCode } = await luke.vaults.newRecoveryCode([PERSONAL]);
    luke.build(false);
    await luke.vaults.open(PERSONAL);
    expect(await luke.vaults.needsPqCode()).toBe(true);
    // Until then, a rotation is still sealed to the classic recovery key (the old code works).
    await luke.vaults.rotate(PERSONAL);
    expect(await count(`select count(*)::int as n from public.doc_recovery_wraps where kind = 'sealed' and key_version = 2`)).toBe(1);
    expect(await count(`select count(*)::int as n from public.doc_recovery_pq_wraps`)).toBe(0);

    const { code } = await luke.vaults.newRecoveryCode([PERSONAL]);
    expect(code).not.toBe(oldCode);
    expect(await luke.vaults.needsPqCode()).toBe(false);
    expect(await count(`select count(*)::int as n from public.doc_recovery_wraps where kind = 'sealed'`)).toBe(0);
    await luke.vaults.rotate(PERSONAL); // v3, sealed to the hybrid recovery key
    expect(await count(`select count(*)::int as n from public.doc_recovery_pq_wraps where key_version = 3`)).toBe(1);
    expect(await count(`select count(*)::int as n from public.doc_recovery_wraps where kind = 'sealed'`)).toBe(0);
    const k3 = await keyOf(luke, PERSONAL);

    const fresh = device("luke");
    await fresh.account.setupPhone({ replaceExisting: true });
    const out = await fresh.vaults.restore(code, [PERSONAL]);
    expect(out.results).toEqual([expect.objectContaining({ scope: PERSONAL, state: "restored", version: 3 })]);
    expect((await fresh.vaults.keysFor(PERSONAL)).keys.get(3)).toEqual(k3);
    // The restore printed another code; old hybrid wraps were cleared with it.
    expect(await count(`select count(*)::int as n from public.doc_recovery_pq_wraps where key_version = 3`)).toBe(0);
  });

  it("a hybrid recovery key from another generation or not signed by the identity isn't sealed to", async () => {
    const luke = await phone("luke");
    await luke.vaults.createVault(PERSONAL);
    await luke.vaults.newRecoveryCode([PERSONAL]);
    await asOwner(`update public.doc_recovery_kems set sig = $1`, ["A".repeat(86)]);
    expect(await luke.vaults.needsPqCode()).toBe(true);
    await luke.vaults.rotate(PERSONAL);
    expect(await count(`select count(*)::int as n from public.doc_recovery_pq_wraps`)).toBe(0);
    expect(await count(`select count(*)::int as n from public.doc_recovery_wraps where kind = 'sealed' and key_version = 2`)).toBe(1);
  });
});
