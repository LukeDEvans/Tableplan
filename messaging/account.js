// This device's messaging account (MESSAGING_DESIGN.md §3): setting up a phone,
// linking a browser or the laptop app from that phone, keeping prekeys topped up,
// and knowing which devices really belong to whom (certificates + pinned identities
// + verification). Pure orchestration over `server` (messaging/server.js) and `store`
// (messaging/keystore.js); every network call is the caller's to trigger.
//
// Linking (§3): the new device shows a link code (QR, or text to paste) holding its
// public keys, its signed prekey, the identity key it was told belongs to this
// person, and its own signature over all of it. The phone checks that identity is
// really its own, signs the certificate, and registers the device. A server that
// lied about the identity is caught right there, so the linked device's pinned
// identity is the true one.

import {
  generateIdentity, generateDevice, generateSignedPrekey, generateOneTimePrekeys,
  certifyDevice, signCertAsDevice, signCertAsIdentity, verifyDeviceCert, verifySignedPrekey,
  safetyNumber, safetyQr, matchSafetyQr, SPK_MAX_AGE_MS,
} from "./crypto/keys.js";
import { toB64, fromB64, utf8, fromUtf8, equalBytes, concat, u32, readU32, toHex, fromHex } from "./crypto/bytes.js";
import { withLock } from "./keystore.js";
import { generatePqPrekey } from "./crypto/pq.js";
import { signDeviceRemovals, verifyDeviceRemovals, canonicalRemovedIds } from "./crypto/removals.js";

export const OPK_TARGET = 20;
export const OPK_REFILL_BELOW = 5;
export const SPK_ROTATE_MS = 30 * 24 * 3600 * 1000;
export const SPK_KEEP_PREVIOUS_MS = 14 * 24 * 3600 * 1000;
// PQXDH prekeys (crypto/pq.js): a last-resort key rotated with the signed prekey,
// and one-time keys topped up like the classic ones.
export const PQ_ONE_TARGET = 20;
export const PQ_ONE_REFILL_BELOW = 5;
const PQ_ONE_KEEP_LOCAL = 200; // unclaimed-but-gone keys are trimmed past this
// The PQ table isn't there yet (an app ahead of its migration): carry on classic.
export const pqTableMissing = (e) => e?.status === 404 || /msg_pq_prekeys|msg_claim_pq_prekey|schema cache|does not exist|PGRST20[0-9]/i.test(String(e?.message || e?.code || e));
export const SEEN_KEEP_MS = SPK_MAX_AGE_MS + 7 * 24 * 3600 * 1000;
const LINK_PREFIX = "LIVEMSG2:";

// The link code, compact binary so its QR stays easy to scan off a laptop screen:
//   0x02 ‖ userId(16) ‖ deviceId(16) ‖ createdAt(u64) ‖ signPub(32) ‖ dhPub(32) ‖
//   identitySignPub(32) ‖ deviceSig(64) ‖ spkId(u32) ‖ spkPub(32) ‖ spkSig(64) ‖
//   spkCreatedAt(u64) ‖ labelLen(1) ‖ label(utf8, ≤ 60)
const uuidBytes = (id) => fromHex(String(id).replace(/-/g, ""));
const uuidFrom = (b) => { const h = toHex(b); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };
const u64 = (n) => concat(u32(Math.floor(n / 2 ** 32)), u32(n % 2 ** 32));
const readU64 = (b, at) => readU32(b, at) * 2 ** 32 + readU32(b, at + 4);

function encodeLink(p) {
  const label = utf8(String(p.l || "").slice(0, 60)).subarray(0, 60);
  return concat(Uint8Array.of(2), uuidBytes(p.u), uuidBytes(p.d), u64(p.c), p.s, p.x, p.i, p.g,
    u32(p.k.id), p.k.p, p.k.g, u64(p.k.c), Uint8Array.of(label.length), label);
}

function decodeLink(b) {
  const FIXED = 1 + 16 + 16 + 8 + 32 + 32 + 32 + 64 + 4 + 32 + 64 + 8 + 1;
  if (b.length < FIXED || b[0] !== 2) throw new Error("bad link");
  let at = 1;
  const take = (n) => { const out = b.subarray(at, at + n); at += n; return out; };
  const p = { u: uuidFrom(take(16)), d: uuidFrom(take(16)) };
  p.c = readU64(b, at); at += 8;
  p.s = take(32); p.x = take(32); p.i = take(32); p.g = take(64);
  const k = { id: readU32(b, at) }; at += 4;
  k.p = take(32); k.g = take(64); k.c = readU64(b, at); at += 8;
  const n = b[at]; at += 1;
  if (b.length !== at + n) throw new Error("bad link");
  p.l = fromUtf8(take(n));
  p.k = k;
  return p;
}

