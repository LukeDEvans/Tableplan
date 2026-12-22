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
import { generateVaultKey, createPqGrant, generateKemKey, signKemKey } from "../documents/crypto/index.js";
import { createDocumentsDatabase, pgliteTransport, USERS, GROUP } from "./documents-pglite-harness.js";

let db;
beforeAll(async () => { await loadSodium(); });
beforeEach(async () => { db = await createDocumentsDatabase(); }, 60_000);

const members = [USERS.alex, USERS.wife];
const scopeMembers = async (scope) => (scope === GROUP ? members : []);
const PERSONAL = `u-${USERS.alex}`;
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
  const b = device("alex", opts);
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
    const alex = await phone("alex");
    await alex.vaults.createVault(PERSONAL);
    await alex.vaults.createVault(GROUP);
    const her = await phone("wife");
    await her.vaults.ensureBox();
    await verify(alex, her);
    await verify(her, alex);
    const br = await linkedBrowser(alex);
    await br.vaults.ensureBox();
    await alex.vaults.grantPending(PERSONAL);
    await alex.vaults.grantPending(GROUP);
    expect(await her.vaults.open(GROUP)).toMatchObject({ state: "ready", version: 1 });
    expect(await br.vaults.open(PERSONAL)).toMatchObject({ state: "ready", version: 1 });
    expect(await keyOf(her, GROUP)).toEqual(await keyOf(alex, GROUP));
    expect(await keyOf(br, PERSONAL)).toEqual(await keyOf(alex, PERSONAL));

    expect(await count(`select count(*)::int as n from public.doc_vault_grants`)).toBe(0);
    for (const d of [alex, her, br]) expect(await pqFor(await deviceOf(d))).toBeGreaterThan(0);
    expect(await count(`select count(*)::int as n from public.doc_device_kems`)).toBe(3);

    // A rotation keeps it that way.
    await alex.vaults.rotate(GROUP);
    expect(await her.vaults.open(GROUP)).toMatchObject({ state: "ready", version: 2 });
    expect(await keyOf(her, GROUP)).toEqual(await keyOf(alex, GROUP));
    expect(await count(`select count(*)::int as n from public.doc_vault_grants`)).toBe(0);
  });
});

