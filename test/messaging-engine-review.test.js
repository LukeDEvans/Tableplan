// Regression tests for the messaging app-layer review (MESSAGING_DESIGN.md §18). Each
// reproduces a finding against a real Postgres with the real migration and row
// security (test/messaging-pglite-harness.js), then shows it fixed.

import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { loadSodium } from "../messaging/crypto/index.js";
import { createMessagingServer } from "../messaging/server.js";
import { createKeystore, memoryBackend } from "../messaging/keystore.js";
import { createMessagingAccount, SPK_ROTATE_MS } from "../messaging/account.js";
import { createMessagingEngine, HELD_KEEP_MS } from "../messaging/engine.js";
import { createTestDatabase, pgliteTransport, USERS } from "./messaging-pglite-harness.js";

let db;
let clock;
const now = () => clock;
const DAY = 24 * 3600 * 1000;
beforeAll(async () => { await loadSodium(); });
beforeEach(async () => { db = await createTestDatabase(); clock = 1_800_000_000_000; }, 30000);

function makeDevice(userKey, { store = createKeystore(memoryBackend()), serverWrap = (s) => s } = {}) {
  const userId = USERS[userKey];
  const server = serverWrap(createMessagingServer(pgliteTransport(db, userId)));
  const account = createMessagingAccount({ server, store, userId, now });
  const engine = createMessagingEngine({ account, server, store, userId, now });
  return { userId, server, store, account, engine };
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

const texts = async (d, conv) => (await d.engine.messages(conv)).filter((m) => m.type === "text").map((m) => m.body.text);
const service = (sql) => db.exec(`reset role; ${sql}`);

describe("finding 1: leaving or being removed erases the messages here", () => {
  it("leave deletes the conversation's plaintext right away", async () => {
    const { alexPhone, wife } = await household();
    const c = await alexPhone.engine.createConversation([USERS.wife], { name: "Plans" });
    await alexPhone.engine.sendText(c.id, "secret");
    await wife.engine.receive();
    await wife.engine.leave(c.id);
    expect(await wife.store.get(`msgs:${c.id}`)).toBe(null);
  });

  it("being removed by someone else deletes it too", async () => {
    const { alexPhone, wife } = await household();
    const c = await alexPhone.engine.createConversation([USERS.wife], { name: "Plans" });
    await alexPhone.engine.sendText(c.id, "secret");
    await wife.engine.receive();
    await alexPhone.engine.removeMember(c.id, USERS.wife);
    await wife.engine.receive();
    expect(await wife.store.get(`msgs:${c.id}`)).toBe(null);
    expect((await wife.engine.conversations()).length).toBe(0);
  });

  it("the sweep erases messages a left conversation still holds (older data)", async () => {
    const { alexPhone, wife } = await household();
    const c = await alexPhone.engine.createConversation([USERS.wife]);
    await alexPhone.engine.sendText(c.id, "secret");
    await wife.engine.receive();
    const conv = await wife.store.get(`conv:${c.id}`);
    await wife.store.set(`conv:${c.id}`, { ...conv, left: true }); // left, as an older build stored it
    await wife.engine.sweepAll();
    expect(await wife.store.get(`msgs:${c.id}`)).toBe(null);
  });

  it("leaving on one of my devices closes it on the others (finding 10)", async () => {
    const { alexPhone, alexBrowser, wife } = await household();
    const c = await alexPhone.engine.createConversation([USERS.wife], { name: "Plans" });
    await alexPhone.engine.sendText(c.id, "secret");
    await alexBrowser.engine.receive();
    await alexPhone.engine.leave(c.id);
    await alexBrowser.engine.receive();
    expect((await alexBrowser.engine.conversations()).length).toBe(0);
    expect(await alexBrowser.store.get(`msgs:${c.id}`)).toBe(null);
    void wife;
  });

  it("held messages expire and are capped (finding 11)", async () => {
    const { alexPhone } = await household();
    await alexPhone.store.set("held:x1", [{ at: clock - HELD_KEEP_MS - 1, row: {}, sender: {}, env: { id: "old" } }]);
    await alexPhone.store.set("held:x2", [{ at: clock, row: {}, sender: {}, env: { id: "new" } }]);
    await alexPhone.engine.sweepAll();
    expect(await alexPhone.store.get("held:x1")).toBe(null);
    expect((await alexPhone.store.get("held:x2")).length).toBe(1);
  });
});

describe("finding 3: a forged inbox row can't destroy a working session", () => {
  it("real messages already in flight still decrypt after a garbage row triggers repair", async () => {
    const { alexPhone, wife } = await household();
    const c = await alexPhone.engine.createConversation([USERS.wife]);
    await wife.engine.receive();
    await wife.engine.sendText(c.id, "one");
    await alexPhone.engine.receive();
    await wife.engine.sendText(c.id, "in flight"); // waiting in the owner's inbox
    const alexDev = (await alexPhone.account.me()).deviceId;
    const wifeDev = (await wife.account.me()).deviceId;
    // The server operator slips a garbage row in front of it, naming the partner's device.
    await service(`insert into public.msg_inbox (id, recipient_device_id, sender_device_id, sender_user_id, conversation_id, ciphertext)
      overriding system value values (1, '${alexDev}', '${wifeDev}', '${USERS.wife}', '${c.id}', 'AgEAAAA')`);
    const r = await alexPhone.engine.receive();
    expect(r.failed).toBe(1);
    expect(await texts(alexPhone, c.id)).toEqual(["one", "in flight"]);
  });
});

describe("finding 4: a row committed late is never skipped", () => {
  it("a lower-id row that shows up after higher ones were fetched is still delivered", async () => {
    const { alexPhone, wife } = await household();
    const c = await alexPhone.engine.createConversation([USERS.wife]);
    await wife.engine.receive();
    await service(`select setval(pg_get_serial_sequence('public.msg_inbox', 'id'), 1000)`);
    await wife.engine.sendText(c.id, "first");
    await alexPhone.engine.receive(); // fetched and acknowledged ids above 1000
    // A slower sender's row gets a low id but commits now (identity values are handed
    // out before commit). Re-send a real ciphertext under id 2.
    const alexDev = (await alexPhone.account.me()).deviceId;
    const wifeDev = (await wife.account.me()).deviceId;
    const held = [];
    const capture = { ...wife.server, send: async (conv, dev, items) => { held.push(...items); return items.length; } };
    const wife2 = createMessagingEngine({ account: wife.account, server: capture, store: wife.store, userId: USERS.wife, now });
    await wife2.sendText(c.id, "late");
    const mine = held.find((i) => i.device === alexDev);
    await service(`insert into public.msg_inbox (id, recipient_device_id, sender_device_id, sender_user_id, conversation_id, ciphertext)
      overriding system value values (500, '${alexDev}', '${wifeDev}', '${USERS.wife}', '${c.id}', '${mine.ct}')`);
    await alexPhone.engine.receive();
    expect(await texts(alexPhone, c.id)).toEqual(["first", "late"]);
  });
});

describe("finding 5: a failure part-way through receiving loses nothing and invents nothing", () => {
  it("an acknowledgement that fails leads to no duplicates, no false 'undecryptable', no resets", async () => {
    let failAck = true;
    const { alexPhone, wife } = await household();
    const flaky = makeDevice("alex", { store: alexPhone.store, serverWrap: (s) => ({ ...s, ack: async (...a) => { if (failAck) throw new Error("network"); return s.ack(...a); } }) });
    const c = await alexPhone.engine.createConversation([USERS.wife]);
    await wife.engine.receive();
    await wife.engine.sendText(c.id, "a");
    await wife.engine.sendText(c.id, "b");
    await flaky.engine.receive(); // filed, but the ack never reached the server
    failAck = false;
    const r = await flaky.engine.receive(); // the same rows come back
    expect(r.failed).toBe(0);
    expect(await texts(alexPhone, c.id)).toEqual(["a", "b"]);
    expect((await alexPhone.engine.messages(c.id)).some((m) => m.body?.op === "undecryptable")).toBe(false);
  });

  it("an envelope decrypted but not yet filed (the app stopped) is filed on the next run", async () => {
    const { alexPhone, wife } = await household();
    const c = await alexPhone.engine.createConversation([USERS.wife]);
    await wife.engine.receive();
    await wife.engine.sendText(c.id, "parked");
    // Simulate a stop right after the record + parked envelope were stored.
    const realSet = alexPhone.store.set;
    let stopAfterPark = true;
    alexPhone.store.set = async (k, v) => { await realSet(k, v); if (stopAfterPark && k.startsWith("pend:")) { stopAfterPark = false; throw new Error("app stopped"); } };
    await alexPhone.engine.receive().catch(() => null);
    alexPhone.store.set = realSet;
    await alexPhone.engine.receive();
    expect(await texts(alexPhone, c.id)).toEqual(["parked"]);
  });
});

describe("finding 6: one unreachable device never stops a send", () => {
  it("a linked browser with an expired signed prekey is skipped; the phone still gets it", async () => {
    const { alexPhone, wife } = await household();
    const wifeBrowser = makeDevice("wife");
    await wife.account.approveLink(await wifeBrowser.account.startLink());
    await wifeBrowser.account.finishLink();
    clock += SPK_ROTATE_MS + DAY;
    await wife.account.maintain({ force: true }); // her phone rotates; the browser never opens
    clock += 31 * DAY; // the browser's signed prekey is now past 60 days
    const c = await alexPhone.engine.createConversation([USERS.wife]);
    const id = await alexPhone.engine.sendText(c.id, "still arrives");
    await wife.engine.receive();
    expect(await texts(wife, c.id)).toEqual(["still arrives"]);
    expect((await alexPhone.engine.messages(c.id)).find((m) => m.id === id).status).toBe("sent");
  });

  it("nobody reachable shows Not delivered, and Retry sends it later", async () => {
    const { alexPhone, wife } = await household();
    const c = await alexPhone.engine.createConversation([USERS.wife]);
    await wife.engine.receive();
    const wifeDev = (await wife.account.me()).deviceId;
    await service(`update public.msg_devices set revoked_at = now() where device_id = '${wifeDev}'`);
    clock += 61 * 1000;
    const id = await alexPhone.engine.sendText(c.id, "anyone?");
    expect((await alexPhone.engine.messages(c.id)).find((m) => m.id === id).status).toBe("failed");
    // She sets up again (a new device); Retry delivers it.
    const wife2 = makeDevice("wife", { store: wife.store });
    expect(await wife2.account.maintain({ force: true })).toEqual({ removed: true });
    await wife2.account.setupPhone();
    clock += 61 * 1000;
    expect(await alexPhone.engine.retry(c.id, id)).toBe("sent");
  });
});

describe("finding 7: a verified contact's changed code blocks sending until acknowledged", () => {
  it("refuses to send, stores nothing, then sends after Send anyway", async () => {
    const { alexPhone, wife } = await household();
    const c = await alexPhone.engine.createConversation([USERS.wife]);
    await wife.engine.receive();
    await alexPhone.account.markVerified(USERS.wife);
    const newWife = makeDevice("wife");
    await newWife.account.setupPhone({ replaceExisting: true }); // a new key (or a server swapping it)
    clock += 61 * 1000;
    await expect(alexPhone.engine.sendText(c.id, "verified-only secret")).rejects.toMatchObject({ code: "SAFETY_CHANGED" });
    expect(await texts(alexPhone, c.id)).toEqual([]);
    expect(await newWife.engine.receive()).toMatchObject({ received: 0 });
    await alexPhone.engine.acknowledgeSafetyChange(USERS.wife);
    await alexPhone.engine.sendText(c.id, "after checking");
    await newWife.engine.receive();
    expect(await texts(newWife, c.id)).toEqual(["after checking"]);
  });

  it("an unverified contact's change only shows the notice (decision 9)", async () => {
    const { alexPhone, wife } = await household();
    const c = await alexPhone.engine.createConversation([USERS.wife]);
    await wife.engine.receive();
    const newWife = makeDevice("wife");
    await newWife.account.setupPhone({ replaceExisting: true });
    clock += 61 * 1000;
    await alexPhone.engine.sendText(c.id, "fine");
    expect(await texts(alexPhone, c.id)).toEqual(["fine"]);
  });
});

describe("finding 8: a linked device can't remove the phone; a removed phone recovers", () => {
  it("refuses on the browser, and a phone removed anyway re-registers under the same identity", async () => {
    const { alexPhone, alexBrowser, wife } = await household();
    const phoneDev = (await alexPhone.account.me()).deviceId;
    await expect(alexBrowser.account.removeDevice(phoneDev)).rejects.toMatchObject({ code: "NOT_PHONE" });
    await service(`update public.msg_devices set revoked_at = now() where device_id = '${phoneDev}'`); // e.g. an older build
    expect(await alexPhone.account.maintain({ force: true })).toEqual({ removed: true });
    const st = await alexPhone.account.setupPhone();
    expect(st.state).toBe("ready");
    expect(st.deviceId).not.toBe(phoneDev);
    // Same identity: The partner sees no security-code change.
    const c = await alexPhone.engine.createConversation([USERS.wife]);
    await alexPhone.engine.sendText(c.id, "back");
    await wife.engine.receive();
    expect(await texts(wife, c.id)).toEqual(["back"]);
    expect((await wife.account.resolveDevices([USERS.alex])).people[USERS.alex].changed).toBe(false);
  });
});

describe("finding 12: read receipts off also hides others' receipts", () => {
  it("doesn't record their read state", async () => {
    const { alexPhone, wife } = await household();
    const c = await alexPhone.engine.createConversation([USERS.wife]);
    const id = await alexPhone.engine.sendText(c.id, "x");
    await alexPhone.engine.setReadReceipts(false);
    await wife.engine.receive();
    await wife.engine.markRead(c.id);
    await alexPhone.engine.receive();
    expect((await alexPhone.engine.messages(c.id)).find((m) => m.id === id).readBy).toEqual({});
  });
});

describe("finding 13: two tabs don't overwrite each other", () => {
  it("a send in one tab and a receive in another both keep their messages", async () => {
    const { alexPhone, wife } = await household();
    const c = await alexPhone.engine.createConversation([USERS.wife]);
    await wife.engine.receive();
    await wife.engine.sendText(c.id, "from her");
    const tab2 = makeDevice("alex", { store: alexPhone.store }); // same device, second tab
    await Promise.all([alexPhone.engine.sendText(c.id, "from me"), tab2.engine.receive()]);
    expect((await texts(alexPhone, c.id)).sort()).toEqual(["from her", "from me"]);
  });
});

describe("found in UI QA: a device linked moments ago gets the next send", () => {
  it("the phone's cached device list is refreshed by the link, so the browser sees the new conversation and its copy", async () => {
    const alexPhone = makeDevice("alex");
    await alexPhone.account.setupPhone();
    const wife = makeDevice("wife");
    await wife.account.setupPhone();
    const first = await alexPhone.engine.createConversation([USERS.wife], { name: "Earlier" }); // caches the owner's devices
    await alexPhone.engine.sendText(first.id, "warm the cache");
    const browser = makeDevice("alex");
    await alexPhone.account.approveLink(await browser.account.startLink());
    await browser.account.finishLink();
    const c = await alexPhone.engine.createConversation([USERS.wife], { name: "Plans" }); // within the cache minute
    await alexPhone.engine.sendText(c.id, "milk?");
    await browser.engine.receive();
    expect(await texts(browser, c.id)).toEqual(["milk?"]);
  });

  it("a copy of my own message for a conversation this device doesn't know yet is held, then shown", async () => {
    const { alexPhone, alexBrowser, wife } = await household();
    const c = await alexPhone.engine.createConversation([USERS.wife]);
    await alexBrowser.engine.receive();
    await alexBrowser.store.remove(`conv:${c.id}`); // as if the group_create never reached it
    await alexPhone.engine.sendText(c.id, "mine");
    expect(await alexBrowser.engine.receive()).toMatchObject({ received: 0 });
    await alexPhone.store.remove("ownDevices"); // the phone sends the browser the conversation again
    await alexPhone.engine.receive();
    await alexBrowser.engine.receive();
    expect(await texts(alexBrowser, c.id)).toEqual(["mine"]);
    void wife;
  });
});
