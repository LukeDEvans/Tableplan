// assistant-meals.js — PURE: how Liv reads a day of the household meal plan. One copy
// for liv-mcp (get_meal_plan, liv_today) and the app's own chat context.
//
// A day's slots are keyed "<Person> <Meal>" ("the owner Dinner", "the partner Lunch") — the
// people are whoever the planner has, read from the keys, never a fixed list. A meal
// several people share is stored once under "Combined <Meal>", and the week's
// combinedMealSections[day]["Combined <Meal>"] lists whose meal it is (or false).
// Missing that is how Liv once said "nothing planned for dinner" on a night the
// whole family had dinner planned (2026-12-06).

const MEALS = ["Breakfast", "Lunch", "Dinner"];

function decodePart(s) { try { return decodeURIComponent(s || "").trim(); } catch { return String(s || "").trim(); } }

// One slot's entry as text: a recipe (by id or { recipeId, notes }), a shop item, a
// special meal (out / leftovers), free text, or a list of those.
export function slotText(entry, recipesById = new Map()) {
  if (!entry) return "";
  if (Array.isArray(entry)) return entry.map((e) => slotText(e, recipesById)).filter(Boolean).join(" + ");
  if (typeof entry === "object") {
    const r = entry.recipeId ? recipesById.get(String(entry.recipeId)) : null;
    const name = r?.name || "(a recipe no longer in the box)";
    return entry.notes ? `${name} (${String(entry.notes).trim()})` : name;
  }
  const s = String(entry).trim();
  if (s.startsWith("grocery-item::")) return decodePart(s.slice(14).split("::")[0]);
  if (s.startsWith("special-meal::")) {
    const [type, note] = s.slice(14).split("::");
    return [decodePart(type) === "out" ? "Out" : "Leftovers", decodePart(note)].filter(Boolean).join(" - ");
  }
  return recipesById.get(s)?.name || s;
}

