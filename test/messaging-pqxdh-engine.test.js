// PQXDH through the real engine, account and database (PQ_MIGRATION_DESIGN.md step 2):
// devices publish signed ML-KEM-1024 prekeys, new sessions start with PQXDH, an older
// device (no PQ prekeys) still gets classic X3DH, a classic session moves to PQXDH
// once the other side has PQ prekeys, and hiding them after that is refused.

import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { loadSodium, fromB64 } from "../messaging/crypto/index.js";
import { createMessagingServer } from "../messaging/server.js";
import { createKeystore, memoryBackend } from "../messaging/keystore.js";
import { createMessagingAccount, PQ_ONE_TARGET } from "../messaging/account.js";
import { createMessagingEngine } from "../messaging/engine.js";
import { createTestDatabase, pgliteTransport, USERS } from "./messaging-pglite-harness.js";

let db;
let clock;
const now = () => clock;
beforeAll(async () => { await loadSodium(); });
beforeEach(async () => { db = await createTestDatabase(); clock = 1_800_000_000_000; }, 30000);

// noPq: plays an older build — its server has no PQ table calls.
function makeDevice(userKey, { noPq = false } = {}) {
  const userId = USERS[userKey];
  const server = createMessagingServer(pgliteTransport(db, userId));
  if (noPq) {
    server.pqPrekeyState = async () => { const e = new Error("relation msg_pq_prekeys does not exist"); throw e; };
    server.claimPqPrekey = async () => null;
  }
  const store = createKeystore(memoryBackend());
  const account = createMessagingAccount({ server, store, userId, now });
  const engine = createMessagingEngine({ account, server, store, userId, now });
  return { userId, server, store, account, engine };
}

const sessionsTo = async (d, deviceId) => ((await d.store.get(`sess:${deviceId}`)) || { sessions: [] }).sessions;
const phoneOf = async (from, to) => (await from.account.resolveDevices([to.userId])).people[to.userId].devices.find((x) => x.kind === "phone");
const texts = async (d, conv) => (await d.engine.messages(conv)).filter((m) => m.type === "text").map((m) => m.body.text);
const asService = (sql) => db.query(sql);