describe("devices set up by an older build", () => {
  async function legacyHousehold() {
    const alex = await phone("alex", { legacy: true });
    await alex.vaults.createVault(PERSONAL);
    await alex.vaults.createVault(GROUP);
    const her = await phone("wife", { legacy: true });
    await her.vaults.ensureBox();
    await verify(alex, her);
    await verify(her, alex);
    const br = await linkedBrowser(alex, { legacy: true });
    await br.vaults.ensureBox();
    await alex.vaults.grantPending(PERSONAL);
    await alex.vaults.grantPending(GROUP);
    await her.vaults.open(GROUP);
    await br.vaults.open(PERSONAL);
    await br.vaults.open(GROUP);
    expect(await count(`select count(*)::int as n from public.doc_vault_pq_grants`)).toBe(0);
    expect(await count(`select count(*)::int as n from public.doc_device_kems`)).toBe(0);
    return { alex, her, br };
  }

  // What the Safe page does on every open: open, then grantPending.
  const visit = async (d, scope) => { const r = await d.vaults.open(scope); await d.vaults.grantPending(scope); return r; };

  it("are upgraded in place: same keys, hybrid grants added, then their classic grants deleted", async () => {
    const { alex, her, br } = await legacyHousehold();
    const keys = { p: await keyOf(alex, PERSONAL), g: await keyOf(alex, GROUP) };
    for (const d of [alex, her, br]) d.build(false);

    // First visits: each device publishes its hybrid key; grantPending gives hybrid
    // grants (to the others it sees, and to itself).
    for (const [d, scopes] of [[alex, [PERSONAL, GROUP]], [her, [GROUP]], [br, [PERSONAL, GROUP]]]) for (const s of scopes) await visit(d, s);
    for (const [d, scopes] of [[alex, [PERSONAL, GROUP]], [her, [GROUP]], [br, [PERSONAL, GROUP]]]) for (const s of scopes) await visit(d, s);

    for (const d of [alex, her, br]) {
      const id = await deviceOf(d);
      expect(await pqFor(id, 1)).toBeGreaterThan(0);
      expect(await classicFor(id)).toBe(0);
    }
    expect(await keyOf(alex, PERSONAL)).toEqual(keys.p);
    expect(await keyOf(br, PERSONAL)).toEqual(keys.p);
    expect(await keyOf(her, GROUP)).toEqual(keys.g);

    // A fresh device of the partner's, after the upgrade, gets in with hybrid grants alone.
    const herLaptop = device("wife");
    const code = await herLaptop.account.startLink({ label: "Chrome" });
    await her.account.approveLink(code);
    await herLaptop.account.finishLink();
    await herLaptop.vaults.ensureBox();
    await verify(herLaptop, alex); // each device keeps its own verified list
    await alex.vaults.grantPending(GROUP);
    expect(await herLaptop.vaults.open(GROUP)).toMatchObject({ state: "ready", version: 1 });
    expect(await classicFor(await deviceOf(herLaptop))).toBe(0);
  });

  it("an older build elsewhere gets a new key only after an Allow (never a quiet classic copy), then keeps working", async () => {
    const { alex, her } = await legacyHousehold();
    alex.build(false); // The owner's phone updated; the partner's still old
    await visit(alex, GROUP);
    await alex.vaults.rotate(GROUP);
    const herDevice = await deviceOf(her);
    expect(await pqFor(herDevice, 2)).toBe(0);
    expect(await classicFor(herDevice)).toBe(1); // only her v1 grant from before
    // Her phone and the owner's (still old) browser both wait for a yes.
    expect(await alex.vaults.pendingApprovals(GROUP)).toEqual(expect.arrayContaining([expect.objectContaining({ deviceId: herDevice, reason: "older" })]));
    expect(await her.vaults.open(GROUP)).toMatchObject({ state: "waiting", version: 2 });
    await alex.vaults.grantPending(GROUP, { approve: [herDevice] });
    expect(await her.vaults.open(GROUP)).toMatchObject({ state: "ready", version: 2 });
    expect(await keyOf(her, GROUP)).toEqual(await keyOf(alex, GROUP));
  });

  it("classic grants an older build adds again are retired again, and only up to the device's own version", async () => {
    const { alex, her, br } = await legacyHousehold();
    alex.build(false);
    for (let i = 0; i < 2; i++) { await visit(alex, GROUP); await visit(alex, PERSONAL); }
    const alexDevice = await deviceOf(alex);
    expect(await classicFor(alexDevice)).toBe(0);
    // The partner's old phone re-adds a classic v1 grant for the owner's phone (as an old
    // grantPending does), and writes one at v2 ahead of the owner's phone.
    const vault = await alex.server.vault(GROUP);
    const row = (await asOwner(`select * from public.doc_vault_pq_grants where device_id = $1 limit 1`, [alexDevice])).rows[0];
    await asOwner(`insert into public.doc_vault_grants (vault_id, key_version, device_id, sealed, granter_user_id, granter_device_id, granter_sig) values ($1, 1, $2, $3, $4, $5, $6), ($1, 2, $2, $3, $4, $5, $6)`,
      [vault.id, alexDevice, "A".repeat(200), USERS.wife, await deviceOf(her), "A".repeat(86)]);
    expect(row).toBeTruthy();
    await visit(alex, GROUP);
    const left = (await asOwner(`select key_version from public.doc_vault_grants where device_id = $1 and vault_id = $2`, [alexDevice, vault.id])).rows.map((r) => r.key_version);
    expect(left).toEqual([2]);
    void br;
  });
});

