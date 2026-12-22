// Ambient — Listen's sleep sounds tab (AMBIENT_DESIGN.md).
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  AMBIENT_SOUNDS, AMBIENT_GROUPS, soundAvailable, normalizeAmbientPrefs, normalizeLayers, toggleLayer,
  setLayerVolume, saveMix, removeMix, mixLabel, minutesUntil, timerLabel, playableLayers, MAX_LAYERS,
  DEFAULT_VOLUME, sameLayers,
} from "../ambient-sounds.js";
import { fillNoise, createAmbientPlayer } from "../ambient-player.js";
import { TRACKED_SETTINGS, SETTING_STAMP_KEYS } from "../settings-sync.js";
import { ambientCredits, ambientFiles, AMBIENT_FILE_RE } from "../ambient-sounds.js";
import { existsSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("catalog", () => {
  it("has Luke's 16 sounds, every one in a known group with a unique id", () => {
    expect(AMBIENT_SOUNDS).toHaveLength(16);
    const groups = new Set(AMBIENT_GROUPS.map((g) => g.id));
    expect(AMBIENT_SOUNDS.every((s) => groups.has(s.group))).toBe(true);
    expect(new Set(AMBIENT_SOUNDS.map((s) => s.id)).size).toBe(16);
    for (const id of ["forest", "rainforest", "ocean", "rain", "thunderstorm"]) expect(AMBIENT_SOUNDS.some((s) => s.id === id)).toBe(true);
  });
  it("noise plays now; a recording only once it has a variant", () => {
    expect(soundAvailable("brown")).toBe(true);
    expect(soundAvailable("rain")).toBe(true);
    expect(soundAvailable("forest")).toBe(false);
    expect(soundAvailable("nope")).toBe(false);
  });
  it("every file sound is a list of variants (room for places later)", () => {
    for (const s of AMBIENT_SOUNDS.filter((x) => x.kind === "file")) expect(Array.isArray(s.variants)).toBe(true);
  });
});

describe("recordings", () => {
  it("every recording file exists in ambient-audio/, is named for caching, and has a credit", () => {
    const files = ambientFiles();
    expect(files.length).toBeGreaterThanOrEqual(8);
    for (const f of files) {
      expect(f).toMatch(AMBIENT_FILE_RE);
      expect(existsSync(new URL(`../ambient-audio/${f}`, import.meta.url))).toBe(true);
    }
    expect(ambientCredits()).toHaveLength(files.length);
    for (const c of ambientCredits()) expect(["CC0", "CC BY", "Public domain"]).toContain(c.licence);
  });
  it("SOURCES.md lists every file", () => {
    const md = read("ambient-audio/SOURCES.md");
    for (const f of ambientFiles()) expect(md).toContain(f);
  });
  it("doc-storage and the phone accept the same file names", () => {
    const fn = read("supabase/functions/doc-storage/index.ts");
    expect(fn).toContain("const AMBIENT_FILE_RE = /^[a-z0-9-]+-v\\d+\\.m4a$/;");
    expect(String(AMBIENT_FILE_RE)).toBe("/^[a-z0-9-]+-v\\d+\\.m4a$/");
    expect(read("ios/App/App/LivAmbientPlugin.swift")).toContain('"^[a-z0-9-]+-v[0-9]+\\\\.m4a$"');
  });
});

describe("layers", () => {
  it("toggles a sound in at the default volume and out again", () => {
    let l = toggleLayer([], "pink");
    expect(l).toEqual([{ id: "pink", vol: DEFAULT_VOLUME }]);
    l = toggleLayer(l, "pink");
    expect(l).toEqual([]);
  });
  it("brings a sound back at the volume it last had", () => {
    expect(toggleLayer([], "brown", [{ id: "brown", vol: 0.3 }])).toEqual([{ id: "brown", vol: 0.3 }]);
  });
  it("won't turn on a sound with no recording yet", () => {
    expect(toggleLayer([], "forest")).toEqual([]);
  });
  it("caps layers and drops duplicates and unknowns", () => {
    const many = AMBIENT_SOUNDS.map((s) => ({ id: s.id, vol: 0.5 }));
    expect(normalizeLayers(many)).toHaveLength(MAX_LAYERS);
    expect(normalizeLayers([{ id: "pink" }, { id: "pink" }, { id: "x" }])).toEqual([{ id: "pink", vol: DEFAULT_VOLUME }]);
  });
  it("clamps volume", () => {
    expect(setLayerVolume([{ id: "pink", vol: 0.5 }], "pink", 4)[0].vol).toBe(1);
    expect(setLayerVolume([{ id: "pink", vol: 0.5 }], "pink", -1)[0].vol).toBe(0);
  });
  it("labels a mix", () => {
    expect(mixLabel([{ id: "white" }, { id: "brown" }])).toBe("White noise + Brown noise");
    expect(mixLabel([{ id: "white" }, { id: "pink" }, { id: "brown" }, { id: "forest" }])).toBe("White noise + Pink noise + 2 more");
  });
  it("gives the engine only what can play", () => {
    expect(playableLayers([{ id: "pink", vol: 0.4 }, { id: "forest", vol: 1 }])).toEqual([{ id: "pink", kind: "noise", noise: "pink", vol: 0.4 }]);
    expect(playableLayers([{ id: "rain", vol: 0.5 }])).toEqual([{ id: "rain", kind: "file", file: "rain-v1.m4a", vol: 0.5 }]);
  });
});

describe("prefs and mixes (per person)", () => {
  it("normalizes garbage to safe defaults", () => {
    expect(normalizeAmbientPrefs(null)).toEqual({ mixes: [], last: [], master: 0.8, timerMinutes: 0 });
    expect(normalizeAmbientPrefs({ master: 3, timerMinutes: -5, mixes: [{ sounds: [] }, "x"] })).toEqual({ mixes: [], last: [], master: 1, timerMinutes: 0 });
  });
  it("saves a mix newest first, and updates one with the same sounds instead of duplicating", () => {
    let p = saveMix({}, [{ id: "pink", vol: 0.5 }], "Bedtime", () => "m1");
    p = saveMix(p, [{ id: "brown", vol: 0.5 }], "", () => "m2");
    expect(p.mixes.map((m) => m.name)).toEqual(["Brown noise", "Bedtime"]);
    p = saveMix(p, [{ id: "pink", vol: 0.9 }], "", () => "m3");
    expect(p.mixes).toHaveLength(2);
    expect(p.mixes[0]).toEqual({ id: "m1", name: "Bedtime", sounds: [{ id: "pink", vol: 0.9 }] });
    expect(removeMix(p, "m1").mixes.map((m) => m.id)).toEqual(["m2"]);
  });
  it("compares mixes by their sounds, not order or volume", () => {
    expect(sameLayers([{ id: "pink", vol: 1 }, { id: "brown" }], [{ id: "brown", vol: 0 }, { id: "pink" }])).toBe(true);
    expect(sameLayers([], [])).toBe(false);
  });
  it("lives in the person's listen row and syncs field by field", () => {
    expect(SETTING_STAMP_KEYS.listen).toBe("listenSettingStamps");
    expect(TRACKED_SETTINGS.listen.ambientPrefs).toBe("fields");
    const sections = read("app.js").match(/listen: +\[([^\]]+)\]/)[1];
    expect(sections).toMatch(/"ambientPrefs"/);
    expect(sections).toMatch(/"listenSettingStamps"/);
  });
});

