// Netlify bundles a classic (v1, `export const handler`) .mjs function to
// CommonJS with esbuild. There `import.meta` is empty, so
// `createRequire(import.meta.url)` throws while the bundle loads and every call
// gets Netlify's own 502 — no function code runs, no log line. That broke
// ics-proxy (AMiON calendars), instacart-list and kokoro-tts from the
// 2026-11-17 deploy until the 2026-12-02 audit. Reproduced with
// @netlify/zip-it-and-ship-it: the bundle crashed on require(), and loaded once
// the helpers were imported statically.
//
// Functions in the v2 shape (`export default`) are bundled as ES modules (nft)
// and may use import.meta.
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = join(__dirname, "..", "netlify", "functions");

describe("Netlify functions load after bundling", () => {
  const mjs = readdirSync(DIR).filter((f) => f.endsWith(".mjs") && !f.startsWith("_"));

  it("finds the .mjs handlers", () => {
    expect(mjs.length).toBeGreaterThan(3);
  });

  for (const file of mjs) {
    const src = readFileSync(join(DIR, file), "utf8");
    const isV2 = /^\s*export\s+default\b/m.test(src);
    if (isV2) continue;
    it(`${file} (classic handler) never uses import.meta or createRequire`, () => {
      const code = src.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(code).not.toMatch(/import\.meta/);
      expect(code).not.toMatch(/createRequire/);
    });
  }
});
