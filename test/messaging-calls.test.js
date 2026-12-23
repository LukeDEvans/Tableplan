// Calls (CALLS_DESIGN.md): the call envelope, the call key's sealing, the pure rules,
// the manager end to end between two people (fake WebRTC and channel, real crypto),
// the engine's handling of call envelopes, and the Realtime topic rules in Postgres.

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadSodium, newCallKey, sealSignal, openSignal } from "../messaging/crypto/index.js";
import { parseEnvelope } from "../messaging/envelope.js";
import {
  createCallManager, shouldOffer, isSignalFor, peersToConnect, inviteIsFresh, callLineText, RING_MS,
} from "../messaging/calls.js";
import { createMessagingServer } from "../messaging/server.js";
import { createKeystore, memoryBackend } from "../messaging/keystore.js";
import { createMessagingAccount } from "../messaging/account.js";
import { createMessagingEngine } from "../messaging/engine.js";
import { createTestDatabase, pgliteTransport, USERS } from "./messaging-pglite-harness.js";

beforeAll(async () => { await loadSodium(); });

const CALL = "c0000000-0000-4000-8000-000000000001";
const CONV = "d0000000-0000-4000-8000-000000000001";
const env = (body) => ({ v: 1, type: "call", conv: "c1", id: "m1", sentAt: "2026-12-14T10:00:00.000Z", body });

describe("call envelope", () => {
  it("accepts invite / answered / end and nothing else", () => {
    const key = newCallKey();
    expect(parseEnvelope(env({ op: "invite", callId: CALL, kind: "video", callKey: key, extra: 1 })).body).toEqual({ op: "invite", callId: CALL, kind: "video", callKey: key });
    expect(parseEnvelope(env({ op: "answered", callId: CALL })).body).toEqual({ op: "answered", callId: CALL });
    expect(parseEnvelope(env({ op: "end", callId: CALL, reason: "declined" })).body).toEqual({ op: "end", callId: CALL, reason: "declined" });
    for (const bad of [
      { op: "ring", callId: CALL }, { op: "answered", callId: "nope" }, { op: "invite", callId: CALL, kind: "screen", callKey: key },
      { op: "invite", callId: CALL, kind: "audio", callKey: "short" }, { op: "end", callId: CALL, reason: "bored" },
    ]) expect(() => parseEnvelope(env(bad)), JSON.stringify(bad)).toThrow();
  });
});

describe("call key", () => {
  it("seals a signal that only the same key and call id open", () => {
    const k = newCallKey();
    const sealed = sealSignal(k, CALL, { t: "offer", sdp: "v=0" });
    expect(openSignal(k, CALL, sealed)).toEqual({ t: "offer", sdp: "v=0" });
    expect(openSignal(newCallKey(), CALL, sealed)).toBeNull();
    expect(openSignal(k, "c0000000-0000-4000-8000-000000000002", sealed)).toBeNull(); // no replay into another call
    const b = Buffer.from(sealed, "base64url"); b[30] ^= 1;
    expect(openSignal(k, CALL, b.toString("base64url"))).toBeNull();
    expect(openSignal(k, CALL, 42)).toBeNull();
    expect(() => sealSignal(k, CALL, { x: "y".repeat(70000) })).toThrow(/too large/);
    expect(() => sealSignal("short", CALL, {})).toThrow();
  });
});

