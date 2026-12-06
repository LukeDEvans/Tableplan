// Settings › Assistant › Activity (#33) — assistant-activity.js.
import { describe, it, expect } from "vitest";
import { activityByDay } from "../assistant-activity.js";

const now = new Date("2026-12-06T15:00:00");
describe("activityByDay", () => {
  it("merges server and on-device changes, newest first, by day", () => {
    const server = [
      { id: "c1", source: "Liv", tool: "add_task", summary: 'Added "Call mom".', created_at: "2026-12-06T14:00:00", can_undo: true, undone_at: null },
      { id: "c2", source: "Duet", tool: "set_meal", summary: "Set Friday dinner: Tacos.", created_at: "2026-12-05T18:00:00", can_undo: false, undone_at: "2026-12-05T19:00:00" },
    ];
    const local = [
      { id: "a1", tool: "set_timer", result: "Timer set for 10 minutes.", ts: "2026-12-06T14:30:00" },
      { id: "a2", tool: "search", result: "No matches.", ts: "2026-12-06T14:40:00" },
    ];
    const g = activityByDay(server, local, now);
    expect(g.map((x) => x.label)).toEqual(["Today", "Yesterday"]);
    expect(g[0].items.map((i) => [i.text, i.source, i.canUndo])).toEqual([["Timer set for 10 minutes.", "Liv (this device)", false], ['Added "Call mom".', "Liv", true]]);
    expect(g[1].items[0]).toMatchObject({ source: "Duet", undone: true });
  });
  it("is empty when nothing happened", () => {
    expect(activityByDay([], [], now)).toEqual([]);
  });
});
