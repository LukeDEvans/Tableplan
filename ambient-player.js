// Ambient's player (AMBIENT_DESIGN.md §5): the iPhone's LivAmbient plugin when it
// is there (keeps playing with the phone locked, plays under podcasts, the sleep
// timer runs natively), otherwise a Web Audio engine for the browser and laptop.
//
// Both take the same calls:
//   setMix(layers, master)   layers = playableLayers(...) from ambient-sounds.js
//   stop()
//   setTimer(seconds)        0 = all night; resolves endsAt (ms) or 0
//   onState(fn)              fn({ playing, endsAt, reason }) — reason "timer"
//                            when the sleep timer ended it, "interrupted", …
//   isPlaying()
//
// The web engine can't lower itself under other audio or keep going with a
// locked screen; that's the phone's job.

import { FADE_SECONDS } from "./ambient-sounds.js";

export function createAmbientPlayer({ native = null, AudioContextCtor = globalThis.AudioContext || globalThis.webkitAudioContext, fetchFn = globalThis.fetch?.bind(globalThis), onTimerEnd = null } = {}) {
  return native ? nativePlayer(native) : webPlayer({ AudioContextCtor, fetchFn, onTimerEnd });
}

function nativePlayer(plugin) {
  const listeners = new Set();
  let playing = false;
  let endsAt = 0;
  const emit = (s) => { for (const fn of listeners) { try { fn(s); } catch { /* a listener's own error */ } } };
  try {
    plugin.addListener?.("ambientState", (d) => {
      playing = !!d?.playing;
      endsAt = Number(d?.endsAt) || 0;
      emit({ playing, endsAt, reason: d?.reason || "" });
    });
  } catch { /* no listener support: state still comes back from each call */ }
  return {
    kind: "native",
    async setMix(layers, master, label = "") {
      if (!layers.length) return this.stop();
      const r = await plugin.play({ layers, master, label });
      playing = r?.playing !== false;
      return playing;
    },
    async stop() {
      await plugin.stop();
      playing = false;
      endsAt = 0;
      emit({ playing, endsAt, reason: "stopped" });
      return false;
    },
    async setTimer(seconds) {
      const r = await plugin.setTimer({ seconds: Math.max(0, Number(seconds) || 0), fade: FADE_SECONDS });
      endsAt = Number(r?.endsAt) || 0;
      emit({ playing, endsAt, reason: "timer-set" });
      return endsAt;
    },
    async refresh() {
      try {
        const r = await plugin.getState();
        playing = !!r?.playing;
        endsAt = Number(r?.endsAt) || 0;
        emit({ playing, endsAt, reason: "refresh", layers: Array.isArray(r?.layers) ? r.layers : null });
      } catch { /* older build without getState */ }
    },
    onState(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    isPlaying: () => playing,
    timerEndsAt: () => endsAt,
  };
}

// ── Generated noise (also mirrors what LivAmbientPlugin.swift generates) ─────
// White: flat. Pink: Paul Kellet's filter (−3 dB/octave). Brown: leaky
// integrated white (−6 dB/octave). Each buffer is normalized to the same peak so
// switching colours doesn't jump in loudness.
export function fillNoise(out, colour, random = Math.random) {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
  for (let i = 0; i < out.length; i += 1) {
    const w = random() * 2 - 1;
    if (colour === "pink") {
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      out[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
      b6 = w * 0.115926;
    } else if (colour === "brown") {
      last = (last + 0.02 * w) / 1.02;
      out[i] = last;
    } else {
      out[i] = w;
    }
  }
  let peak = 0;
  for (let i = 0; i < out.length; i += 1) peak = Math.max(peak, Math.abs(out[i]));
  const k = peak > 0 ? 0.5 / peak : 0;
  for (let i = 0; i < out.length; i += 1) out[i] *= k;
  // Fade the last 50 ms into the first so the loop point doesn't click.
  const xf = Math.min(out.length >> 2, 2205);
  for (let i = 0; i < xf; i += 1) {
    const t = i / xf;
    const j = out.length - xf + i;
    out[j] = out[j] * (1 - t) + out[i] * t;
  }
  return out;
}

function webPlayer({ AudioContextCtor, fetchFn, onTimerEnd }) {
  const listeners = new Set();
  let ctx = null;
  let masterGain = null;
  const nodes = new Map(); // id → { src, gain, key }
  const buffers = new Map(); // "noise:pink" | url → AudioBuffer
  let playing = false;
  let endsAt = 0;
  let timer = null;
  let fadeTimer = null;
  let master = 0.8;
  let fading = false;
  const emit = (reason) => { for (const fn of listeners) { try { fn({ playing, endsAt, reason }); } catch { /* listener */ } } };

  function ensureCtx() {
    if (ctx) return ctx;
    if (!AudioContextCtor) return null;
    ctx = new AudioContextCtor();
    masterGain = ctx.createGain();
    masterGain.gain.value = master;
    masterGain.connect(ctx.destination);
    return ctx;
  }

  async function bufferFor(layer) {
    const key = layer.kind === "noise" ? `noise:${layer.noise}` : layer.url;
    if (buffers.has(key)) return buffers.get(key);
    let buf;
    if (layer.kind === "noise") {
      const seconds = 20;
      buf = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate);
      fillNoise(buf.getChannelData(0), layer.noise);
    } else {
      const res = await fetchFn(layer.url);
      buf = await ctx.decodeAudioData(await res.arrayBuffer());
    }
    buffers.set(key, buf);
    return buf;
  }

  function dropNode(id) {
    const n = nodes.get(id);
    if (!n) return;
    try {
      n.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.15);
      n.src.stop(ctx.currentTime + 0.8);
    } catch { /* already stopped */ }
    nodes.delete(id);
  }

  function clearTimers() {
    if (fading && masterGain) { masterGain.gain.cancelScheduledValues(ctx.currentTime); masterGain.gain.setTargetAtTime(master, ctx.currentTime, 0.2); }
    fading = false;
    if (timer) clearTimeout(timer);
    if (fadeTimer) clearTimeout(fadeTimer);
    timer = null;
    fadeTimer = null;
  }

  async function stop(reason = "stopped") {
    clearTimers();
    for (const id of [...nodes.keys()]) dropNode(id);
    playing = false;
    endsAt = 0;
    if (masterGain) {
      masterGain.gain.cancelScheduledValues(ctx.currentTime);
      masterGain.gain.setValueAtTime(master, ctx.currentTime + 1);
    }
    emit(reason);
    return false;
  }

  return {
    kind: "web",
    async setMix(layers, newMaster) {
      if (!layers.length) return stop();
      if (!ensureCtx()) return false;
      if (ctx.state === "suspended") { try { await ctx.resume(); } catch { /* needs a tap */ } }
      master = Number.isFinite(newMaster) ? newMaster : master;
      if (!fading) masterGain.gain.setTargetAtTime(master, ctx.currentTime, 0.1);
      const want = new Set(layers.map((l) => l.id));
      for (const id of [...nodes.keys()]) if (!want.has(id)) dropNode(id);
      for (const layer of layers) {
        const key = layer.kind === "noise" ? `noise:${layer.noise}` : layer.url;
        const have = nodes.get(layer.id);
        if (have && have.key === key) {
          have.gain.gain.setTargetAtTime(layer.vol, ctx.currentTime, 0.1);
          continue;
        }
        if (have) dropNode(layer.id);
        let buf;
        try { buf = await bufferFor(layer); } catch { continue; }
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const gain = ctx.createGain();
        gain.gain.value = 0;
        src.connect(gain).connect(masterGain);
        src.start();
        gain.gain.setTargetAtTime(layer.vol, ctx.currentTime, 0.4); // fade in
        nodes.set(layer.id, { src, gain, key });
      }
      playing = nodes.size > 0;
      emit("mix");
      return playing;
    },
    stop: () => stop(),
    async setTimer(seconds) {
      clearTimers();
      const s = Math.max(0, Number(seconds) || 0);
      endsAt = s > 0 ? Date.now() + s * 1000 : 0;
      if (s > 0) {
        const fadeIn = Math.max(0, s - FADE_SECONDS);
        fadeTimer = setTimeout(() => {
          if (!ctx || !masterGain) return;
          fading = true;
          masterGain.gain.cancelScheduledValues(ctx.currentTime);
          masterGain.gain.setValueAtTime(masterGain.gain.value, ctx.currentTime);
          masterGain.gain.linearRampToValueAtTime(0, ctx.currentTime + Math.min(FADE_SECONDS, s));
        }, fadeIn * 1000);
        timer = setTimeout(() => {
          stop("timer");
          try { onTimerEnd?.(); } catch { /* the page's own pause */ }
        }, s * 1000);
      }
      emit("timer-set");
      return endsAt;
    },
    async refresh() {},
    onState(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    isPlaying: () => playing,
    timerEndsAt: () => endsAt,
  };
}
