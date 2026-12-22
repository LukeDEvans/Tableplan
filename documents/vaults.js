// Vault keys on this device (DOCUMENTS_DESIGN.md §3, §19): creating a vault,
// receiving its key, handing it to other devices, rotating it when a device is
// removed, and the printed recovery code.
//
// Builds on the messaging account (messaging/account.js): its devices, certificates
// verified against PINNED identities (resolveDevices), and its signing keys
// (signers()). Nothing the server says is taken on trust:
//
// WHO IS TRUSTED. Me, and other people whose pinned identity I have VERIFIED (the
// safety-number scan) and which hasn't changed since. A member list from the server
// can't add anyone: an unverified or changed person gets no grant from this device,
// and their grants and statements are ignored. (requireVerified is turned off only
// in tests.)
//
// VERSIONS. A vault's version is what identity-signed "settled" statements from
// trusted people prove — never the server's key_version, which is only a hint.
//   floor   = highest proven version: rows below it are never shown;
//   settled = highest version this device holds the key for.
// If floor > settled, the device waits for a grant at the floor (old rows hidden).
// A statement can't make a device delete its keys unless it's MY identity's.
//
// REMOVALS are per signer: a statement by person S removes only S's devices
// ("S:device" entries), so one member can't cut off the other's devices.
//
// GRANTS. Opened only at a proven version, only from a trusted person's certified
// device that isn't removed. Anyone with write access can add rows (tables have
// surrogate keys), so every check looks for a row that VERIFIES, never just one
// that exists.
//
// What needs the person's IDENTITY (the phone): creating a vault, rotating it, the
// recovery code. Any trusted device holding a vault can grant it.
//
// POST-QUANTUM (PQ_MIGRATION_DESIGN.md, the owner 2026-12-09). Every device also has a
// hybrid X-Wing key (ML-KEM-768 + X25519), published next to its box key and signed
// by the device. A device with a valid hybrid key is given vault keys only by hybrid
// grants (doc_vault_pq_grants); once it has opened one at its version it deletes its
// own classic grants. A device that once showed a hybrid key and now shows none (the
// server dropped the row) isn't given a classic grant without a yes. Older builds
// still read and write the classic tables, so they keep working during the switch.
// The recovery sheet gets a hybrid key too, published with each new code.
//
// Store (its own keystore):
//   box                this device's box key pair, plus its hybrid key (kemSeed, kemPub)
//   vault:<scope>      { vaultId, scope, settled, floor, removed: ["user:device"], keys: { v: key } }
//   rotation:<scope>   a rotation in progress (resumed if interrupted)
//   recoveryGen        highest recovery generation seen for this person
//   sealed:<vault>:<v> this device already sealed version v to the recovery key

import { toB64, fromB64, equalBytes } from "../messaging/crypto/bytes.js";
import {
  generateVaultKey, rotateVault, unlockKeyring, unwrapFileKey, wrapFileKey, decryptFolderName, encryptFolderName,
  deriveLoginsKey, encryptLogin, decryptLogin,
  generateBoxKey, signBoxKey, verifyBoxKey, createGrant, openGrant, verifyGrantSignature,
  generateKemKey, kemPubFromSeed, signKemKey, verifyKemKey, createPqGrant, openPqGrant, verifyPqGrantSignature,
  sealToRecoveryPq, signRecoveryKem, verifyRecoveryKem,
  signVaultSettled, verifyVaultSettled, signRecoveryPub, verifyRecoveryPub,
  generateRecoveryCode, deriveRecoveryKeys, wrapAnchor, sealToRecovery, restoreVaultKey,
  newRecoveryParams, encodeRecoveryParams, decodeRecoveryParams,
} from "./crypto/index.js";

export class DocumentsError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const personalScope = (userId) => `u-${userId}`;
const PERSONAL_RE = /^u-([0-9a-f-]{36})$/i;
const entry = (user, device) => `${user}:${device}`;

