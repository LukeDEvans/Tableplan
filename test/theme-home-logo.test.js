// The landing sailboat in the theme's colours (owner, 2026-12-03). Outside
// Classic, three masks (sail, waves, cloud) are filled from --logo-* colours
// set per theme in styles.css. Guards: every theme has its colours in both
// modes, each part stays visible on its page (3:1, the non-text contrast bar),
// the masks exist and line up with the picture, and an uploaded logo is never tinted.
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { THEMES } from "../theme.js";

const root = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const css = readFileSync(root("styles.css"), "utf8");
const html = readFileSync(root("index.html"), "utf8");

function lum(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function ratio(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
function tokenBlock(name, mode) {
  const m = css.match(new RegExp(`/\\* theme:${name}:${mode} \\*/\\s*[^{]+\\{([^}]*)\\}`));
  return m ? Object.fromEntries([...m[1].matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((x) => [x[1], x[2]])) : {};
}
function logoColours(name, dark) {
  const sel = `body\\[data-palette="${name}"\\]${dark ? '\\[data-theme="dark"\\]' : ""}`;
  const m = css.match(new RegExp(`${sel} \\{ --logo-sail: (#[0-9a-f]{6}); --logo-waves: (#[0-9a-f]{6}); --logo-cloud: (#[0-9a-f]{6}); \\}`));
  return m ? { sail: m[1], waves: m[2], cloud: m[3] } : null;
}
function pageBg(name, dark) {
  const light = tokenBlock(name, "light");
  if (!dark) return light.bg;
  const backdrop = css.match(new RegExp(`body\\[data-palette="${name}"\\]\\[data-theme="dark"\\] \\{ background: (#[0-9a-f]{6}); \\}`));
  return backdrop ? backdrop[1] : { ...light, ...tokenBlock(name, "dark") }.bg;
}

const TINTED = Object.keys(THEMES).filter((k) => k !== "classic");

describe.each(TINTED)("landing logo in %s", (name) => {
  for (const dark of [false, true]) {
    it(`${dark ? "dark" : "light"}: every part has a colour that shows on the page`, () => {
      const c = logoColours(name, dark);
      expect(c, `no --logo-* line for ${name}`).toBeTruthy();
      const bg = pageBg(name, dark);
      const weak = Object.entries(c).filter(([, hex]) => ratio(hex, bg) < 3).map(([part, hex]) => `${part} ${hex} on ${bg}: ${ratio(hex, bg).toFixed(2)}`);
      expect(weak).toEqual([]);
    });
  }
});

describe("landing logo masks", () => {
  it("has one mask per part, the picture's size", async () => {
    for (const part of ["sail", "waves", "cloud"]) {
      const file = root(`home-logo-${part}.png`);
      expect(existsSync(file)).toBe(true);
      const buf = readFileSync(file);
      expect([buf.readUInt32BE(16), buf.readUInt32BE(20)]).toEqual([1023, 836]); // PNG IHDR = home-logo.png
      expect(css).toContain(`url("./home-logo-${part}.png")`);
    }
  });
  it("Classic and uploaded logos stay untinted", () => {
    expect(css).toMatch(/body\[data-palette\] \.home-logo-art > img:not\(\.is-custom\) \+ \.home-logo-tint \{ display: block; \}/);
    expect(css).toMatch(/\.home-logo-tint \{ display: none;/);
  });
  it("the landing page wraps the sailboat with its tint", () => {
    expect(html).toMatch(/<span class="home-logo-art">\s*<img class="home-logo"[^>]*>\s*<span class="home-logo-tint"/);
  });
});