describe("an updated build before the migration is applied", () => {
  it("works exactly like an older build (classic grants and recovery), then upgrades once the tables exist", async () => {
    const alex = await phone("alex", { legacy: "missing" });
    expect(await alex.vaults.createVault(PERSONAL)).toMatchObject({ state: "ready" });
    const br = await linkedBrowser(alex, { legacy: "missing" });
    await br.vaults.ensureBox();
    await alex.vaults.grantPending(PERSONAL);
    expect(await br.vaults.open(PERSONAL)).toMatchObject({ state: "ready", version: 1 });
    const { code } = await alex.vaults.newRecoveryCode([PERSONAL]);
    expect(code).toBeTruthy();
    await alex.vaults.rotate(PERSONAL);
    expect(await br.vaults.open(PERSONAL)).toMatchObject({ state: "ready", version: 2 });
    expect(await count(`select count(*)::int as n from public.doc_vault_pq_grants`)).toBe(0);

    for (const d of [alex, br]) d.build(false);
    for (let i = 0; i < 2; i++) for (const d of [alex, br]) { await d.vaults.open(PERSONAL); await d.vaults.grantPending(PERSONAL); }
    for (const d of [alex, br]) {
      expect(await pqFor(await deviceOf(d), 2)).toBeGreaterThan(0);
      expect(await classicFor(await deviceOf(d))).toBe(0);
    }
    expect(await keyOf(br, PERSONAL)).toEqual(await keyOf(alex, PERSONAL));
  });
});

describe("a server that lies", () => {
  async function household() {
    const alex = await phone("alex");
    await alex.vaults.createVault(GROUP);
    const her = await phone("wife");
    await her.vaults.ensureBox();
    await verify(alex, her);
    await verify(her, alex);
    await alex.vaults.grantPending(GROUP);
    await her.vaults.open(GROUP);
    return { alex, her };
  }

  it("dropping a device's hybrid key doesn't get it a classic grant without a yes", async () => {
    const { alex, her } = await household();
    const herDevice = await deviceOf(her);
    await asOwner(`delete from public.doc_device_kems where device_id = $1`, [herDevice]);
    await alex.vaults.rotate(GROUP);
    expect(await classicFor(herDevice)).toBe(0);
    expect(await pqFor(herDevice, 2)).toBe(0);
    expect(await alex.vaults.pendingApprovals(GROUP)).toEqual([expect.objectContaining({ deviceId: herDevice })]);
    // Her own visit republishes the key; then she's granted hybrid as usual.
    await her.vaults.ensureBox();
    await alex.vaults.grantPending(GROUP);
    expect(await pqFor(herDevice, 2)).toBe(1);
    expect(await her.vaults.open(GROUP)).toMatchObject({ state: "ready", version: 2 });
  });

  it("a hybrid key the server pairs with another device's box (or re-signs) isn't used", async () => {
    const { alex, her } = await household();
    const herDevice = await deviceOf(her);
    const alexDevice = await deviceOf(alex);
    // Replace her KEM row with a key the server chose, signed by a device key the
    // server holds (the owner's device signature for her ids doesn't verify either).
    const fake = generateKemKey();
    const alexSigner = (await alex.account.signers()).device;
    const herBox = (await her.store.get("box")).pub;
    await asOwner(`update public.doc_device_kems set kem_pub = $2, kem_sig = $3 where device_id = $1`,
      [herDevice, toB64(fake.pub), toB64(signKemKey(alexSigner, { userId: USERS.wife, deviceId: herDevice, boxPub: herBox, kemPub: fake.pub }))]);
    void alexDevice;
    await alex.vaults.rotate(GROUP);
    expect(await pqFor(herDevice, 2)).toBe(0);
    expect(await classicFor(herDevice)).toBe(0); // treated like a dropped key: waits for a yes
  });

  it("a failure reading hybrid keys (not a missing table) stops grantPending; it never falls back to classic", async () => {
    const alex = await phone("alex");
    await alex.vaults.createVault(GROUP);
    const her = await phone("wife");
    await her.vaults.ensureBox();
    await verify(alex, her);
    await verify(her, alex);
    const real = alex.server.kems;
    const flaky = createDocumentsVaults({ server: { ...alex.server, kems: async () => { const e = new Error("documents: 503 upstream"); e.status = 503; throw e; } }, store: alex.store, account: alex.account, userId: USERS.alex, scopeMembers });
    await expect(flaky.grantPending(GROUP)).rejects.toThrow(/503/);
    expect(await classicFor(await deviceOf(her))).toBe(0);
    expect(real).toBeTruthy();
    await alex.vaults.grantPending(GROUP);
    expect(await her.vaults.open(GROUP)).toMatchObject({ state: "ready", version: 1 });
  });

  it("a hybrid grant made up by the server (signed by an unknown device) is ignored", async () => {
    const { alex, her } = await household();
    await alex.vaults.rotate(GROUP);
    const herDevice = await deviceOf(her);
    await asOwner(`delete from public.doc_vault_pq_grants where device_id = $1 and key_version = 2`, [herDevice]);
    const box = await her.store.get("box");
    const vault = await alex.server.vault(GROUP);
    const g = createPqGrant({
      granter: { userId: USERS.alex, deviceId: await deviceOf(alex), device: generateDevice() }, vaultKey: generateVaultKey(),
      ctx: { vaultId: vault.id, scope: GROUP, keyVersion: 2, recipientUserId: USERS.wife, recipientDeviceId: herDevice, recipientKemPub: box.kemPub },
      removedDeviceIds: [],
    });
    await asOwner(`insert into public.doc_vault_pq_grants (vault_id, key_version, device_id, sealed, granter_user_id, granter_device_id, granter_sig) values ($1, 2, $2, $3, $4, $5, $6)`,
      [vault.id, herDevice, toB64(g.sealed), USERS.alex, g.granterDeviceId, toB64(g.sig)]);
    expect(await her.vaults.open(GROUP)).toMatchObject({ state: "waiting", version: 2 });
    expect(await alex.vaults.grantPending(GROUP)).toBe(1);
    expect(await her.vaults.open(GROUP)).toMatchObject({ state: "ready", version: 2 });
    expect(await keyOf(her, GROUP)).toEqual(await keyOf(alex, GROUP));
  });

  it("row security: a stranger can't read or write hybrid keys or grants", async () => {
    const { alex } = await household();
    const stranger = pgliteTransport(db, USERS.stranger);
    expect(await stranger.select("doc_device_kems", "select=device_id")).toEqual([]);
    expect(await stranger.select("doc_vault_pq_grants", "select=id")).toEqual([]);
    expect(await stranger.select("doc_recovery_kems", "select=user_id")).toEqual([]);
    const vault = await alex.server.vault(GROUP);
    await expect(stranger.insert("doc_vault_pq_grants", [{ vault_id: vault.id, key_version: 1, device_id: await deviceOf(alex), sealed: "A".repeat(1592), granter_user_id: USERS.stranger, granter_device_id: await deviceOf(alex), granter_sig: "A".repeat(86) }])).rejects.toThrow();
    await expect(stranger.insert("doc_recovery_kems", [{ user_id: USERS.alex, generation: 1, kem_pub: "A".repeat(1622), sig: "A".repeat(86) }])).rejects.toThrow();
  });
});

