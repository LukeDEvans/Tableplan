// When did the owner read this article? (owner, 2026-12-13)
//
// Adding an article to News › Saved or Listen from a link's long-press menu warns
// when it was already read, with the date, and offers to take it back out. Liv
// keeps two read records, and this module reads both:
//   • News: `news_reads` (one slim row per read; written when a story is opened or listened to in
//     News — `news_articles` itself is pruned after ~5 days). Story ids are the FNV hash of the canonical address, so the app can
//     work out the id from a link and ask the server (gmail.js `newsReadAt`).
//   • Listen / Saved: `readArticleIds` + `articleReadDates` (set when a saved
//     article is finished or marked read), with `articleHistory` mapping a
//     removed article's id back to its address.
// Pure: no DOM, no storage, no network.

// Same as netlify/functions/_news-links.js canonicalizeArticleUrl + seenId (a test
// checks they agree): query, hash, trailing slash, "www." and scheme ignored.
export function newsStoryKey(raw) {
  let u;
  try { u = new URL(String(raw || "").trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const path = u.pathname.replace(/\/+$/, "") || "/";
  return `${host}${path}`;
}
export function newsStoryIdForUrl(raw) {
  const key = newsStoryKey(raw);
  if (!key) return null;
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ c, 2246822519) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}

const validIso = (v) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null);
// The most recent of the dates given (ISO strings; anything else ignored).
export function latestDate(...dates) {
  let best = null;
  for (const d of dates.flat()) {
    const v = validIso(d);
    if (v && (!best || Date.parse(v) > Date.parse(best))) best = v;
  }
  return best;
}

// The date this address was last read in Listen / Saved, or null.
//   lib: { readArticleIds, articleReadDates, articleHistory, savedArticles }
//   ids: extra ids known to stand for this address (e.g. the mail-link id)
export function localReadDate(url, lib = {}, { ids = [] } = {}) {
  const key = newsStoryKey(url);
  if (!key) return null;
  const read = new Set(Array.isArray(lib.readArticleIds) ? lib.readArticleIds : []);
  if (!read.size) return null;
  const dates = lib.articleReadDates && typeof lib.articleReadDates === "object" ? lib.articleReadDates : {};
  const historyDate = new Map();
  const candidates = new Set(ids.filter(Boolean));
  for (const h of Array.isArray(lib.articleHistory) ? lib.articleHistory : []) {
    if (h?.id && h.url && newsStoryKey(h.url) === key) { candidates.add(h.id); historyDate.set(h.id, h.date); }
  }
  for (const a of Array.isArray(lib.savedArticles) ? lib.savedArticles : []) {
    if (a?.id && newsStoryKey(a.canonicalUrl || a.url) === key) candidates.add(a.id);
  }
  // A story saved from News is "nl-<story id>" in Listen.
  const sid = newsStoryIdForUrl(url);
  if (sid) candidates.add(`nl-${sid}`);
  const found = [];
  for (const id of candidates) {
    if (!read.has(id)) continue;
    found.push(dates[id] || historyDate.get(id) || null);
  }
  if (!found.length) return null;
  // Read, but from before read dates were kept: still worth the warning.
  return latestDate(found) || "unknown";
}

// "Dec 3", "Dec 3, 2025", "today", "yesterday"; null for an unknown date.
export function readDateLabel(iso, now = new Date()) {
  const v = validIso(iso);
  if (!v) return null;
  const d = new Date(v);
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff === 0) return "today";
  if (diff === 1) return "yesterday";
  const opts = { month: "short", day: "numeric", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) };
  return d.toLocaleDateString("en-US", opts);
}

// The notice after adding: "Added to Listen · You read this on Dec 3".
export function alreadyReadNotice(added, iso, now = new Date()) {
  const label = readDateLabel(iso, now);
  if (!label) return `${added} · You've read this before`;
  return `${added} · You read this ${label === "today" || label === "yesterday" ? label : `on ${label}`}`;
}

// The question before adding an article again (owner, 2026-12-30):
// "Already in Listen: “Title”", or "You read “Title” on Dec 3" when a read date is given.
export function askAgainText(title, readAt = null, now = new Date()) {
  const t = String(title || "").replace(/\s+/g, " ").trim();
  const short = t.length > 48 ? `${t.slice(0, 47).trimEnd()}…` : t;
  const name = short ? `“${short}”` : "this article";
  if (!readAt) return short ? `Already in Listen: ${name}` : "Already in Listen";
  const label = readDateLabel(readAt, now);
  if (!label) return `You've read ${name} before`;
  return `You read ${name} ${label === "today" || label === "yesterday" ? label : `on ${label}`}`;
}
