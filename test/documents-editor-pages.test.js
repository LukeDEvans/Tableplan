// Pages mode's plan (documents/editor/pages.js planPages): keep with next and keep
// lines together (WORD_PROCESSOR_DESIGN §19; ISSUES 2026-11-09).
import { describe, it, expect } from "vitest";
import { planPages, PAGE_GAP } from "../documents/editor/pages.js";

// A page with 100px of room: pageH 140, margins 20 + 20.
const geo = { pageW: 200, pageH: 140, mt: 20, mb: 20, ml: 10, mr: 10 };
const text = (top, bottom, extra = {}) => ({ top, bottom, kind: "text", lineH: 20, ...extra });
// lines every 20px inside a block
const lineAt = (blocks) => (bi, y) => { const b = blocks[bi]; const t = b.top + Math.floor((y - b.top) / 20) * 20; return t > b.top && t < b.bottom ? { pos: bi * 1000 + t, top: t } : null; };

describe("planPages", () => {
  it("splits a paragraph at the line that doesn't fit (as before)", () => {
    const blocks = [text(0, 60), text(60, 140)];
    const { gaps } = planPages(blocks, geo, lineAt(blocks));
    expect(gaps[0]).toMatchObject({ at: "line", block: 1 });
  });
  it("keep lines together: the paragraph moves whole", () => {
    const blocks = [text(0, 60), text(60, 140, { keepLines: true })];
    const { gaps } = planPages(blocks, geo, lineAt(blocks));
    expect(gaps[0]).toMatchObject({ at: "before", block: 1 });
  });
  it("keep with next: a heading whose next line wouldn't fit goes to the next page with it", () => {
    const blocks = [text(0, 70), text(70, 90, { keepNext: true }), text(90, 150)];
    const { gaps } = planPages(blocks, geo, lineAt(blocks));
    expect(gaps[0]).toMatchObject({ at: "before", block: 1 });
    expect(gaps.length).toBe(1); // the heading and the paragraph both fit on page 2
  });
  it("keep with next does nothing when both already fit", () => {
    const blocks = [text(0, 40), text(40, 60, { keepNext: true }), text(60, 90)];
    expect(planPages(blocks, geo, lineAt(blocks)).gaps).toEqual([]);
    expect(PAGE_GAP).toBeGreaterThan(0);
  });
});
