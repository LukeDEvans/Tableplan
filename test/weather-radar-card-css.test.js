import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

// The Radar card holds NOAA's loop image AND a Leaflet mini map whose tiles are
// <img>s. A style aimed at the loop image must name it, or it hides the map's tiles
// too (audit 2026-12-11: the live card was a blank gray square).
describe("radar card styles", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  it("only touches the loop image, never every img in the card", () => {
    const selectors = css.split("}").map((r) => r.split("{")[0]).join(",").split(",").map((x) => x.trim()).filter((x) => /wx-radar-preview/.test(x) && /\bimg\b/.test(x));
    expect(selectors.length).toBeGreaterThan(0);
    for (const sel of selectors) expect(sel, sel).toMatch(/img\.wx-radar-loopimg/);
  });
});