export class MessagingError extends Error {
  constructor(code, message, details = null) { super(message); this.code = code; this.details = details; }
}

const certFromRow = (row, identitySignPub) => ({
  userId: row.user_id, identitySignPub, deviceId: row.device_id, kind: row.kind,
  signPub: fromB64(row.sign_pub), dhPub: fromB64(row.dh_pub), createdAt: Number(row.created_at_ms),
});

function rowFor(cert, sigs, spk, label) {
  return {
    device_id: cert.deviceId, user_id: cert.userId, kind: cert.kind, label: label ? String(label).slice(0, 60) : null,
    sign_pub: toB64(cert.signPub), dh_pub: toB64(cert.dhPub), created_at_ms: cert.createdAt,
    identity_sig: toB64(sigs.identitySig), device_sig: toB64(sigs.deviceSig),
    spk_id: spk.id, spk_pub: toB64(spk.pub), spk_sig: toB64(spk.sig), spk_created_at_ms: spk.createdAt,
  };
}

export function createMessagingAccount({ server, store, userId, now = () => Date.now(), newId = () => crypto.randomUUID() }) {
  const lock = (fn) => withLock(`account:${userId}`, fn);

  async function account() { return store.get("account"); }

  // ---- status ----------------------------------------------------------------------

  async function status() {
    const a = await account();
    if (!a || a.userId !== userId) return { state: "none" };
    return { state: a.state, kind: a.kind, deviceId: a.deviceId, label: a.label };
  }

  // ---- prekeys -----------------------------------------------------------------------

  async function newOneTimePrekeys(count) {
    const opk = (await store.get("opk")) || { nextId: 1, keys: {} };
    const fresh = generateOneTimePrekeys(opk.nextId, count);
    for (const k of fresh) opk.keys[k.id] = { pub: k.pub, priv: k.priv };
    opk.nextId += count;
    await store.set("opk", opk);
    return fresh;
  }

  // Publish this device's PQ prekeys: a last-resort key (new, or rotated with the
  // signed prekey's schedule) and one-time keys when few are left. Each key is stored
  // here BEFORE it's uploaded, so any message that uses it can be opened. Never fatal:
  // without the server table (or on a network error) messaging stays classic and this
  // runs again at the next upkeep.
  async function ensurePqPrekeys(a, t = now()) {
    let st;
    try { st = await server.pqPrekeyState(a.deviceId); } catch (e) { return { pqUnavailable: pqTableMissing(e) ? "table" : "error" }; }
    const pq = (await store.get("pq")) || { last: { current: null, previous: [] }, one: { nextId: 1, keys: {} } };
    const wireKey = (k) => ({ kind: k.kind, id: k.id, pub: toB64(k.pub), sig: toB64(k.sig), createdAt: k.createdAt });
    const out = { pqUploaded: 0, pqRotated: false };
    const cur = pq.last.current;
    if (!cur || !st.last.includes(cur.id) || t - cur.createdAt >= SPK_ROTATE_MS) {
      const next = generatePqPrekey(a.device, "last", (cur ? cur.id : 0) + 1, t);
      if (cur) pq.last.previous = [{ ...cur, retiredAt: t }, ...pq.last.previous].filter((p) => t - p.retiredAt < SPK_KEEP_PREVIOUS_MS);
      pq.last.current = next;
      await store.set("pq", pq);
      await server.uploadPqPrekeys(a.deviceId, [wireKey(next)]);
      const stale = st.last.filter((id) => id !== next.id);
      if (stale.length) await server.removePqPrekeys(a.deviceId, "last", stale).catch(() => {});
      out.pqRotated = true;
    }
    if (st.one < PQ_ONE_REFILL_BELOW) {
      const fresh = [];
      for (let i = 0; i < PQ_ONE_TARGET - st.one; i++) fresh.push(generatePqPrekey(a.device, "one", pq.one.nextId + i, t));
      pq.one.nextId += fresh.length;
      for (const k of fresh) pq.one.keys[k.id] = { seed: k.seed };
      const ids = Object.keys(pq.one.keys).map(Number).sort((x, y) => x - y);
      for (const id of ids.slice(0, Math.max(0, ids.length - PQ_ONE_KEEP_LOCAL))) delete pq.one.keys[id];
      await store.set("pq", pq);
      await server.uploadPqPrekeys(a.deviceId, fresh.map(wireKey));
      out.pqUploaded = fresh.length;
    }
    return out;
  }

  // ---- setting up a phone ---------------------------------------------------------------

  // replaceExisting: messaging is already set up on another phone; this becomes the
  // person's phone and every other device of theirs is removed (§3 "New phone / reset").
  async function setupPhone({ label = "iPhone", replaceExisting = false } = {}) {
    return lock(async () => {
      let a = await account();
      if (a && a.userId === userId && a.state === "ready") return status();
      const [existing] = await server.identities([userId]);
      if (a && a.userId === userId && a.kind === "phone" && a.state === "removed") {
        if (existing && existing.sign_pub === toB64(a.identitySignPub)) {
          // This phone's device was removed but its identity is still mine: register a
          // fresh device under the same identity (a removed device can't come back).
          const device = generateDevice();
          const createdAt = now();
          const deviceId = newId();
          const cert = { userId, identitySignPub: a.identitySignPub, deviceId, kind: "phone", signPub: device.signPub, dhPub: device.dhPub, createdAt };
          await store.set("spk", { current: generateSignedPrekey(device, 1, createdAt), previous: [] });
          await store.remove("opk");
          for (const k of await store.keys("sess:")) await store.remove(k);
          a = { ...a, deviceId, device, cert, sigs: certifyDevice(a.identity, device, cert), state: "registering" };
          await store.set("account", a);
        } else {
          a = null; // reset elsewhere: this is a new phone (replaceExisting decides)
        }
      }
      if (!a || a.userId !== userId || a.kind !== "phone") {
        if (existing && !replaceExisting) {
          throw new MessagingError("IDENTITY_EXISTS", "Messaging is already set up on another phone.");
        }
        await store.clear();
        const identity = generateIdentity();
        const device = generateDevice();
        const createdAt = now();
        const deviceId = newId();
        const cert = { userId, identitySignPub: identity.signPub, deviceId, kind: "phone", signPub: device.signPub, dhPub: device.dhPub, createdAt };
        const spk = generateSignedPrekey(device, 1, createdAt);
        a = { v: 1, userId, deviceId, kind: "phone", label, state: "registering", identity, device, identitySignPub: identity.signPub, cert, sigs: certifyDevice(identity, device, cert), replacing: Boolean(existing) };
        await store.set("spk", { current: spk, previous: [] });
        await store.set("account", a);
        await store.set("pins", { [userId]: { signPub: identity.signPub, verified: true, own: true, firstSeenAt: createdAt } });
      }
      // Idempotent from here, so an interrupted setup simply resumes.
      const [now1] = await server.identities([userId]);
      if (!now1) await server.createIdentity(userId, toB64(a.identitySignPub));
      else if (now1.sign_pub !== toB64(a.identitySignPub)) {
        // Another phone took over while this setup was paused: only replace it if asked.
        if (!a.replacing && !replaceExisting) throw new MessagingError("IDENTITY_EXISTS", "Messaging is already set up on another phone.");
        await server.resetIdentity(toB64(a.identitySignPub));
      }
      if (!(await server.device(a.deviceId))) {
        const { current } = await store.get("spk");
        await server.registerDevice(rowFor(a.cert, a.sigs, current, a.label));
      }
      if ((await server.prekeyCount(a.deviceId)) === 0) {
        await store.remove("opk");
        const opks = await newOneTimePrekeys(OPK_TARGET);
        await server.uploadPrekeys(a.deviceId, opks.map((k) => ({ id: k.id, pub: toB64(k.pub) })));
      }
      try { await ensurePqPrekeys(a); } catch { /* next upkeep */ }
      a.state = "ready";
      delete a.replacing;
      await store.set("account", a);
      return status();
    });
  }

  // ---- linking a browser / the laptop app -----------------------------------------------------

  // On the new device. Returns the link code to show as a QR (and to copy).
  async function startLink({ label = "Browser" } = {}) {
    return lock(async () => {
      const [ident] = await server.identities([userId]);
      if (!ident) throw new MessagingError("NO_PHONE", "Set up messaging on your phone first.");
      let a = await account();
      if (!a || a.userId !== userId || a.state !== "awaiting-link") {
        await store.clear();
        const device = generateDevice();
        const createdAt = now();
        const deviceId = newId();
        const identitySignPub = fromB64(ident.sign_pub);
        const cert = { userId, identitySignPub, deviceId, kind: "linked", signPub: device.signPub, dhPub: device.dhPub, createdAt };
        const spk = generateSignedPrekey(device, 1, createdAt);
        a = { v: 1, userId, deviceId, kind: "linked", label, state: "awaiting-link", device, identitySignPub, cert, deviceSig: signCertAsDevice(device, cert) };
        await store.set("spk", { current: spk, previous: [] });
        await store.set("account", a);
      }
      const { current: spk } = await store.get("spk");
      return LINK_PREFIX + toB64(encodeLink({
        u: a.userId, d: a.deviceId, l: a.label, c: a.cert.createdAt,
        s: a.cert.signPub, x: a.cert.dhPub, i: a.identitySignPub, g: a.deviceSig,
        k: { id: spk.id, p: spk.pub, g: spk.sig, c: spk.createdAt },
      }));
    });
  }

  function parseLinkCode(text) {
    const t = String(text || "").trim();
    if (!t.startsWith(LINK_PREFIX)) throw new MessagingError("BAD_LINK", "That isn't a link code from this app.");
    try { return decodeLink(fromB64(t.slice(LINK_PREFIX.length))); } catch { throw new MessagingError("BAD_LINK", "That link code is damaged."); }
  }

  // On the phone, after scanning (or pasting) the new device's code. Returns
  // { label } so the phone can show "Linked Chrome on Mac".
  async function approveLink(text) {
    return lock(async () => {
      const a = await account();
      if (!a || a.kind !== "phone" || a.state !== "ready") throw new MessagingError("NOT_PHONE", "Only your phone can link devices.");
      const p = parseLinkCode(text);
      if (p.u !== userId) throw new MessagingError("OTHER_ACCOUNT", "That device is signed in to a different account.");
      const identitySignPub = p.i;
      if (!equalBytes(identitySignPub, a.identitySignPub)) {
        throw new MessagingError("IDENTITY_MISMATCH", "That device was shown the wrong security key. Don't link it — try again on a trusted network.");
      }
      const cert = { userId, identitySignPub, deviceId: p.d, kind: "linked", signPub: p.s, dhPub: p.x, createdAt: p.c };
      const spk = { id: p.k.id, pub: p.k.p, sig: p.k.g, createdAt: p.k.c };
      const sigs = { identitySig: signCertAsIdentity(a.identity, cert), deviceSig: p.g };
      if (!verifyDeviceCert(a.identitySignPub, cert, sigs)) throw new MessagingError("BAD_LINK", "That link code's signature doesn't check out.");
      if (!verifySignedPrekey(cert.signPub, spk, now())) throw new MessagingError("BAD_LINK", "That link code has expired. Start again on the other device.");
      await server.registerDevice(rowFor(cert, sigs, spk, p.l));
      await store.set("ownDevicesChangedAt", now()); // the engine re-reads my devices before its next send
      return { label: p.l || "device", deviceId: p.d };
    });
  }

  // On the new device: has the phone approved it yet? The caller polls this only
  // while the link screen is open (bounded; §9).
  async function finishLink() {
    return lock(async () => {
      const a = await account();
      if (!a || a.state === "ready") return status();
      if (a.state !== "awaiting-link") throw new MessagingError("NOT_LINKING", "This device isn't waiting to be linked.");
      const row = await server.device(a.deviceId);
      if (!row) return status();
      const cert = certFromRow(row, a.identitySignPub);
      const sigs = { identitySig: fromB64(row.identity_sig), deviceSig: fromB64(row.device_sig) };
      if (!verifyDeviceCert(a.identitySignPub, cert, sigs) || !equalBytes(cert.dhPub, a.device.dhPub)) {
        throw new MessagingError("BAD_LINK", "The server's copy of this device doesn't match. Start linking again.");
      }
      await store.remove("opk");
      const opks = await newOneTimePrekeys(OPK_TARGET);
      await server.uploadPrekeys(a.deviceId, opks.map((k) => ({ id: k.id, pub: toB64(k.pub) })));
      try { await ensurePqPrekeys(a); } catch { /* next upkeep */ }
      a.state = "ready";
      a.cert = cert;
      a.sigs = sigs;
      await store.set("account", a);
      await store.set("pins", { [userId]: { signPub: a.identitySignPub, verified: true, own: true, firstSeenAt: now() } });
      return status();
    });
  }

  // ---- upkeep (on app open, at most daily) ------------------------------------------------

  async function maintain({ force = false } = {}) {
    return lock(async () => {
      const a = await account();
      if (!a || a.state !== "ready") return { skipped: true };
      const t = now();
      const last = (await store.get("maintainedAt")) || 0;
      if (!force && t - last < 24 * 3600 * 1000) {
        // A device that hasn't published PQ prekeys yet (it predates PQXDH) does so
        // on its next open rather than waiting for the daily upkeep.
        if (!(await store.get("pq"))?.last?.current) return { skipped: true, ...(await ensurePqPrekeys(a, t)) };
        return { skipped: true };
      }
      const out = { uploaded: 0, rotated: false };
      // My row still live? If it was removed (here or by a reset elsewhere), stop.
      const mine = await server.device(a.deviceId);
      if (!mine || mine.revoked_at) {
        a.state = "removed";
        await store.set("account", a);
        return { removed: true };
      }
      // Phone: sign any of my devices removed elsewhere (from a linked device) into my list.
      if (a.kind === "phone") { try { if (await publishRemovals(a)) out.signedRemovals = true; } catch { /* next upkeep */ } }
      const left = await server.prekeyCount(a.deviceId);
      if (left < OPK_REFILL_BELOW) {
        const opks = await newOneTimePrekeys(OPK_TARGET - left);
        await server.uploadPrekeys(a.deviceId, opks.map((k) => ({ id: k.id, pub: toB64(k.pub) })));
        out.uploaded = opks.length;
      }
      const spks = await store.get("spk");
      if (t - spks.current.createdAt >= SPK_ROTATE_MS) {
        const next = generateSignedPrekey(a.device, spks.current.id + 1, t);
        spks.previous = [{ ...spks.current, retiredAt: t }, ...spks.previous].filter((p) => t - p.retiredAt < SPK_KEEP_PREVIOUS_MS);
        spks.current = next;
        await store.set("spk", spks);
        await server.updateSignedPrekey(a.deviceId, { spk_id: next.id, spk_pub: toB64(next.pub), spk_sig: toB64(next.sig), spk_created_at_ms: next.createdAt });
        out.rotated = true;
      }
      Object.assign(out, await ensurePqPrekeys(a, t));
      const seen = (await store.get("seen")) || {};
      for (const [k, at] of Object.entries(seen)) if (t - at > SEEN_KEEP_MS) delete seen[k];
      await store.set("seen", seen);
      await store.set("maintainedAt", t);
      return out;
    });
  }

  // What decryptFromDevice needs (session.js), loaded once per batch of messages,
  // plus how to record what a batch used. Call commitPrekeyUse after storing records.
  async function prekeyState() {
    const spks = (await store.get("spk")) || { current: null, previous: [] };
    const opk = (await store.get("opk")) || { nextId: 1, keys: {} };
    const seen = (await store.get("seen")) || {};
    const pq = (await store.get("pq")) || { last: { current: null, previous: [] }, one: { nextId: 1, keys: {} } };
    const all = [spks.current, ...spks.previous].filter(Boolean);
    const lasts = [pq.last.current, ...pq.last.previous].filter(Boolean);
    return {
      signed: (id) => all.find((s) => s.id === id) || null,
      oneTime: (id) => (opk.keys[id] ? { id, ...opk.keys[id] } : null),
      pq: (kind, id) => (kind === "last" ? lasts.find((k) => k.id === id) || null : (pq.one.keys[id] ? { id, ...pq.one.keys[id] } : null)),
      seen: (spkId, ek) => Object.prototype.hasOwnProperty.call(seen, `${spkId}:${ek}`),
    };
  }

  async function commitPrekeyUse({ usedOneTimePrekeyIds = [], usedPqOneTimeIds = [], newPrekeyMessages = [] }) {
    if (!usedOneTimePrekeyIds.length && !usedPqOneTimeIds.length && !newPrekeyMessages.length) return;
    const opk = (await store.get("opk")) || { nextId: 1, keys: {} };
    for (const id of usedOneTimePrekeyIds) delete opk.keys[id];
    await store.set("opk", opk);
    if (usedPqOneTimeIds.length) {
      const pq = await store.get("pq");
      if (pq) { for (const id of usedPqOneTimeIds) delete pq.one.keys[id]; await store.set("pq", pq); }
    }
    const seen = (await store.get("seen")) || {};
    for (const m of newPrekeyMessages) seen[`${m.spkId}:${m.ek}`] = now();
    await store.set("seen", seen);
  }

  // ---- whose devices are whose ------------------------------------------------------------

  // Fold a person's signed removal list into what this device has seen. Only a list
  // that verifies against `trusted` (the identity pinned here) counts; a new identity
  // starts a new list. Never shrinks, so an older list from the server can't undo a
  // removal. Mutates `removedSeen`; returns { ids, generation, changed }.
  function noteRemovals(removedSeen, uid, trusted, row) {
    const pub = toB64(trusted);
    let entry = removedSeen[uid];
    let changed = false;
    if (!entry || entry.signPub !== pub) { entry = removedSeen[uid] = { signPub: pub, generation: 0, ids: [] }; changed = true; }
    if (row) {
      const statement = { userId: uid, generation: Number(row.generation), removedDeviceIds: row.removed_device_ids || [] };
      let ok = false;
      try { ok = verifyDeviceRemovals(trusted, statement, fromB64(row.sig)); } catch { ok = false; }
      if (ok) {
        const ids = canonicalRemovedIds([...entry.ids, ...statement.removedDeviceIds]);
        if (ids.length !== entry.ids.length || statement.generation > entry.generation) changed = true;
        entry.ids = ids;
        entry.generation = Math.max(entry.generation, statement.generation);
      }
    }
    return { ids: entry.ids, generation: entry.generation, changed };
  }

  // Phone only: sign and publish my full removal list with `extraIds` added (and any
  // of my devices the server already shows as removed). Returns the published list,
  // or null when there's nothing new to sign.
  async function publishRemovals(a, extraIds = []) {
    if (a.kind !== "phone" || !a.identity) return null;
    const [rows, serverRemoved] = await Promise.all([server.removals([userId]), server.myRemovedDeviceIds(userId)]);
    const removedSeen = (await store.get("removedSeen")) || {};
    const current = noteRemovals(removedSeen, userId, a.identitySignPub, rows[0]);
    const want = canonicalRemovedIds([...current.ids, ...serverRemoved, ...extraIds].filter((d) => String(d).toLowerCase() !== String(a.deviceId).toLowerCase()));
    const serverGen = Number(rows[0]?.generation) || 0;
    // Nothing to do when the server already holds a list signed by this identity that
    // names every one of them (or there's nothing removed at all and no list yet).
    const serverIds = (() => {
      const r = rows[0];
      if (!r) return null;
      const st = { userId, generation: serverGen, removedDeviceIds: r.removed_device_ids || [] };
      try { return verifyDeviceRemovals(a.identitySignPub, st, fromB64(r.sig)) ? new Set(canonicalRemovedIds(st.removedDeviceIds)) : null; } catch { return null; }
    })();
    if ((!want.length && !rows[0]) || (serverIds && want.every((d) => serverIds.has(d)))) {
      if (current.changed) await store.set("removedSeen", removedSeen);
      return null;
    }
    const generation = Math.max(serverGen, current.generation) + 1;
    const statement = { userId, generation, removedDeviceIds: want };
    const sig = signDeviceRemovals(a.identity, statement);
    await server.publishRemovals(userId, { generation, removed_device_ids: want, sig: toB64(sig) });
    removedSeen[userId] = { signPub: toB64(a.identitySignPub), generation, ids: want };
    await store.set("removedSeen", removedSeen);
    return statement;
  }

  // Returns { people: { [userId]: { identitySignPub, verified, changed, devices: [descriptor + spk] } } }
  // using pinned identities: the first key seen for a person is pinned; a different
  // key later is accepted (Signal's behaviour) but marks them changed + unverified,
  // which the thread shows as "security code changed" (decision 9). My own identity
  // is never replaced from the server — a different one means this device was
  // superseded by a reset elsewhere.
  async function resolveDevices(userIds) {
    const a = await account();
    if (!a || a.state !== "ready") throw new MessagingError("NOT_READY", "Messaging isn't set up on this device.");
    const ids = [...new Set(userIds)];
    // A failed removals read counts as "no list": what this device already verified still applies.
    const [idents, rows, removalRows] = await Promise.all([server.identities(ids), server.devices(ids), server.removals(ids).catch(() => [])]);
    const pins = (await store.get("pins")) || {};
    const removedSeen = (await store.get("removedSeen")) || {};
    let removedChanged = false;
    const people = {};
    let pinsChanged = false;
    for (const uid of ids) {
      const ident = idents.find((r) => r.user_id === uid);
      if (!ident) { people[uid] = { identitySignPub: null, verified: false, changed: false, devices: [] }; continue; }
      const key = fromB64(ident.sign_pub);
      let pin = pins[uid];
      if (uid === userId) {
        if (!equalBytes(key, a.identitySignPub)) {
          a.state = "removed";
          await store.set("account", a);
          throw new MessagingError("REPLACED", "Messaging was reset on your phone. Link this device again.");
        }
      } else if (!pin) {
        pin = pins[uid] = { signPub: key, verified: false, firstSeenAt: now() };
        pinsChanged = true;
      } else if (!equalBytes(pin.signPub, key)) {
        // A key I'd verified changed: sending to them stops until I acknowledge it
        // (engine ensureSendable; §18 finding 7). An unverified change only shows the notice.
        const blocked = Boolean(pin.verified || pin.blocked);
        pin = pins[uid] = { signPub: key, verified: false, changed: true, blocked, changedAt: now(), firstSeenAt: pin.firstSeenAt };
        pinsChanged = true;
      }
      const trusted = uid === userId ? a.identitySignPub : pin.signPub;
      // Devices this person's identity says are removed: never sent to, whatever the
      // server's revoked_at says (crypto/removals.js). Kept per identity, as a union.
      const seen = noteRemovals(removedSeen, uid, trusted, removalRows.find((r) => r.user_id === uid));
      if (seen.changed) removedChanged = true;
      const removed = new Set(seen.ids);
      const devices = [];
      for (const row of rows.filter((r) => r.user_id === uid)) {
        if (removed.has(String(row.device_id).toLowerCase())) continue;
        const cert = certFromRow(row, trusted);
        const sigs = { identitySig: fromB64(row.identity_sig), deviceSig: fromB64(row.device_sig) };
        if (!verifyDeviceCert(trusted, cert, sigs)) continue; // forged or stale: never used
        devices.push({
          userId: uid, deviceId: row.device_id, kind: row.kind, label: row.label,
          identitySignPub: trusted, signPub: cert.signPub, dhPub: cert.dhPub,
          spk: { id: row.spk_id, pub: fromB64(row.spk_pub), sig: fromB64(row.spk_sig), createdAt: Number(row.spk_created_at_ms) },
        });
      }
      people[uid] = { identitySignPub: trusted, verified: uid === userId || Boolean(pin?.verified), changed: Boolean(pin?.changed), blocked: uid !== userId && Boolean(pin?.blocked), devices };
    }
    if (pinsChanged) await store.set("pins", pins);
    if (removedChanged) await store.set("removedSeen", removedSeen);
    return { people };
  }

  // ---- verification (decision 9) -------------------------------------------------------------

  async function pinFor(otherId) {
    const pins = (await store.get("pins")) || {};
    const pin = pins[otherId];
    if (!pin) throw new MessagingError("UNKNOWN", "Message them first so their security code is known.");
    return { pins, pin };
  }

  async function safetyNumberWith(otherId) {
    const a = await account();
    const { pin } = await pinFor(otherId);
    const n = safetyNumber({ userId, signPub: a.identitySignPub }, { userId: otherId, signPub: pin.signPub });
    return n.match(/\d{5}/g).join(" ");
  }

  async function safetyQrWith(otherId) {
    const a = await account();
    const { pin } = await pinFor(otherId);
    return toB64(safetyQr({ userId, signPub: a.identitySignPub }, { userId: otherId, signPub: pin.signPub }));
  }

  // Scanned their QR: verified only if both phones hold the right keys.
  async function confirmSafetyScan(otherId, scannedText) {
    const a = await account();
    const { pins, pin } = await pinFor(otherId);
    let bytes;
    try { bytes = fromB64(String(scannedText).trim()); } catch { return false; }
    const ok = matchSafetyQr(bytes, { userId, signPub: a.identitySignPub }, { userId: otherId, signPub: pin.signPub });
    if (ok) {
      pins[otherId] = { ...pin, verified: true, changed: false, blocked: false, verifiedAt: now() };
      await store.set("pins", pins);
    }
    return ok;
  }

  // After comparing the 60 digits by eye (the fallback when scanning isn't possible).
  async function markVerified(otherId, verified = true) {
    const { pins, pin } = await pinFor(otherId);
    pins[otherId] = { ...pin, verified: Boolean(verified), changed: verified ? false : pin.changed, blocked: verified ? false : pin.blocked, verifiedAt: verified ? now() : null };
    await store.set("pins", pins);
  }

  // "Send anyway" after a verified contact's security code changed: allows sending
  // again; they stay unverified (and the notice stays) until verified afresh.
  async function acknowledgeChange(otherId) {
    const { pins, pin } = await pinFor(otherId);
    pins[otherId] = { ...pin, blocked: false };
    await store.set("pins", pins);
  }

  // ---- my devices -------------------------------------------------------------------------------

  async function myDevices() {
    const a = await account();
    const rows = await server.devices([userId]);
    return rows.map((r) => ({ deviceId: r.device_id, kind: r.kind, label: r.label, thisDevice: a && r.device_id === a.deviceId }));
  }

  async function removeDevice(deviceId) {
    const a = await account();
    if (!a || a.state !== "ready") throw new MessagingError("NOT_READY", "Messaging isn't set up on this device.");
    if (deviceId === a.deviceId && a.kind === "phone") throw new MessagingError("IS_PHONE", "Use Reset messaging to replace this phone.");
    if (a.kind !== "phone") {
      const row = await server.device(deviceId);
      if (row?.kind === "phone") throw new MessagingError("NOT_PHONE", "Only your phone can remove your phone — use Reset messaging there.");
    }
    // The phone signs the removal first, so senders skip the device even if the
    // server's mark were cleared. A linked device can only ask the server; the phone
    // signs that removal at its next upkeep (maintain).
    // (If publishing fails, the removal still goes through; upkeep signs it later.)
    if (a.kind === "phone") { try { await publishRemovals(a, [deviceId]); } catch { /* maintain retries */ } }
    await server.removeDevice(deviceId);
    if (deviceId === a.deviceId) { a.state = "removed"; await store.set("account", a); }
  }

  // Phone only: a new identity; all my other devices are removed and must be re-linked.
  async function reset({ label } = {}) {
    const a = await account();
    if (a && a.kind !== "phone") throw new MessagingError("NOT_PHONE", "Only your phone can reset messaging.");
    await store.clear();
    return setupPhone({ label: label || a?.label || "iPhone", replaceExisting: true });
  }

  // What the engine (step 3) needs to encrypt and decrypt as this device.
  async function me() {
    const a = await account();
    if (!a || a.state !== "ready") throw new MessagingError("NOT_READY", "Messaging isn't set up on this device.");
    return {
      userId, deviceId: a.deviceId, kind: a.kind, identitySignPub: a.identitySignPub,
      signPub: a.device.signPub, dhPub: a.device.dhPub, dhPriv: a.device.dhPriv,
    };
  }

  // For Documents (DOCUMENTS_DESIGN.md §3): this device's signing key, and on the
  // phone the person's identity key, which signs Documents statements (vault
  // settled, recovery key). Never leaves the device; callers must not store it.
  async function signers() {
    const a = await account();
    if (!a || a.state !== "ready") throw new MessagingError("NOT_READY", "Messaging isn't set up on this device.");
    return {
      userId, deviceId: a.deviceId, kind: a.kind,
      device: { signPub: a.device.signPub, signPriv: a.device.signPriv },
      identity: a.kind === "phone" && a.identity ? { signPub: a.identity.signPub, signPriv: a.identity.signPriv } : null,
      identitySignPub: a.identitySignPub,
    };
  }

  return {
    signers,
    status, setupPhone, startLink, approveLink, finishLink, maintain,
    prekeyState, commitPrekeyUse, resolveDevices,
    safetyNumberWith, safetyQrWith, confirmSafetyScan, markVerified, acknowledgeChange,
    myDevices, removeDevice, reset, me,
  };
}
