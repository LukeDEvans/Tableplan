// Ambient — the Listen tab of sleep and relaxation sounds (AMBIENT_DESIGN.md).
//
// Pure and DOM-free (ARCHITECTURE §11): the sound catalog, the person's saved
// mixes and the sleep-timer arithmetic. The player (ambient-player.js) and the
// tab (ambient-ui.js) build on this.
//
// Decisions (owner, 2026-12-20): sounds layer, each with its own volume; mixes are
// per person (the person's own `listen` row); Ambient plays alongside podcasts,
// books and music and never touches the queue; the sleep timer fades everything
// out and stops it. One generic recording per sound to start — every sound is a
// list of variants so "the same sound from places around the world" can come
// later without changing this shape.

export const AMBIENT_GROUPS = Object.freeze([
  { id: "nature", name: "Nature" },
  { id: "water", name: "Water" },
  { id: "night", name: "Night & air" },
  { id: "indoor", name: "Indoor" },
  { id: "noise", name: "Noise" },
]);

// kind "noise": generated on the device, no file. kind "file": a looping
// recording; `variants` lists them ({ id, file, place?, credit }). `file` names an
// object under ambient/ in R2 (from the repo's ambient-audio/, see its SOURCES.md);
// a new recording gets a new file name (…-v2.m4a) so phones fetch it afresh. A
// file sound with no variant yet shows as "Soon" and can't be turned on.
// Licences (owner, 2026-12-20): CC0 / public domain, or CC BY with a credit.
export const AMBIENT_SOUNDS = Object.freeze([
  { id: "forest", name: "Forest", group: "nature", kind: "file", variants: [] },
  { id: "rainforest", name: "Rainforest", group: "nature", kind: "file", variants: [] },
  { id: "ocean", name: "Ocean waves", group: "nature", kind: "file", variants: [{ id: "v1", file: "ocean-v1.m4a", credit: { title: "Waves", author: "Luftrum", url: "https://freesound.org/people/Luftrum/sounds/48412/", licence: "CC BY", editor: "Porrumentzio" } }] },
  { id: "rain", name: "Rain", group: "nature", kind: "file", variants: [{ id: "v1", file: "rain-v1.m4a", credit: { title: "Rain", author: "alex36917", url: "https://freesound.org/people/alex36917/sounds/524605/", licence: "CC BY", editor: "Porrumentzio" } }] },
  { id: "thunderstorm", name: "Thunderstorm", group: "nature", kind: "file", variants: [{ id: "v1", file: "thunderstorm-v1.m4a", credit: { title: "Storm", author: "Digifish music", url: "https://freesound.org/people/digifishmusic/sounds/41739/", licence: "CC BY", editor: "Porrumentzio" } }] },
  { id: "stream", name: "Stream", group: "water", kind: "file", variants: [{ id: "v1", file: "stream-v1.m4a", credit: { title: "Stream", author: "gluckose", url: "https://freesound.org/people/gluckose/sounds/333987/", licence: "CC0" } }] },
  { id: "rain-roof", name: "Rain on a roof", group: "water", kind: "file", variants: [] },
  { id: "waterfall", name: "Waterfall", group: "water", kind: "file", variants: [] },
  { id: "crickets", name: "Night crickets", group: "night", kind: "file", variants: [{ id: "v1", file: "crickets-v1.m4a", credit: { title: "Crickets Chirping At Night", author: "Lisa Redfern", url: "https://soundbible.com/2083-Crickets-Chirping-At-Night.html", licence: "Public domain" } }] },
  { id: "wind", name: "Wind", group: "night", kind: "file", variants: [{ id: "v1", file: "wind-v1.m4a", credit: { title: "Wind", author: "felix.blume", url: "https://freesound.org/people/felix.blume/sounds/217506/", licence: "CC0", editor: "Porrumentzio" } }] },
  { id: "birdsong", name: "Birdsong", group: "night", kind: "file", variants: [{ id: "v1", file: "birdsong-v1.m4a", credit: { title: "Birds", author: "kvgarlic", url: "https://freesound.org/people/kvgarlic/sounds/156826/", licence: "CC0", editor: "Porrumentzio" } }] },
  { id: "fireplace", name: "Fireplace", group: "indoor", kind: "file", variants: [{ id: "v1", file: "fireplace-v1.m4a", credit: { title: "Fireplace", author: "ezwa", url: "https://soundbible.com/1543-Fireplace.html", licence: "Public domain" } }] },
  { id: "fan", name: "Fan", group: "indoor", kind: "file", variants: [] },
  { id: "white", name: "White noise", group: "noise", kind: "noise", noise: "white" },
  { id: "pink", name: "Pink noise", group: "noise", kind: "noise", noise: "pink" },
  { id: "brown", name: "Brown noise", group: "noise", kind: "noise", noise: "brown" },
].map((s) => Object.freeze(s)));

