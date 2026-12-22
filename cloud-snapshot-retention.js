// Which cloud backups (tableplan_state_history rows) to keep — pure, so it can
// be tested. The owner (2026-11-30) wanted backups to reach back further than the
// ~4 days "30 newest + 72 hourly" gave, without straining Supabase: each
// backup is ~0.7 MB, so the tiers are sized to keep about the same number of
// rows as before (~100) while spanning about 3 months:
//   • the 24 newest, whatever their age
//   • then one per hour, up to 48 more hours
//   • then one per day for the last 30 days
//   • then one per week for the last 13 weeks
// Within each hour/day/week the newest backup is the one kept. Buckets are UTC.

export const SNAPSHOT_RETENTION = Object.freeze({
  dense: 24,
  hourly: 48,
  dailyDays: 30,
  weeklyWeeks: 13,
});

const DAY_MS = 24 * 60 * 60 * 1000;

function weekKey(date) {
  // Weeks start Monday (UTC); the key is that Monday's date.
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

// rows: [{ id, created_at }] in any order. Returns the ids to delete.
export function snapshotIdsToDelete(rows, { now = Date.now(), policy = SNAPSHOT_RETENTION } = {}) {
  const sorted = [...rows]
    .filter((r) => r && r.id && r.created_at && !Number.isNaN(Date.parse(r.created_at)))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const hours = new Set();
  const days = new Set();
  const weeks = new Set();
  const toDelete = [];
  sorted.forEach((row, index) => {
    const date = new Date(row.created_at);
    const age = now - date.getTime();
    const hour = date.toISOString().slice(0, 13);
    const day = date.toISOString().slice(0, 10);
    const week = weekKey(date);
    let keep = false;
    if (index < policy.dense) keep = true;
    else if (!hours.has(hour) && hours.size < policy.hourly) keep = true;
    else if (age <= policy.dailyDays * DAY_MS && !days.has(day)) keep = true;
    else if (age <= policy.weeklyWeeks * 7 * DAY_MS && !weeks.has(week)) keep = true;
    if (keep) {
      // Only rows past the dense tier use up an hourly slot.
      if (index >= policy.dense) hours.add(hour);
      days.add(day);
      weeks.add(week);
    } else {
      toDelete.push(row.id);
    }
  });
  return toDelete;
}
