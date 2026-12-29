// Saving a recipe from the Meal Plan bell when its site refuses Liv's server: the
// phone's copy of the page is read instead, and the recipe reaches the review queue.
//
//   node scripts/qa-recipe-save-swipe.mjs [url]
//
// Against the running dev server (npm run dev:local). The site and the iPhone's page
// reader are stand-ins: a small recipe page in a frame, read by the real script the
// phone runs, then by the real import gateway. One line is appended to app.js as it is
// served to plug the stand-in reader in (test only).
import { chromium } from "playwright";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
const { runImport } = createRequire(import.meta.url)("../netlify/functions/_import-gateway.js");

const URL = process.argv[2] || "http://localhost:4174/";
let failed = 0;
const rec = (id, ok, note) => { if (!ok) failed++; console.log(`  [${ok ? "PASS" : "FAIL"}] ${id} — ${note}`); };

async function launch() {
  const args = ["--no-proxy-server", "--proxy-bypass-list=*"];
  try { return await chromium.launch({ channel: "chrome", headless: true, args }); } catch { /* not installed */ }
  try { return await chromium.launch({ headless: true, args }); } catch { /* not installed */ }
  const p = `${process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers"}/chromium`;
  if (existsSync(p)) return chromium.launch({ headless: true, args, executablePath: p });
  throw new Error("No Chromium found.");
}

const RECIPE = { "@context": "https://schema.org", "@type": "Recipe", name: "Test Casserole", totalTime: "PT1H10M", prepTime: "PT20M", recipeYield: "6 servings",
  recipeIngredient: ["2 cups broccoli florets", "1 cup grated cheese"], recipeInstructions: [{ "@type": "HowToStep", text: "Heat the oven." }, { "@type": "HowToStep", text: "Bake <b>until</b> golden." }] };
const PAGES = {
  recipe: `<html><head><title>Test Casserole</title><meta property="og:image" content="https://example.com/a.jpg"><script type="application/ld+json">${JSON.stringify(RECIPE).replace(/<\//g, "<\\/")}</script></head><body><h1>Test Casserole</h1></body></html>`,
  robot: `<html><head><title>example.com</title></head><body><p>Please enable JS and disable any ad blocker</p></body></html>`
};