const BY_ID = new Map(AMBIENT_SOUNDS.map((s) => [s.id, s]));

export const DEFAULT_VOLUME = 0.7;
export const DEFAULT_MASTER = 0.8;
export const FADE_SECONDS = 30;       // the sleep timer's fade-out
export const DUCK_LEVEL = 0.6;        // Ambient's level while something else plays
export const MAX_MIXES = 20;
export const MAX_LAYERS = 6;          // more than this is mush, and costs battery
export const TIMER_CHOICES = Object.freeze([15, 30, 60, 90]); // minutes; 0 = all night

export function ambientSound(id) { return BY_ID.get(id) || null; }

// Can this sound play now? Noise always; a recording once it has a variant.
export function soundAvailable(id) {
  const s = BY_ID.get(id);
  if (!s) return false;
  return s.kind === "noise" || (Array.isArray(s.variants) && s.variants.length > 0);
}

export function soundsInGroup(groupId) { return AMBIENT_SOUNDS.filter((s) => s.group === groupId); }

const clamp01 = (n, d) => {
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d;
};

// One layer of a mix: { id, vol, variant? } — unknown sounds are dropped.
function normLayer(l) {
  if (!l || typeof l !== "object" || !BY_ID.has(l.id)) return null;
  const out = { id: l.id, vol: clamp01(l.vol, DEFAULT_VOLUME) };
  if (typeof l.variant === "string" && l.variant) out.variant = l.variant;
  return out;
}

export function normalizeLayers(list) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const l = normLayer(raw);
    if (!l || seen.has(l.id)) continue;
    seen.add(l.id);
    out.push(l);
    if (out.length >= MAX_LAYERS) break;
  }
  return out;
}

function normMix(m) {
  if (!m || typeof m !== "object") return null;
  const sounds = normalizeLayers(m.sounds);
  if (!sounds.length) return null;
  const id = typeof m.id === "string" && m.id ? m.id : `mix-${Math.random().toString(36).slice(2, 10)}`;
  const name = typeof m.name === "string" && m.name.trim() ? m.name.trim().slice(0, 40) : mixLabel(sounds);
  return { id, name, sounds };
}

// The person's Ambient settings, kept in their own `listen` row. Each field is a
// separate choice (TRACKED_SETTINGS "fields"), so saving a mix on one phone and
// changing the timer on another both stick.
export function normalizeAmbientPrefs(raw) {
  const p = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const seen = new Set();
  const mixes = [];
  for (const m of Array.isArray(p.mixes) ? p.mixes : []) {
    const n = normMix(m);
    if (!n || seen.has(n.id)) continue;
    seen.add(n.id);
    mixes.push(n);
    if (mixes.length >= MAX_MIXES) break;
  }
  const minutes = Number(p.timerMinutes);
  return {
    mixes,
    last: normalizeLayers(p.last),
    master: clamp01(p.master, DEFAULT_MASTER),
    timerMinutes: Number.isFinite(minutes) && minutes > 0 ? Math.min(12 * 60, Math.round(minutes)) : 0,
  };
}

// "Rain + Thunderstorm", or "Rain + Thunderstorm + 2 more".
export function mixLabel(layers) {
  const names = normalizeLayers(layers).map((l) => BY_ID.get(l.id).name);
  if (!names.length) return "";
  if (names.length <= 3) return names.join(" + ");
  return `${names.slice(0, 2).join(" + ")} + ${names.length - 2} more`;
}