describe("sleep timer arithmetic", () => {
  it("counts minutes to a clock time, rolling to tomorrow", () => {
    const now = new Date(2026, 11, 20, 22, 0, 0);
    expect(minutesUntil("23:30", now)).toBe(90);
    expect(minutesUntil("06:30", now)).toBe(8 * 60 + 30);
    expect(minutesUntil("bad", now)).toBe(0);
  });
  it("labels what's left", () => {
    expect(timerLabel(0)).toBe("All night");
    expect(timerLabel(1000 + 45 * 60000, 1000)).toBe("45 min");
    expect(timerLabel(1000 + 65 * 60000, 1000)).toBe("1 h 5 min");
  });
});

describe("generated noise", () => {
  it("fills every colour to the same peak, without NaNs", () => {
    for (const c of ["white", "pink", "brown"]) {
      const out = fillNoise(new Float32Array(44100), c);
      let peak = 0;
      for (const v of out) { expect(Number.isFinite(v)).toBe(true); peak = Math.max(peak, Math.abs(v)); }
      expect(peak).toBeGreaterThan(0.3);
      expect(peak).toBeLessThanOrEqual(0.5001);
    }
  });
  it("brown is darker than white (neighbouring samples move together)", () => {
    const corr = (a) => { let s = 0, n = 0; for (let i = 1; i < a.length; i += 1) { s += a[i] * a[i - 1]; n += a[i] * a[i]; } return s / n; };
    expect(corr(fillNoise(new Float32Array(20000), "brown"))).toBeGreaterThan(0.9);
    expect(Math.abs(corr(fillNoise(new Float32Array(20000), "white")))).toBeLessThan(0.1);
  });
});