describe("finishing the upgrade (a key never sealed the old way)", () => {
  it("is offered only once every device has a hybrid grant and the code is hybrid; it rotates once", async () => {
    const alex = await phone("alex", { legacy: true });
    await alex.vaults.createVault(PERSONAL);
    const br = await linkedBrowser(alex, { legacy: true });
    await br.vaults.ensureBox();
    await alex.vaults.grantPending(PERSONAL);
    await br.vaults.open(PERSONAL);
    await alex.vaults.newRecoveryCode([PERSONAL]);
    alex.build(false);
    const visit = async (d) => { await d.vaults.open(PERSONAL); await d.vaults.grantPending(PERSONAL); };
    await visit(alex);
    expect(await alex.vaults.pqUpgradeStatus(PERSONAL)).toMatchObject({ state: "devices", devices: [expect.objectContaining({ deviceId: await deviceOf(br) })] });
    await expect(alex.vaults.finishPqUpgrade(PERSONAL)).rejects.toMatchObject({ code: "NOT_READY" });
    br.build(false);
    await visit(br); await visit(alex);
    expect(await alex.vaults.pqUpgradeStatus(PERSONAL)).toMatchObject({ state: "code" });
    await alex.vaults.newRecoveryCode([PERSONAL]);
    expect(await alex.vaults.pqUpgradeStatus(PERSONAL)).toMatchObject({ state: "ready", version: 1 });
    expect(await br.vaults.pqUpgradeStatus(PERSONAL)).toMatchObject({ state: "n/a" }); // only the phone

    const k1 = await keyOf(alex, PERSONAL);
    expect(await alex.vaults.finishPqUpgrade(PERSONAL)).toMatchObject({ version: 2 });
    expect(await alex.vaults.pqUpgradeStatus(PERSONAL)).toMatchObject({ state: "done" });
    const vault = await alex.server.vault(PERSONAL);
    expect(await count(`select count(*)::int as n from public.doc_vault_grants where vault_id = $1 and key_version = 2`, [vault.id])).toBe(0);
    expect(await count(`select count(*)::int as n from public.doc_recovery_wraps where vault_id = $1 and kind = 'sealed' and key_version = 2`, [vault.id])).toBe(0);
    expect(await br.vaults.open(PERSONAL)).toMatchObject({ state: "ready", version: 2 });
    expect(await keyOf(br, PERSONAL)).not.toEqual(k1);
    expect(await keyOf(br, PERSONAL)).toEqual(await keyOf(alex, PERSONAL));
  });
});

