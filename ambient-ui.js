// Ambient — Listen's tab of sleep and relaxation sounds (AMBIENT_DESIGN.md §6).
//
// createAmbientModule(deps) renders the tab into #mediaAmbientPanel: saved mixes
// on top, then the sound tiles in groups (tap to layer a sound in or out, press
// and hold for its volume), and a mix bar pinned at the bottom while anything
// plays (volumes, sleep timer, save mix, stop).
//
// deps: getState() → app state (reads/writes state.ambientPrefs, the person's
// own `listen` row), persist(), player (ambient-player.js), toast?(text).

import {
  AMBIENT_GROUPS, soundsInGroup, ambientSound, soundAvailable, normalizeAmbientPrefs,
  normalizeLayers, toggleLayer, setLayerVolume, playableLayers, saveMix, removeMix,
  mixLabel, sameLayers, minutesUntil, timerLabel, TIMER_CHOICES, ambientCredits, ambientFiles,
} from "./ambient-sounds.js";

const ICONS = {
  forest: '<path d="M12 3l5 7h-3l4 6H6l4-6H7z"/><line x1="12" y1="16" x2="12" y2="21"/>',
  rainforest: '<path d="M12 21V11"/><path d="M12 11c-1-4-5-6-9-5 2 3 5 5 9 5z"/><path d="M12 11c1-4 5-6 9-5-2 3-5 5-9 5z"/><path d="M12 8c0-3 1.5-5 4-6"/>',
  ocean: '<path d="M2 12c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/><path d="M2 17c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/><path d="M2 7c2-2 4-2 6 0s4 2 6 0 4-2 6 0"/>',
  rain: '<path d="M7 14a5 5 0 1 1 9.6-2H17a3.5 3.5 0 0 1 0 7H7"/><line x1="8" y1="21" x2="9" y2="19"/><line x1="12" y1="22" x2="13" y2="20"/><line x1="16" y1="21" x2="17" y2="19"/>',
  thunderstorm: '<path d="M7 15a5 5 0 1 1 9.6-2H17a3.5 3.5 0 0 1 0 7"/><polyline points="12 13 9.5 18 13 18 11 23"/>',
  stream: '<path d="M4 4c4 2 4 6 0 8s-4 6 0 8"/><path d="M12 4c4 2 4 6 0 8s-4 6 0 8"/><path d="M20 4c-1 2-1 4 0 6"/>',
  "rain-roof": '<path d="M3 13l9-7 9 7"/><path d="M5 11v9h14v-9"/><line x1="8" y1="2" x2="7" y2="4"/><line x1="12" y1="1" x2="11" y2="3"/><line x1="16" y1="2" x2="15" y2="4"/>',
  waterfall: '<path d="M4 3h16"/><path d="M7 3v13"/><path d="M12 3v15"/><path d="M17 3v13"/><path d="M3 20c2-1.5 4-1.5 6 0s4 1.5 6 0 4-1.5 6 0"/>',
  crickets: '<path d="M20 14a8 8 0 1 1-10-10 6.5 6.5 0 0 0 10 10z"/><circle cx="17" cy="5" r=".6"/><circle cx="20" cy="8" r=".6"/>',
  wind: '<path d="M3 8h11a3 3 0 1 0-3-3"/><path d="M3 12h16a3 3 0 1 1-3 3"/><path d="M3 16h7"/>',
  birdsong: '<path d="M4 15c3 0 5-2 6-5l4-4 2 1-1 3c0 5-4 8-9 8z"/><path d="M14 6l3-1"/><path d="M18 11c1 0 2 1 2 2"/><path d="M20 9c1.5.5 2.5 2 2.5 4"/>',
  fireplace: '<path d="M12 22c-4 0-6-3-6-6 0-4 4-6 4-10 2 2 3 4 3 6 1-1 1.5-2 1.5-3 2 2 3.5 4.5 3.5 7 0 3-2 6-6 6z"/>',
  fan: '<circle cx="12" cy="11" r="1.5"/><path d="M12 9.5C12 6 13 3 15 3s2 3-1.5 6.5"/><path d="M13.3 11.8c3 1.7 5 4.2 4 6s-3.8.5-5.3-4.3"/><path d="M10.7 11.8C7.7 13.5 5 13.5 4.5 11.5s3-2.5 6.2-.5"/><line x1="12" y1="12.5" x2="12" y2="21"/>',
  white: '<path d="M2 12h2l1-6 2 12 2-9 2 6 2-10 2 13 2-7 2 4 1-3h2"/>',
  pink: '<path d="M2 12h2l1.5-5 2 10 2-7 2 5 2-6 2 8 2-5 2 3h2.5"/>',
  brown: '<path d="M2 12c2-3 3-3 5 0s3 3 5 0 3-3 5 0 3 3 5 0"/>',
};

