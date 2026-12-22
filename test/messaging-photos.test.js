// Photos in Messages (MESSAGING_DESIGN.md §20): the attachment crypto, the envelope
// rules, the msg_blobs access functions in a real Postgres, and a photo end to end
// between the owner's phone, his browser and the partner's phone.

import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { loadSodium, sealAttachment, openAttachment } from "../messaging/crypto/index.js";
import { createMessagingServer } from "../messaging/server.js";
import { createKeystore, memoryBackend } from "../messaging/keystore.js";
import { createMessagingAccount } from "../messaging/account.js";
import { createMessagingEngine } from "../messaging/engine.js";
import { parseEnvelope } from "../messaging/envelope.js";
import { uploadPhoto, loadPhoto, fitSize, PhotoError } from "../messaging/photos.js";
import { createTestDatabase, pgliteTransport, USERS } from "./messaging-pglite-harness.js";

let db;
let clock;
const now = () => clock;
beforeAll(async () => { await loadSodium(); });
beforeEach(async () => { db = await createTestDatabase(); clock = 1_800_000_000_000; }, 30000);

const jpeg = (n = 5000) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + 7) & 0xff; b[0] = 0xff; b[1] = 0xd8; return b; };

describe("attachment crypto", () => {
  it("round-trips, and refuses a changed blob, a wrong hash or a wrong key", async () => {
    const plain = jpeg();
    const s = await sealAttachment(plain);
    expect(s.blob.length).toBe(plain.length + 4 + 24 + 16);
    expect(await openAttachment(s.blob, s)).toEqual(plain);
    const flipped = s.blob.slice(); flipped[40] ^= 1;
    await expect(openAttachment(flipped, s)).rejects.toThrow(/hash/);
    await expect(openAttachment(s.blob, { ...s, sha256: "0".repeat(64) })).rejects.toThrow(/hash/);
    const other = await sealAttachment(plain);
    await expect(openAttachment(s.blob, { key: other.key, sha256: s.sha256 })).rejects.toThrow(/decrypt/);
    // A blob re-hashed by a server that changed it still fails to decrypt.
    await expect(openAttachment(flipped, { key: s.key, sha256: await (async () => {
      const d = await crypto.subtle.digest("SHA-256", flipped); return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
    })() })).rejects.toThrow(/decrypt/);
    expect(s.key).not.toBe(other.key);
  });
});

describe("photo envelope", () => {
  const base = { blob: "e0000000-0000-4000-8000-0000000000b1", key: "A".repeat(43), sha256: "a".repeat(64), mime: "image/jpeg", size: 100, w: 1600, h: 1200, preview: "AAAA", caption: "Look" };
  const env = (body) => ({ v: 1, type: "photo", conv: "c1", id: "m1", sentAt: "2026-12-13T10:00:00.000Z", body });
  it("accepts a well-formed photo", () => {
    expect(parseEnvelope(env(base)).body).toEqual(base);
    expect(parseEnvelope(env({ ...base, preview: null, caption: "  " })).body).toMatchObject({ preview: null, caption: null });
  });
  it("refuses anything off-shape", () => {
    for (const bad of [
      { blob: "not-a-uuid" }, { blob: "E0000000-0000-4000-8000-0000000000B1" }, { key: "short" }, { sha256: "z".repeat(64) },
      { mime: "image/png" }, { size: 0 }, { size: 6291457 }, { w: 0 }, { h: 10001 }, { preview: "<script>" }, { preview: "A".repeat(6001) },
      { caption: "x".repeat(4001) },
    ]) expect(() => parseEnvelope(env({ ...base, ...bad })), JSON.stringify(bad)).toThrow();
  });
});

function makeDevice(userKey) {
  const userId = USERS[userKey];
  const server = createMessagingServer(pgliteTransport(db, userId));
  const store = createKeystore(memoryBackend());
  const account = createMessagingAccount({ server, store, userId, now });
  const engine = createMessagingEngine({ account, server, store, userId, now });
  return { userId, server, store, account, engine, rpc: (n, a) => pgliteTransport(db, userId).rpc(n, a) };
}

