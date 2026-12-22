// npm run qa:reader-fast-open  (dev server running: npm run dev:local)
// Opening an article like an email (owner, 2026-12-14), at phone width, against a
// deliberately slow, faked article fetch (no network, no Supabase):
//   • at once: the story's picture, subtitle and a "Loading the article…" line;
//   • early text (the iPhone's ArticleReader "extractPartial", called directly here
//     since there's no phone): the first paragraphs show, not yet word-wrapped;
//   • the whole article: painted over it without moving the page, words wrapped
//     for Listen, the loading line gone;
//   • when the rest fails after early text: the text stays, the line says so.
import { chromium } from "playwright";
import { existsSync } from "node:fs";
const URL = process.argv[2] || "http://localhost:4174/";
async function launch() {
  const args = { headless: true, args: ["--no-proxy-server", "--proxy-bypass-list=*"] };
  try { return await chromium.launch({ ...args, channel: "chrome" }); } catch { /* not here */ }
  try { return await chromium.launch(args); } catch { /* not here */ }
  const sandbox = `${process.env.PLAYWRIGHT_BROWSERS_PATH || "/opt/pw-browsers"}/chromium`;
  if (existsSync(sandbox)) return chromium.launch({ ...args, executablePath: sandbox });
  throw new Error("No Chromium found");
}
const results = [];
const check = (name, cond, extra = "") => results.push(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? `  (${extra})` : ""}`);

const PARA = (n) => `<p>Paragraph ${n} of the story, long enough to be a real paragraph of an article in the paper.</p>`;
const EARLY = Array.from({ length: 10 }, (_, i) => PARA(i + 1)).join("");
const FULL = Array.from({ length: 40 }, (_, i) => PARA(i + 1)).join("");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

const browser = await launch();
const ctx = await browser.newContext({ viewport: { width: 360, height: 760 }, hasTouch: true, isMobile: true });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.route(/\/app\.js(\?.*)?$/, async (route) => {
  const res = await route.fetch();
  const body = await res.text();
  await route.fulfill({ response: res, body: body + `
;window.__rf = { addNewsSessionArticle, openArticle, showArticlePartial, readerArticle };
` });
});
let fetchMode = "ok";
let release = null;
await page.route("**/.netlify/functions/fetch-article", async (route) => {
  await new Promise((r) => { release = r; setTimeout(r, 4000); });
  if (fetchMode === "fail") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ error: "The paper refused the server." }) });
  return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ title: "The whole story", text: FULL }) });
});
await page.route("https://img.qa-liv.test/**", (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));

await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.classList.contains("app-authed") || (document.querySelector("#lockDevSignInBtn")?.offsetParent != null), null, { timeout: 60000 });
if (await page.isVisible("#lockDevSignInBtn")) await page.tap("#lockDevSignInBtn");
await page.waitForFunction(() => document.body.classList.contains("app-authed"));
await page.waitForTimeout(500);
check("hook installed", await page.evaluate(() => !!window.__rf));

const story = (id) => ({ id, url: `https://www.example-paper.test/2026/12/14/${id}`, title: "A story from the Front page", subtitle: "The subtitle the News card already had.",
  image: "https://img.qa-liv.test/lead.png", author: "Example Paper", date: "Dec 14, 2026", publication: "other", savedAt: new Date().toISOString(), text: null });

// 1. At once.
await page.evaluate((s) => { window.__rf.addNewsSessionArticle(s); window.__t0 = performance.now(); window.__rf.openArticle(s.id); }, story("nl-fast1"));
await page.waitForTimeout(150);
const first = await page.evaluate(() => {
  const t = document.getElementById("articleReaderText");
  return { img: t.querySelector("img")?.getAttribute("src"), dek: t.querySelector(".article-dek")?.textContent, line: t.querySelector(".article-loading-more")?.textContent,
    panel: !document.getElementById("articleReaderPanel").hidden, title: document.getElementById("articleReaderTitle").textContent };
});
check("at once: the reader shows the title, the story's picture, its subtitle and a loading line", first.panel && /Front page/.test(first.title) && /lead\.png$/.test(first.img || "") && /subtitle/.test(first.dek || "") && /Loading the article/.test(first.line || ""), JSON.stringify(first));
if (process.env.QA_SHOT_DIR) await page.screenshot({ path: `${process.env.QA_SHOT_DIR}/reader-at-once.png` });

