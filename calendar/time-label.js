// Compact time labels for one-line event rows (the month view's day list in
// Bottom-up). The owner, 2026-12-02: show the whole range — "1–5p", not just "1p".
// Pure: "HH:MM" in, text out.

function parts(time) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(time || ""));
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (!(h >= 0 && h <= 23 && min >= 0 && min <= 59)) return null;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return { clock: min ? `${h12}:${String(min).padStart(2, "0")}` : String(h12), half: h < 12 ? "a" : "p" };
}

// "13:00" → "1p", "09:30" → "9:30a", "00:00" → "12a".
export function shortTime(time) {
  const p = parts(time);
  return p ? p.clock + p.half : "";
}

// "13:00"–"17:00" → "1–5p"; "11:00"–"13:30" → "11a–1:30p"; no end → "1p".
// The a/p is written once when both ends share it, as on a paper schedule.
export function shortTimeRange(start, end) {
  const s = parts(start);
  if (!s) return "";
  const e = parts(end);
  if (!e || (e.clock === s.clock && e.half === s.half)) return s.clock + s.half;
  return s.half === e.half ? `${s.clock}–${e.clock}${e.half}` : `${s.clock}${s.half}–${e.clock}${e.half}`;
}
