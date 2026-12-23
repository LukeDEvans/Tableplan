// The same article saved twice (owner, 2026-12-21: one Economist story played back to
// back in Listen). Two newsletters link a story with different tags (`etear=nl_today_2`
// vs `nl_candb_6`), and a click-tracker's real address shows only once it's followed, so
// comparing addresses at save time alone let copies through.
//
// savedArticleKey is the one rule for "the same article": a known paper's article is
// its host and path (the query is only ever tracking); anything else — trackers
// included, whose query IS the address — is the conservative canonicalizeUrl.
// Mirrored by netlify/functions/_news-article-key.js (a test checks they agree).
// Pure: no DOM, no storage, no network.
import { canonicalizeUrl } from "./import-canonical.js";
import { isPaperArticleUrl } from "./mail-articles.js";
import { newsStoryKey } from "./news-read-record.js";

export function savedArticleKey(url) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  return (isPaperArticleUrl(raw) && newsStoryKey(raw)) || canonicalizeUrl(raw);
}

// The saved article for this address, or undefined. Keys are worked out from `url`, not
// the stored canonicalUrl, which older saves wrote with the newsletter's tag still in it.
export function findSavedByUrl(list, url) {
  const key = savedArticleKey(url);
  if (!key) return undefined;
  return (Array.isArray(list) ? list : []).find((a) => a?.url && savedArticleKey(a.url) === key);
}

const savedTime = (a) => { const t = Date.parse(a?.savedAt || ""); return Number.isNaN(t) ? Infinity : t; };
// Oldest save first, then id. The oldest always wins: whatever copies a device happens
// to have, it only ever drops one for an older one, so two devices tidying at the same
// moment can't delete each other's survivor.
function byAge(a, b) {
  const ta = savedTime(a), tb = savedTime(b);
  if (ta !== tb) return ta < tb ? -1 : 1;
  return String(a.id) < String(b.id) ? -1 : 1;
}

// Groups of unread copies: [{ keep, drop: [article…] }]. Read ones are left out: a story
// added again after it was read is a deliberate new copy.
export function savedDuplicates(list, { readIds = [] } = {}) {
  const read = readIds instanceof Set ? readIds : new Set(readIds);
  const groups = new Map();
  for (const a of Array.isArray(list) ? list : []) {
    if (!a?.id || !a.url || read.has(a.id)) continue;
    const key = savedArticleKey(a.url);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(a);
  }
  return [...groups.values()].filter((g) => g.length > 1).map((g) => {
    const [keep, ...drop] = [...g].sort(byAge);
    return { keep, drop };
  });
}

// What the kept copy lacks and a dropped one has (body, the paper's narration, a pin).
export function missingFromCopies(keep, drop) {
  const add = {};
  for (const d of drop) {
    if (!keep.text && !keep.bodyRef && !add.text && !add.bodyRef) {
      if (d.text) add.text = d.text;
      if (d.bodyRef) add.bodyRef = d.bodyRef;
    }
    for (const k of ["narrationUrl", "author", "date", "pinned"]) if (!keep[k] && !add[k] && d[k]) add[k] = d[k];
  }
  return add;
}

// Queue rows with one row per article: the one in the player if it's a copy, else the
// oldest. Everything that isn't an article with an address passes through.
export function oneRowPerArticle(items, { currentId = null } = {}) {
  const hidden = new Set();
  for (const { keep, drop } of savedDuplicates(items.filter((i) => i.type === "article"))) {
    const all = [keep, ...drop];
    const shown = all.find((a) => a.id === currentId) || keep;
    for (const a of all) if (a !== shown) hidden.add(a);
  }
  return hidden.size ? items.filter((i) => !hidden.has(i)) : items;
}