async function household() {
  const alexPhone = makeDevice("alex");
  await alexPhone.account.setupPhone();
  const alexBrowser = makeDevice("alex");
  await alexPhone.account.approveLink(await alexBrowser.account.startLink({ label: "Chrome" }));
  await alexBrowser.account.finishLink();
  const wife = makeDevice("wife");
  await wife.account.setupPhone();
  return { alexPhone, alexBrowser, wife };
}

// R2 stand-in that asks the real msg_blob_* functions, as doc-storage does.
function objectStore() {
  const objects = new Map();
  return {
    objects,
    as(device) {
      return {
        async put(blob, bytes, readers) {
          if (!(await device.rpc("msg_blob_claim", { p_blob: blob, p_size: bytes.length, p_readers: readers }))) { const e = new Error("403"); e.status = 403; throw e; }
          objects.set(blob, bytes.slice());
        },
        async get(blob) {
          if (!(await device.rpc("msg_blob_readable", { p_blob: blob }))) { const e = new Error("403"); e.status = 403; throw e; }
          if (!objects.has(blob)) { const e = new Error("404"); e.status = 404; throw e; }
          return objects.get(blob).slice();
        },
      };
    },
  };
}
const cacheOf = (d) => ({ get: (id) => d.engine.cachedPhoto(id), set: (id, b) => d.engine.cachePhoto(id, b) });

describe("msg_blobs access", () => {
  it("the sender claims an id once, for people they can message; only they and the readers may fetch; only the sender may delete", async () => {
    const { alexPhone, wife } = await household();
    const stranger = makeDevice("stranger");
    const id = "e0000000-0000-4000-8000-000000000001";
    expect(await alexPhone.rpc("msg_blob_claim", { p_blob: id, p_size: 1000, p_readers: [USERS.alex, USERS.wife] })).toBe(true);
    expect(await alexPhone.rpc("msg_blob_claim", { p_blob: id, p_size: 1000, p_readers: [USERS.alex, USERS.wife] })).toBe(false); // no reuse
    expect(await wife.rpc("msg_blob_claim", { p_blob: id, p_size: 10, p_readers: [USERS.wife] })).toBe(false); // nor by someone else
    expect(await wife.rpc("msg_blob_readable", { p_blob: id })).toBe(true);
    expect(await alexPhone.rpc("msg_blob_readable", { p_blob: id })).toBe(true);
    expect(await stranger.rpc("msg_blob_readable", { p_blob: id })).toBe(false);
    expect(await wife.rpc("msg_blob_deletable", { p_blob: id })).toBe(false);
    expect(await alexPhone.rpc("msg_blob_deletable", { p_blob: id })).toBe(true);
    const id2 = "e0000000-0000-4000-8000-000000000002";
    expect(await alexPhone.rpc("msg_blob_claim", { p_blob: id2, p_size: 1000, p_readers: [USERS.stranger] })).toBe(false); // not a contact
    expect(await alexPhone.rpc("msg_blob_claim", { p_blob: id2, p_size: 7 * 1024 * 1024, p_readers: [USERS.wife] })).toBe(false); // too big
    expect(await stranger.rpc("msg_blob_claim", { p_blob: id2, p_size: 10, p_readers: [USERS.stranger] })).toBe(false); // no messaging account
    // 60 an hour per person (the one above counts).
    for (let i = 3; i <= 61; i++) expect(await alexPhone.rpc("msg_blob_claim", { p_blob: `e0000000-0000-4000-8000-${String(i).padStart(12, "0")}`, p_size: 10, p_readers: [USERS.wife] })).toBe(true);
    expect(await alexPhone.rpc("msg_blob_claim", { p_blob: "e0000000-0000-4000-8000-000000000099", p_size: 10, p_readers: [USERS.wife] })).toBe(false);
  });
});

