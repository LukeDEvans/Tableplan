// Calls (CALLS_DESIGN.md): end-to-end encrypted audio and video calls, 1:1 and small
// groups (up to 4 people, each device connected directly to each other one).
//
// How a call is set up:
//   1. The caller makes a call id and a fresh 32-byte call key, and sends an "invite"
//      to every other member's devices inside the Double Ratchet (engine.sendCall).
//   2. It rings them: a VoIP push to their iPhones (the `push` function, op "call") and a
//      "check your inbox" ping on each person's ring channel for open browsers.
//   3. Everyone in the call meets on the Realtime channel 'call:<conversation>:<call>'.
//      Every message there (WebRTC offers and answers, which carry the DTLS
//      fingerprints; network candidates; hang-ups) is sealed with the call key
//      (crypto/callkey.js), so the server relaying it can't read, forge or redirect it.
//   4. Media goes device to device (WebRTC, DTLS-SRTP). STUN only for now; a relay
//      (TURN) comes later.
// Rings stop after 45 s ("missed"). Answering on one of my devices tells my others to
// stop ringing. Nothing about a call is stored on the server; each device writes a line
// in the thread ("Video call · 12 min", "Missed call") that goes with the thread's timer.
//
// createCallManager(deps) → { start, accept, decline, hangup, toggleMute, toggleCamera,
//   onEngineEvent, onNative, state(), destroy }
// deps: engine, userId, openChannel(topic, { message, presence, status }) → { send, track, close },
//   ring(userIds, { conv, callId }), pushCall(body) → Promise, native (LivCall plugin) | null,
//   media: { getUserMedia(constraints) }, RTCPeerConnection, crypto: { newCallKey, sealSignal, openSignal },
//   onChange(state), nameOf(userId), now()

export const MAX_PEOPLE = 4;
export const RING_MS = 45 * 1000;
export const INVITE_FRESH_MS = 60 * 1000;
export const CONNECT_MS = 30 * 1000; // answered but not connected: give up
export const DROP_MS = 8 * 1000; // a link "disconnected" this long is treated as gone
export const ICE_SERVERS = [{ urls: "stun:stun.cloudflare.com:3478" }];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// ---- pure rules (test/messaging-calls.test.js) ------------------------------------

// Of two devices in a call, the one with the smaller id makes the offer.
export function shouldOffer(myId, peerId) { return String(myId) < String(peerId); }

// A signal on the call's channel that's for this device.
export function isSignalFor(msg, myId) {
  return !!msg && typeof msg === "object" && msg.to === myId && typeof msg.from === "string" && msg.from !== myId
    && ["offer", "answer", "ice", "bye"].includes(msg.t);
}

// Which peers to connect to from the channel's presence: others only, oldest first,
// leaving room for MAX_PEOPLE in all.
export function peersToConnect(presence, myId) {
  const seen = new Map();
  for (const p of presence || []) {
    if (!p || typeof p.id !== "string" || !/^[A-Za-z0-9-]{8,64}$/.test(p.id) || p.id === myId || seen.has(p.id)) continue;
    seen.set(p.id, { id: p.id, at: Number(p.at) || 0 });
  }
  return [...seen.values()].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1)).slice(0, MAX_PEOPLE - 1);
}

export function inviteIsFresh(sentAtMs, now) {
  return Number.isFinite(sentAtMs) && now - sentAtMs < INVITE_FRESH_MS && sentAtMs - now < INVITE_FRESH_MS;
}

// The thread line for a call.
export function callLineText({ kind, secs = 0, missed = false, mine = false }) {
  const what = kind === "audio" ? "Audio call" : "Video call";
  if (missed) return mine ? `${what} · no answer` : "Missed call";
  const m = Math.max(1, Math.round(secs / 60));
  return `${what} · ${m} min`;
}

// ---- the manager ------------------------------------------------------------------

