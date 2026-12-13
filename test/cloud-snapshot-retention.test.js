import { describe, it, expect } from "vitest";
import { snapshotIdsToDelete, SNAPSHOT_RETENTION } from "../cloud-snapshot-retention.js";

const HOUR = 3600e3;
const now = Date.parse("2026-11-30T18:00:00Z");
// One backup every hour, going back `hours` hours.
const hourly = (hours) => Array.from({ length: hours }, (_, i) => ({ id: `h${i}`, created_at: new Date(now - i * HOUR).toISOString() }));

describe("cloud backup retention", () => {
  it("keeps everything while there are few backups", () => {
    expect(snapshotIdsToDelete(hourly(50), { now })).toEqual([]);
  });

  it("reaches back about 3 months with one backup an hour, keeping about 100 rows", () => {
    const rows = hourly(24 * 120);
    const del = new Set(snapshotIdsToDelete(rows, { now }));
    const kept = rows.filter((r) => !del.has(r.id));
    const oldestDays = (now - Date.parse(kept[kept.length - 1].created_at)) / (24 * HOUR);
    expect(oldestDays).toBeGreaterThan(84);
    expect(oldestDays).toBeLessThanOrEqual(SNAPSHOT_RETENTION.weeklyWeeks * 7);
    expect(kept.length).toBeLessThanOrEqual(110);
    // The newest 24 + 48 hourly are all kept (one per hour already).
    expect(kept.slice(0, 72).map((r) => r.id)).toEqual(rows.slice(0, 72).map((r) => r.id));
  });

  it("keeps one per day for 30 days, then one per week", () => {
    const rows = hourly(24 * 120);
    const del = new Set(snapshotIdsToDelete(rows, { now }));
    const kept = rows.filter((r) => !del.has(r.id));
    const days = kept.map((r) => r.created_at.slice(0, 10));
    const within30 = kept.filter((r) => now - Date.parse(r.created_at) <= 30 * 24 * HOUR && now - Date.parse(r.created_at) > 72 * HOUR);
    expect(new Set(within30.map((r) => r.created_at.slice(0, 10))).size).toBe(within30.length);
    const older = kept.filter((r) => now - Date.parse(r.created_at) > 31 * 24 * HOUR);
    expect(older.length).toBeGreaterThanOrEqual(8);
    expect(older.length).toBeLessThanOrEqual(10);
    expect(days.length).toBe(kept.length);
  });

  it("collapses a burst of backups in one hour beyond the newest 24", () => {
    // 40 backups between 17:10 and 17:50 — all in one hour.
    const burst = Array.from({ length: 40 }, (_, i) => ({ id: `b${i}`, created_at: new Date(now - 10 * 60e3 - i * 60e3).toISOString() }));
    const del = snapshotIdsToDelete(burst, { now });
    expect(del.length).toBe(40 - 24 - 1); // the dense 24, plus that hour's one hourly slot
  });

  it("deletes everything older than 13 weeks and ignores bad rows", () => {
    const rows = [
      { id: "new", created_at: new Date(now).toISOString() },
      { id: "ancient", created_at: new Date(now - 200 * 24 * HOUR).toISOString() },
      { id: "bad", created_at: "nope" },
    ];
    expect(snapshotIdsToDelete(rows, { now, policy: { ...SNAPSHOT_RETENTION, dense: 1, hourly: 0 } })).toEqual(["ancient"]);
  });
});
