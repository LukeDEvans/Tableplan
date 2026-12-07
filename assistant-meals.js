// assistant-meals.js — PURE: how Liv reads a day of the household meal plan. One copy
// for liv-mcp (get_meal_plan, liv_today) and the app's own chat context.
//
// A day's slots are keyed "<Person> <Meal>" ("Luke Dinner", "Marijane Lunch") — the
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

// → ["Breakfast: …", "Dinner: Chana masala", "Lunch: Luke: PB&J; Marijane: leftovers"]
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
