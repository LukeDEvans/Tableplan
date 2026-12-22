// recipe-search.js — PURE: ranks Recipe Box search results (owner, 2026-12-11).
//
// Typing "bread" means "find me a bread recipe", so a plain alphabetical list of
// everything that mentions bread (dips served with it, recipes using breadcrumbs)
// buried the real answers. Each word of the search is scored where it's found:
//
//   name   — the whole name (100), a whole word in it ("Garlic Bread", 80), the start
//            of a word ("Breadsticks", 60) or the end of one ("Cornbread", 55)
//   tag    — a tag's word (50)
//   ingredient — the ingredient itself ("1 loaf bread", "sandwich bread": the last
//            word, 20), a word that only describes another ("bread crumbs", 12),
//            or part of a longer word ("breadcrumbs", 10)
//   other  — time, source link, prep notes (1)
//
// Every word has to be found somewhere. A recipe whose every word is found in its
// name or tags is a "main" result; the rest are "uses" results (found only by an
// ingredient or elsewhere), shown after the main ones under their own heading.
// Within each group: higher score first, then by name.

const SCORE = { exact: 100, word: 80, wordStart: 60, wordEnd: 55, inside: 40, tag: 50, ingHead: 20, ingModifier: 12, ingPart: 10, other: 1 };
const MAIN_MIN = SCORE.tag;

const norm = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
const words = (s) => norm(s).split(/[^a-z0-9]+/).filter(Boolean);

// "breads" / "tomatoes" / "berries" also match their singular, and the other way round.
function forms(term) {
  const out = new Set([term]);
  if (term.length > 3 && term.endsWith("ies")) out.add(term.slice(0, -3) + "y");
  if (term.length > 3 && term.endsWith("es")) out.add(term.slice(0, -2));
  if (term.length > 2 && term.endsWith("s")) out.add(term.slice(0, -1));
  if (!term.endsWith("s")) { out.add(term + "s"); out.add(term + "es"); }
  if (term.endsWith("y")) out.add(term.slice(0, -1) + "ies");
  return [...out];
}

function nameScore(name, term) {
  const fs = forms(term);
  const n = norm(name).trim();
  if (fs.includes(n)) return SCORE.exact;
  const ws = words(name);
  if (ws.some((w) => fs.includes(w))) return SCORE.word;
  if (ws.some((w) => fs.some((f) => w.startsWith(f)))) return SCORE.wordStart;
  if (ws.some((w) => fs.some((f) => w.endsWith(f)))) return SCORE.wordEnd;
  if (term.length >= 3 && n.includes(term)) return SCORE.inside;
  return 0;
}

function tagScore(tags, term) {
  const fs = forms(term);
  return (tags || []).some((t) => words(t).some((w) => fs.includes(w) || w.startsWith(term))) ? SCORE.tag : 0;
}

// One ingredient's own name ("sandwich bread", "panko bread crumbs").
function ingredientScore(item, term) {
  const fs = forms(term);
  const ws = words(item);
  if (!ws.length) return 0;
  const at = ws.findIndex((w) => fs.includes(w));
  if (at >= 0) return at === ws.length - 1 ? SCORE.ingHead : SCORE.ingModifier;
  if (ws.some((w) => w.includes(term))) return SCORE.ingPart;
  return 0;
}

// recipe → { name, tags: [], ingredients: [item names], other: "text" }
export function scoreRecipe(fields, query) {
  const terms = words(query);
  if (!terms.length) return { score: 0, main: true, matched: true };
  let total = 0;
  let main = true;
  for (const term of terms) {
    const best = Math.max(
      nameScore(fields.name, term),
      tagScore(fields.tags, term),
      ...(fields.ingredients || []).map((item) => ingredientScore(item, term)),
      norm(fields.other).includes(term) ? SCORE.other : 0
    );
    if (!best) return { score: 0, main: false, matched: false };
    if (best < MAIN_MIN) main = false;
    total += best;
  }
  return { score: total, main, matched: true };
}

// recipes + a way to read each one's fields → { main: [recipe], uses: [recipe] }, ranked.
export function rankRecipes(recipes, query, fieldsOf) {
  const scored = [];
  for (const recipe of recipes || []) {
    const fields = fieldsOf(recipe);
    const r = scoreRecipe(fields, query);
    if (r.matched) scored.push({ recipe, name: String(fields.name || ""), ...r });
  }
  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return {
    main: scored.filter((s) => s.main).map((s) => s.recipe),
    uses: scored.filter((s) => !s.main).map((s) => s.recipe),
  };
}
