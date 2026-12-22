// listen-search-rank.js — picks Listen's "Best result" across music, podcasts,
// radio and books, and orders the result sections (LISTEN_SEARCH_DESIGN.md §5).
// Pure: no DOM, no network.
//
// Each source answers in its own order of relevance (Apple Music's top hit,
// iTunes' podcast ranking, Radio Browser's votes, Open Library's relevance), but
// those orders can't be compared with each other. So every candidate gets one
// score made of:
//   • how well its name matches what was typed (an exact name beats a partial
//     one — "This American Life" the podcast beats songs that share the words),
//   • what kind of thing it is (an artist, show or station *is* its name; a song
//     with the same title as a common phrase usually isn't what was meant),
//   • its place in its own source's list (a source's first answer is its best),
//   • small nudges: Apple's own top result, and things that are already yours.

const fold = (s) => String(s == null ? "" : s)
  .normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .toLowerCase().replace(/&/g, " and ").replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const noThe = (s) => s.replace(/^the /, "");

export function foldName(s) { return noThe(fold(s)); }

// 0..1: how well `name` matches the typed `query`.
export function nameScore(query, name) {
  const q = foldName(query), n = foldName(name);
  if (!q || !n) return 0;
  if (q === n) return 1;
  const qt = q.split(" "), nt = n.split(" ");
  const extra = Math.max(0, nt.length - qt.length);
  // The name starts with what was typed ("This American Life Live", or still typing "This American Li").
  if (n.startsWith(q + " ")) return Math.max(0.7, 0.86 - 0.03 * extra);
  if (n.startsWith(q)) return 0.8;
  // The typed words appear together inside the name ("The Best of This American Life").
  if ((" " + n + " ").includes(" " + q + " ")) return Math.max(0.55, 0.72 - 0.03 * extra);
  // Every typed word is in the name, in any order; the last may be half-typed.
  const has = (t, i) => nt.includes(t) || (i === qt.length - 1 && nt.some((w) => w.startsWith(t)));
  const hits = qt.filter(has).length;
  const coverage = hits / qt.length;
  const precision = hits / nt.length;
  if (coverage === 1) return 0.5 + 0.15 * precision;
  return 0.45 * coverage * precision;
}

// What each kind of result is worth when its name matches exactly.
export const TYPE_WEIGHT = {
  artist: 1, podcast: 1, station: 0.95, album: 0.85, book: 0.88, song: 0.85,
  work: 0.85, playlist: 0.7, episode: 0.75, library: 0.8,
};
const PLACE_BONUS = [0.1, 0.06, 0.03];

// A candidate: { group, type, title, sub?, index, bestMatch?, yours?, item }.
// `sub` (an artist, a show, an author) also counts when the query names both,
// e.g. "drivers license olivia rodrigo".
export function scoreCandidate(query, c) {
  if (!c || !c.title) return 0;
  const own = nameScore(query, c.title);
  const both = c.sub ? Math.max(nameScore(query, `${c.title} ${c.sub}`), nameScore(query, `${c.sub} ${c.title}`)) * 0.95 : 0;
  const name = Math.max(own, both);
  if (name <= 0) return 0;
  const weight = TYPE_WEIGHT[c.type] ?? 0.7;
  return name * weight
    + (PLACE_BONUS[c.index] || 0)
    + (c.bestMatch ? 0.08 : 0)
    + (c.yours ? 0.1 : 0);
}

// The order sections fall in when they score the same: music first (the owner's
// 2026-11-20 order), then podcasts, radio, books, your own matches.
export const GROUP_ORDER = ["music", "podcasts", "episodes", "radio", "books", "library"];

// groups: { music: [candidate], podcasts: [...], ... }.
// → { best: candidate | null, order: [group names with results, best first], scores }
export function rankListenSearch(query, groups = {}) {
  const scores = {};
  let best = null, bestScore = -1;
  for (const g of GROUP_ORDER) {
    const list = Array.isArray(groups[g]) ? groups[g] : [];
    let top = 0;
    for (const c of list) {
      const s = scoreCandidate(query, c);
      if (s > top) top = s;
      // Your own episodes and books are listed under the results, not offered as
      // the best answer to a search of the catalogs.
      if (g !== "library" && s > bestScore) { best = { ...c, group: g, score: s }; bestScore = s; }
    }
    if (list.length) scores[g] = top;
  }
  // Nothing that even partly matches the name: no Best result card.
  if (best && best.score < 0.3) best = null;
  const order = GROUP_ORDER.filter((g) => g in scores)
    .map((g, i) => ({ g, i, s: scores[g] }))
    .sort((a, b) => (b.s - a.s) || (a.i - b.i))
    .map((x) => x.g);
  return { best, order, scores };
}

// A podcast feed link pasted into the search bar.
export function looksLikeFeedUrl(q) {
  const s = String(q || "").trim();
  if (!/^https?:\/\/\S+\.\S+/i.test(s) || /\s/.test(s)) return false;
  return true;
}
