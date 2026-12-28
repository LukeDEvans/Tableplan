// Reading a recipe page on the phone for a site that refuses the server.
import { describe, it, expect, afterEach } from "vitest";
import { createRequire } from "node:module";
import { recipePageExtractor, RECIPE_PAGE_EXTRACTOR_SOURCE, parseRecipePageResult } from "../article-native-reader.js";
import { importResultUsable } from "../recipes-ui.js";
const { runImport } = createRequire(import.meta.url)("../netlify/functions/_import-gateway.js");

const recipe = { "@type": "Recipe", name: "Soup", recipeIngredient: ["1 cup lentils"], recipeInstructions: "Simmer. </script> Serve." };
function stubPage({ scripts = [], microdata = null }) {
  globalThis.document = {
    title: "Soup <Example>",
    querySelectorAll: () => scripts.map((textContent) => ({ textContent })),
    querySelector: (sel) => (sel.startsWith("[itemtype") && microdata ? { outerHTML: microdata } : null)
  };
}

describe("recipe page reader", () => {
  afterEach(() => { delete globalThis.document; });

  it("hands back only the recipe data, and the gateway reads it", async () => {
    stubPage({ scripts: ['{"@type":"BreadcrumbList"}', JSON.stringify(recipe)] });
    const json = new Function("return " + RECIPE_PAGE_EXTRACTOR_SOURCE)();
    const html = parseRecipePageResult({ json });
    expect(html).not.toContain("BreadcrumbList");
    const result = await runImport({ source: { url: "https://example.com/r/1" }, hints: { contentType: "recipe" }, extractedContent: { html } });
    expect(result.type).toBe("recipe");
    expect(result.data.name).toBe("Soup");
    expect(result.data.ingredients).toHaveLength(1);
    expect(importResultUsable(result)).toBe(true);
  });
  it("says null while the page has no recipe", () => {
    stubPage({ scripts: [] });
    expect(recipePageExtractor()).toBe("null");
    expect(parseRecipePageResult({ json: "null" })).toBe("");
    expect(parseRecipePageResult(null)).toBe("");
  });
  it("a name alone (a robot-check page) is not a usable import", () => {
    expect(importResultUsable({ type: "recipe", data: { name: "example.com", ingredients: [], steps: "" } })).toBe(false);
    expect(importResultUsable({ type: "unknown", data: null })).toBe(false);
    expect(importResultUsable({ type: "article", data: { title: "A", text: "words" } })).toBe(true);
  });
});