// scopeMembers(scope) → user ids who may hold a Household scope (from the app; only
// a hint — see WHO IS TRUSTED). Personal scopes belong to exactly one person.
export function createDocumentsVaults({ server, store, account, userId, scopeMembers, requireVerified = true, newId = () => crypto.randomUUID() }) {
  const membersOf = async (scope) => {
    const m = PERSONAL_RE.exec(scope);
    return m ? [m[1].toLowerCase()] : [...new Set(await scopeMembers(scope))];
  };

  const signers = () => account.signers();

  // ---- trust -------------------------------------------------------------------------------

  // The TRUSTED among userIds: { people: { uid: person }, devices: Map(deviceId → device) }.
  async function trusted(userIds) {
    const ids = [...new Set(userIds)];
    if (!ids.length) return { people: {}, devices: new Map() };
    const { people } = await account.resolveDevices(ids);
    const out = {};
    const devices = new Map();
    for (const uid of ids) {
      const p = people[uid];
      if (!p || !p.identitySignPub) continue;
      if (uid !== userId && (p.changed || p.blocked || (requireVerified && !p.verified))) continue;
      out[uid] = p;
      for (const d of p.devices) devices.set(d.deviceId, d);
    }
    return { people: out, devices };
  }

  // Settled statements that verify against a trusted member's pinned identity.
  async function provenSettled(vaultId, scope, members) {
    const rows = await server.settled(vaultId);
    const { people } = await trusted(rows.map((r) => r.signer_user_id).filter((u) => members.includes(u)));
    const out = [];
    for (const r of rows) {
      const ident = people[r.signer_user_id]?.identitySignPub;
      if (!ident) continue;
      const statement = { userId: r.signer_user_id, vaultId, scope, keyVersion: r.key_version, removedDeviceIds: r.removed_device_ids || [] };
      if (verifyVaultSettled(ident, statement, fromB64(r.sig))) out.push(statement);
    }
    return out;
  }

  // ---- local vault record ---------------------------------------------------------------------

  const localVault = (scope) => store.get(`vault:${scope}`);
  async function saveVault(v) { await store.set(`vault:${v.scope}`, v); return v; }
  const keyAt = (v, n) => (v?.keys?.[n] ? fromB64(v.keys[n]) : null);
  const oldRows = async (vaultId) => (await server.oldKeys(vaultId)).map((r) => ({ version: r.key_version, wrapped: fromB64(r.wrapped) }));

  // ---- box key ----------------------------------------------------------------------------

  async function ensureBox() {
    const s = await signers();
    let box = await store.get("box");
    if (!box || box.deviceId !== s.deviceId) {
      const kem = generateKemKey();
      box = { deviceId: s.deviceId, ...generateBoxKey(), kemSeed: kem.seed, kemPub: kem.pub };
      await store.set("box", box);
    } else if (!box.kemSeed) {
      // A device set up before hybrid keys: add one beside its existing box key.
      const kem = generateKemKey();
      box = { ...box, kemSeed: kem.seed, kemPub: kem.pub };
      await store.set("box", box);
    }
    const rows = await server.boxes([userId]);
    if (!rows.some((r) => r.device_id === s.deviceId && r.box_pub === toB64(box.pub))) {
      // A row for this device with another key: this device's store was reset (on the
      // iPhone, the Face ID key was lost: passcode turned off, app data cleared). That
      // key is gone for good, so its row is replaced; grants to it can't be opened, and
      // the other devices (or the recovery code) give this one the vaults again.
      if (rows.some((r) => r.device_id === s.deviceId)) await server.removeBox(s.deviceId);
      const sig = signBoxKey(s.device, { userId, deviceId: s.deviceId, boxPub: box.pub });
      await server.addBox({ device_id: s.deviceId, user_id: userId, box_pub: toB64(box.pub), box_sig: toB64(sig) });
    }
    box.pqReady = await publishKem(s, box);
    return box;
  }

  // The hybrid key's row, like the box key's: replaced if the server shows another one
  // for this device (a reset store), skipped quietly on a server without the table.
  // Returns whether the hybrid key is published. A server without the hybrid tables
  // (or failing on them) leaves the Safe working as before rather than locked.
  async function publishKem(s, box) {
    if (!server.kems) return false;
    try {
      const rows = await server.kems([userId]);
      const pub = toB64(box.kemPub);
      if (rows.some((r) => r.device_id === s.deviceId && r.kem_pub === pub)) return true;
      if (rows.some((r) => r.device_id === s.deviceId)) await server.removeKem(s.deviceId);
      const sig = signKemKey(s.device, { userId, deviceId: s.deviceId, boxPub: box.pub, kemPub: box.kemPub });
      await server.addKem({ device_id: s.deviceId, user_id: userId, kem_pub: pub, kem_sig: toB64(sig) });
      return true;
    } catch (e) {
      if (isMissingTable(e)) { pqTables = false; return false; }
      throw e;
    }
  }
  // Falls back ONLY when the hybrid tables don't exist yet (PostgREST 404 /
  // "schema cache"; the migration isn't applied). Any other failure is thrown, so a
  // network blip can't turn into a classic grant (review finding 3).
  const isMissingTable = (e) => e?.status === 404 || /\b404\b|schema cache|does not exist|PGRST205/i.test(String(e?.message || ""));
  let pqTables = null; // null = unknown, true = present, false = missing
  const pqRead = async (fn, fallback) => {
    try { const out = await fn(); pqTables = true; return out; } catch (e) {
      if (!isMissingTable(e)) throw e;
      pqTables = false;
      return fallback;
    }
  };

  // { deviceId → kemPub } for devices whose hybrid key verifies against their
  // certified signing key AND their verified box key.
  async function verifiedKems(devices, boxOf, userIds) {
    const out = new Map();
    if (!server.kems) return out;
    for (const r of await pqRead(() => server.kems(userIds), [])) {
      const d = devices.get(r.device_id);
      const boxPub = boxOf.get(r.device_id);
      if (!d || !boxPub || d.userId !== r.user_id) continue;
      let kemPub;
      try { kemPub = fromB64(r.kem_pub); } catch { continue; }
      if (verifyKemKey(d.signPub, { userId: d.userId, deviceId: d.deviceId, boxPub, kemPub }, fromB64(r.kem_sig))) out.set(r.device_id, kemPub);
    }
    return out;
  }

  // ---- creating a vault (phone) ---------------------------------------------------------------

  async function createVault(scope) {
    const s = await signers();
    if (!s.identity) throw new DocumentsError("NOT_PHONE", "Set up Documents on your phone first.");
    if (!(await membersOf(scope)).includes(userId)) throw new DocumentsError("NOT_MEMBER", "You can't hold this scope.");
    if (await server.vault(scope)) throw new DocumentsError("EXISTS", "This vault already exists.");
    const box = await ensureBox();
    const vaultId = newId();
    const key = generateVaultKey();
    await server.createVault(vaultId, scope);
    const v = await saveVault({ vaultId, scope, settled: 1, floor: 1, removed: [], keys: { 1: toB64(key) } });
    await grantTo(v, key, 1, [{ userId, deviceId: s.deviceId, boxPub: box.pub, kemPub: box.pqReady ? box.kemPub : null }], s);
    await settle(v, 1, [], s);
    return status(scope);
  }

  // ---- opening a vault on this device ------------------------------------------------------------

  // { state: "missing" | "waiting" | "removed" | "ready", vaultId, version }
  async function open(scope) {
    const vault = await server.vault(scope);
    if (!vault) return { state: "missing" };
    const members = await membersOf(scope);
    if (!members.includes(userId)) throw new DocumentsError("NOT_MEMBER", "You can't hold this scope.");
    let v = (await localVault(scope)) || { vaultId: vault.id, scope, settled: 0, floor: 0, removed: [], keys: {} };
    if (v.vaultId !== vault.id) throw new DocumentsError("VAULT_CHANGED", "This vault was replaced on the server.");
    const s = await signers();
    // Publish this device's box key on its first visit, before anything can make it
    // wait: a trusted device can only grant to a box key it can see (so a member who
    // opens the page before the two of you verify still gets the key afterwards).
    await ensureBox();

    const proven = await provenSettled(vault.id, scope, members);
    const removed = new Set(v.removed || []);
    for (const p of proven) for (const d of p.removedDeviceIds) removed.add(entry(p.userId, d));
    v = { ...v, removed: [...removed], floor: Math.max(v.floor || 0, v.settled || 0, ...proven.map((p) => p.keyVersion)) };
    if (removed.has(entry(userId, s.deviceId))) {
      // Only my own identity's statement can name my devices (removals are per signer).
      await store.remove(`vault:${scope}`);
      return { state: "removed", vaultId: vault.id };
    }
    if (!v.floor) { await saveVault(v); return { state: "waiting", vaultId: vault.id }; }

    if (!keyAt(v, v.floor)) {
      const box = await ensureBox();
      const want = v.floor;
      const [grants, pqGrants] = await Promise.all([
        server.myGrants(vault.id, want, s.deviceId),
        server.myPqGrants ? pqRead(() => server.myPqGrants(vault.id, want, s.deviceId), []) : [],
      ]);
      const { devices } = await trusted([...grants, ...pqGrants].map((g) => g.granter_user_id).filter((u) => members.includes(u)));
      let key = null;
      let from = null;
      // Hybrid grants first; classic ones still open (older builds make them).
      for (const g of pqGrants) {
        const granter = devices.get(g.granter_device_id);
        if (!granter || granter.userId !== g.granter_user_id) continue;
        if (removed.has(entry(g.granter_user_id, g.granter_device_id))) continue;
        try {
          key = openPqGrant({
            grant: { sealed: fromB64(g.sealed), sig: fromB64(g.granter_sig), granterUserId: g.granter_user_id, granterDeviceId: g.granter_device_id },
            ctx: { vaultId: vault.id, scope, keyVersion: want, recipientUserId: userId, recipientDeviceId: s.deviceId, recipientKemPub: box.kemPub },
            kem: { seed: box.kemSeed, pub: box.kemPub }, granterSignPub: granter.signPub, removedDeviceIds: [],
          });
          from = g.granter_user_id;
          break;
        } catch { /* a junk or foreign row: try the next */ }
      }
      for (const g of key ? [] : grants) {
        const granter = devices.get(g.granter_device_id);
        if (!granter || granter.userId !== g.granter_user_id) continue;
        if (removed.has(entry(g.granter_user_id, g.granter_device_id))) continue;
        try {
          key = openGrant({
            grant: { sealed: fromB64(g.sealed), sig: fromB64(g.granter_sig), granterUserId: g.granter_user_id, granterDeviceId: g.granter_device_id },
            ctx: { vaultId: vault.id, scope, keyVersion: want, recipientUserId: userId, recipientDeviceId: s.deviceId, recipientBoxPub: box.pub },
            box, granterSignPub: granter.signPub, removedDeviceIds: [],
          });
          from = g.granter_user_id;
          break;
        } catch { /* a junk or foreign row: try the next */ }
      }
      if (!key) { await saveVault(v); return { state: "waiting", vaultId: vault.id, version: want }; }
      v.keys = { ...v.keys, [want]: toB64(key) };
      v.settled = want;
      // A phone of mine taking the key from someone else's grant, for a vault my
      // identity has never signed: a new phone after a lost one. The re-key below is
      // marked pending in the SAME write that stores the key, so a crash or a failed
      // step is picked up on the next open (cleared only when the rotation finishes).
      // "Never signed" alone is also true of the other member's first open, so the sign
      // of a replaced identity is statements under MY user id that my current identity
      // can't verify: an earlier identity of mine held this vault.
      if (s.identity && from !== userId && !proven.some((p) => p.userId === userId)
        && (await server.settled(vault.id)).some((r) => r.signer_user_id === userId)) v.rekeyPending = true;
    }
    // Older versions, for rows a rotation hasn't re-wrapped yet.
    if (Array.from({ length: v.settled - 1 }, (_, i) => i + 1).some((n) => !v.keys[n])) {
      const ring = unlockKeyring({ vaultId: vault.id, scope, current: { key: keyAt(v, v.settled), version: v.settled }, oldRows: await oldRows(vault.id) });
      for (const [n, k] of ring) v.keys[n] = toB64(k);
    }
    await saveVault(v);
    await retireClassicGrants(v, scope, members, removed, s);
    await topUpRecovery(v);

    if (s.identity) {
      // ENDORSE: my identity signs that this vault is at the version I hold, if it
      // hasn't yet. This is what lets the other member's NEW phone (new identity, so
      // the old statements no longer verify for it) prove the version and take a grant
      // from my devices once the two of us re-verify (§3.5: Household survives as long
      // as either person has a working device). My removals ride along, cumulative.
      if (!proven.some((p) => p.userId === userId && p.keyVersion >= v.settled)) {
        await settle(v, v.settled, myRemovedIds(v), s);
      }
    }
    if (v.rekeyPending && !rekeying.has(scope)) return finishLostPhoneRekey(vault, scope, v);
    return { state: "ready", vaultId: vault.id, version: v.settled };
  }

  // Once this device can open a hybrid grant at its version, its classic grants up to
  // that version are deleted, so no X25519-only copy of a vault key for it stays on the
  // server. It keeps its keys locally, so nothing needs them. (Copies already in old
  // backups are out of reach; they age out with the backups.) Versions above its own
  // are left alone: it may still need them (review finding 5). Re-checked on every
  // visit while any classic grant for it is there, because an older build elsewhere
  // can add one again (finding 4); the hybrid grant is verified once per version.
  async function retireClassicGrants(v, scope, members, removed, s) {
    if (!server.myPqGrants || !server.removeClassicGrants || !server.myClassicGrantVersions) return;
    const box = await store.get("box");
    if (!box?.kemSeed) return;
    const classic = await server.myClassicGrantVersions(v.vaultId, s.deviceId);
    if (!classic.some((n) => n <= v.settled)) return;
    const mark = `pqOnly:${v.vaultId}:${v.settled}`;
    if (await store.get(mark)) { await server.removeClassicGrants(v.vaultId, s.deviceId, v.settled); return; }
    const pq = await pqRead(() => server.myPqGrants(v.vaultId, v.settled, s.deviceId), []);
    if (!pq.length) return;
    const { devices } = await trusted(pq.map((g) => g.granter_user_id).filter((u) => members.includes(u)));
    const want = keyAt(v, v.settled);
    const ok = pq.some((g) => {
      const granter = devices.get(g.granter_device_id);
      if (!granter || granter.userId !== g.granter_user_id || removed.has(entry(g.granter_user_id, g.granter_device_id))) return false;
      try {
        const k = openPqGrant({
          grant: { sealed: fromB64(g.sealed), sig: fromB64(g.granter_sig), granterUserId: g.granter_user_id, granterDeviceId: g.granter_device_id },
          ctx: { vaultId: v.vaultId, scope, keyVersion: v.settled, recipientUserId: userId, recipientDeviceId: s.deviceId, recipientKemPub: box.kemPub },
          kem: { seed: box.kemSeed, pub: box.kemPub }, granterSignPub: granter.signPub, removedDeviceIds: [],
        });
        return equalBytes(k, want);
      } catch { return false; }
    });
    if (!ok) return;
    await store.set(mark, true);
    await server.removeClassicGrants(v.vaultId, s.deviceId, v.settled);
  }

  // The new phone cuts off every device of mine not certified by my current identity
  // (the lost phone, its linked browsers), whatever the server lists as holding the
  // key: the new version is granted only to trusted devices anyway.
  //
  // BEHIND: if anything on the server is above the version I could prove (the other
  // member's phone hadn't caught up with my last rotation), a re-key now would make a
  // SECOND, different key at the next version and strand the rows the lost phone
  // re-wrapped. So nothing is re-keyed or added; the page sends me to the recovery
  // code, which reaches the newest key.
  const rekeying = new Set(); // rotate() opens the vault first; this keeps it from re-entering
  async function finishLostPhoneRekey(vault, scope, v) {
    const newest = await highestSeen(vault, scope);
    if (newest > v.settled) return { state: "behind", vaultId: vault.id, version: v.settled, newest };
    const { devices } = await trusted([userId]);
    const s = await signers();
    const others = (await server.myDeviceIds(userId)).filter((id) => id !== s.deviceId && !devices.has(id));
    await store.set("needsNewCode", "after-recovery");
    rekeying.add(scope);
    try {
      const out = await rotate(scope, others);
      await saveVault({ ...(await localVault(scope)), rekeyPending: false });
      return { state: "ready", vaultId: vault.id, version: out.version, rekeyed: others.length };
    } finally { rekeying.delete(scope); }
  }

  // The highest key version anything on the server shows: the vault's hint, file and
  // folder rows. (A server that hides rows hides their documents anyway.)
  async function highestSeen(vault, scope) {
    const [files, folders, logins] = await Promise.all([server.fileKeys(scope), server.folderNames(scope), server.loginKeys ? server.loginKeys(scope) : []]);
    return Math.max(vault.key_version || 0, ...files.map((f) => f.key_version), ...folders.map((f) => f.key_version), ...logins.map((l) => l.key_version));
  }

  async function status(scope) {
    const v = await localVault(scope);
    if (!v) return { state: "none" };
    if (keyAt(v, v.settled) && v.rekeyPending) return { state: "behind", vaultId: v.vaultId, version: v.settled };
    return keyAt(v, v.settled) && v.settled >= (v.floor || 0) ? { state: "ready", vaultId: v.vaultId, version: v.settled } : { state: "waiting", vaultId: v.vaultId };
  }

  // The keys the files layer needs. `settled` is the version below which rows must
  // not be shown (rowVersionAllowed); older keys are only for re-wrapping.
  async function keysFor(scope) {
    const v = await localVault(scope);
    if (!v || !keyAt(v, v.settled) || v.settled < (v.floor || 0)) throw new DocumentsError("LOCKED", "This device doesn't hold this vault yet.");
    if (v.rekeyPending) throw new DocumentsError("BEHIND", "Restore with your recovery code to finish setting up this phone.");
    const keys = new Map(Object.entries(v.keys).map(([n, k]) => [Number(n), fromB64(k)]));
    return { vaultId: v.vaultId, scope, version: v.settled, settled: v.settled, key: keys.get(v.settled), keys };
  }

  // ---- granting ----------------------------------------------------------------------------------

  // Recipients with a verified hybrid key (kemPub) get a hybrid grant only; others
  // (older builds) a classic one.
  async function grantTo(v, key, version, recipients, s) {
    const pqRows = recipients.filter((r) => r.kemPub && server.addPqGrants).map((r) => {
      const g = createPqGrant({
        granter: { userId, deviceId: s.deviceId, device: s.device }, vaultKey: key,
        ctx: { vaultId: v.vaultId, scope: v.scope, keyVersion: version, recipientUserId: r.userId, recipientDeviceId: r.deviceId, recipientKemPub: r.kemPub },
        removedDeviceIds: [],
      });
      return { vault_id: v.vaultId, key_version: version, device_id: r.deviceId, sealed: toB64(g.sealed), granter_user_id: userId, granter_device_id: s.deviceId, granter_sig: toB64(g.sig) };
    });
    if (pqRows.length) await server.addPqGrants(pqRows);
    const rows = recipients.filter((r) => !(r.kemPub && server.addPqGrants)).map((r) => {
      const g = createGrant({
        granter: { userId, deviceId: s.deviceId, device: s.device }, vaultKey: key,
        ctx: { vaultId: v.vaultId, scope: v.scope, keyVersion: version, recipientUserId: r.userId, recipientDeviceId: r.deviceId, recipientBoxPub: r.boxPub },
        removedDeviceIds: [],
      });
      return { vault_id: v.vaultId, key_version: version, device_id: r.deviceId, sealed: toB64(g.sealed), granter_user_id: userId, granter_device_id: s.deviceId, granter_sig: toB64(g.sig) };
    });
    if (rows.length) await server.addGrants(rows);
    return rows.length + pqRows.length;
  }

  // Trusted members' certified devices without a VALID grant at `version`: verified
  // box key, not removed. Returns how many were granted.
  // RESETS NEED A YES (owner, 2026-11-03). This device remembers the box key of every
  // device it has seen holding a valid grant ("boxesSeen"). A device that comes back
  // with a DIFFERENT box key had its Documents storage reset: someone at an unlocked
  // laptop could do that to skip its passkey lock. It isn't granted automatically;
  // it's listed in pendingApprovals(scope) and granted only once the person here
  // approves it (approve: [deviceId]). A device seen for the first time (just linked)
  // is granted as before.
  async function grantPending(scope, { version, key, removed: extraRemoved = [], approve = [] } = {}) {
    const s = await signers();
    const v = await localVault(scope);
    const ver = version || v?.settled;
    const k = key || keyAt(v, ver);
    if (!v || !k) throw new DocumentsError("LOCKED", "This device doesn't hold this vault yet.");
    const removed = new Set([...(v.removed || []), ...extraRemoved]);
    const members = await membersOf(scope);
    const [{ devices }, boxes, existing, existingPq] = await Promise.all([
      trusted(members), server.boxes(members), server.grantsAt(v.vaultId, ver),
      server.pqGrantsAt ? pqRead(() => server.pqGrantsAt(v.vaultId, ver), []) : [],
    ]);
    const boxOf = new Map();
    for (const b of boxes) {
      const d = devices.get(b.device_id);
      if (!d || d.userId !== b.user_id || removed.has(entry(d.userId, d.deviceId))) continue;
      const boxPub = fromB64(b.box_pub);
      if (verifyBoxKey(d.signPub, { userId: d.userId, deviceId: d.deviceId, boxPub }, fromB64(b.box_sig))) boxOf.set(d.deviceId, boxPub);
    }
    const kemOf = await verifiedKems(devices, boxOf, members);
    // A device with a hybrid key counts as granted only by a hybrid grant.
    const valid = new Set();
    for (const g of existingPq) {
      const granter = devices.get(g.granter_device_id);
      const recipient = devices.get(g.device_id);
      const kemPub = kemOf.get(g.device_id);
      if (!granter || !recipient || !kemPub || granter.userId !== g.granter_user_id) continue;
      if (removed.has(entry(g.granter_user_id, g.granter_device_id))) continue;
      const ok = verifyPqGrantSignature({
        grant: { sealed: fromB64(g.sealed), sig: fromB64(g.granter_sig), granterUserId: g.granter_user_id, granterDeviceId: g.granter_device_id },
        ctx: { vaultId: v.vaultId, scope, keyVersion: ver, recipientUserId: recipient.userId, recipientDeviceId: g.device_id, recipientKemPub: kemPub },
        granterSignPub: granter.signPub,
      });
      if (ok) valid.add(g.device_id);
    }
    for (const g of existing) {
      const granter = devices.get(g.granter_device_id);
      const recipient = devices.get(g.device_id);
      const boxPub = boxOf.get(g.device_id);
      if (!granter || !recipient || !boxPub || granter.userId !== g.granter_user_id) continue;
      if (kemOf.has(g.device_id)) continue; // needs a hybrid grant
      if (removed.has(entry(g.granter_user_id, g.granter_device_id))) continue;
      const ok = verifyGrantSignature({
        grant: { sealed: fromB64(g.sealed), sig: fromB64(g.granter_sig), granterUserId: g.granter_user_id, granterDeviceId: g.granter_device_id },
        ctx: { vaultId: v.vaultId, scope, keyVersion: ver, recipientUserId: recipient.userId, recipientDeviceId: g.device_id, recipientBoxPub: boxPub },
        granterSignPub: granter.signPub,
      });
      if (ok) valid.add(g.device_id);
    }
    const seen = (await store.get("boxesSeen")) || {};
    // NO CLASSIC GRANTS WITHOUT A YES (review finding 2). Once the hybrid tables exist,
    // this build never gives a new X25519-only copy of a vault key on its own: a
    // device without a verified hybrid key (an older app, or one whose key the server
    // hid) waits in pendingApprovals until someone taps Allow. Only when the tables
    // are missing altogether (the migration isn't applied) does it grant as before.
    const classicAllowed = pqTables === false || !server.kems;
    for (const deviceId of valid) seen[deviceId] = toB64(boxOf.get(deviceId));
    const waiting = [];
    const recipients = [];
    for (const [deviceId, boxPub] of boxOf) {
      if (valid.has(deviceId)) continue;
      const kemPub = kemOf.get(deviceId) || null;
      // This device itself only ever gets a hybrid grant from here (the upgrade of a
      // vault it already holds); its classic key came with the vault.
      if (deviceId === s.deviceId) {
        if (kemPub) recipients.push({ userId, deviceId, boxPub, kemPub });
        continue;
      }
      const d = devices.get(deviceId);
      const reset = seen[deviceId] && seen[deviceId] !== toB64(boxPub);
      const classicOnly = !kemPub && !classicAllowed;
      if ((reset || classicOnly) && !approve.includes(deviceId)) {
        waiting.push({ deviceId, userId: d.userId, label: d.label || (d.kind === "phone" ? "iPhone" : "Browser"), reason: reset ? "reset" : "older" });
        continue;
      }
      recipients.push({ userId: d.userId, deviceId, boxPub, kemPub });
      seen[deviceId] = toB64(boxPub);
    }
    await store.set("boxesSeen", seen);
    await store.set(`approvals:${scope}`, waiting);
    return recipients.length ? grantTo(v, k, ver, recipients, s) : 0;
  }

  // ---- finishing the post-quantum upgrade (phone; review finding 1) -------------------------
  //
  // Upgrading grants in place doesn't change the vault KEY, and classic copies of that
  // key may already sit in backups. So once every device of the scope holds a hybrid
  // grant and the recovery sheet is hybrid too, the phone offers one rotation: a new
  // key that has only ever been sealed with hybrid grants, which protects everything
  // added from then on (files already there keep their file keys).
  //
  // { state: "n/a" | "done" | "devices" (some devices aren't upgraded yet: `devices`
  //   lists them) | "code" (print a new recovery code first) | "ready", version }
  async function pqUpgradeStatus(scope) {
    const s = await signers();
    const v = await localVault(scope);
    if (!s.identity || !v || !keyAt(v, v.settled) || v.rekeyPending || !server.kems) return { state: "n/a" };
    const doneAt = await store.get(`pqRotated:${v.vaultId}`);
    if (doneAt && doneAt <= v.settled) return { state: "done", version: v.settled };
    const removed = new Set(v.removed || []);
    const members = await membersOf(scope);
    const [{ devices }, boxes, existingPq] = await Promise.all([
      trusted(members), server.boxes(members), pqRead(() => server.pqGrantsAt(v.vaultId, v.settled), []),
    ]);
    if (pqTables === false) return { state: "n/a" };
    const boxOf = new Map();
    for (const b of boxes) {
      const d = devices.get(b.device_id);
      if (!d || d.userId !== b.user_id || removed.has(entry(d.userId, d.deviceId))) continue;
      const boxPub = fromB64(b.box_pub);
      if (verifyBoxKey(d.signPub, { userId: d.userId, deviceId: d.deviceId, boxPub }, fromB64(b.box_sig))) boxOf.set(d.deviceId, boxPub);
    }
    const kemOf = await verifiedKems(devices, boxOf, members);
    const covered = new Set();
    for (const g of existingPq) {
      const granter = devices.get(g.granter_device_id);
      const kemPub = kemOf.get(g.device_id);
      if (!granter || !kemPub || granter.userId !== g.granter_user_id || removed.has(entry(g.granter_user_id, g.granter_device_id))) continue;
      if (verifyPqGrantSignature({
        grant: { sealed: fromB64(g.sealed), sig: fromB64(g.granter_sig), granterUserId: g.granter_user_id, granterDeviceId: g.granter_device_id },
        ctx: { vaultId: v.vaultId, scope, keyVersion: v.settled, recipientUserId: devices.get(g.device_id).userId, recipientDeviceId: g.device_id, recipientKemPub: kemPub },
        granterSignPub: granter.signPub,
      })) covered.add(g.device_id);
    }
    const behind = [...boxOf.keys()].filter((id) => !covered.has(id)).map((id) => {
      const d = devices.get(id);
      return { deviceId: id, userId: d.userId, label: d.label || (d.kind === "phone" ? "iPhone" : "Browser") };
    });
    if (behind.length) return { state: "devices", devices: behind, version: v.settled };
    if (await needsPqCode()) return { state: "code", version: v.settled };
    return { state: "ready", version: v.settled };
  }

  async function finishPqUpgrade(scope) {
    const st = await pqUpgradeStatus(scope);
    if (st.state !== "ready") throw new DocumentsError("NOT_READY", "The upgrade can't be finished yet.");
    const v = await localVault(scope);
    const out = await rotate(scope);
    await store.set(`pqRotated:${v.vaultId}`, out.version);
    return out;
  }

  // Devices whose Documents storage was reset and that wait for this device's yes.
  const pendingApprovals = async (scope) => (await store.get(`approvals:${scope}`)) || [];

  // ---- settled statements and rotation (phone) -----------------------------------------------------

  // removedIds: devices of MINE only (removals are per signer).
  async function settle(v, version, removedIds, s) {
    const statement = { userId, vaultId: v.vaultId, scope: v.scope, keyVersion: version, removedDeviceIds: [...new Set(removedIds)] };
    const sig = signVaultSettled(s.identity, statement);
    await server.addSettled({ vault_id: v.vaultId, key_version: version, signer_user_id: userId, removed_device_ids: statement.removedDeviceIds, sig: toB64(sig) });
  }

  const myRemovedIds = (v) => (v.removed || []).filter((e) => e.startsWith(`${userId}:`)).map((e) => e.slice(userId.length + 1));

  // New key version for `scope`, adding `removeIds` (devices of MINE) to the removed
  // list. Steps, each resumable and each checked by a row that VERIFIES (never one
  // that merely exists): old key row → grants → re-wrap rows → settled → hint.
  async function rotate(scope, removeIds = []) {
    const s = await signers();
    if (!s.identity) throw new DocumentsError("NOT_PHONE", "Only your phone can do this.");
    await open(scope);
    let v = await localVault(scope);
    if (!v || !keyAt(v, v.settled)) throw new DocumentsError("LOCKED", "This device doesn't hold this vault yet.");
    let r = await store.get(`rotation:${scope}`);
    if (r && r.from === v.settled && r.step < 4) {
      r.removed = [...new Set([...r.removed, ...removeIds])]; // a second removal joins this rotation
    } else if (!(r && r.version === v.settled && r.step >= 4 && !removeIds.length)) {
      if ((v.floor || 0) > v.settled) throw new DocumentsError("WAITING", "This phone needs the newest key first.");
      const next = rotateVault({ vaultId: v.vaultId, scope, key: keyAt(v, v.settled), version: v.settled });
      r = { from: v.settled, version: next.version, key: toB64(next.key), oldWrapped: toB64(next.oldRow.wrapped), removed: [...new Set([...myRemovedIds(v), ...removeIds])], step: 0, skipped: 0 };
    }
    await store.set(`rotation:${scope}`, r);
    const newKey = fromB64(r.key);
    v = { ...v, keys: { ...v.keys, [r.version]: r.key }, removed: [...new Set([...(v.removed || []), ...r.removed.map((d) => entry(userId, d))])] };
    await saveVault(v);

    if (r.step < 1) {
      const ring = unlockKeyring({ vaultId: v.vaultId, scope, current: { key: newKey, version: r.version }, oldRows: await oldRows(v.vaultId) });
      const reached = ring.get(r.from);
      if (!reached || !equalBytes(reached, keyAt(v, r.from))) await server.addOldKey(v.vaultId, r.from, r.oldWrapped);
      r.step = 1; await store.set(`rotation:${scope}`, r);
    }
    if (r.step < 2) {
      await grantPending(scope, { version: r.version, key: newKey });
      r.step = 2; await store.set(`rotation:${scope}`, r);
    }
    if (r.step < 3) {
      const ring = new Map(Object.entries(v.keys).map(([n, k]) => [Number(n), fromB64(k)]));
      let skipped = 0;
      for (const f of await server.fileKeys(scope)) {
        if (f.key_version === r.version) {
          try { unwrapFileKey(newKey, fromB64(f.wrapped_key), { vaultId: v.vaultId, scope, fileId: f.id, keyVersion: f.key_version }); } catch { skipped++; }
          continue;
        }
        try {
          const fk = unwrapFileKey(ring.get(f.key_version), fromB64(f.wrapped_key), { vaultId: v.vaultId, scope, fileId: f.id, keyVersion: f.key_version });
          await server.rewrapFile(f.id, toB64(wrapFileKey(newKey, fk, { vaultId: v.vaultId, scope, fileId: f.id, keyVersion: r.version })), r.version);
        } catch { skipped++; } // a row that doesn't open stays hidden below the new version
      }
      for (const f of await server.folderNames(scope)) {
        if (f.key_version === r.version) continue;
        try {
          const name = decryptFolderName(ring.get(f.key_version), fromB64(f.enc_name), { vaultId: v.vaultId, scope, folderId: f.id, keyVersion: f.key_version });
          await server.rewrapFolder(f.id, toB64(encryptFolderName(newKey, name, { vaultId: v.vaultId, scope, folderId: f.id, keyVersion: r.version })), r.version);
        } catch { skipped++; }
      }
      // Passwords (PASSWORDS_DESIGN.md §4): each login re-sealed under the logins key
      // derived from the new vault key; its contents (and rev) don't change.
      if (server.loginKeys) {
        const lkey = (n, k) => deriveLoginsKey(k, { vaultId: v.vaultId, scope, keyVersion: n });
        const newLoginsKey = lkey(r.version, newKey);
        for (const l of await server.loginKeys(scope)) {
          if (l.key_version === r.version) continue;
          try {
            const old = ring.get(l.key_version);
            const login = decryptLogin(lkey(l.key_version, old), fromB64(l.enc), { vaultId: v.vaultId, scope, loginId: l.id, keyVersion: l.key_version });
            await server.rewrapLogin(l.id, toB64(encryptLogin(newLoginsKey, login, { vaultId: v.vaultId, scope, loginId: l.id, keyVersion: r.version })), r.version);
          } catch { skipped++; }
        }
      }
      r.skipped = skipped;
      r.step = 3; await store.set(`rotation:${scope}`, r);
    }
    if (r.step < 4) {
      const done = (await provenSettled(v.vaultId, scope, [userId]))
        .some((p) => p.keyVersion === r.version && r.removed.every((d) => p.removedDeviceIds.includes(d)));
      if (!done) await settle(v, r.version, r.removed, s);
      r.step = 4; await store.set(`rotation:${scope}`, r);
    }
    await saveVault({ ...v, settled: r.version, floor: Math.max(v.floor || 0, r.version) });
    await bumpHint(v.vaultId, scope, r.version);
    await store.remove(`rotation:${scope}`);
    await topUpRecovery(await localVault(scope));
    return { version: r.version, skipped: r.skipped || 0 };
  }

  // doc_vaults.key_version is only a hint for other devices; it moves one step at a
  // time, and a failure here changes nothing that matters.
  async function bumpHint(vaultId, scope, target) {
    try {
      let cur = (await server.vault(scope))?.key_version || target;
      while (cur < target) { await server.setVaultVersion(vaultId, cur + 1); cur += 1; }
    } catch { /* advisory */ }
  }

  // Phone: remove a device of mine, re-key every vault it could open, and require a
  // new recovery code (§3.4). Resumable: an already-removed device is fine.
  async function removeDevice(deviceId, scopes) {
    const s = await signers();
    if (!s.identity) throw new DocumentsError("NOT_PHONE", "Only your phone can remove a device.");
    if (deviceId === s.deviceId) throw new DocumentsError("IS_THIS_DEVICE", "This phone can't remove itself.");
    if (!(await server.myDeviceIds(userId)).includes(deviceId)) throw new DocumentsError("NOT_MINE", "That isn't one of your devices.");
    try { await account.removeDevice(deviceId); } catch { /* already removed: carry on with the re-key */ }
    await store.set("needsNewCode", true);
    const rotated = [];
    for (const scope of scopes) {
      if (!(await localVault(scope))) continue;
      await rotate(scope, [deviceId]);
      rotated.push(scope);
    }
    return { rotated, needsNewCode: true };
  }

  // ---- recovery (the phone makes the code; any device keeps it topped up) -----------------------

  async function verifiedRecoveryKey() {
    const row = await server.recoveryKey(userId);
    if (!row) return null;
    const s = await signers();
    let params;
    try { params = decodeRecoveryParams(fromB64(row.params)); } catch { return null; }
    const statement = { userId, recoveryPub: fromB64(row.recovery_pub), params, generation: row.generation };
    if (!verifyRecoveryPub(s.identitySignPub, statement, fromB64(row.sig))) return null;
    const seen = (await store.get("recoveryGen")) || 0;
    if (row.generation < seen) return null;
    if (row.generation > seen) await store.set("recoveryGen", row.generation);
    return statement;
  }

  // After a key change, seal the new key to my recovery key (if I have a verified one)
  // so a restore reaches it. Needs no code. Duplicate rows are harmless.
  // The hybrid recovery key, if the person's identity signed one for the CURRENT
  // recovery key and generation (a code printed before hybrid keys has none).
  async function verifiedRecoveryKem(rk) {
    if (!server.recoveryKem) return null;
    const row = await pqRead(() => server.recoveryKem(userId), null);
    if (!row || row.generation !== rk.generation) return null;
    const s = await signers();
    let kemPub;
    try { kemPub = fromB64(row.kem_pub); } catch { return null; }
    return verifyRecoveryKem(s.identitySignPub, { userId, recoveryPub: rk.recoveryPub, kemPub, generation: rk.generation }, fromB64(row.sig)) ? kemPub : null;
  }

  // Sealed to the hybrid recovery key when there is one (and the classic sealed rows
  // for this vault are deleted); otherwise to the classic key as before, and the
  // app suggests printing a new code (needsPqCode).
  async function topUpRecovery(v) {
    if (!v || !keyAt(v, v.settled)) return;
    const mark = `sealed:${v.vaultId}:${v.settled}`;
    if (await store.get(mark)) return;
    const rk = await verifiedRecoveryKey();
    if (!rk) return;
    const ctx = { userId, vaultId: v.vaultId, scope: v.scope, keyVersion: v.settled };
    const kemPub = await verifiedRecoveryKem(rk);
    if (kemPub) {
      await server.addRecoveryPqWrap({ user_id: userId, vault_id: v.vaultId, key_version: v.settled, wrapped: toB64(sealToRecoveryPq(kemPub, keyAt(v, v.settled), ctx)) });
      try { await server.removeClassicSealedWraps(userId, v.vaultId, v.settled); } catch { /* best effort */ }
    } else {
      const sealed = sealToRecovery(rk.recoveryPub, keyAt(v, v.settled), ctx);
      await server.addRecoveryWrap({ user_id: userId, vault_id: v.vaultId, key_version: v.settled, kind: "sealed", wrapped: toB64(sealed) });
    }
    await store.set(mark, true);
  }

  // True when the person's recovery code predates hybrid keys: printing a new one
  // moves the recovery sheet's copies to hybrid sealing too.
  async function needsPqCode() {
    const rk = await verifiedRecoveryKey();
    if (!rk) return false;
    const kem = await verifiedRecoveryKem(rk);
    if (pqTables === false) return false; // nothing a new code could fix yet (finding 7)
    return !kem;
  }

  // A new recovery code covering every vault this phone holds. Returns the code to show
  // and print once; it's never stored.
  // allowWaiting: leave out vaults this phone is waiting for (after a lost phone and a
  // lost code). The old code stops working, so those vaults can't be restored again:
  // the app asks first.
  async function newRecoveryCode(scopes, { allowWaiting = false } = {}) {
    const s = await signers();
    if (!s.identity) throw new DocumentsError("NOT_PHONE", "Make the recovery code on your phone.");
    const held = [];
    for (const scope of scopes) {
      const v = await localVault(scope);
      if (v && keyAt(v, v.settled) && v.settled >= (v.floor || 0)) { held.push(v); continue; }
      // A vault that exists but this phone is still waiting for would get no anchor
      // under the new code, and the old code stops working: neither would open it.
      if (!allowWaiting && (await server.vault(scope))) throw new DocumentsError("WAITING", "This phone is still waiting for one of your Documents vaults. Open it here first, then make the code.");
    }
    if (!held.length) throw new DocumentsError("NOTHING", "Set up Documents first.");
    const code = generateRecoveryCode();
    const params = newRecoveryParams();
    const keys = deriveRecoveryKeys(code, params);
    const existing = await server.recoveryKey(userId);
    const generation = (existing?.generation || 0) + 1; // the table only takes old + 1
    const statement = { userId, recoveryPub: keys.recoveryPub, params, generation };
    const row = { recovery_pub: toB64(keys.recoveryPub), params: toB64(encodeRecoveryParams(params)), sig: toB64(signRecoveryPub(s.identity, statement)), generation };
    // New anchors first, then the key, then the old wraps go: a crash leaves extra rows, never none.
    for (const v of held) {
      await server.addRecoveryWrap({ user_id: userId, vault_id: v.vaultId, key_version: v.settled, kind: "anchor", wrapped: toB64(wrapAnchor(keys.anchorKey, keyAt(v, v.settled), { userId, vaultId: v.vaultId, scope: v.scope, keyVersion: v.settled })) });
    }
    if (existing) await server.replaceRecoveryKey(userId, row);
    else await server.addRecoveryKey({ user_id: userId, ...row });
    let pqRecovery = false;
    if (server.recoveryKem) try {
      const kemRow = { user_id: userId, generation, kem_pub: toB64(keys.kemPub), sig: toB64(signRecoveryKem(s.identity, { userId, recoveryPub: keys.recoveryPub, kemPub: keys.kemPub, generation })) };
      if (await server.recoveryKem(userId)) await server.replaceRecoveryKem(userId, kemRow);
      else await server.addRecoveryKem(kemRow);
      pqRecovery = true;
    } catch (e) {
      if (!isMissingTable(e)) throw e; // the code isn't shown, so the old sheet keeps working
      pqTables = false;
    }
    await store.set("recoveryGen", generation);
    const fresh = new Set();
    for (const w of await server.recoveryWraps(userId)) if (w.kind === "anchor" && held.some((v) => v.vaultId === w.vault_id && v.settled === w.key_version)) fresh.add(w.id);
    for (const v of held) {
      await server.removeRecoveryWrapsExcept(userId, v.vaultId, [...fresh]);
      if (server.removeRecoveryPqWraps) await pqRead(() => server.removeRecoveryPqWraps(userId, v.vaultId), null);
    }
    for (const k of await store.keys("sealed:")) await store.remove(k);
    await store.remove("needsNewCode");
    return { code, generation, vaults: held.map((v) => v.scope), pqRecovery };
  }

  // On a new phone (messaging set up afresh, new identity): unlock each vault from the
  // code, re-key it under this phone (every other device of mine removed) and make a
  // new code. A SHORT restore (the newest keys couldn't be proven) is reported, isn't
  // re-keyed and makes no new code, so the old sheet still reaches what it can.
  async function restore(codeText, scopes) {
    const s = await signers();
    if (!s.identity) throw new DocumentsError("NOT_PHONE", "Restore on your phone.");
    const row = await server.recoveryKey(userId);
    if (!row) throw new DocumentsError("NO_RECOVERY", "No recovery code was set up for Documents.");
    const keys = deriveRecoveryKeys(codeText, decodeRecoveryParams(fromB64(row.params)));
    const wraps = await server.recoveryWraps(userId);
    const pqWraps = server.recoveryPqWraps ? await pqRead(() => server.recoveryPqWraps(userId), []) : [];
    const results = [];
    for (const scope of scopes) {
      const vault = await server.vault(scope);
      if (!vault) continue;
      const mine = wraps.filter((w) => w.vault_id === vault.id);
      const anchors = mine.filter((w) => w.kind === "anchor").sort((a, b) => b.key_version - a.key_version);
      let out = null;
      for (const anchor of anchors) {
        try {
          out = restoreVaultKey({
            keys, base: { userId, vaultId: vault.id, scope },
            anchor: { keyVersion: anchor.key_version, wrapped: fromB64(anchor.wrapped) },
            sealed: mine.filter((w) => w.kind === "sealed").map((w) => ({ keyVersion: w.key_version, sealed: fromB64(w.wrapped) })),
            pqSealed: pqWraps.filter((w) => w.vault_id === vault.id).map((w) => ({ keyVersion: w.key_version, sealed: fromB64(w.wrapped) })),
            oldRows: await oldRows(vault.id),
          });
          break;
        } catch (e) {
          if (/conflicting/.test(String(e.message))) throw e;
        }
      }
      if (!out) { results.push({ scope, state: anchors.length ? "wrong-code" : "not-covered" }); continue; }
      const keysByVersion = {};
      const ring = unlockKeyring({ vaultId: vault.id, scope, current: { key: out.key, version: out.version }, oldRows: await oldRows(vault.id) });
      for (const [n, k] of ring) keysByVersion[n] = toB64(k);
      await saveVault({ vaultId: vault.id, scope, settled: out.version, floor: out.version, removed: [], keys: keysByVersion });
      results.push({ scope, state: out.complete ? "restored" : "short", version: out.version, newestOffered: out.newestOffered });
    }
    if (!results.some((r) => r.state === "restored" || r.state === "short")) {
      if (results.some((r) => r.state === "wrong-code")) throw new DocumentsError("WRONG_CODE", "That code doesn't open your Documents.");
      return { results, code: null };
    }
    // Every device of mine but this phone, revoked ones included, is removed.
    const others = (await server.myDeviceIds(userId)).filter((d) => d !== s.deviceId);
    for (const r of results.filter((x) => x.state === "restored")) r.rekey = await rotate(r.scope, others);
    const restored = results.filter((x) => x.state === "restored").map((x) => x.scope);
    const code = results.some((x) => x.state === "short") || !restored.length ? null : (await newRecoveryCode(restored)).code;
    return { results, code };
  }

  return {
    ensureBox, createVault, open, status, keysFor, grantPending, needsPqCode, pqUpgradeStatus, finishPqUpgrade,
    rotate, removeDevice, newRecoveryCode, restore, pendingApprovals,
    needsNewCode: async () => Boolean(await store.get("needsNewCode")),
    // "after-recovery" (a new phone after a lost one: the OLD code still works and is
    // the way back to Personal) or true (a device was removed: the old code is dead).
    needsNewCodeReason: async () => (await store.get("needsNewCode")) || null,
    personalScope: () => personalScope(userId),
  };
}