const browser = await launch();
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } }); // no touch: the card's Add button does what a right swipe does
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const calls = [];
  await page.route("**/api/import", async (route) => {
    const body = JSON.parse(route.request().postData());
    calls.push(body.extractedContent ? "phone-copy" : "server");
    const result = body.extractedContent ? await runImport(body) : { type: "unknown", status: "failed", confidence: 0, data: null, warnings: ["Source returned HTTP 403."] };
    await route.fulfill({ json: result });
  });
  await page.route(/\/app\.js(\?.*)?$/, async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: `${await res.text()}\n;newsArticleReader = () => window.__phoneReader || null;\n` });
  });
  await page.goto(URL, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#lockDevSignInBtn", { state: "visible", timeout: 60000 });
  await page.click("#lockDevSignInBtn");
  await page.waitForFunction(() => document.body.classList.contains("app-authed"), null, { timeout: 15000 });
  await page.waitForTimeout(600);
  await page.evaluate(() => document.getElementById("homeEatBtn").click());
  await page.waitForTimeout(800);

  const queue = () => page.evaluate(() => Object.keys(localStorage).flatMap((k) => { try { const v = JSON.parse(localStorage.getItem(k)); return Array.isArray(v) ? v.filter((x) => x?.recipe && x?.queuedAt) : []; } catch { return []; } }));
  const run = async (id, html) => {
    calls.length = 0;
    await page.evaluate(([html, id]) => {
      window.__phoneReader = html && { extract: async ({ script }) => {
        const f = document.createElement("iframe");
        f.srcdoc = html;
        await new Promise((r) => { f.onload = r; document.body.append(f); });
        const json = f.contentWindow.eval(script);
        f.remove();
        return { json, finalUrl: "" };
      } };
      window.__liveQA.mpSetSuggestions([{ url: `https://example.com/recipes/${id}`, title: "Test Casserole", source: "Example" }]);
    }, [html, id]);
    if (!(await page.evaluate(() => !!document.querySelector(".eat-notif-panel")))) await page.evaluate(() => document.querySelector("[data-eat-notif-toggle]").click());
    await page.waitForTimeout(200);
    await page.evaluate(() => document.querySelector("[data-eat-notif-swipe-add]").click());
    await page.waitForTimeout(1500);
    return page.evaluate(() => ({ toast: document.getElementById("mailToast")?.textContent || "", left: document.querySelector("[data-eat-notif-toggle] .eat-notif-badge")?.textContent || "0" }));
  };

  let s = await run("1", PAGES.recipe);
  const item = (await queue()).find((x) => x.recipe.sourceUrl.endsWith("/1"))?.recipe;
  rec("refused-site-saves", !!item && item.name === "Test Casserole" && item.ingredients.length === 2 && item.steps.split("\n").length === 2 && s.left === "0" && calls.join() === "server,phone-copy",
    JSON.stringify({ ...s, calls: calls.join(), name: item?.name, time: item?.time, servings: item?.servings, ingredients: item?.ingredients?.length, steps: item?.steps }));
  s = await run("2", PAGES.robot);
  rec("robot-page-is-not-saved", !(await queue()).some((x) => x.recipe.sourceUrl.endsWith("/2")) && s.left === "1" && /Couldn't read/.test(s.toast), JSON.stringify(s));
  s = await run("3", null);
  rec("no-phone-reader-says-so", s.left === "1" && /Couldn't read/.test(s.toast) && calls.join() === "server", JSON.stringify({ ...s, calls: calls.join() }));

  // The Recipe Box bell when its queue can't be read (the server answers 502): says so,
  // never "all caught up". The signed-in path, by taking out the local-dev shortcut.
  let reads = 0, answer = { status: 502, body: "error" };
  const p2 = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await p2.route("**/functions/recipe-review", (route) => { reads++; return route.fulfill(answer); });
  await p2.route(/\/recipes-ui\.js(\?.*)?$/, async (route) => {
    const res = await route.fetch();
    const src = await res.text();
    if (!src.includes('token === "local-dev"')) throw new Error("local-dev shortcut not found in recipes-ui.js");
    await route.fulfill({ response: res, body: src.replace('!token || token === "local-dev"', "false") });
  });
  await p2.goto(URL, { waitUntil: "domcontentloaded" });
  await p2.waitForSelector("#lockDevSignInBtn", { state: "visible", timeout: 60000 });
  await p2.click("#lockDevSignInBtn");
  await p2.waitForFunction(() => document.body.classList.contains("app-authed"), null, { timeout: 15000 });
  await p2.waitForTimeout(800);
  const bell = async () => {
    await p2.evaluate(() => document.getElementById("recipeReviewBtn").click());
    await p2.waitForTimeout(500);
    return p2.evaluate(() => ({ toast: document.getElementById("mailToast")?.textContent || "", open: !document.getElementById("recipeReviewPanel").hidden }));
  };
  s = await bell();
  rec("bell-says-it-could-not-load", reads > 0 && !s.open && /Couldn't load/.test(s.toast), JSON.stringify({ ...s, reads }));
  answer = { json: { ok: true, items: [] } };
  s = await bell();
  rec("bell-empty-is-caught-up", !s.open && /all caught up/.test(s.toast), JSON.stringify(s));
  rec("no-page-errors", !errors.length, errors.join(" | ") || "none");
} catch (e) {
  rec("run", false, e.message);
} finally {
  await browser.close();
}
console.log(failed ? `\n✖ ${failed} failed` : "\n✔ all passed");
process.exit(failed ? 1 : 0);