export function createCallManager(deps) {
  const { engine, userId, openChannel, crypto: cx, onChange = () => {}, now = () => Date.now() } = deps;
  const RTC = deps.RTCPeerConnection || globalThis.RTCPeerConnection;
  const media = deps.media || globalThis.navigator?.mediaDevices;
  const native = deps.native || null;

  let s = idle();
  let ringTimer = 0;
  let nativeRinging = new Set(); // call ids iOS's call screen is showing
  let pendingNativeAnswer = null; // a call answered on iOS's screen before its invite arrived
  let connectTimer = 0;
  const declinedEarly = new Set(); // call ids ended on iOS's screen before their invite arrived
  const notify = (msg) => { try { deps.notify?.(msg); } catch { /* no toast */ } };

  function idle() {
    return { phase: "idle", conv: null, callId: null, kind: "video", callKey: null, from: null, mine: false,
      peers: new Map(), local: null, ch: null, myId: null, startedAt: 0, connectedAt: 0, muted: false, cameraOff: false, error: "" };
  }
  const publicState = () => ({
    phase: s.phase, conv: s.conv, callId: s.callId, kind: s.kind, from: s.from, mine: s.mine, muted: s.muted,
    cameraOff: s.cameraOff, error: s.error, connectedAt: s.connectedAt, local: s.local,
    peers: [...s.peers.values()].map((p) => ({ id: p.id, stream: p.stream, state: p.pc?.connectionState || "new" })),
  });
  const changed = () => { try { onChange(publicState()); } catch { /* the UI's problem */ } };

  // ---- channel ----

  function seal(msg) { return cx.sealSignal(s.callKey, s.callId, msg); }
  function send(msg) { s.ch?.send({ s: seal(msg) }); }

  function joinChannel() {
    s.myId = (globalThis.crypto?.randomUUID?.() || `${Math.random()}`.slice(2)).replace(/[^A-Za-z0-9-]/g, "").slice(0, 64);
    const callId = s.callId;
    s.ch = openChannel(`call:${s.conv}:${s.callId}`, {
      message: (payload) => {
        if (s.callId !== callId || typeof payload?.s !== "string") return;
        const msg = cx.openSignal(s.callKey, s.callId, payload.s);
        if (!isSignalFor(msg, s.myId)) return;
        onSignal(msg).catch((e) => fail(e));
      },
      presence: (list) => { if (s.callId === callId) onPresence(list); },
    });
    if (!s.ch) throw new Error("Calls need a connection. Check you're online and signed in.");
    s.ch.track({ id: s.myId, at: now() });
  }

  function onPresence(list) {
    const want = peersToConnect(list, s.myId);
    const ids = new Set(want.map((p) => p.id));
    for (const [id, p] of s.peers) if (!ids.has(id)) { closePeer(p); s.peers.delete(id); }
    for (const p of want) if (!s.peers.has(p.id)) { addPeer(p.id); if (shouldOffer(s.myId, p.id)) offer(p.id).catch(fail); }
    // Someone joined my call: it's answered (no "missed" after 45 s); now it must connect.
    if (s.phase === "outgoing" && s.peers.size) { clearTimeout(ringTimer); s.phase = "active"; startConnectTimer(); }
    if (s.phase === "active" && !s.peers.size && (s.connectedAt || s.everJoined)) { hangup(); return; } // everyone else left
    if (s.peers.size) s.everJoined = true;
    changed();
  }

  function addPeer(id) {
    const pc = new RTC({ iceServers: ICE_SERVERS });
    const peer = { id, pc, stream: null, ice: [] };
    s.peers.set(id, peer);
    if (s.local) for (const t of s.local.getTracks()) pc.addTrack(t, s.local);
    pc.onicecandidate = (e) => { if (e.candidate) send({ from: s.myId, to: id, t: "ice", cand: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate }); };
    pc.ontrack = (e) => { peer.stream = e.streams[0] || new MediaStream([e.track]); changed(); };
    pc.onconnectionstatechange = () => {
      if (s.peers.get(id) !== peer) return;
      const st = pc.connectionState;
      clearTimeout(peer.dropTimer);
      if (st === "connected" && !s.connectedAt) {
        s.connectedAt = now();
        if (s.phase === "outgoing") s.phase = "active";
        clearTimeout(ringTimer);
        clearTimeout(connectTimer);
        native?.connected?.()?.catch?.(() => {});
      }
      if (st === "failed" || st === "closed") dropPeer(id);
      else if (st === "disconnected") peer.dropTimer = setTimeout(() => { if (pc.connectionState === "disconnected") dropPeer(id); }, DROP_MS);
      changed();
    };
    return peer;
  }

  function closePeer(p) { clearTimeout(p.dropTimer); try { p.pc.close(); } catch { /* gone */ } }

  // A link failed or dropped: forget it; if nobody's left in an answered call, it's over.
  function dropPeer(id) {
    const p = s.peers.get(id);
    if (!p) return;
    closePeer(p);
    s.peers.delete(id);
    if (s.phase === "active" && !s.peers.size) {
      if (!s.connectedAt) notify("The call couldn't connect. Some networks need a relay, which isn't set up yet.");
      hangup();
    }
  }

  // Answered (or someone answered mine) but no media yet: don't wait forever.
  function startConnectTimer() {
    clearTimeout(connectTimer);
    const callId = s.callId;
    connectTimer = setTimeout(() => {
      if (s.callId === callId && !s.connectedAt && s.phase !== "idle") {
        notify("The call couldn't connect. Some networks need a relay, which isn't set up yet.");
        hangup();
      }
    }, CONNECT_MS);
  }

  async function offer(id) {
    const p = s.peers.get(id);
    if (!p) return;
    const o = await p.pc.createOffer();
    await p.pc.setLocalDescription(o);
    send({ from: s.myId, to: id, t: "offer", sdp: p.pc.localDescription.sdp });
  }

  async function onSignal(msg) {
    let p = s.peers.get(msg.from);
    if (msg.t === "bye") { if (p) { closePeer(p); s.peers.delete(msg.from); changed(); } return; }
    if (!p) { if (s.peers.size >= MAX_PEOPLE - 1) return; p = addPeer(msg.from); }
    if (msg.t === "offer" && typeof msg.sdp === "string") {
      await p.pc.setRemoteDescription({ type: "offer", sdp: msg.sdp });
      for (const c of p.ice.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
      const a = await p.pc.createAnswer();
      await p.pc.setLocalDescription(a);
      send({ from: s.myId, to: msg.from, t: "answer", sdp: p.pc.localDescription.sdp });
    } else if (msg.t === "answer" && typeof msg.sdp === "string") {
      await p.pc.setRemoteDescription({ type: "answer", sdp: msg.sdp });
      for (const c of p.ice.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
    } else if (msg.t === "ice" && msg.cand && typeof msg.cand === "object") {
      if (p.pc.remoteDescription) await p.pc.addIceCandidate(msg.cand).catch(() => {});
      else if (p.ice.length < 100) p.ice.push(msg.cand);
    }
  }

  // ---- media ----

  async function getMedia(kind) {
    if (!media?.getUserMedia) throw new Error("This device can't make calls.");
    try {
      return await media.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: kind === "video" ? { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } } : false });
    } catch {
      throw new Error(kind === "video" ? "Liv needs the camera and microphone for a video call." : "Liv needs the microphone for a call.");
    }
  }

  function fail(e) {
    s.error = String(e?.message || e || "The call failed.").slice(0, 200);
    changed();
  }

  async function membersOf(conv) {
    const c = (await engine.conversations()).find((x) => x.id === conv);
    if (!c || c.left) throw new Error("That conversation isn't open on this device.");
    return c.members;
  }

  // ---- placing a call ----

  async function start(conv, kind = "video") {
    if (s.phase !== "idle") throw new Error("You're already in a call.");
    const members = await membersOf(conv);
    const others = members.filter((u) => u !== userId);
    if (!others.length) throw new Error("There's nobody else in this conversation.");
    if (members.length > MAX_PEOPLE) throw new Error(`Calls are for up to ${MAX_PEOPLE} people.`);
    s = { ...idle(), phase: "outgoing", oneToOne: others.length === 1, conv, kind: kind === "audio" ? "audio" : "video", mine: true, callId: crypto.randomUUID(), callKey: cx.newCallKey(), startedAt: now() };
    changed();
    try {
      s.local = await getMedia(s.kind);
      changed();
      await engine.sendCall(conv, { op: "invite", callId: s.callId, kind: s.kind, callKey: s.callKey });
      joinChannel();
      deps.ring?.(others, { conv, callId: s.callId });
      deps.pushCall?.({ op: "call", to: others, conv, callId: s.callId, video: s.kind === "video" })?.catch?.(() => {});
      native?.startOutgoing?.({ name: deps.nameOf?.(others[0]) || "Liv", video: s.kind === "video" })?.catch?.(() => {});
      const callId = s.callId;
      ringTimer = setTimeout(() => { if (s.callId === callId && !s.connectedAt) giveUp(); }, RING_MS);
    } catch (e) {
      await cleanup();
      throw e;
    }
  }

  async function giveUp() {
    if (s.ending) return;
    s.ending = true;
    clearTimeout(ringTimer);
    const { conv, callId, kind } = s;
    const others = (await membersOf(conv).catch(() => [])).filter((u) => u !== userId);
    engine.sendCall(conv, { op: "end", callId, reason: "missed" }).then(() => nudge(others, conv, callId)).catch(() => {});
    deps.pushCall?.({ op: "missed", to: others, callId })?.catch?.(() => {});
    await engine.addCallLine(conv, { from: userId, kind, missed: true }).catch(() => {});
    native?.end?.()?.catch?.(() => {});
    await cleanup();
  }

  // After an end or "answered" is in the inbox, ping the ring channels so open pages read
  // it now (an iPhone ringing on iOS's screen reads its inbox when woken or answered).
  function nudge(userIds, conv, callId) {
    const ids = [...new Set(userIds)].filter(Boolean);
    if (ids.length) deps.ring?.(ids, { conv, callId });
  }

  // ---- receiving ----

  function onEngineEvent(ev) {
    if (ev?.type !== "call") return;
    const b = ev.body || {};
    if (!UUID_RE.test(String(b.callId || ""))) return;
    if (b.op === "invite") {
      if (!inviteIsFresh(ev.sentAtMs, now())) return;
      if (declinedEarly.has(b.callId)) { // ended on iOS's screen before this arrived
        declinedEarly.delete(b.callId);
        engine.sendCall(ev.conv, { op: "end", callId: b.callId, reason: "declined" }, { alsoSelf: true })
          .then(() => nudge([ev.from, userId], ev.conv, b.callId)).catch(() => {});
        return;
      }
      if (s.phase !== "idle") {
        if (s.callId !== b.callId) engine.sendCall(ev.conv, { op: "end", callId: b.callId, reason: "busy" }).catch(() => {});
        return;
      }
      s = { ...idle(), phase: "incoming", conv: ev.conv, callId: b.callId, kind: b.kind, callKey: b.callKey, from: ev.from, startedAt: now() };
      const callId = b.callId;
      ringTimer = setTimeout(() => {
        if (s.callId === callId && s.phase === "incoming") {
          engine.addCallLine(s.conv, { from: s.from, kind: s.kind, missed: true }).catch(() => {});
          native?.end?.()?.catch?.(() => {});
          cleanup();
        }
      }, RING_MS);
      changed();
      if (pendingNativeAnswer === b.callId) { pendingNativeAnswer = null; accept().catch(fail); }
      return;
    }
    if (b.callId !== s.callId) return;
    if (b.op === "answered" && s.phase === "incoming") { // I answered on another device
      native?.end?.()?.catch?.(() => {});
      cleanup();
    } else if (b.op === "end" && s.phase === "incoming" && ev.from !== s.from && ev.from !== userId) {
      // Another callee in a group declined or was busy: my ring goes on.
    } else if (b.op === "end" && (s.phase === "incoming" || (s.phase === "outgoing" && !s.connectedAt && s.oneToOne))) {
      // A caller who gave up stops my ring; in a 1:1 call, the other person declining
      // (or being busy) ends mine. In a group the rest may still answer.
      if (s.phase === "incoming" && ev.from === s.from) engine.addCallLine(s.conv, { from: s.from, kind: s.kind, missed: true }).catch(() => {});
      else if (s.mine) engine.addCallLine(s.conv, { from: userId, kind: s.kind, missed: true }).catch(() => {});
      native?.end?.()?.catch?.(() => {});
      cleanup();
    }
  }

  // Shown by iOS's own call screen? Then the page doesn't ring on top of it.
  const ringingNatively = () => !!(s.callId && nativeRinging.has(s.callId));

  async function accept() {
    if (s.phase !== "incoming") return;
    clearTimeout(ringTimer);
    s.phase = "active";
    const { callId, conv } = s;
    changed();
    let stream = null;
    try {
      stream = await getMedia(s.kind);
      if (s.callId !== callId) { for (const t of stream.getTracks?.() || []) t.stop?.(); return; } // ended meanwhile
      s.local = stream;
      engine.sendCall(conv, { op: "answered", callId }, { selfOnly: true }).then(() => nudge([userId], conv, callId)).catch(() => {});
      joinChannel();
      startConnectTimer();
      changed();
    } catch (e) {
      notify(String(e?.message || "The call failed."));
      if (s.callId === callId) await hangup();
    }
  }

  async function decline() {
    if (s.phase !== "incoming") return;
    const { conv, callId, from } = s;
    // To the caller and my own other devices (so they stop ringing too).
    engine.sendCall(conv, { op: "end", callId, reason: "declined" }, { alsoSelf: true }).then(() => nudge([from, userId], conv, callId)).catch(() => {});
    native?.end?.()?.catch?.(() => {});
    await cleanup();
  }

  async function hangup() {
    if (s.phase === "idle" || s.ending) return;
    if (s.phase === "outgoing" && !s.connectedAt) { await giveUp(); return; }
    s.ending = true;
    for (const p of s.peers.values()) send({ from: s.myId, to: p.id, t: "bye" });
    if (s.connectedAt) {
      await engine.addCallLine(s.conv, { from: s.mine ? userId : s.from, kind: s.kind, secs: Math.round((now() - s.connectedAt) / 1000) }).catch(() => {});
    }
    native?.end?.()?.catch?.(() => {});
    await cleanup();
  }

  async function cleanup() {
    clearTimeout(ringTimer);
    clearTimeout(connectTimer);
    for (const p of s.peers.values()) closePeer(p);
    for (const t of s.local?.getTracks?.() || []) { try { t.stop(); } catch { /* stopped */ } }
    try { s.ch?.close(); } catch { /* gone */ }
    if (s.callId) nativeRinging.delete(s.callId);
    s = idle();
    changed();
  }

  function toggleMute() {
    s.muted = !s.muted;
    for (const t of s.local?.getAudioTracks?.() || []) t.enabled = !s.muted;
    changed();
  }
  function toggleCamera() {
    s.cameraOff = !s.cameraOff;
    for (const t of s.local?.getVideoTracks?.() || []) t.enabled = !s.cameraOff;
    changed();
  }

  // iOS's call screen (LivCall plugin "callEvent"): ringing / answer / end / mute.
  function onNative(e) {
    const callId = typeof e?.callId === "string" && UUID_RE.test(e.callId) ? e.callId : null;
    if (e?.type === "ringing" && callId) { nativeRinging.add(callId); changed(); return; }
    if (e?.type === "answer") {
      if (s.phase === "incoming" && (!callId || callId === s.callId)) accept().catch(fail);
      else if (callId) pendingNativeAnswer = callId; // the invite is still on its way
      return;
    }
    if (e?.type === "end" || e?.type === "reset") {
      if (callId) nativeRinging.delete(callId);
      if (callId && callId !== s.callId) { // a call iOS showed that this page doesn't have (yet)
        if (pendingNativeAnswer === callId) pendingNativeAnswer = null;
        declinedEarly.add(callId);
        if (declinedEarly.size > 20) declinedEarly.delete(declinedEarly.values().next().value);
        return;
      }
      if (e.type === "reset") pendingNativeAnswer = null;
      if (s.phase === "incoming") decline(); else if (s.phase !== "idle") hangup();
      return;
    }
    if (e?.type === "mute" && typeof e.muted === "boolean" && e.muted !== s.muted) toggleMute();
  }

  return {
    start, accept, decline, hangup, toggleMute, toggleCamera, onEngineEvent, onNative,
    state: publicState, ringingNatively,
    destroy: () => cleanup(),
  };
}