const icon = (id) => `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[id] || ""}</svg>`;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const HOLD_MS = 450;

export function createAmbientModule(deps) {
  const { getState, persist, player, toast = () => {} } = deps;
  let layers = [];          // what's on now
  let playing = false;
  let endsAt = 0;
  let wired = false;
  let barOpen = false;      // the volume sliders
  let sheet = "";           // "" | "timer" | "save"
  let armedRemove = "";     // a mix chip held once: tap again removes
  let tick = null;
  let persistTimer = null;
  let offline = null;       // { have, total } on the phone; null elsewhere
  let saving = false;

  const prefs = () => normalizeAmbientPrefs(getState().ambientPrefs);
  const setPrefs = (next, { soon = false } = {}) => {
    getState().ambientPrefs = normalizeAmbientPrefs(next);
    if (persistTimer) clearTimeout(persistTimer);
    if (soon) persistTimer = setTimeout(() => { persistTimer = null; persist(); }, 600);
    else persist();
  };
  const panel = () => document.getElementById("mediaAmbientPanel");

  player.onState((s) => {
    playing = !!s.playing;
    endsAt = s.endsAt || 0;
    // The phone kept playing while the page was away: show what it's playing.
    if (s.reason === "refresh" && playing && s.layers && !layers.length) layers = normalizeLayers(s.layers);
    if (!playing && (s.reason === "timer" || s.reason === "stopped" || s.reason === "ended")) {
      layers = [];
      sheet = "";
    }
    if (s.reason === "timer") toast("Sleep timer ended");
    if (s.reason === "download-failed") {
      const name = ambientSound(s.id)?.name || "That sound";
      layers = layers.filter((l) => l.id !== s.id);
      toast(`${name} couldn't be downloaded — check your connection`);
    }
    render();
  });

  async function apply() {
    const master = prefs().master;
    const play = playableLayers(layers);
    try {
      playing = play.length ? await player.setMix(play, master, mixLabel(layers)) : await player.stop();
    } catch {
      playing = false;
      toast("Couldn't start Ambient");
    }
    if (layers.length) setPrefs({ ...prefs(), last: layers }, { soon: true });
    render();
  }

  function setTimerMinutes(minutes) {
    sheet = "";
    const secs = Math.max(0, minutes) * 60;
    Promise.resolve(player.setTimer(secs)).then((at) => { endsAt = at || 0; render(); }).catch(() => toast("Couldn't set the timer"));
    if (TIMER_CHOICES.includes(minutes) || minutes === 0) setPrefs({ ...prefs(), timerMinutes: minutes });
    render();
  }

  function playLayers(next) {
    const wasPlaying = playing;
    layers = normalizeLayers(next).filter((l) => soundAvailable(l.id));
    if (!layers.length) { toast("Those sounds aren't ready yet"); return; }
    apply().then(() => {
      // A fresh start uses the person's usual timer; changing sounds mid-play keeps the running one.
      const usual = prefs().timerMinutes;
      if (!wasPlaying && playing && usual > 0 && !endsAt) setTimerMinutes(usual);
    });
  }

  function chipsHtml() {
    const p = prefs();
    const chips = [];
    if (p.last.length && !p.mixes.some((m) => sameLayers(m.sounds, p.last))) {
      chips.push(`<button type="button" class="ambient-mix-chip${sameLayers(layers, p.last) ? " is-on" : ""}" data-ambient-last><span class="ambient-mix-kicker">Last played</span><span>${esc(mixLabel(p.last))}</span></button>`);
    }
    for (const m of p.mixes) {
      const armed = armedRemove === m.id;
      chips.push(`<button type="button" class="ambient-mix-chip${sameLayers(layers, m.sounds) ? " is-on" : ""}${armed ? " is-armed" : ""}" data-ambient-mix="${esc(m.id)}" title="${esc(mixLabel(m.sounds))}"><span>${armed ? "Remove?" : esc(m.name)}</span></button>`);
    }
    if (!chips.length) return "";
    return `<div class="ambient-mixes" aria-label="Mixes">${chips.join("")}</div>`;
  }

  function tileHtml(s) {
    const on = layers.find((l) => l.id === s.id);
    const ready = soundAvailable(s.id);
    const vol = on ? Math.round(on.vol * 100) : 0;
    return `<button type="button" class="ambient-tile${on ? " is-on" : ""}${ready ? "" : " is-soon"}" data-ambient-sound="${s.id}" aria-pressed="${on ? "true" : "false"}"${ready ? "" : ' aria-disabled="true"'} style="--vol:${vol}%">
      <span class="ambient-tile-disc">${icon(s.id)}</span>
      <span class="ambient-tile-name">${esc(s.name)}</span>${ready ? "" : '<span class="ambient-tile-soon">Soon</span>'}
    </button>`;
  }

  function timerSheetHtml() {
    const opts = TIMER_CHOICES.map((m) => `<button type="button" class="ambient-sheet-opt" data-ambient-timer="${m}">${m < 60 ? `${m} min` : `${m / 60 === 1 ? "1 h" : m === 90 ? "1 h 30" : `${m / 60} h`}`}</button>`).join("");
    return `<div class="ambient-sheet" role="dialog" aria-label="Sleep timer">
      <div class="ambient-sheet-row">${opts}<button type="button" class="ambient-sheet-opt" data-ambient-timer="0">All night</button></div>
      <div class="ambient-sheet-row ambient-until"><label>Until <input type="time" id="ambientUntil" value="06:30"></label><button type="button" class="ambient-sheet-go" data-ambient-until>Set</button></div>
    </div>`;
  }

  function saveSheetHtml() {
    const p = prefs();
    const existing = p.mixes.find((m) => sameLayers(m.sounds, layers));
    return `<div class="ambient-sheet" role="dialog" aria-label="Save mix">
      <div class="ambient-sheet-row"><input type="text" id="ambientMixName" maxlength="40" placeholder="${esc(mixLabel(layers))}" value="${esc(existing?.name || "")}" aria-label="Mix name"><button type="button" class="ambient-sheet-go" data-ambient-save-go>Save</button></div>
    </div>`;
  }

  function barHtml() {
    if (!layers.length) return "";
    const p = prefs();
    const sliders = barOpen ? `<div class="ambient-vols">
      ${layers.map((l) => `<label class="ambient-vol"><span class="ambient-vol-icon">${icon(l.id)}</span><span class="ambient-vol-name">${esc(ambientSound(l.id).name)}</span><input type="range" min="0" max="100" value="${Math.round(l.vol * 100)}" data-ambient-vol="${l.id}" aria-label="${esc(ambientSound(l.id).name)} volume"></label>`).join("")}
      <label class="ambient-vol ambient-vol-master"><span class="ambient-vol-name">All</span><input type="range" min="0" max="100" value="${Math.round(p.master * 100)}" data-ambient-master aria-label="Ambient volume"></label>
    </div>` : "";
    return `<div class="ambient-bar${barOpen ? " is-open" : ""}">
      ${sheet === "timer" ? timerSheetHtml() : sheet === "save" ? saveSheetHtml() : ""}
      ${sliders}
      <div class="ambient-bar-row">
        <button type="button" class="ambient-bar-sounds" data-ambient-bar aria-expanded="${barOpen}" aria-label="Volumes">
          <span class="ambient-bar-icons">${layers.map((l) => icon(l.id)).join("")}</span>
          <span class="ambient-bar-label">${esc(mixLabel(layers))}</span>
        </button>
        <button type="button" class="ambient-bar-btn${endsAt ? " is-set" : ""}" data-ambient-timer-open aria-label="Sleep timer">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>
          <span class="ambient-bar-time">${endsAt ? esc(timerLabel(endsAt)) : ""}</span>
        </button>
        <button type="button" class="ambient-bar-btn" data-ambient-save aria-label="Save mix">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><polygon points="12 2 15 9 22 9.5 16.5 14 18.5 21 12 17 5.5 21 7.5 14 2 9.5 9 9"/></svg>
        </button>
        <button type="button" class="ambient-bar-btn ambient-bar-stop" data-ambient-stop aria-label="Stop all">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor"/></svg>
        </button>
      </div>
    </div>`;
  }

  // "Save all for offline" (the phone only) and the recordings' credits behind an (i).
  function footerHtml() {
    const credits = ambientCredits().map((c) => `<li><b>${esc(c.sound)}</b> — “${esc(c.title)}” by ${esc(c.author)}${c.editor ? `, edited by ${esc(c.editor)}` : ""} · ${esc(c.licence)} · <a href="${esc(c.url)}" target="_blank" rel="noopener">source</a></li>`).join("");
    const save = offline && offline.total
      ? `<button type="button" class="ambient-offline" data-ambient-save-all${offline.have >= offline.total || saving ? " disabled" : ""}>${saving ? "Saving sounds…" : offline.have >= offline.total ? "All sounds saved for offline" : `Save all sounds for offline (${offline.have} of ${offline.total})`}</button>`
      : "";
    return `<div class="ambient-foot">${save}
      <div class="info-head ambient-credits-head"><span>Sound credits</span><button type="button" class="settings-info-btn" data-settings-info="ambient-credits" aria-expanded="false" aria-controls="settings-info-ambient-credits" aria-label="About sound credits">i</button></div>
      <div class="settings-info-pop" id="settings-info-ambient-credits" role="note" hidden><ul class="ambient-credits">${credits}</ul><p>Noise is generated on your device. Recordings are CC0, public domain or CC BY, looped and levelled for Liv.</p></div>
    </div>`;
  }

  async function refreshOffline() {
    const st = await player.offlineStatus?.(ambientFiles());
    offline = st && st.total ? { have: st.have.length, total: st.total } : null;
    render();
  }

  function render() {
    const el = panel();
    if (!el || el.hidden) return;
    const focusId = document.activeElement?.id;
    const groups = AMBIENT_GROUPS.map((g) => `<section class="ambient-group">
      <h3 class="ambient-group-title">${esc(g.name)}</h3>
      <div class="ambient-grid">${soundsInGroup(g.id).map(tileHtml).join("")}</div>
    </section>`).join("");
    el.innerHTML = `<div class="ambient-page">${chipsHtml()}${groups}${footerHtml()}</div>${barHtml()}`;
    if (focusId === "ambientMixName") document.getElementById("ambientMixName")?.focus();
    if (tick) clearInterval(tick);
    tick = endsAt ? setInterval(() => {
      const t = panel()?.querySelector(".ambient-bar-time");
      if (t) t.textContent = endsAt ? timerLabel(endsAt) : "";
    }, 30000) : null;
  }

  function wire(el) {
    if (wired) return;
    wired = true;
    let holdTimer = null;
    let held = false;
    const clearHold = () => { if (holdTimer) clearTimeout(holdTimer); holdTimer = null; };

    el.addEventListener("pointerdown", (e) => {
      held = false;
      const tile = e.target.closest("[data-ambient-sound]");
      const chip = e.target.closest("[data-ambient-mix]");
      if (!tile && !chip) return;
      holdTimer = setTimeout(() => {
        held = true;
        if (tile) {
          const id = tile.dataset.ambientSound;
          if (!soundAvailable(id)) return;
          if (!layers.some((l) => l.id === id)) { layers = toggleLayer(layers, id, prefs().last); apply(); }
          barOpen = true;
          render();
          panel()?.querySelector(`[data-ambient-vol="${id}"]`)?.focus();
        } else {
          armedRemove = chip.dataset.ambientMix;
          render();
        }
      }, HOLD_MS);
    });
    for (const ev of ["pointerup", "pointercancel", "pointerleave"]) el.addEventListener(ev, clearHold);
    el.addEventListener("contextmenu", (e) => { if (e.target.closest("[data-ambient-sound],[data-ambient-mix]")) e.preventDefault(); });

    el.addEventListener("click", (e) => {
      if (held) { held = false; return; }
      const tile = e.target.closest("[data-ambient-sound]");
      if (tile) {
        const id = tile.dataset.ambientSound;
        if (!soundAvailable(id)) { toast(`${ambientSound(id)?.name || "That sound"} is coming soon`); return; }
        const wasEmpty = !layers.length;
        layers = toggleLayer(layers, id, prefs().last);
        armedRemove = "";
        if (wasEmpty && layers.length) playLayers(layers); else apply();
        return;
      }
      const chip = e.target.closest("[data-ambient-mix]");
      if (chip) {
        const id = chip.dataset.ambientMix;
        if (armedRemove === id) { armedRemove = ""; setPrefs(removeMix(prefs(), id)); render(); return; }
        armedRemove = "";
        const mix = prefs().mixes.find((m) => m.id === id);
        if (mix) playLayers(mix.sounds);
        return;
      }
      if (e.target.closest("[data-ambient-last]")) { armedRemove = ""; playLayers(prefs().last); return; }
      if (armedRemove) { armedRemove = ""; render(); }
      if (e.target.closest("[data-ambient-bar]")) { barOpen = !barOpen; sheet = ""; render(); return; }
      if (e.target.closest("[data-ambient-timer-open]")) { sheet = sheet === "timer" ? "" : "timer"; render(); return; }
      if (e.target.closest("[data-ambient-save]")) { sheet = sheet === "save" ? "" : "save"; render(); document.getElementById("ambientMixName")?.focus(); return; }
      const t = e.target.closest("[data-ambient-timer]");
      if (t) { setTimerMinutes(Number(t.dataset.ambientTimer) || 0); return; }
      if (e.target.closest("[data-ambient-until]")) {
        const m = minutesUntil(document.getElementById("ambientUntil")?.value);
        if (m) setTimerMinutes(m);
        return;
      }
      if (e.target.closest("[data-ambient-save-go]")) { doSave(); return; }
      if (e.target.closest("[data-ambient-save-all]")) {
        saving = true;
        render();
        Promise.resolve(player.saveAll(ambientFiles()))
          .catch(() => toast("Couldn't save the sounds — try again on Wi-Fi or with a signal"))
          .finally(() => { saving = false; refreshOffline(); });
        return;
      }
      if (e.target.closest("[data-ambient-stop]")) {
        layers = [];
        sheet = "";
        barOpen = false;
        Promise.resolve(player.stop()).finally(render);
      }
    });

    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.id === "ambientMixName") { e.preventDefault(); doSave(); }
    });

    el.addEventListener("input", (e) => {
      const v = e.target.closest("[data-ambient-vol]");
      if (v) { layers = setLayerVolume(layers, v.dataset.ambientVol, Number(v.value) / 100); liveVolumes(); return; }
      if (e.target.closest("[data-ambient-master]")) {
        getState().ambientPrefs = { ...prefs(), master: Number(e.target.value) / 100 };
        liveVolumes();
      }
    });
    el.addEventListener("change", (e) => {
      if (e.target.closest("[data-ambient-vol],[data-ambient-master]")) {
        setPrefs({ ...prefs(), last: layers });
        render();
      }
    });
  }

  // While a slider moves: update the sound, not the page (re-rendering mid-drag
  // would drop the slider out from under the finger).
  let volBusy = false;
  let volAgain = false;
  async function liveVolumes() {
    if (volBusy) { volAgain = true; return; }
    volBusy = true;
    try { await player.setMix(playableLayers(layers), prefs().master, mixLabel(layers)); } catch { /* next change retries */ }
    volBusy = false;
    if (volAgain) { volAgain = false; liveVolumes(); }
  }

  function doSave() {
    const name = document.getElementById("ambientMixName")?.value || "";
    setPrefs(saveMix(prefs(), layers, name));
    sheet = "";
    toast("Mix saved");
    render();
  }

  return {
    show() {
      const el = panel();
      if (!el) return;
      wire(el);
      Promise.resolve(player.refresh?.()).finally(render);
      refreshOffline();
      render();
    },
    isPlaying: () => playing,
    currentLayers: () => layers.slice(),
    stop: () => { layers = []; return player.stop(); },
  };
}
