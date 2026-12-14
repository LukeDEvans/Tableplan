// The call screens (CALLS_DESIGN.md §6): incoming (Accept / Decline), calling,
// and in the call — the other person full screen with my preview in the corner, or a
// 2×2 grid for a group — with mute, camera and end along the bottom.
//
// mountCallScreen(calls, { nameOf, convTitle(conv) }) → { render(state), destroy() }
// Lives on document.body, so a call goes on while moving around the app.

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function clock(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

export function mountCallScreen(calls, deps = {}) {
  const el = document.createElement("div");
  el.className = "call-screen";
  el.hidden = true;
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  document.body.appendChild(el);
  let last = null;
  let tick = 0;

  el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-call]");
    if (!b) return;
    const act = b.dataset.call;
    if (act === "accept") calls.accept();
    else if (act === "decline") calls.decline();
    else if (act === "end") calls.hangup();
    else if (act === "mute") calls.toggleMute();
    else if (act === "camera") calls.toggleCamera();
  });

  function attach(video, stream, muted) {
    if (!video || !stream) return;
    if (video.srcObject !== stream) video.srcObject = stream;
    video.muted = !!muted;
    video.play?.().catch?.(() => {});
  }

  function render(st) {
    last = st;
    clearInterval(tick);
    if (!st || st.phase === "idle") { el.hidden = true; el.innerHTML = ""; return; }
    if (st.phase === "incoming" && calls.ringingNatively?.()) { el.hidden = true; return; } // iOS's own screen rings
    el.hidden = false;
    const who = st.mine ? (deps.convTitle?.(st.conv) || "Calling") : (deps.nameOf?.(st.from) || "Someone");
    const video = st.kind === "video";
    if (st.phase === "incoming") {
      el.innerHTML = `<div class="call-ring">
        <p class="call-who">${esc(who)}</p>
        <p class="call-what">${video ? "Video call" : "Audio call"} · Liv</p>
        <div class="call-ring-btns">
          <button type="button" class="call-btn call-btn-end" data-call="decline" aria-label="Decline">✕</button>
          <button type="button" class="call-btn call-btn-ok" data-call="accept" aria-label="Accept">${video ? "🎥" : "📞"}</button>
        </div></div>`;
      return;
    }
    const peers = st.peers || [];
    const connected = !!st.connectedAt;
    const status = st.error ? st.error : !connected ? (st.mine ? "Ringing…" : "Connecting…") : clock(Date.now() - st.connectedAt);
    el.innerHTML = `<div class="call-stage ${peers.length > 1 ? "is-grid" : ""}">
        ${peers.map((p) => `<div class="call-tile" data-peer="${esc(p.id)}">${video ? `<video playsinline autoplay></video>` : `<audio autoplay></audio><span class="call-avatar">${esc(who.slice(0, 1))}</span>`}</div>`).join("") || `<div class="call-tile is-waiting"><span class="call-avatar">${esc(who.slice(0, 1))}</span></div>`}
        ${video ? `<video class="call-self" playsinline autoplay muted ${st.cameraOff ? "hidden" : ""}></video>` : ""}
      </div>
      <div class="call-top"><p class="call-who">${esc(who)}</p><p class="call-status" aria-live="polite">${esc(status)}</p></div>
      <div class="call-controls">
        <button type="button" class="call-btn" data-call="mute" aria-pressed="${st.muted}" aria-label="${st.muted ? "Unmute" : "Mute"}">${st.muted ? "🔇" : "🎙️"}</button>
        ${video ? `<button type="button" class="call-btn" data-call="camera" aria-pressed="${st.cameraOff}" aria-label="${st.cameraOff ? "Camera on" : "Camera off"}">${st.cameraOff ? "📷" : "🎥"}</button>` : ""}
        <button type="button" class="call-btn call-btn-end" data-call="end" aria-label="End call">✕</button>
      </div>`;
    for (const p of peers) {
      const tile = el.querySelector(`[data-peer="${CSS.escape(p.id)}"]`);
      attach(tile?.querySelector("video, audio"), p.stream, false);
    }
    attach(el.querySelector(".call-self"), st.local, true);
    if (connected && !st.error) {
      tick = setInterval(() => { const n = el.querySelector(".call-status"); if (n && last?.connectedAt) n.textContent = clock(Date.now() - last.connectedAt); }, 1000);
    }
  }

  return {
    render,
    destroy() { clearInterval(tick); el.remove(); },
  };
}