describe("a photo end to end", () => {
  it("works in a group mixing household and business people (readers need only share the conversation)", async () => {
    const { alexPhone, wife } = await household();
    const coworker = makeDevice("coworker");
    await coworker.account.setupPhone();
    const store = objectStore();
    const g = await alexPhone.engine.createConversation([USERS.wife, USERS.coworker], { name: "Mixed" });
    await wife.engine.receive();
    await coworker.engine.receive();
    const body = await uploadPhoto({ bytes: jpeg(), w: 10, h: 10 }, { storage: store.as(wife), readers: g.members });
    await wife.engine.sendPhoto(g.id, body);
    await coworker.engine.receive();
    const got = (await coworker.engine.messages(g.id)).find((m) => m.type === "photo");
    expect(await loadPhoto(got.body, { storage: store.as(coworker), cache: cacheOf(coworker) })).toEqual(jpeg());
  });

  it("Jamie and Alex's browser get the same picture; a changed blob is refused; it goes with its message", async () => {
    const { alexPhone, alexBrowser, wife } = await household();
    const store = objectStore();
    const c = await alexPhone.engine.createConversation([USERS.wife]);
    const picture = jpeg(20000);
    const body = await uploadPhoto({ bytes: picture, w: 800, h: 600, preview: "AAAA" }, { storage: store.as(alexPhone), readers: c.members, caption: "Dinner" });
    await alexPhone.engine.sendPhoto(c.id, body);
    await wife.engine.receive();
    await alexBrowser.engine.receive();
    const got = (await wife.engine.messages(c.id)).find((m) => m.type === "photo");
    expect(got.body).toMatchObject({ blob: body.blob, w: 800, h: 600, caption: "Dinner" });
    expect((await wife.engine.conversations())[0].unread).toBe(1);
    expect(await loadPhoto(got.body, { storage: store.as(wife), cache: cacheOf(wife) })).toEqual(picture);
    expect(await wife.engine.cachedPhoto(body.blob)).toEqual(picture);
    const mine = (await alexBrowser.engine.messages(c.id)).find((m) => m.type === "photo");
    expect(await loadPhoto(mine.body, { storage: store.as(alexBrowser), cache: cacheOf(alexBrowser) })).toEqual(picture);

    // The store swaps the bytes: the browser (no copy yet) refuses it.
    const tampered = store.objects.get(body.blob).slice(); tampered[50] ^= 0xff;
    store.objects.set(body.blob, tampered);
    const fresh = makeDevice("alex");
    await expect(loadPhoto(mine.body, { storage: store.as(fresh), cache: { get: async () => null, set: async () => {} } })).rejects.toMatchObject({ code: "TAMPERED" });

    // Deleting the message drops the device's copy at the next sweep.
    await wife.engine.deleteForMe(c.id, got.id);
    await wife.engine.sweepAll();
    expect(await wife.engine.cachedPhoto(body.blob)).toBeNull();
  });

  it("someone outside the conversation can't download it, and an expired blob reads as gone", async () => {
    const { alexPhone } = await household();
    const store = objectStore();
    const c = await alexPhone.engine.createConversation([USERS.wife]);
    const body = await uploadPhoto({ bytes: jpeg(), w: 10, h: 10 }, { storage: store.as(alexPhone), readers: c.members });
    const coworker = makeDevice("coworker");
    await expect(loadPhoto(body, { storage: store.as(coworker), cache: { get: async () => null, set: async () => {} } })).rejects.toBeInstanceOf(PhotoError);
    await db.exec(`update public.msg_blobs set created_at = now() - interval '31 days'`);
    await expect(loadPhoto(body, { storage: store.as(alexPhone), cache: { get: async () => null, set: async () => {} } })).rejects.toMatchObject({ code: "GONE" });
  });

  it("fits a picture inside the longest side", () => {
    expect(fitSize(4032, 3024)).toEqual({ w: 1600, h: 1200 });
    expect(fitSize(800, 600)).toEqual({ w: 800, h: 600 });
    expect(fitSize(3000, 100, 24)).toEqual({ w: 24, h: 1 });
  });
});
