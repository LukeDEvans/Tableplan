// photos/share-rules.js — which Personal photos an auto-share rule moves to Household
// (PHOTOS_DESIGN.md §19). Pure, so it's tested without a phone.
//
// trips: [{ start: "YYYY-MM-DD", end: "YYYY-MM-DD" }] — Explore's trips; a photo taken
//   on any day from start to end (in the device's time zone) matches.
// albumIds: Set of photo record ids in the chosen iPhone albums.

const day = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function tripRangesFrom(trips) {
  return (Array.isArray(trips) ? trips : [])
    .filter((t) => t && DATE_RE.test(String(t.startDate || "")))
    .map((t) => ({ start: t.startDate, end: DATE_RE.test(String(t.endDate || "")) && t.endDate >= t.startDate ? t.endDate : t.startDate, name: t.name || "" }));
}

export function shareRuleMatches(photo, { trips = [], albumIds = new Set() } = {}) {
  if (!photo || photo.deleted_at) return false;
  if (albumIds.has(photo.id)) return true;
  if (!trips.length || !photo.taken_at) return false;
  const d = day(photo.taken_at);
  return !!d && trips.some((t) => d >= t.start && d <= t.end);
}
