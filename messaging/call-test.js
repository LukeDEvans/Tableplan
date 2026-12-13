// Call Test (Settings › Beta, admin) — CALLS_DESIGN.md §3 / §8 step 0.
//
// A throwaway check that answers one question before calls are built: does a WebRTC
// call running inside the app's web view keep its audio when the iPhone locks or the
// app goes to the background, and does the native iOS call screen (CallKit) work with
// it? It also runs a small group call (up to 4) to see heat and battery.
//
// Deliberately NOT the real design: signaling is plain JSON on a private Supabase
// Realtime broadcast channel ('calltest:<scope>:<room>', only people who may open that
// scope can join — migrations/2026-11-29-call-test.sql), not sealed by the Double
// Ratchet, and there's no relay (STUN only). Media is still encrypted by WebRTC itself
// (DTLS-SRTP). Nothing is stored on the server; results stay on this device.
//
// mountCallTest(root, deps) → { destroy() }
//   deps.openChannel(topic, { message, presence, status }) → { send, track, close }
//   deps.scope       — the scope whose members may join (household id, else u-<uid>)
//   deps.native      — the CallTest plugin (iPhone build), or null
//   deps.push        — push-device.js (sync / test / ring), or null in a browser
//   deps.deviceLabel — "iPhone", "Mac app", "Chrome"…
//   deps.escapeHtml, deps.toast

export const MAX_PEOPLE = 4;
export const ICE_SERVERS = [{ urls: "stun:stun.cloudflare.com:3478" }];
const STORE_KEY = "live-call-test-v1";
const LOG_MAX = 300;

export const CASES = [
  { id: "basic", label: "Phone ↔ laptop, app open: you hear and see each other" },
  { id: "lock", label: "Lock the phone mid-call: audio keeps going both ways" },
  { id: "background", label: "Go to the home screen mid-call: audio keeps going" },
  { id: "ring", label: "Ring this phone now (app open): the iOS call screen appears" },
  { id: "push-test", label: "Send a test notification, lock the phone: it arrives" },
  { id: "push-ring", label: "Ring by push, lock the phone: it rings, and answering connects with audio" },
  { id: "resume", label: "After answering on the lock screen, open the app: video comes back" },
  { id: "cellular", label: "Phone on cellular (Wi-Fi off), laptop on Wi-Fi: the call connects" },
  { id: "group", label: "Three devices for 15 minutes: phone stays comfortable (see heat in the log)" },
];

// Pure rules (tested in test/messaging-call-test.test.js).
// Of two devices, the one with the smaller id makes the offer, so they never both do.
export function shouldOffer(myId, peerId) { return String(myId) < String(peerId); }
export function isForMe(msg, myId) {
  return !!msg && typeof msg === "object" && msg.to === myId && typeof msg.from === "string" && msg.from !== myId
    && ["offer", "answer", "ice", "bye"].includes(msg.t);
}
// Which peers to connect to from a presence list: others only, oldest first, room for MAX_PEOPLE.
export function peersToConnect(presence, myId) {
  const seen = new Map();
  for (const p of presence || []) {
    if (!p || typeof p.id !== "string" || p.id === myId || seen.has(p.id)) continue;
    seen.set(p.id, { id: p.id, label: String(p.label || "Device").slice(0, 40), at: Number(p.at) || 0 });
  }
  return [...seen.values()].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1)).slice(0, MAX_PEOPLE - 1);
}
// kbps from two byte counts sampled `ms` apart.
export function kbps(prevBytes, bytes, ms) {
  if (!(ms > 0) || !(bytes >= prevBytes)) return 0;
  return Math.round(((bytes - prevBytes) * 8) / ms);
}