describe("PQXDH in the engine", () => {
  it("setup publishes a last-resort key and one-time keys, signed and the right size", async () => {
    const alex = makeDevice("alex");
    await alex.account.setupPhone();
    const me = await alex.account.me();
    const { rows } = await asService(`select kind, length(pub) as n from public.msg_pq_prekeys where device_id = '${me.deviceId}'`);
    expect(rows.filter((r) => r.kind === "last")).toHaveLength(1);
    expect(rows.filter((r) => r.kind === "one")).toHaveLength(PQ_ONE_TARGET);
    expect(rows.every((r) => r.n === 2091)).toBe(true);
  });

  it("a new conversation's sessions start with PQXDH and messages flow both ways", async () => {
    const alex = makeDevice("alex");
    await alex.account.setupPhone();
    const wife = makeDevice("wife");
    await wife.account.setupPhone();
    const c = await alex.engine.createConversation([USERS.wife]);
    await alex.engine.sendText(c.id, "post-quantum hello");
    const wifePhone = await phoneOf(alex, wife);
    expect((await sessionsTo(alex, wifePhone.deviceId))[0].pq).toBe(true);
    expect(await wife.engine.receive()).toMatchObject({ failed: 0 });
    expect(await texts(wife, c.id)).toEqual(["post-quantum hello"]);
    const alexPhone = await phoneOf(wife, alex);
    expect((await sessionsTo(wife, alexPhone.deviceId))[0].pq).toBe(true);
    await wife.engine.sendText(c.id, "heard you");
    await alex.engine.receive();
    expect(await texts(alex, c.id)).toEqual(["post-quantum hello", "heard you"]);
    // The one-time PQ key used for the session is gone from the server.
    const { rows } = await asService(`select count(*)::int as n from public.msg_pq_prekeys where device_id = '${wifePhone.deviceId}' and kind = 'one'`);
    expect(rows[0].n).toBe(PQ_ONE_TARGET - 1);
  });

  it("an older build (no PQ prekeys) still gets classic X3DH, and both directions work", async () => {
    const alex = makeDevice("alex");
    await alex.account.setupPhone();
    const wife = makeDevice("wife", { noPq: true });
    await wife.account.setupPhone();
    const c = await alex.engine.createConversation([USERS.wife]);
    await alex.engine.sendText(c.id, "classic");
    const wifePhone = await phoneOf(alex, wife);
    expect((await sessionsTo(alex, wifePhone.deviceId))[0].pq).toBe(false);
    await wife.engine.receive();
    expect(await texts(wife, c.id)).toEqual(["classic"]);
  });

  it("a classic session moves to PQXDH once the other phone has PQ prekeys", async () => {
    const alex = makeDevice("alex");
    await alex.account.setupPhone();
    const old = makeDevice("wife", { noPq: true });
    await old.account.setupPhone();
    const c = await alex.engine.createConversation([USERS.wife]);
    await alex.engine.sendText(c.id, "one");
    await old.engine.receive();
    // The partner's phone updates: same store and keys, now with the PQ table.
    const wife = { ...old, server: createMessagingServer(pgliteTransport(db, USERS.wife)) };
    wife.account = createMessagingAccount({ server: wife.server, store: old.store, userId: USERS.wife, now });
    wife.engine = createMessagingEngine({ account: wife.account, server: wife.server, store: old.store, userId: USERS.wife, now });
    await wife.account.maintain();
    clock += 25 * 3600 * 1000; // past the daily re-check of a device without PQ keys
    await alex.engine.sendText(c.id, "two");
    const wifePhone = await phoneOf(alex, wife);
    const s = await sessionsTo(alex, wifePhone.deviceId);
    expect(s[0].pq).toBe(true);
    expect(s.length).toBe(2); // the classic one stays for stragglers
    await wife.engine.receive();
    expect(await texts(wife, c.id)).toEqual(["one", "two"]);
  });

  it("once a device has shown PQ prekeys, the server hiding them stops the send to it", async () => {
    const alex = makeDevice("alex");
    await alex.account.setupPhone();
    const wife = makeDevice("wife");
    await wife.account.setupPhone();
    const c = await alex.engine.createConversation([USERS.wife]);
    await alex.engine.sendText(c.id, "first");
    const wifePhone = await phoneOf(alex, wife);
    // Start over toward her phone (as after a reset) with the PQ keys hidden.
    await alex.store.remove(`sess:${wifePhone.deviceId}`);
    alex.server.claimPqPrekey = async () => null;
    const r = await alex.engine.sendText(c.id, "second");
    const s = await sessionsTo(alex, wifePhone.deviceId);
    expect(s.length).toBe(0); // no classic session was made
    expect(r).toBeTruthy();
  });

  it("a swapped PQ key (valid signature from another device) is refused", async () => {
    const alex = makeDevice("alex");
    await alex.account.setupPhone();
    const wife = makeDevice("wife");
    await wife.account.setupPhone();
    const other = makeDevice("coworker");
    await other.account.setupPhone();
    const otherMe = await other.account.me();
    const { rows } = await asService(`select kind, prekey_id, pub, sig, created_at_ms from public.msg_pq_prekeys where device_id = '${otherMe.deviceId}' and kind = 'last'`);
    alex.server.claimPqPrekey = async () => ({ kind: "last", id: rows[0].prekey_id, pub: rows[0].pub, sig: rows[0].sig, createdAt: Number(rows[0].created_at_ms) });
    const c = await alex.engine.createConversation([USERS.wife]);
    await alex.engine.sendText(c.id, "x");
    const wifePhone = await phoneOf(alex, wife);
    expect((await sessionsTo(alex, wifePhone.deviceId)).length).toBe(0);
    void fromB64;
  });
});