// Turn a sound on (at the default volume, or the one it had in `remember`) or off.
export function toggleLayer(layers, id, remember = []) {
  const cur = normalizeLayers(layers);
  if (cur.some((l) => l.id === id)) return cur.filter((l) => l.id !== id);
  if (!soundAvailable(id) || cur.length >= MAX_LAYERS) return cur;
  const prior = normalizeLayers(remember).find((l) => l.id === id);
  return [...cur, { id, vol: prior ? prior.vol : DEFAULT_VOLUME }];
}

export function setLayerVolume(layers, id, vol) {
  return normalizeLayers(layers).map((l) => (l.id === id ? { ...l, vol: clamp01(vol, l.vol) } : l));
}

export function sameLayers(a, b) {
  const x = normalizeLayers(a).map((l) => l.id).sort().join("|");
  const y = normalizeLayers(b).map((l) => l.id).sort().join("|");
  return x === y && x !== "";
}

// Save the current layers as a mix: a mix with the same sounds is updated (new
// volumes, and the name if one is given) rather than duplicated. Newest first.
export function saveMix(prefs, layers, name, makeId = () => `mix-${Date.now().toString(36)}`) {
  const p = normalizeAmbientPrefs(prefs);
  const sounds = normalizeLayers(layers);
  if (!sounds.length) return p;
  const existing = p.mixes.find((m) => sameLayers(m.sounds, sounds));
  const label = typeof name === "string" && name.trim() ? name.trim().slice(0, 40) : (existing?.name || mixLabel(sounds));
  const mix = { id: existing?.id || makeId(), name: label, sounds };
  const rest = p.mixes.filter((m) => m.id !== mix.id);
  return { ...p, mixes: [mix, ...rest].slice(0, MAX_MIXES) };
}

export function removeMix(prefs, id) {
  const p = normalizeAmbientPrefs(prefs);
  return { ...p, mixes: p.mixes.filter((m) => m.id !== id) };
}

// Minutes from `now` until the next HH:MM (today, or tomorrow if it's passed).
export function minutesUntil(hhmm, now = new Date()) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || "").trim());
  if (!m) return 0;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return 0;
  const target = new Date(now.getTime());
  target.setHours(h, min, 0, 0);
  if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
  return Math.max(1, Math.round((target.getTime() - now.getTime()) / 60000));
}

// What the timer button says: "45 min", "1 h 5 min", "All night".
export function timerLabel(endsAt, now = Date.now()) {
  const ms = Number(endsAt) - now;
  if (!Number.isFinite(ms) || ms <= 0) return "All night";
  const mins = Math.max(1, Math.ceil(ms / 60000));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const r = mins % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

// What the native player / Web Audio engine gets: each layer with what it needs to
// make sound. A layer that can't play (no recording yet) is left out.
export function playableLayers(layers) {
  const out = [];
  for (const l of normalizeLayers(layers)) {
    const s = BY_ID.get(l.id);
    if (s.kind === "noise") { out.push({ id: s.id, kind: "noise", noise: s.noise, vol: l.vol }); continue; }
    const variants = Array.isArray(s.variants) ? s.variants : [];
    const v = variants.find((x) => x.id === l.variant) || variants[0];
    if (v?.file) out.push({ id: s.id, kind: "file", file: v.file, vol: l.vol });
  }
  return out;
}

// Every recording in use, for the credits note (CC BY needs one; the rest get one too).
export function ambientCredits() {
  const out = [];
  for (const s of AMBIENT_SOUNDS) {
    for (const v of Array.isArray(s.variants) ? s.variants : []) {
      if (v.credit) out.push({ sound: s.name, ...v.credit });
    }
  }
  return out;
}

// Every recording file in the catalog (for "Save all for offline").
export function ambientFiles() {
  return AMBIENT_SOUNDS.flatMap((s) => (Array.isArray(s.variants) ? s.variants : []).map((v) => v.file).filter(Boolean));
}

export const AMBIENT_FILE_RE = /^[a-z0-9-]+-v\d+\.m4a$/;