// The people a day's slots name, in the order they appear ("Combined" isn't a person).
export function mealPeople(daySlots) {
  const out = [];
  for (const key of Object.keys(daySlots || {})) {
    const m = key.match(/^(.+) (Breakfast|Lunch|Dinner)$/);
    if (m && m[1] !== "Combined" && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

// → ["Breakfast: …", "Dinner: Chana masala", "Lunch: The owner: PB&J; the partner: leftovers"]
// combined: the week's combinedMealSections[dayId].
export function formatDayMeals(daySlots, recipesById = new Map(), mealNotes = {}, combined = {}) {
  const slots = daySlots || {};
  const people = mealPeople(slots);
  const lines = [];
  for (const meal of MEALS) {
    const ckey = `Combined ${meal}`;
    // No word on who shares it (older weeks): everyone. false: not combined.
    const listed = combined?.[ckey];
    const sharedBy = Array.isArray(listed) ? listed : listed === undefined && slotText(slots[ckey], recipesById) ? people.map((p) => `${p} ${meal}`) : [];
    const sharedText = slotText(slots[ckey], recipesById);
    const texts = people.map((p) => {
      const key = `${p} ${meal}`;
      return sharedText && sharedBy.includes(key) ? sharedText : slotText(slots[key], recipesById);
    });
    // A combined meal whose people aren't in the slot keys still counts.
    if (sharedText && sharedBy.length && !people.some((p) => sharedBy.includes(`${p} ${meal}`))) {
      people.push(...sharedBy.map((k) => k.replace(new RegExp(` ${meal}$`), "")));
      texts.push(...sharedBy.map(() => sharedText));
    }
    const notes = [...people.map((p) => `${p} ${meal}`), ckey].map((k) => String(mealNotes?.[k] || "").trim()).filter(Boolean);
    if (!texts.some(Boolean) && !notes.length) continue;
    const filled = texts.filter(Boolean);
    const same = filled.length === texts.length && texts.every((t) => t === texts[0]);
    const body = same
      ? texts[0]
      : people.map((p, i) => texts[i] && `${p}: ${texts[i]}`).filter(Boolean).join("; ");
    lines.push(`${meal}: ${body || "—"}${notes.length ? ` (note: ${[...new Set(notes)].join("; ")})` : ""}`);
  }
  return lines;
}

// The household's Auto-fill rules (eat section `autoGenerateRules`, edited in Settings ›
// Auto-fill rules) as text Liv follows when she fills the plan — the planner's own
// Auto-fill buttons are gone (owner, 2026-12-11) and Liv runs the rules instead
// (owner, 2026-12-12). A rule targets one slot ("the owner Dinner", entry `index` 0, 1, …)
// on some days. Same shapes as app.js normalizeAutoGenerateRule.
const DAY_NAMES = { saturday: "Sat", sunday: "Sun", monday: "Mon", tuesday: "Tue", wednesday: "Wed", thursday: "Thu", friday: "Fri" };
const DAY_ORDER = Object.keys(DAY_NAMES);

function ruleDays(dayIds) {
  const ids = (Array.isArray(dayIds) ? dayIds : []).filter((d) => DAY_NAMES[d]);
  if (!ids.length || ids.length === DAY_ORDER.length) return "Every day";
  return DAY_ORDER.filter((d) => ids.includes(d)).map((d) => DAY_NAMES[d]).join(", ");
}

function ruleAction(rule, recipesById) {
  const action = ["folder", "folderSame"].includes(rule.action) ? "tags" : rule.action;
  const tags = [...(Array.isArray(rule.tags) ? rule.tags : []), ...(rule.folderName ? [rule.folderName] : [])]
    .map((t) => String(t).trim()).filter(Boolean);
  const how = rule.selectionMode === "leastRecent" ? "the one cooked least recently" : "any";
  switch (action) {
    case "skip": return "leave empty";
    case "custom": return rule.value ? `always ${slotText(rule.value, recipesById)}` : "";
    case "ingredient": return rule.value ? `always ${slotText(String(rule.value).startsWith("grocery-item::") ? rule.value : `grocery-item::${encodeURIComponent(rule.value)}`)} (a shop item)` : "";
    case "tags": return tags.length ? `a recipe tagged ${tags.map((t) => `"${t}"`).join(rule.tagMatchMode === "all" ? " and " : " or ")} (${how})` : "";
    default: return `any recipe (${how})`;
  }
}

// → lines like "the owner Dinner · Mon, Wed: a recipe tagged "quick" (any)"
export function formatAutoFillRules(rules, recipesById = new Map()) {
  const list = (Array.isArray(rules) ? rules : []).filter((r) => r && r.meal);
  const lines = [];
  for (const r of list) {
    const what = ruleAction(r, recipesById);
    if (!what) continue;
    const entry = Number.isInteger(r.index) && r.index > 0 ? ` (dish ${r.index + 1})` : "";
    lines.push(`${r.meal}${entry} · ${ruleDays(r.dayIds)}: ${what}`);
  }
  return lines;
}

// Recipe ids a rule list names (custom rules can hold a recipe id).
export function autoFillRuleRecipeIds(rules) {
  return (Array.isArray(rules) ? rules : [])
    .filter((r) => r?.action === "custom" && typeof r.value === "string" && r.value && !r.value.includes("::"))
    .map((r) => r.value);
}

// The recipe ids in a day's dinner slots ("<Person> Dinner", "Combined Dinner"),
// for the nightly check-in (assistant-checkin.js). → ["r1", …] (unique)
export function dinnerRecipeIds(daySlots) {
  const ids = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === "object" && v.recipeId) ids.add(String(v.recipeId));
    else if (typeof v === "string" && v && !v.includes("::")) ids.add(v);
  };
  for (const [key, v] of Object.entries(daySlots || {})) if (/ Dinner$/.test(key)) walk(v);
  return [...ids];
}