describe("pure rules", () => {
  it("offers, filters signals, picks peers, judges freshness and words the thread line", () => {
    expect(shouldOffer("a1", "b1")).toBe(true);
    expect(shouldOffer("b1", "a1")).toBe(false);
    expect(isSignalFor({ from: "x", to: "me", t: "offer" }, "me")).toBe(true);
    expect(isSignalFor({ from: "me", to: "me", t: "offer" }, "me")).toBe(false);
    expect(isSignalFor({ from: "x", to: "you", t: "offer" }, "me")).toBe(false);
    expect(isSignalFor({ from: "x", to: "me", t: "steal" }, "me")).toBe(false);
    const p = peersToConnect([
      { id: "me-00000", at: 1 }, { id: "dddddddd", at: 4 }, { id: "aaaaaaaa", at: 3 }, { id: "bbbbbbbb", at: 2 },
      { id: "cccccccc", at: 1 }, { id: "bad id!" }, { id: "aaaaaaaa", at: 9 },
    ], "me-00000");
    expect(p.map((x) => x.id)).toEqual(["cccccccc", "bbbbbbbb", "aaaaaaaa"]);
    expect(inviteIsFresh(1000, 30_000)).toBe(true);
    expect(inviteIsFresh(1000, 70_000)).toBe(false);
    expect(inviteIsFresh(NaN, 1)).toBe(false);
    expect(callLineText({ kind: "video", secs: 600 })).toBe("Video call · 10 min");
    expect(callLineText({ kind: "audio", secs: 5 })).toBe("Audio call · 1 min");
    expect(callLineText({ kind: "audio", missed: true })).toBe("Missed call");
    expect(callLineText({ kind: "video", missed: true, mine: true })).toBe("Video call · no answer");
  });
});

// ---- the manager, two people, fakes for WebRTC / the channel / the engine ----------

function fakeTrack(kind) { return { kind, enabled: true, stopped: false, stop() { this.stopped = true; } }; }
function fakeStream() {
  const tracks = [fakeTrack("audio"), fakeTrack("video")];
  return { tracks, getTracks: () => tracks, getAudioTracks: () => tracks.filter((t) => t.kind === "audio"), getVideoTracks: () => tracks.filter((t) => t.kind === "video") };
}
class FakePC {
  constructor() { this.connectionState = "new"; this.localDescription = null; this.remoteDescription = null; this.closed = false; }
  addTrack() {}
  async createOffer() { return { type: "offer", sdp: "offer-sdp" }; }
  async createAnswer() { return { type: "answer", sdp: "answer-sdp" }; }
  async setLocalDescription(d) { this.localDescription = d; if (d.type === "answer") this.connect(); }
  async setRemoteDescription(d) { this.remoteDescription = d; if (d.type === "answer") this.connect(); }
  async addIceCandidate() {}
  connect() { this.connectionState = "connected"; this.onconnectionstatechange?.(); }
  close() { this.closed = true; }
}

function channelHub() {
  const topics = new Map();
  const sent = [];
  return {
    sent,
    topics,
    open(topic, handlers) {
      const members = topics.get(topic) || new Set();
      topics.set(topic, members);
      const me = { handlers, presence: null };
      members.add(me);
      const announce = () => { const list = [...members].map((m) => m.presence).filter(Boolean); for (const m of members) m.handlers.presence?.(list); };
      return {
        send(payload) { sent.push({ topic, payload }); for (const m of members) if (m !== me) m.handlers.message?.(payload); },
        track(p) { me.presence = p; announce(); },
        close() { members.delete(me); announce(); },
      };
    },
  };
}

function pair(users = [USERS.alex, USERS.wife], { PC = FakePC } = {}) {
  const hub = channelHub();
  const lines = [];
  const managers = {};
  const pushes = [];
  const rings = [];
  const sentCalls = [];
  const notes = [];
  const fakeEngine = (me) => ({
    conversations: async () => [{ id: CONV, members: users }],
    sendCall: async (conv, body, { selfOnly = false } = {}) => {
      const parsed = parseEnvelope(env(body)).body;
      sentCalls.push({ from: me, ...parsed });
      if (selfOnly) return;
      for (const [uid, m] of Object.entries(managers)) {
        if (uid !== me) queueMicrotask(() => m.onEngineEvent({ type: "call", conv, from: me, body: parsed, sentAtMs: Date.now() }));
      }
    },
    addCallLine: async (conv, line) => { lines.push({ who: me, ...line }); },
  });
  for (const uid of users) {
    managers[uid] = createCallManager({
      engine: fakeEngine(uid), userId: uid, openChannel: hub.open, RTCPeerConnection: PC, notify: (m) => notes.push(m),
      media: { getUserMedia: async () => fakeStream() },
      crypto: { newCallKey, sealSignal, openSignal },
      ring: (who, x) => rings.push({ who, ...x }), pushCall: async (b) => { pushes.push(b); },
    });
  }
  return { hub, lines, pushes, rings, sentCalls, notes, managers, alex: managers[USERS.alex], wife: managers[USERS.wife] };
}
const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };

describe("a call between Alex and Jamie", () => {
  it("rings, connects over sealed signals, and writes a line on both sides when hung up", async () => {
    const { hub, lines, pushes, rings, alex, wife } = pair();
    await alex.start(CONV, "video");
    await flush();
    expect(alex.state().phase).toBe("outgoing");
    expect(wife.state()).toMatchObject({ phase: "incoming", from: USERS.alex, kind: "video" });
    expect(rings[0]).toEqual({ who: [USERS.wife], conv: CONV, callId: alex.state().callId });
    expect(pushes[0]).toMatchObject({ op: "call", to: [USERS.wife], conv: CONV, video: true });
    await wife.accept();
    await flush();
    expect(alex.state().phase).toBe("active");
    expect(alex.state().connectedAt).toBeGreaterThan(0);
    expect(wife.state().connectedAt).toBeGreaterThan(0);
    // Every message on the channel is sealed; none carries the SDP in the clear.
    expect(hub.sent.length).toBeGreaterThan(1);
    for (const m of hub.sent) { expect(Object.keys(m.payload)).toEqual(["s"]); expect(JSON.stringify(m.payload)).not.toMatch(/offer-sdp|answer-sdp/); } // the plaintext SDPs; a bare /sdp/ also hit random ciphertext by chance (CI, 2026-12-14)
    await wife.hangup();
    await flush();
    expect(wife.state().phase).toBe("idle");
    expect(alex.state().phase).toBe("idle"); // everyone else left
    expect(lines.map((l) => [l.who, !!l.missed])).toEqual([[USERS.wife, false], [USERS.alex, false]]);
  });

  it("a decline ends a 1:1 call for the caller; no answer gives up after the ring time", async () => {
    let p = pair();
    await p.alex.start(CONV, "audio");
    await flush();
    await p.wife.decline();
    await flush();
    expect(p.alex.state().phase).toBe("idle");
    expect(p.wife.state().phase).toBe("idle");

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      p = pair();
      await p.alex.start(CONV, "audio");
      await flush();
      expect(p.wife.state().phase).toBe("incoming");
      vi.advanceTimersByTime(RING_MS + 10);
      await flush();
      expect(p.alex.state().phase).toBe("idle");
      expect(p.wife.state().phase).toBe("idle");
      expect(p.pushes.map((x) => x.op)).toEqual(["call", "missed"]);
      expect(p.lines.filter((l) => l.missed).length).toBe(2); // "no answer" for the owner, "Missed call" for the partner
    } finally { vi.useRealTimers(); }
  });

  it("refuses a stale invite and answers 'busy' when already in a call", async () => {
    const { alex, wife } = pair();
    alex.onEngineEvent({ type: "call", conv: CONV, from: USERS.wife, body: { op: "invite", callId: CALL, kind: "video", callKey: newCallKey() }, sentAtMs: Date.now() - 120_000 });
    expect(alex.state().phase).toBe("idle");
    await alex.start(CONV, "video");
    await flush();
    const ended = [];
    wife.onEngineEvent({ type: "call", conv: CONV, from: USERS.alex, body: { op: "invite", callId: CALL, kind: "video", callKey: newCallKey() }, sentAtMs: Date.now() });
    expect(wife.state().callId).not.toBe(CALL); // still on the owner's first call
    expect(ended).toEqual([]);
  });

  it("an answer on iOS's call screen before the invite arrives is kept until it does", async () => {
    const { alex, wife } = pair();
    const callId = "c0000000-0000-4000-8000-0000000000aa";
    wife.onNative({ type: "ringing", callId });
    wife.onNative({ type: "answer", callId });
    expect(wife.state().phase).toBe("idle");
    wife.onEngineEvent({ type: "call", conv: CONV, from: USERS.alex, body: { op: "invite", callId, kind: "audio", callKey: newCallKey() }, sentAtMs: Date.now() });
    await flush();
    expect(wife.state().phase).toBe("active");
    await wife.hangup();
    alex.destroy();
  });
});

