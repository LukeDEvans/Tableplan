import { describe, it, expect } from "vitest";
import { needsYouItems, needsYouQuery, livLine, liveCheckin, rememberAnswered, clockWords, countWords, CHECKIN_KEEP_MS, ANSWERED_KEEP } from "../assistant-home.js";
import { inboxQuery } from "../assistant-inbox.js";

const q = { id: "q1", kind: "question", title: "Marijane: Tacos Wednesday?", answered_at: null, key_version: null };
const duet = { id: "d1", kind: "status", status: "needs_you", title: "Shipt cart is ready", key_version: null };
const away = { id: "a1", kind: "status", status: "needs_you", title: "Friday list · needs your OK", key_version: 2 };

describe("what needs the person", () => {
  it("gathers questions, cards, finished jobs, the waiting Approve card and a check-in", () => {
    const items = needsYouItems({ rows: [q, duet, away, duet], confirm: { message: "Add milk?" }, checkin: { title: "Nightly check-in", at: 1 } });
    expect(items.map((i) => i.kind)).toEqual(["confirm", "checkin", "question", "card", "away"]);
  });
  it("leaves out what's answered or doesn't wait", () => {
    expect(needsYouItems({ rows: [{ ...q, answered_at: "x" }, { ...duet, status: "done" }, null] })).toEqual([]);
    expect(needsYouItems()).toEqual([]);
  });
  it("never asks the server for the sealed bodies, and the chat's own inbox read leaves these out", () => {
    expect(needsYouQuery()).not.toMatch(/sealed/);
    expect(needsYouQuery()).toMatch(/key_version/);
    expect(inboxQuery()).toMatch(/status=neq\.needs_you/);
    expect(inboxQuery()).toMatch(/kind=eq\.status/);
  });
});

describe("the Liv line", () => {
  const at = (h, m = 0) => h * 60 + m;
  it("is empty when nothing needs them and nothing is timely", () => {
    expect(livLine({ nowMinutes: at(10), events: [{ title: "Dentist", startTime: "16:00" }], openTasks: ["Vacuum"], dinner: "Chili" })).toBe("");
  });
  it("says what needs them", () => {
    expect(livLine({ items: needsYouItems({ rows: [q] }) })).toBe("Marijane: Tacos Wednesday?");
    expect(livLine({ items: needsYouItems({ rows: [q, duet] }) })).toBe("2 things need you");
    expect(livLine({ items: needsYouItems({ confirm: { message: "Add milk to the list?" } }) })).toBe("Liv needs your OK");
  });
  it("adds one timely thing: the next event, a thaw, then dinner", () => {
    const events = [{ title: "Dentist", startTime: "14:30" }, { title: "All day", allDay: true, startTime: "" }];
    expect(livLine({ nowMinutes: at(13), events, openTasks: ["Thaw chicken"], dinner: "Chili" })).toBe("Dentist at 2:30 pm");
    expect(livLine({ nowMinutes: at(14, 31), events, openTasks: ["Thaw chicken"], dinner: "Chili" })).toBe("Thaw chicken");
    expect(livLine({ nowMinutes: at(16), events, dinner: "Chili" })).toBe("Dinner: Chili");
    expect(livLine({ nowMinutes: at(20), events, dinner: "Chili" })).toBe("");
    expect(livLine({ items: needsYouItems({ rows: [q, duet] }), nowMinutes: at(13), events })).toBe("2 things need you · Dentist at 2:30 pm");
  });
  it("falls back to the top suggestion and stays short", () => {
    expect(livLine({ suggestion: "Duluth starts in 3 days" })).toBe("Duluth starts in 3 days");
    const long = livLine({ items: [{ kind: "card", title: "x".repeat(200) }], nowMinutes: at(16), dinner: "Chana masala with rice and naan" });
    expect(long.length).toBeLessThanOrEqual(58);
  });
  it("words", () => {
    expect(clockWords("00:05")).toBe("12:05 am");
    expect(clockWords("12:00")).toBe("12:00 pm");
    expect(countWords(1)).toBe("1 thing needs you");
  });
});

describe("check-ins and answers that outlive a closed app", () => {
  it("keeps an unanswered check-in until the next evening", () => {
    const now = 1_800_000_000_000;
    expect(liveCheckin({ title: "Nightly check-in", at: now - 1000 }, now)?.title).toBe("Nightly check-in");
    expect(liveCheckin({ title: "Nightly check-in", at: now - CHECKIN_KEEP_MS }, now)).toBe(null);
    expect(liveCheckin(null, now)).toBe(null);
  });
  it("remembers answered calls, bounded", () => {
    let m = {};
    for (let i = 0; i < ANSWERED_KEEP + 5; i++) m = rememberAnswered(m, `c${i}`, "Added.");
    expect(Object.keys(m)).toHaveLength(ANSWERED_KEEP);
    expect(m[`c${ANSWERED_KEEP + 4}`]).toBe("Added.");
    expect(m.c0).toBeUndefined();
  });
});