function loadSaved() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    return s && typeof s === "object" ? { results: s.results || {}, log: Array.isArray(s.log) ? s.log : [] } : { results: {}, log: [] };
  } catch { return { results: {}, log: [] }; }
}
function save(saved) { try { localStorage.setItem(STORE_KEY, JSON.stringify(saved)); } catch { /* full or blocked */ } }
function stamp() { return new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" }); }

export function mountCallTest(root, deps) {
  const esc = deps.escapeHtml || ((s) => String(s));
  const native = deps.native || null;
  const saved = loadSaved();
  const myId = (crypto.randomUUID?.() || Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9-]/g, "");
  const s = {
    joined: false, joining: false, ch: null, local: null, audioOnly: false, room: "test",
    peers: new Map(), // id → { pc, label, stream, ice: [], last: null, flowing: null, route: "" }
    statsTimer: null, statusTimer: null, lastError: "", pushInfo: null, pushNote: "", callKit: false, onMac: false, destroyed: false, listener: null,
  };

  function log(line) {
    const entry = `${stamp()} [${document.visibilityState}] ${line}`;
    saved.log.push(entry);
    if (saved.log.length > LOG_MAX) saved.log.splice(0, saved.log.length - LOG_MAX);
    save(saved);
    const box = root.querySelector("[data-ct-log]");
    if (box) { box.textContent = saved.log.slice(-60).join("\n"); box.scrollTop = box.scrollHeight; }
  }

  // ---- WebRTC -------------------------------------------------------------------------
  function send(msg) { s.ch?.send({ ...msg, from: myId }); }

  function makePeer(id, label) {
    if (s.peers.has(id)) return s.peers.get(id);
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const peer = { pc, label, stream: new MediaStream(), ice: [], last: null, flowing: null, route: "" };
    s.peers.set(id, peer);
    for (const track of s.local?.getTracks() || []) pc.addTrack(track, s.local);
    pc.onicecandidate = (e) => { if (e.candidate) send({ t: "ice", to: id, c: e.candidate.toJSON() }); };
    pc.ontrack = (e) => { if (!peer.stream.getTracks().includes(e.track)) peer.stream.addTrack(e.track); render(); };
    pc.onconnectionstatechange = () => {
      log(`${label}: ${pc.connectionState}`);
      if (pc.connectionState === "connected") { reportRoute(peer); if (s.callKit) native?.connected?.().catch(() => {}); }
      if (pc.connectionState === "failed") log(`${label}: couldn't connect (no relay in this test — a cellular network may need one)`);
      render();
    };
    log(`${label}: connecting`);
    render();
    return peer;
  }

  async function reportRoute(peer) {
    try {
      const stats = await peer.pc.getStats();
      let pair = null;
      stats.forEach((r) => { if (r.type === "candidate-pair" && (r.nominated || r.selected) && r.state === "succeeded") pair = r; });
      const local = pair && stats.get(pair.localCandidateId);
      const remote = pair && stats.get(pair.remoteCandidateId);
      peer.route = local ? `${local.candidateType}→${remote?.candidateType || "?"}` : "";
      if (peer.route) log(`${peer.label}: route ${peer.route}`);
    } catch { /* stats unavailable */ }
  }

  function closePeer(id, why) {
    const p = s.peers.get(id);
    if (!p) return;
    try { p.pc.close(); } catch { /* closed */ }
    s.peers.delete(id);
    log(`${p.label}: ${why}`);
    render();
  }

  async function flushIce(peer) {
    while (peer.ice.length) { try { await peer.pc.addIceCandidate(peer.ice.shift()); } catch (e) { log(`ice: ${e.message}`); } }
  }

  async function onMessage(msg) {
    if (!isForMe(msg, myId)) return;
    const known = s.peers.get(msg.from);
    try {
      if (msg.t === "offer") {
        if (!known && s.peers.size >= MAX_PEOPLE - 1) { send({ t: "bye", to: msg.from }); return; }
        const peer = known || makePeer(msg.from, msg.label || "Device");
        await peer.pc.setRemoteDescription({ type: "offer", sdp: String(msg.sdp || "") });
        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        send({ t: "answer", to: msg.from, sdp: peer.pc.localDescription.sdp });
        await flushIce(peer);
      } else if (msg.t === "answer" && known) {
        await known.pc.setRemoteDescription({ type: "answer", sdp: String(msg.sdp || "") });
        await flushIce(known);
      } else if (msg.t === "ice" && known) {
        if (known.pc.remoteDescription) await known.pc.addIceCandidate(msg.c);
        else known.ice.push(msg.c);
      } else if (msg.t === "bye") {
        closePeer(msg.from, "left");
      }
    } catch (e) { log(`signal (${msg.t}): ${e.message}`); }
  }

  async function onPresence(list) {
    if (!s.joined) return;
    const want = peersToConnect(list, myId);
    const wantIds = new Set(want.map((p) => p.id));
    for (const id of [...s.peers.keys()]) if (!wantIds.has(id)) closePeer(id, "left");
    for (const p of want) {
      if (s.peers.has(p.id) || !shouldOffer(myId, p.id)) continue;
      const peer = makePeer(p.id, p.label);
      try {
        const offer = await peer.pc.createOffer();
        await peer.pc.setLocalDescription(offer);
        send({ t: "offer", to: p.id, sdp: peer.pc.localDescription.sdp, label: deps.deviceLabel || "Device" });
      } catch (e) { log(`offer: ${e.message}`); }
    }
    if ((list || []).filter((p) => p?.id && p.id !== myId).length > MAX_PEOPLE - 1) log(`more than ${MAX_PEOPLE} in the room — extra devices aren't connected`);
  }

  async function join({ viaCallKit = false } = {}) {
    if (s.joined || s.joining) return;
    s.joining = true; render();
    try {
      s.local = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: s.audioOnly ? false : { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24 } },
      });
      log(`camera/mic on (${s.local.getTracks().map((t) => t.kind).join(" + ")})${viaCallKit ? " — via call screen" : ""}`);
    } catch (e) {
      s.joining = false; log(`camera/mic refused: ${e.name || e.message}`); render(); return;
    }
    s.ch = deps.openChannel(`calltest:${deps.scope}:${s.room}`, {
      message: (m) => onMessage(m),
      presence: (list) => onPresence(list),
      status: (st) => log(`channel: ${st}`),
    });
    if (!s.ch) { s.joining = false; stopLocal(); log("couldn't open the channel (signed out?)"); render(); return; }
    s.ch.track({ id: myId, label: deps.deviceLabel || "Device", at: Date.now() });
    s.joined = true; s.joining = false;
    startStats();
    render();
  }

  function stopLocal() { for (const t of s.local?.getTracks() || []) t.stop(); s.local = null; }

  function leave(why = "hung up", { fromCallKit = false } = {}) {
    if (!s.joined && !s.joining) return;
    for (const id of s.peers.keys()) send({ t: "bye", to: id });
    for (const id of [...s.peers.keys()]) closePeer(id, "closed");
    try { s.ch?.close(); } catch { /* gone */ }
    s.ch = null; stopLocal(); s.joined = false; stopStats();
    if (s.callKit && !fromCallKit) native?.end?.().catch(() => {});
    s.callKit = false;
    log(why);
    render();
  }

  // ---- stats: a line per peer every 3 s on screen; to the log when audio starts/stops ---
  function startStats() {
    stopStats();
    s.statsTimer = setInterval(sampleStats, 3000);
    if (native?.status) s.statusTimer = setInterval(logStatus, 60000);
  }
  function stopStats() { clearInterval(s.statsTimer); clearInterval(s.statusTimer); s.statsTimer = s.statusTimer = null; }

  async function sampleStats() {
    const now = performance.now();
    for (const peer of s.peers.values()) {
      try {
        const stats = await peer.pc.getStats();
        const cur = { t: now, ain: 0, vin: 0, aout: 0, vout: 0 };
        stats.forEach((r) => {
          if (r.type === "inbound-rtp") cur[r.kind === "audio" ? "ain" : "vin"] += r.bytesReceived || 0;
          if (r.type === "outbound-rtp") cur[r.kind === "audio" ? "aout" : "vout"] += r.bytesSent || 0;
        });
        if (peer.last) {
          const ms = cur.t - peer.last.t;
          peer.rates = { ain: kbps(peer.last.ain, cur.ain, ms), vin: kbps(peer.last.vin, cur.vin, ms), aout: kbps(peer.last.aout, cur.aout, ms), vout: kbps(peer.last.vout, cur.vout, ms) };
          const flowing = peer.rates.ain > 4 && peer.rates.aout > 4;
          if (flowing !== peer.flowing) {
            peer.flowing = flowing;
            const r = peer.rates;
            log(`${peer.label}: audio ${flowing ? "flowing" : "STOPPED"} (in ${r.ain} / out ${r.aout} kbps; video in ${r.vin} / out ${r.vout})`);
          }
        }
        peer.last = cur;
      } catch { /* peer closing */ }
    }
    const line = root.querySelector("[data-ct-rates]");
    if (line) line.textContent = [...s.peers.values()].map((p) => p.rates ? `${p.label}: audio ${p.rates.ain}↓ ${p.rates.aout}↑ · video ${p.rates.vin}↓ ${p.rates.vout}↑ kbps${p.route ? ` · ${p.route}` : ""}` : `${p.label}: …`).join("\n") || "Waiting for someone to join.";
  }

  async function logStatus() {
    try {
      const st = await native.status();
      log(`phone: ${st.appState}, heat ${st.thermal}, battery ${st.battery >= 0 ? Math.round(st.battery * 100) + "%" : "?"}${st.callKit ? ", call screen active" : ""}`);
    } catch { /* old build */ }
  }

  // ---- the iOS call screen (CallKit) ----------------------------------------------------
  async function setupNative() {
    if (!native) return;
    let st = null;
    try { st = await native.status(); s.onMac = !!st.onMac; } catch { /* old build */ }
    try {
      s.listener = await native.addListener("callEvent", (e) => {
        const type = e?.type;
        log(`call screen: ${type}${e?.message ? ` — ${e.message}` : ""}`);
        if (type === "error") { s.lastError = e?.message || "the call screen refused"; deps.toast?.(`Call screen: ${s.lastError}`); render(); }
        if (type === "ringing") { s.lastError = ""; render(); }
        if (type === "answer") { s.callKit = true; s.audioOnly = e.video === false; join({ viaCallKit: true }); }
        else if (type === "outgoing") { s.callKit = true; }
        else if (type === "end" || type === "reset") { if (s.joined) leave("ended from the call screen", { fromCallKit: true }); s.callKit = false; }
        else if (type === "mute") { for (const t of s.local?.getAudioTracks() || []) t.enabled = !e.muted; }
      });
    } catch { /* no events */ }
    // A ring answered on the call screen before this panel opened (Liv was closed).
    if (st?.answeredPending && !s.joined) {
      log("answered on the call screen — joining");
      s.callKit = true;
      join({ viaCallKit: true });
    }
    render();
  }

  // ---- push (alerts + call rings through Apple) --------------------------------------------
  async function refreshPush() {
    if (!deps.push) return;
    try { s.pushInfo = await deps.push.sync(); } catch (e) { s.pushNote = `couldn't register: ${e.message || e}`; }
    render();
  }
  function describeSend(r) {
    if (!r) return "no reply";
    if (r.note) return r.note;
    const bad = (r.results || []).filter((x) => x.status !== 200).map((x) => `${x.status || "no answer"} ${x.reason || ""}`.trim());
    return `sent to ${r.sent} device${r.sent === 1 ? "" : "s"}${bad.length ? ` — Apple said: ${bad.join(", ")}` : ""}`;
  }
  async function pushAction(kind) {
    s.pushNote = kind === "allow" ? "asking…" : "sending…"; render();
    try {
      if (kind === "allow") { s.pushInfo = await deps.push.sync({ ask: true }); s.pushNote = s.pushInfo?.alertStatus === "authorized" ? "notifications allowed" : "notifications not allowed — turn them on in iPhone Settings › Liv"; }
      else if (kind === "test") { s.pushNote = `test: ${describeSend(await deps.push.test())}`; }
      else {
        const delaySecs = kind === "ring-later" ? 10 : 0;
        if (delaySecs) deps.toast?.("Lock the phone now — it rings in about 10 seconds");
        s.pushNote = `ring: ${describeSend(await deps.push.ring({ delaySecs, video: !s.audioOnly }))}`;
      }
    } catch (e) { s.pushNote = `${kind}: ${e.message || e}`; }
    log(s.pushNote);
    render();
  }

  async function ringMe(afterSecs) {
    s.lastError = ""; render();
    try {
      await native.reportIncoming({ afterSecs, video: !s.audioOnly, name: "Call Test" });
      log(afterSecs ? `ringing in ${afterSecs} s — lock the phone now` : "ringing now");
      if (afterSecs) deps.toast?.(`Ringing in ${afterSecs} seconds — lock the phone`);
    } catch (e) { log(`ring: ${e.message || e}`); }
  }
  async function joinWithCallScreen() {
    s.lastError = "";
    try { await native.startOutgoing({ name: "Call Test", video: !s.audioOnly }); s.callKit = true; }
    catch (e) { s.lastError = e.message || String(e); log(`call screen: ${s.lastError}`); deps.toast?.(`Call screen: ${s.lastError}`); }
    join();
  }

  // ---- results ----------------------------------------------------------------------------
  function resultsText() {
    const word = { yes: "Works", no: "Doesn't", partly: "Partly" };
    return [
      `Call Test — ${deps.deviceLabel || "device"} — ${new Date().toLocaleString()}`,
      `${navigator.userAgent}`,
      "",
      ...CASES.map((c) => `${c.label}: ${word[saved.results[c.id]] || "not tried"}`),
      "",
      "Log:",
      ...saved.log,
    ].join("\n");
  }

  function pushStatusText() {
    const p = s.pushInfo;
    if (!p) return "Checking this device…";
    if (p.onMac) return "This Mac doesn't get rings; use it to ring your iPhone.";
    const alerts = p.alertStatus === "authorized" ? "notifications on" : p.alertStatus === "denied" ? "notifications off" : "notifications not set up";
    return `This iPhone: ${alerts}; calls ${p.hasVoip ? "ready" : "not ready yet"}.`;
  }

  // ---- screen -------------------------------------------------------------------------------
  function render() {
    if (s.destroyed) return;
    const onMac = s.onMac || !!s.pushInfo?.onMac;
    const canRing = !!native && !onMac;
    const peersHtml = [...s.peers.entries()].map(([id, p]) => `
      <figure class="ct-tile"><video data-ct-remote="${esc(id)}" autoplay playsinline></video><figcaption>${esc(p.label)} · ${esc(p.pc.connectionState)}</figcaption></figure>`).join("");
    root.innerHTML = `
      <p class="settings-panel-note">Checks whether calls keep working with the phone locked or in the background before calls are built (CALLS_DESIGN.md). Join on the laptop first, then on the phone. Up to ${MAX_PEOPLE} devices. No relay yet, so a phone on cellular may not connect — that's one of the things being checked.</p>
      <div class="settings-action-grid">
        ${s.joined || s.joining
          ? `<button type="button" data-ct-leave>${s.joining ? "Joining…" : "Hang up"}</button>`
          : `<button type="button" data-ct-join>Join test call</button>
             ${canRing ? `<button type="button" data-ct-join-ck>Join with call screen</button><button type="button" data-ct-ring-now>Ring this phone now</button>` : ""}`}
      </div>
      ${s.lastError ? `<p class="settings-panel-note ct-error" role="alert">Call screen refused: ${esc(s.lastError)}</p>` : ""}
      ${deps.push ? `
        <div class="fin-subhead">Push</div>
        <p class="settings-panel-note">${esc(pushStatusText())}</p>
        <div class="settings-action-grid">
          ${onMac ? "" : `<button type="button" data-ct-push="allow">Allow notifications</button><button type="button" data-ct-push="test">Send test notification</button>`}
          <button type="button" data-ct-push="${onMac ? "ring-now" : "ring-later"}">${onMac ? "Ring my iPhone" : "Ring by push in 10 s"}</button>
        </div>
        ${s.pushNote ? `<p class="settings-panel-note ct-error" role="status">${esc(s.pushNote)}</p>` : ""}` : ""}
      <label class="ct-row"><input type="checkbox" class="live-toggle" data-ct-audio ${s.audioOnly ? "checked" : ""} ${s.joined ? "disabled" : ""}> Audio only</label>
      ${s.joined ? `
        <div class="ct-stage">
          ${peersHtml || `<p class="settings-panel-note">You're in. Waiting for another device…</p>`}
          ${s.local?.getVideoTracks().length ? `<video class="ct-self" data-ct-self autoplay playsinline muted></video>` : ""}
        </div>
        <pre class="ct-rates" data-ct-rates>Waiting for someone to join.</pre>` : ""}
      <div class="fin-subhead">What happened</div>
      <div class="link-test-list">
        ${CASES.map((c) => `
          <div class="link-test-row ct-case">
            <span class="link-test-name">${esc(c.label)}</span>
            <span class="ct-pick">${["yes", "partly", "no"].map((v) => `<button type="button" data-ct-case="${c.id}" data-ct-v="${v}" class="${saved.results[c.id] === v ? "is-on" : ""}">${v === "yes" ? "Works" : v === "no" ? "Doesn't" : "Partly"}</button>`).join("")}</span>
          </div>`).join("")}
      </div>
      <div class="settings-action-grid">
        <button type="button" data-ct-copy>Copy results</button>
        <button type="button" data-ct-clear>Clear</button>
      </div>
      <pre class="ct-log" data-ct-log>${esc(saved.log.slice(-60).join("\n"))}</pre>
    `;
    const self = root.querySelector("[data-ct-self]");
    if (self && s.local) self.srcObject = s.local;
    for (const [id, p] of s.peers) {
      const v = root.querySelector(`[data-ct-remote="${CSS.escape(id)}"]`);
      if (v && v.srcObject !== p.stream) v.srcObject = p.stream;
    }
    const box = root.querySelector("[data-ct-log]");
    if (box) box.scrollTop = box.scrollHeight;
  }

  async function onClick(e) {
    const b = e.target.closest?.("button, input");
    if (!b || !root.contains(b)) return;
    if (b.matches("[data-ct-join]")) join();
    else if (b.matches("[data-ct-join-ck]")) joinWithCallScreen();
    else if (b.matches("[data-ct-ring-now]")) ringMe(0);
    else if (b.matches("[data-ct-push]")) pushAction(b.dataset.ctPush);
    else if (b.matches("[data-ct-leave]")) leave();
    else if (b.matches("[data-ct-audio]")) { s.audioOnly = b.checked; }
    else if (b.matches("[data-ct-case]")) {
      const id = b.dataset.ctCase, v = b.dataset.ctV;
      saved.results[id] = saved.results[id] === v ? undefined : v;
      save(saved); render();
    } else if (b.matches("[data-ct-copy]")) {
      try { await navigator.clipboard.writeText(resultsText()); deps.toast?.("Results copied"); } catch { deps.toast?.("Couldn't copy"); }
    } else if (b.matches("[data-ct-clear]")) {
      saved.results = {}; saved.log = []; save(saved); render();
    }
  }
  const onVis = () => log(`app ${document.visibilityState}`);

  root.addEventListener("click", onClick);
  document.addEventListener("visibilitychange", onVis);
  render();
  setupNative();
  refreshPush();

  return {
    destroy() {
      if (s.destroyed) return;
      leave("closed the test");
      s.destroyed = true;
      root.removeEventListener("click", onClick);
      document.removeEventListener("visibilitychange", onVis);
      try { s.listener?.remove?.(); } catch { /* gone */ }
    },
    // For the QA script.
    _state: s,
    _join: join,
  };
}