describe("native player wrapper", () => {
  it("passes the mix, label and timer to LivAmbient and relays its events", async () => {
    let handler;
    const plugin = {
      addListener: (name, fn) => { if (name === "ambientState") handler = fn; },
      play: vi.fn(async () => ({ playing: true })),
      stop: vi.fn(async () => ({})),
      setTimer: vi.fn(async ({ seconds }) => ({ endsAt: seconds ? 123 : 0 })),
      getState: vi.fn(async () => ({ playing: true, endsAt: 0, layers: [{ id: "pink", vol: 0.5 }] })),
      cachedFiles: vi.fn(async () => ({ names: ["wind-v1.m4a"] })),
      prefetch: vi.fn(async () => ({ saved: 1 })),
    };
    const resolveFiles = vi.fn(async (names) => Object.fromEntries(names.map((n) => [n, `https://r2.example/${n}?sig`])));
    const p = createAmbientPlayer({ native: plugin, resolveFiles });
    const seen = [];
    p.onState((s) => seen.push(s));
    expect(await p.setMix([{ id: "pink", kind: "noise", noise: "pink", vol: 0.5 }], 0.8, "Pink noise")).toBe(true);
    expect(plugin.play).toHaveBeenCalledWith({ layers: [{ id: "pink", kind: "noise", noise: "pink", vol: 0.5 }], master: 0.8, label: "Pink noise" });
    expect(await p.setTimer(1800)).toBe(123);
    expect(plugin.setTimer).toHaveBeenCalledWith({ seconds: 1800, fade: 30 });
    handler({ playing: false, endsAt: 0, reason: "timer" });
    expect(seen.at(-1)).toEqual({ playing: false, endsAt: 0, reason: "timer", id: "" });
    await p.refresh();
    expect(seen.at(-1).layers).toEqual([{ id: "pink", vol: 0.5 }]);

    // Recordings: a link only for what the phone doesn't have; cached ones play offline.
    await p.setMix([{ id: "wind", kind: "file", file: "wind-v1.m4a", vol: 0.6 }, { id: "rain", kind: "file", file: "rain-v1.m4a", vol: 0.4 }], 0.8, "Wind + Rain");
    expect(resolveFiles).toHaveBeenCalledWith(["rain-v1.m4a"]);
    expect(plugin.play).toHaveBeenLastCalledWith({ master: 0.8, label: "Wind + Rain", layers: [
      { id: "wind", kind: "file", cacheKey: "wind-v1.m4a", url: "", vol: 0.6 },
      { id: "rain", kind: "file", cacheKey: "rain-v1.m4a", url: "https://r2.example/rain-v1.m4a?sig", vol: 0.4 },
    ] });
    expect(await p.saveAll(["wind-v1.m4a", "rain-v1.m4a"])).toBe(1);
    expect(plugin.prefetch).toHaveBeenCalledWith({ items: [{ cacheKey: "rain-v1.m4a", url: "https://r2.example/rain-v1.m4a?sig" }] });
  });
  it("offline, a recording the phone hasn't saved is left out instead of failing the mix", async () => {
    const plugin = { addListener() {}, play: vi.fn(async () => ({ playing: true })), stop: vi.fn(), setTimer: vi.fn(), getState: vi.fn(), cachedFiles: vi.fn(async () => ({ names: [] })), prefetch: vi.fn() };
    const p = createAmbientPlayer({ native: plugin, resolveFiles: async () => { throw new Error("offline"); } });
    await p.setMix([{ id: "brown", kind: "noise", noise: "brown", vol: 1 }, { id: "rain", kind: "file", file: "rain-v1.m4a", vol: 1 }], 1);
    expect(plugin.play.mock.calls[0][0].layers.map((l) => l.id)).toEqual(["brown"]);
  });
});

describe("native contract", () => {
  const swift = read("ios/App/App/LivAmbientPlugin.swift");
  const registered = new Set([...swift.matchAll(/CAPPluginMethod\(name: "(\w+)"/g)].map((m) => m[1]));
  it("registers every method the player calls", () => {
    const called = new Set([...read("ambient-player.js").matchAll(/\bplugin\.(\w+)\(/g)].map((m) => m[1]).filter((m) => m !== "addListener"));
    expect([...called].filter((m) => !registered.has(m))).toEqual([]);
  });
  it("is registered in code and in the Xcode project", () => {
    expect(read("ios/App/App/MainViewController.swift")).toMatch(/registerPluginInstance\(LivAmbientPlugin\.shared\)/);
    expect(read("ios/App/App.xcodeproj/project.pbxproj")).toMatch(/LivAmbientPlugin\.swift in Sources/);
  });
  it("LivTts tells Ambient when it plays and follows Ambient's sleep fade", () => {
    const tts = read("ios/App/App/LivTtsPlugin.swift");
    expect(tts).toMatch(/post\(name: \.livMainPlayback/);
    expect(tts).toMatch(/name: \.livSleepFade/);
  });
});
