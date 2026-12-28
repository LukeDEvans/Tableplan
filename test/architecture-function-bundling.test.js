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

// A CommonJS function that import()s an ES-module .js file from the repo root needs
// node_bundler = "esbuild": shipped as-is, the import fails on Netlify ("Unexpected
// token 'export'"). That took the Recipe Box queue down from 2026-12-13 to 12-28.
describe("functions that import() the app's ES modules are bundled with esbuild", () => {
  // Reached through a shared helper that catches the failure; logged in ISSUES.md (2026-12-28).
  const KNOWN = new Set(["_tax-inbox.js"]);
  const toml = readFileSync(join(DIR, "..", "..", "netlify.toml"), "utf8");
  const read = (f) => { try { return readFileSync(join(DIR, f), "utf8"); } catch { return ""; } };
  const needsIt = (file, seen = new Set()) => {
    if (seen.has(file) || KNOWN.has(file)) return false;
    seen.add(file);
    const src = read(file);
    if (/import\(\s*["']\.\.\/\.\.\/[^"']+\.js["']\s*\)/.test(src)) return true;
    return [...src.matchAll(/require\(["']\.\/([^"']+)["']\)/g)].some((m) => needsIt(m[1].endsWith(".js") ? m[1] : `${m[1]}.js`, seen));
  };
  const files = readdirSync(DIR).filter((f) => f.endsWith(".js") && !f.startsWith("_") && !/^\s*export\s/m.test(read(f)) && needsIt(f));

  it("finds them", () => { expect(files).toContain("recipe-review.js"); });
  for (const f of files) {
    it(f, () => {
      const name = f.replace(/\.js$/, "");
      const block = toml.split(/^\[/m).find((b) => b.startsWith(`functions."${name}"]`)) || "";
      expect(block).toMatch(/node_bundler\s*=\s*"esbuild"/);
    });
  }
});