// 2. Early text.
await page.evaluate((html) => window.__rf.showArticlePartial(window.__rf.readerArticle("nl-fast1"), html), EARLY);
const early = await page.evaluate(() => {
  const t = document.getElementById("articleReaderText");
  return { paras: t.querySelectorAll("p:not(.article-loading-more)").length, line: t.querySelector(".article-loading-more")?.textContent, words: t.querySelectorAll(".tts-word").length, stored: !!window.__rf.readerArticle("nl-fast1").text,
    img: t.querySelector("figure:first-child img")?.getAttribute("src") || "" };
});
check("early text: the first paragraphs show, with 'Loading the rest…' under them", early.paras === 10 && /Loading the rest/.test(early.line || ""), JSON.stringify(early));
check("the story's picture stays on top when the early text has none", /lead\.png$/.test(early.img), early.img);
check("early text isn't stored or word-wrapped", !early.stored && early.words === 0, JSON.stringify(early));
if (process.env.QA_SHOT_DIR) await page.screenshot({ path: `${process.env.QA_SHOT_DIR}/reader-early.png` });

// The reader starts reading: scroll a little.
await page.evaluate(() => { const b = document.getElementById("articleReaderBody"); b.scrollTop = 200; });
// The paragraph at the top of the reader's window, and how far down it sits.
const inView = () => page.evaluate(() => {
  const b = document.getElementById("articleReaderBody").getBoundingClientRect();
  const p = [...document.querySelectorAll("#articleReaderText p")].find((el) => el.getBoundingClientRect().bottom > b.top + 1);
  return { text: (p?.textContent || "").slice(0, 12), y: Math.round(p.getBoundingClientRect().top - b.top), scroll: document.getElementById("articleReaderBody").scrollTop };
});
const before = await inView();

// 3. The whole article.
await page.evaluate(() => {}); release?.();
await page.waitForFunction(() => document.querySelectorAll("#articleReaderText p").length >= 40, null, { timeout: 8000 }).catch(() => {});
const full = await page.evaluate(() => {
  const t = document.getElementById("articleReaderText");
  return { paras: t.querySelectorAll("p").length, line: !!t.querySelector(".article-loading-more"), words: t.querySelectorAll(".tts-word").length, imgs: t.querySelectorAll("img").length,
    storedImg: /<img/.test(window.__rf.readerArticle("nl-fast1").text || ""),
    title: document.getElementById("articleReaderTitle").textContent, stored: !!window.__rf.readerArticle("nl-fast1").text };
});
check("the whole article replaces the early text; loading line gone", full.paras === 40 && !full.line && full.stored, JSON.stringify(full));
check("…the picture still on top, shown but not stored in the body", full.imgs === 1 && !full.storedImg, JSON.stringify({ imgs: full.imgs, storedImg: full.storedImg }));
check("…words wrapped for Listen", full.words > 500, String(full.words));
const after = await inView();
check("…without moving what the reader was looking at", before.scroll > 0 && after.text === before.text && Math.abs(after.y - before.y) <= 1, JSON.stringify({ before, after }));
check("…and the better title came along", full.title === "The whole story", full.title);

// 4. The rest fails after early text.
fetchMode = "fail";
await page.evaluate((s) => { window.__rf.addNewsSessionArticle(s); window.__rf.openArticle(s.id); }, story("nl-fast2"));
await page.waitForTimeout(150);
await page.evaluate((html) => window.__rf.showArticlePartial(window.__rf.readerArticle("nl-fast2"), html), EARLY);
release?.();
await page.waitForFunction(() => document.querySelector("#articleReaderText .article-loading-more.is-failed"), null, { timeout: 8000 }).catch(() => {});
const failed = await page.evaluate(() => {
  const t = document.getElementById("articleReaderText");
  return { paras: t.querySelectorAll("p:not(.article-loading-more)").length, line: t.querySelector(".article-loading-more")?.textContent };
});
check("when the rest fails, the early text stays and the line says why", failed.paras === 10 && /refused/.test(failed.line || ""), JSON.stringify(failed));

// 5. Early text for an article that's no longer open is ignored.
await page.evaluate((s) => { window.__rf.addNewsSessionArticle(s); }, story("nl-fast3"));
await page.evaluate((html) => window.__rf.showArticlePartial(window.__rf.readerArticle("nl-fast3"), html), FULL);
const other = await page.evaluate(() => document.querySelectorAll("#articleReaderText p:not(.article-loading-more)").length);
check("early text for an article that isn't open changes nothing", other === 10, String(other));

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();
console.log(results.join("\n"));
const failedCount = results.filter((r) => r.startsWith("FAIL")).length;
console.log(failedCount ? `\n✘ ${failedCount} failed` : `\n✔ all ${results.length} passed`);
process.exit(failedCount ? 1 : 0);