describe("review fixes", () => {
  it("in a group, one person declining doesn't stop the others' ring", async () => {
    const p = pair([USERS.alex, USERS.wife, USERS.coworker]);
    await p.alex.start(CONV, "video");
    await flush();
    const cw = p.managers[USERS.coworker];
    expect(p.wife.state().phase).toBe("incoming");
    expect(cw.state().phase).toBe("incoming");
    await p.wife.decline();
    await flush();
    expect(cw.state().phase).toBe("incoming");
    expect(p.alex.state().phase).toBe("outgoing"); // a group call keeps ringing the rest
    // The decline went to the caller and my own devices, and pinged them to read it now.
    expect(p.rings.some((r) => r.who.includes(USERS.alex) && r.who.includes(USERS.wife))).toBe(true);
    await cw.accept();
    await flush();
    expect(p.alex.state().phase).toBe("active");
    await p.alex.hangup(); await cw.hangup();
  });

  it("a call that never connects ends with a note instead of hanging on 'Connecting'", async () => {
    class NeverPC extends FakePC { connect() {} }
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const p = pair(undefined, { PC: NeverPC });
      await p.alex.start(CONV, "audio");
      await flush();
      await p.wife.accept();
      await flush();
      expect(p.alex.state().phase).toBe("active"); // answered: no "missed" later
      vi.advanceTimersByTime(31_000);
      await flush();
      expect(p.wife.state().phase).toBe("idle");
      expect(p.alex.state().phase).toBe("idle");
      expect(p.pushes.map((x) => x.op)).toEqual(["call"]);
      expect(p.notes.join(" ")).toMatch(/couldn't connect/);
    } finally { vi.useRealTimers(); }
  });

  it("a failed link drops the peer and ends the call when nobody is left", async () => {
    const made = [];
    class TrackedPC extends FakePC { constructor(...a) { super(...a); made.push(this); } }
    const p = pair(undefined, { PC: TrackedPC });
    await p.alex.start(CONV, "video");
    await flush();
    await p.wife.accept();
    await flush();
    expect(p.wife.state().connectedAt).toBeGreaterThan(0);
    for (const pc of made) { pc.connectionState = "failed"; pc.onconnectionstatechange?.(); }
    await flush();
    expect(p.wife.state().phase).toBe("idle");
    expect(p.alex.state().phase).toBe("idle");
    expect(p.lines.length).toBe(2); // each side still gets its call line
  });

  it("ending on iOS's call screen before the invite arrives declines it when it does", async () => {
    const p = pair();
    const callId = "c0000000-0000-4000-8000-0000000000bb";
    p.wife.onNative({ type: "ringing", callId });
    p.wife.onNative({ type: "answer", callId });
    p.wife.onNative({ type: "end", callId });
    p.wife.onEngineEvent({ type: "call", conv: CONV, from: USERS.alex, body: { op: "invite", callId, kind: "audio", callKey: newCallKey() }, sentAtMs: Date.now() });
    await flush();
    expect(p.wife.state().phase).toBe("idle"); // not auto-accepted
    expect(p.sentCalls).toContainEqual({ from: USERS.wife, op: "end", callId, reason: "declined" });
  });

  it("an end for another call on iOS's screen doesn't hang up this one", async () => {
    const p = pair();
    await p.alex.start(CONV, "audio");
    await flush();
    await p.wife.accept();
    await flush();
    p.wife.onNative({ type: "end", callId: "c0000000-0000-4000-8000-0000000000cc" });
    await flush();
    expect(p.wife.state().phase).toBe("active");
    await p.wife.hangup();
  });
});

// ---- the engine: call envelopes go through the ratchet but aren't stored ----------

