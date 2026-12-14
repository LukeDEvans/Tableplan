// photos/share-rules.js — which Personal photos auto-share moves to Household (§19).
import { describe, it, expect } from "vitest";
import { shareRuleMatches, tripRangesFrom } from "../photos/share-rules.js";

const local = (y, m, d, h = 12) => new Date(y, m - 1, d, h).toISOString();

describe("auto-share rules", () => {
  const trips = tripRangesFrom([
    { name: "Duluth", startDate: "2026-07-03", endDate: "2026-07-06" },
    { name: "Day trip", startDate: "2026-08-10" },
    { name: "No dates" },
    { name: "Backwards", startDate: "2026-09-10", endDate: "2026-09-01" },
  ]);
  it("reads trip dates, a one-day trip and a bad end date", () => {
    expect(trips).toEqual([
      { start: "2026-07-03", end: "2026-07-06", name: "Duluth" },
      { start: "2026-08-10", end: "2026-08-10", name: "Day trip" },
      { start: "2026-09-10", end: "2026-09-10", name: "Backwards" },
    ]);
  });
  it("matches photos taken on any day of a trip, in local time", () => {
    expect(shareRuleMatches({ id: "a", taken_at: local(2026, 7, 3, 0) }, { trips })).toBe(true);
    expect(shareRuleMatches({ id: "a", taken_at: local(2026, 7, 6, 23) }, { trips })).toBe(true);
    expect(shareRuleMatches({ id: "a", taken_at: local(2026, 7, 7, 1) }, { trips })).toBe(false);
    expect(shareRuleMatches({ id: "a", taken_at: local(2026, 8, 10) }, { trips })).toBe(true);
    expect(shareRuleMatches({ id: "a", taken_at: null }, { trips })).toBe(false);
  });
  it("matches album members, and never a deleted photo", () => {
    expect(shareRuleMatches({ id: "x", taken_at: local(2025, 1, 1) }, { albumIds: new Set(["x"]) })).toBe(true);
    expect(shareRuleMatches({ id: "x", taken_at: local(2026, 7, 4), deleted_at: "2026-12-01T00:00:00Z" }, { trips, albumIds: new Set(["x"]) })).toBe(false);
    expect(shareRuleMatches({ id: "y", taken_at: local(2025, 1, 1) }, {})).toBe(false);
  });
});