describe("the recovery sheet", () => {
  it("a code from before hybrid keys asks for a new one; the new one seals to the hybrid key, and restore uses it", async () => {
    const alex = await phone("alex", { legacy: true });
    await alex.vaults.createVault(PERSONAL);
    const { code: oldCode } = await alex.vaults.newRecoveryCode([PERSONAL]);
    alex.build(false);
    await alex.vaults.open(PERSONAL);
    expect(await alex.vaults.needsPqCode()).toBe(true);
    // Until then, a rotation is still sealed to the classic recovery key (the old code works).
    await alex.vaults.rotate(PERSONAL);
    expect(await count(`select count(*)::int as n from public.doc_recovery_wraps where kind = 'sealed' and key_version = 2`)).toBe(1);
    expect(await count(`select count(*)::int as n from public.doc_recovery_pq_wraps`)).toBe(0);

    const { code } = await alex.vaults.newRecoveryCode([PERSONAL]);
    expect(code).not.toBe(oldCode);
    expect(await alex.vaults.needsPqCode()).toBe(false);
    expect(await count(`select count(*)::int as n from public.doc_recovery_wraps where kind = 'sealed'`)).toBe(0);
    await alex.vaults.rotate(PERSONAL); // v3, sealed to the hybrid recovery key
    expect(await count(`select count(*)::int as n from public.doc_recovery_pq_wraps where key_version = 3`)).toBe(1);
    expect(await count(`select count(*)::int as n from public.doc_recovery_wraps where kind = 'sealed'`)).toBe(0);
    const k3 = await keyOf(alex, PERSONAL);

    const fresh = device("alex");
    await fresh.account.setupPhone({ replaceExisting: true });
    const out = await fresh.vaults.restore(code, [PERSONAL]);
    expect(out.results).toEqual([expect.objectContaining({ scope: PERSONAL, state: "restored", version: 3 })]);
    expect((await fresh.vaults.keysFor(PERSONAL)).keys.get(3)).toEqual(k3);
    // The restore printed another code; old hybrid wraps were cleared with it.
    expect(await count(`select count(*)::int as n from public.doc_recovery_pq_wraps where key_version = 3`)).toBe(0);
  });

  it("a hybrid recovery key from another generation or not signed by the identity isn't sealed to", async () => {
    const alex = await phone("alex");
    await alex.vaults.createVault(PERSONAL);
    await alex.vaults.newRecoveryCode([PERSONAL]);
    await asOwner(`update public.doc_recovery_kems set sig = $1`, ["A".repeat(86)]);
    expect(await alex.vaults.needsPqCode()).toBe(true);
    await alex.vaults.rotate(PERSONAL);
    expect(await count(`select count(*)::int as n from public.doc_recovery_pq_wraps`)).toBe(0);
    expect(await count(`select count(*)::int as n from public.doc_recovery_wraps where kind = 'sealed' and key_version = 2`)).toBe(1);
  });
});
