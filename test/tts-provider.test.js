import { describe, it, expect, vi } from "vitest";
import { createGoogleProvider, createKokoroProvider, GOOGLE_MODEL, KOKORO_MODEL } from "../tts-provider.js";

describe("Google provider — wraps generate-tts, normalizes result", () => {
  it("calls generate-tts with refId as articleId + text + cacheKey; returns normalized urls/timings", async () => {
    const callFn = vi.fn().mockResolvedValue({ urls: ["a.mp3", "b.mp3"], timings: [{ c: 0, t: 0 }], cached: false });
    const p = createGoogleProvider({ callFn });
    const out = await p.synthesize({ text: "hi", refId: "art1", cacheKey: "k1" });
    expect(callFn).toHaveBeenCalledWith("generate-tts", { articleId: "art1", text: "hi", cacheKey: "k1" });
    expect(out).toEqual({ urls: ["a.mp3", "b.mp3"], timings: [{ c: 0, t: 0 }], cached: false });
  });
  it("advertises word timings + model, speed applied at playback (not in audio)", () => {
    const caps = createGoogleProvider({ callFn: () => {} }).capabilities();
    expect(caps.wordTimings).toBe(true);
    expect(caps.speedInAudio).toBe(false);
    expect(caps.model).toBe(GOOGLE_MODEL);
  });
  it("throws on a provider error or empty urls (so callers fail loudly, as before)", async () => {
    await expect(createGoogleProvider({ callFn: () => ({ error: "boom" }) }).synthesize({})).rejects.toThrow(/boom/);
    await expect(createGoogleProvider({ callFn: () => ({ urls: [] }) }).synthesize({})).rejects.toThrow();
  });
  it("requires a callFn", () => {
    expect(() => createGoogleProvider({})).toThrow(/callFn/);
  });
});

describe("Kokoro provider — Phase 0 seam only", () => {
  it("declares identity + capabilities but is unconfigured (no fake endpoint)", () => {
    const p = createKokoroProvider();
    expect(p.id).toBe("kokoro");
    expect(p.capabilities()).toMatchObject({ model: KOKORO_MODEL, configured: false });
  });
  it("synthesize refuses until Phase 1 (never silently succeeds)", async () => {
    await expect(createKokoroProvider().synthesize({ text: "x" })).rejects.toThrow(/not configured/i);
  });
  it("uses the injected proxy when configured (Phase 1 wiring point)", async () => {
    const synthViaProxy = vi.fn().mockResolvedValue({ urls: ["k.mp3"], timings: null });
    const p = createKokoroProvider({ synthViaProxy });
    expect(p.capabilities().configured).toBe(true);
    expect(await p.synthesize({ text: "x" })).toEqual({ urls: ["k.mp3"], timings: null });
  });
});

describe("Azure provider", async () => {
  const { createAzureProvider, AZURE_MODEL } = await import("../tts-provider.js");
  it("bakes speed into the audio (part of the cache identity) and has no timings", () => {
    const p = createAzureProvider({ synth: async () => ({ urls: ["u"] }) });
    expect(p.capabilities()).toMatchObject({ speedInAudio: true, wordTimings: false, model: AZURE_MODEL, configured: true });
  });
  it("passes the request through and normalizes the result", async () => {
    let seen = null;
    const p = createAzureProvider({ synth: async (req) => { seen = req; return { urls: ["a", "b"], cached: true }; } });
    const r = await p.synthesize({ text: "Hi", refId: "x", providerVoiceId: "en-IE-EmilyNeural", cacheKey: "k", speed: 1.1 });
    expect(seen).toEqual({ text: "Hi", refId: "x", providerVoiceId: "en-IE-EmilyNeural", cacheKey: "k", speed: 1.1, mode: "file" });
    expect(r).toEqual({ urls: ["a", "b"], timings: null, cached: true, streaming: false });
  });
  it("throws a typed error (never falls back)", async () => {
    const p = createAzureProvider({ synth: async () => ({ code: "AZURE_QUOTA", error: "used up" }) });
    await expect(p.synthesize({ text: "Hi" })).rejects.toMatchObject({ code: "AZURE_QUOTA" });
    await expect(createAzureProvider().synthesize({ text: "Hi" })).rejects.toThrow(/not configured/);
  });
});

describe("Azure provider — modes", async () => {
  const { createAzureProvider, azureModeFor, AZURE_STREAM_MIN_CHARS } = await import("../tts-provider.js");
  it("short text is made at once; article-sized text streams", () => {
    expect(azureModeFor("Hello.")).toBe("file");
    expect(azureModeFor("x".repeat(AZURE_STREAM_MIN_CHARS + 1))).toBe("stream");
  });
  it("an explicit mode wins, and a stream answer is flagged", async () => {
    let seen = null;
    const p = createAzureProvider({ synth: async (req) => { seen = req; return { urls: ["s"], streaming: true }; } });
    const r = await p.synthesize({ text: "Hi", mode: "stream" });
    expect(seen.mode).toBe("stream");
    expect(r.streaming).toBe(true);
  });
  it("prepare skipped for the allowance is not an error", async () => {
    const p = createAzureProvider({ synth: async () => ({ skipped: "allowance" }) });
    await expect(p.synthesize({ text: "Hi", mode: "prepare" })).resolves.toMatchObject({ urls: [], skipped: "allowance" });
  });
});
