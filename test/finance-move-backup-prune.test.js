import { describe, it, expect } from "vitest";
import { keptMoveBackups, MOVE_BACKUP_DAYS } from "../netlify/functions/_finance-nightly.js";

describe("finance move backups (split step 4)", () => {
  it("keeps backups younger than 30 days and drops older ones", () => {
    const now = Date.parse("2026-12-15T09:00:00Z");
    const backups = {
      "2026-11-14T18:52:56.601Z": { a: 1 },  // 30 days and change: dropped
      "2026-11-20T00:00:00.000Z": { b: 1 },  // kept
      "not a date": { c: 1 },                // dropped
    };
    const kept = keptMoveBackups(backups, now);
    expect(Object.keys(kept)).toEqual(["2026-11-20T00:00:00.000Z"]);
    expect(MOVE_BACKUP_DAYS).toBe(30);
    expect(keptMoveBackups(null, now)).toEqual({});
  });
});
