// Which National Weather Service alerts get pushed, and what the notification says.
// Pure (no Deno, no network) so it's unit-tested in Node (test/weather-alerts.test.js).
// WEATHER.md "Alerts on your phone".

// level "warnings": warnings and anything NWS rates Extreme (the default — the owner asked for
//   winter storm and wind chill warnings, not every advisory).
// level "all": also watches and advisories. Statements never push (they're updates in prose).
export function shouldPush(p, level) {
  if (!p || level === "off") return false;
  if (p.status !== "Actual") return false;
  if (p.messageType !== "Alert" && p.messageType !== "Update") return false;
  const event = String(p.event || "");
  if (!event || /test/i.test(event)) return false;
  // Already over (an alert can linger in the feed for a few minutes after it ends).
  const end = Date.parse(p.ends || p.expires || "");
  if (isFinite(end) && end < Date.now()) return false;
  if (/Warning$/i.test(event) || p.severity === "Extreme") return true;
  if (level === "all" && /(Watch|Advisory)$/i.test(event)) return true;
  return false;
}

// NWS reissues an alert as an Update with a new id that references the old one. If any
// referenced alert was already pushed, the update is recorded but not pushed again —
// unless it upgrades the event (a Watch that becomes a Warning).
export function isRepeat(p, sentIds, sentEvents = new Map()) {
  for (const r of p.references || []) {
    const id = r?.identifier || r?.["@id"];
    if (id && sentIds.has(id)) {
      const prior = sentEvents.get(id);
      return !prior || prior === p.event;
    }
  }
  return false;
}

// Letters, digits and plain punctuation only: what reaches the lock screen is NWS text,
// but it's trimmed to a safe alphabet and length anyway.
export function clean(s, max) {
  return String(s || "").normalize("NFC").replace(/[^\p{L}\p{N} .,:;'’\-–()/&°·]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function whenText(iso, tz) {
  const t = Date.parse(iso || "");
  if (!isFinite(t)) return "";
  try {
    return new Date(t).toLocaleString("en-US", { timeZone: tz || "America/Chicago", weekday: "short", hour: "numeric", minute: "2-digit" }).replace(":00", "");
  } catch { return ""; }
}

// "Winter Storm Warning" / "Minneapolis · until Fri 6 PM"
export function alertWords(p, placeLabel, tz) {
  const title = clean(p.event, 80);
  const until = whenText(p.ends || p.expires, tz);
  const starts = Date.parse(p.onset || "") > Date.now() + 30 * 60000 ? whenText(p.onset, tz) : "";
  const when = starts ? `from ${starts}${until ? ` to ${until}` : ""}` : until ? `until ${until}` : "";
  const body = clean([placeLabel, when].filter(Boolean).join(" · "), 160) || "From the National Weather Service";
  return { title, body };
}

// Places from one person's row: valid coordinates only, at most 5, rounded to ~1 km.
export function placesOf(row) {
  const out = [];
  for (const pl of Array.isArray(row?.places) ? row.places : []) {
    const lat = Number(pl?.lat), lon = Number(pl?.lon);
    if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    out.push({ lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100, label: clean(pl?.label, 40), tz: typeof pl?.tz === "string" ? pl.tz.slice(0, 64) : "" });
    if (out.length >= 5) break;
  }
  return out;
}
