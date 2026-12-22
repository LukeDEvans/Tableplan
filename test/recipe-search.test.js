import { describe, it, expect } from "vitest";
import { rankRecipes, scoreRecipe } from "../recipe-search.js";

const R = (name, ingredients = [], tags = []) => ({ name, ingredients, tags });
const fieldsOf = (r) => ({ name: r.name, tags: r.tags, ingredients: r.ingredients, other: "" });
const names = (list) => list.map((r) => r.name);

// Shaped on the owner's own Recipe Box (2026-12-11).
const box = [
  R("Baked Feta Dip w/ Spicy Tomatoes & Honey", ["baguette", "crusty bread"]),
  R("Banana Bread (NYT)", ["flour", "bananas"]),
  R("Bitterballen", ["breadcrumbs", "beef"]),
  R("BLT Sandwiches", ["sandwich bread", "bacon"]),
  R("Cornbread", ["cornmeal"]),
  R("Eggplant Parmesan", ["panko bread crumbs"]),
  R("Herbed Garlic Bread", ["bread", "garlic"]),
  R("Homemade Pita Bread", ["flour"]),
  R("Lentil Meatballs", ["breadcrumbs"]),
  R("Rustic Sourdough Bread", ["flour"]),
  R("Shortbread", ["butter"]),
  R("Pad Thai", ["rice noodles"]),
  R("Focaccia", ["flour"], ["Bread"]),
];

describe("rankRecipes", () => {
  it('"bread": recipes that are bread first, then recipes that only use it', () => {
    const { main, uses } = rankRecipes(box, "bread", fieldsOf);
    expect(names(main).slice(0, 4)).toEqual(["Banana Bread (NYT)", "Herbed Garlic Bread", "Homemade Pita Bread", "Rustic Sourdough Bread"]);
    expect(names(main)).toContain("Cornbread");
    expect(names(main)).toContain("Focaccia"); // tagged Bread
    expect(names(main)).not.toContain("Bitterballen");
    expect(names(uses)).toEqual(["Baked Feta Dip w/ Spicy Tomatoes & Honey", "BLT Sandwiches", "Eggplant Parmesan", "Bitterballen", "Lentil Meatballs"]);
  });

  it("a word in the name beats the end of a word (Garlic Bread before Cornbread)", () => {
    const { main } = rankRecipes(box, "bread", fieldsOf);
    expect(names(main).indexOf("Herbed Garlic Bread")).toBeLessThan(names(main).indexOf("Cornbread"));
  });

  it("plural and singular find each other", () => {
    expect(names(rankRecipes(box, "breads", fieldsOf).main)).toContain("Rustic Sourdough Bread");
    expect(names(rankRecipes([R("Mixed Berries Crumble")], "berry", fieldsOf).main)).toEqual(["Mixed Berries Crumble"]);
  });

  it("every word must be found; all in the name → main", () => {
    expect(names(rankRecipes(box, "garlic bread", fieldsOf).main)).toEqual(["Herbed Garlic Bread"]);
    const r = rankRecipes(box, "sourdough flour", fieldsOf);
    expect(names(r.main)).toEqual([]);
    expect(names(r.uses)).toEqual(["Rustic Sourdough Bread"]);
    expect(rankRecipes(box, "bread zzz", fieldsOf)).toEqual({ main: [], uses: [] });
  });

  it("an empty search matches everything", () => {
    expect(scoreRecipe(fieldsOf(box[0]), "  ").matched).toBe(true);
  });

  it("ignores case and accents", () => {
    expect(names(rankRecipes([R("Crème Brûlée")], "creme brulee", fieldsOf).main)).toEqual(["Crème Brûlée"]);
  });
});