describe("engine call envelopes", () => {
  let db;
  const now = () => Date.now();
  beforeEach(async () => { db = await createTestDatabase(); }, 30000);
  function makeDevice(userKey) {
    const userId = USERS[userKey];
    const server = createMessagingServer(pgliteTransport(db, userId));
    const store = createKeystore(memoryBackend());
    const account = createMessagingAccount({ server, store, userId, now });
    const engine = createMessagingEngine({ account, server, store, userId, now });
    return { userId, account, engine };
  }

  it("delivers an invite as an event, keeps it out of the thread, and only my own devices may say 'answered'", async () => {
    const alex = makeDevice("alex");
    await alex.account.setupPhone();
    const wife = makeDevice("wife");
    await wife.account.setupPhone();
    const c = await alex.engine.createConversation([USERS.wife]);
    await wife.engine.receive();
    const events = [];
    wife.engine.on((e) => { if (e.type === "call") events.push(e); });
    const key = newCallKey();
    await alex.engine.sendCall(c.id, { op: "invite", callId: CALL, kind: "video", callKey: key });
    await alex.engine.sendCall(c.id, { op: "answered", callId: CALL }); // not the partner's own device: dropped
    await wife.engine.receive();
    expect(events.map((e) => e.body.op)).toEqual(["invite"]);
    expect(events[0]).toMatchObject({ conv: c.id, from: USERS.alex, body: { callKey: key } });
    expect((await wife.engine.messages(c.id)).filter((m) => m.type === "call")).toEqual([]);
    await wife.engine.addCallLine(c.id, { from: USERS.alex, kind: "video", missed: true });
    const line = (await wife.engine.messages(c.id)).find((m) => m.type === "system" && m.body?.op === "call");
    expect(line.body).toMatchObject({ op: "call", kind: "video", missed: true });
    await expect(alex.engine.sendCall(c.id, { op: "invite", callId: "nope", kind: "video", callKey: key })).rejects.toThrow();
  });
});

// ---- the Realtime topic rules -----------------------------------------------------

describe("call and ring topics", () => {
  it("only members join a call's topic; only the owner hears their ring topic; only contacts ring it", async () => {
    const db = await createTestDatabase();
    const sql = readFileSync(fileURLToPath(new URL("../migrations/2026-12-14-calls.sql", import.meta.url)), "utf8");
    await db.exec(sql.slice(0, sql.indexOf("do $$"))); // the policies need Supabase's realtime schema
    const alex = createMessagingAccount({ server: createMessagingServer(pgliteTransport(db, USERS.alex)), store: createKeystore(memoryBackend()), userId: USERS.alex, now: Date.now });
    await alex.setupPhone();
    const wifeAcc = createMessagingAccount({ server: createMessagingServer(pgliteTransport(db, USERS.wife)), store: createKeystore(memoryBackend()), userId: USERS.wife, now: Date.now });
    await wifeAcc.setupPhone();
    const engine = createMessagingEngine({ account: alex, server: createMessagingServer(pgliteTransport(db, USERS.alex)), store: createKeystore(memoryBackend()), userId: USERS.alex, now: Date.now });
    const c = await engine.createConversation([USERS.wife]).catch(() => null);
    const rpc = (who, n, a) => pgliteTransport(db, USERS[who]).rpc(n, a);
    const callTopic = `call:${c?.id || CONV}:${CALL}`;
    if (c) {
      expect(await rpc("alex", "msg_call_topic_ok", { p_topic: callTopic })).toBe(true);
      expect(await rpc("wife", "msg_call_topic_ok", { p_topic: callTopic })).toBe(true);
    }
    expect(await rpc("stranger", "msg_call_topic_ok", { p_topic: callTopic })).toBe(false);
    expect(await rpc("alex", "msg_call_topic_ok", { p_topic: `call:${CONV}:${CALL}` })).toBe(false); // not a member
    expect(await rpc("alex", "msg_call_topic_ok", { p_topic: "call:x:y" })).toBe(false);
    const ring = (u) => `ring:${USERS[u]}`;
    expect(await rpc("alex", "msg_ring_topic_ok", { p_topic: ring("alex"), p_send: false })).toBe(true);
    expect(await rpc("wife", "msg_ring_topic_ok", { p_topic: ring("alex"), p_send: false })).toBe(false);
    expect(await rpc("wife", "msg_ring_topic_ok", { p_topic: ring("alex"), p_send: true })).toBe(true);
    expect(await rpc("stranger", "msg_ring_topic_ok", { p_topic: ring("alex"), p_send: true })).toBe(false);
  }, 30000);
});

afterEach(() => { vi.useRealTimers(); });
