// Two layouts, both permanent (owner, 2026-11-30): Settings › Display › Layout
// offers Top-down (the original: page header at the top, dock at the bottom)
// and Bottom-up (header along the bottom, dock at the top). The owner keeps improving
// Bottom-up and wants to be able to go back to Top-down at any time, so
// Bottom-up must never be built by changing the base styles. These checks keep
// it that way:
//  - every selector in styles.css's "Bottom-up layout" block hangs off
//    [data-controls="bottom"], so it can't reach a Top-down screen;
//  - no rule outside that block mentions data-controls (Bottom-up styling lives
//    in one place);
//  - the Display setting still offers both choices, and both values survive
//    the prefs cleaners.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { cleanDisplayPrefs, normalizeDisplayPrefs } from "../theme.js";

const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const START = "══ Bottom-up layout";
const END = "══ end Bottom-up layout ══";

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "");

// Selectors of every style rule (not @-rules), with nesting through @media.
function selectors(text) {
  const out = [];
  let buf = "";
  for (const ch of stripComments(text)) {
    if (ch === "{") {
      const head = buf.trim();
      if (head && !head.startsWith("@")) out.push(head);
      buf = "";
    } else if (ch === "}" || ch === ";") {
      buf = "";
    } else {
      buf += ch;
    }
  }
  return out;
}

function splitSelectorList(head) {
  // Commas inside :is()/:has()/:not() don't split the list.
  const parts = [];
  let depth = 0, cur = "";
  for (const ch of head) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { parts.push(cur.trim()); cur = ""; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

describe("Top-down stays intact while Bottom-up evolves", () => {
  const start = css.indexOf(START);
  const end = css.indexOf(END);

  it("styles.css has one Bottom-up block, with start and end markers", () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(css.indexOf(START, start + 1)).toBe(-1);
  });

  it("every selector in the Bottom-up block is scoped to [data-controls=\"bottom\"]", () => {
    const block = css.slice(css.indexOf("*/", start) + 2, end);
    const heads = selectors(block);
    expect(heads.length).toBeGreaterThan(10);
    const loose = heads.flatMap(splitSelectorList).filter((sel) => !sel.includes('[data-controls="bottom"]'));
    expect(loose, `Bottom-up rules must hang off [data-controls="bottom"] so Top-down is untouched:\n${loose.join("\n")}`).toEqual([]);
  });

  it("no rule outside the Bottom-up block mentions data-controls", () => {
    const outside = stripComments(css.slice(0, start) + css.slice(end));
    expect(outside.includes("data-controls")).toBe(false);
  });

  it("Settings › Display offers both Top-down and Bottom-up", () => {
    expect(app).toMatch(/\["top", "Top-down"\]/);
    expect(app).toMatch(/\["bottom", "Bottom-up"\]/);
    expect(app).toMatch(/name="displayLayout"/);
  });

  it("both layout values survive the prefs cleaners; Top-down is the default", () => {
    expect(normalizeDisplayPrefs({}).controls).toBe("top");
    expect(normalizeDisplayPrefs({ controls: "top" }).controls).toBe("top");
    expect(normalizeDisplayPrefs({ controls: "bottom" }).controls).toBe("bottom");
    expect(cleanDisplayPrefs({ controls: "bottom" })).toEqual({ controls: "bottom" });
  });
});
