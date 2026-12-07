// assistant-soundalike.js — PURE: match a misheard name to the closest-sounding real
// one. Speech recognition hears names it doesn't know as ordinary words ("china
// masalo" for "Chana masala", 2026-12-06), so Liv's lookups fall back to this when a
// name matches nothing exactly. Built in-house: a sound key (consonant skeleton with
// look-alike sounds merged) plus plain spelling distance, whichever is closer.

const fold = (s) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();

// One word's sound: sounds that are easily confused are merged, vowels after the
// first letter dropped (they're what speech recognition gets wrong most), doubles
// collapsed. "chana" → "xn", "china" → "xn"; "masala" / "masalo" → "msl".
function wordKey(w) {
  let s = w
    .replace(/^kn/, "n").replace(/^wr/, "r").replace(/^ps/, "s")
    .replace(/ph/g, "f").replace(/gh/g, "g").replace(/ck/g, "k").replace(/qu/g, "k")
    .replace(/sch/g, "x").replace(/ch/g, "x").replace(/sh/g, "x").replace(/th/g, "t")
    .replace(/c(?=[eiy])/g, "s").replace(/c/g, "k").replace(/q/g, "k").replace(/z/g, "s").replace(/x(?![a-z])/g, "x")
    .replace(/dg/g, "j").replace(/v/g, "f");
  const first = /[aeiouy]/.test(s[0]) ? "a" : s[0] || "";
  const rest = s.slice(1).replace(/[aeiouyhw]/g, "");
  return (first + rest).replace(/(.)\1+/g, "$1");
}

export function soundKey(text) {
  return fold(text).split(" ").filter(Boolean).map(wordKey).join(" ");
}

function distance(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m || !n) return m || n;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
const ratio = (a, b) => (!a && !b ? 1 : 1 - distance(a, b) / Math.max(a.length, b.length));

// 0..1: how alike two names sound (or are spelled), whichever is closer. A query
// that names only part of a longer name ("masala" in "Chana masala") is compared
// with the same number of words from the name.
export function soundScore(query, name) {
  const q = fold(query); const n = fold(name);
  if (!q || !n) return 0;
  if (q === n) return 1;
  const qw = q.split(" ");
  const nw = n.split(" ");
  const windows = [n];
  if (nw.length > qw.length) for (let i = 0; i + qw.length <= nw.length; i++) windows.push(nw.slice(i, i + qw.length).join(" "));
  let best = 0;
  for (const w of windows) {
    const partial = w !== n;
    const spelled = ratio(q, w);
    // Speech often splits or joins words ("shak shooka"): compare them run together too.
    const joined = ratio(soundKey(q.replace(/ /g, "")), soundKey(w.replace(/ /g, "")));
    const sounded = Math.max(ratio(soundKey(q), soundKey(w)), joined) * 0.95; // a sound match is a little less sure
    best = Math.max(best, Math.max(spelled, sounded) * (partial ? 0.92 : 1));
  }
  return best;
}

// The names in `items` that sound like `query`, best first: [{ item, score }].
export function closestByName(query, items, nameOf = (x) => x?.name, { min = 0.72, max = 3 } = {}) {
  return (Array.isArray(items) ? items : [])
    .map((item) => ({ item, score: soundScore(query, nameOf(item)) }))
    .filter((x) => x.score >= min)
    .sort((a, b) => b.score - a.score)
    .slice(0, max);
}

// One clear winner, or null: high enough, and well ahead of the next.
export function soundalikeWinner(query, items, nameOf = (x) => x?.name) {
  const [a, b] = closestByName(query, items, nameOf, { min: 0.8, max: 2 });
  return a && (!b || a.score - b.score >= 0.08) ? a.item : null;
}
