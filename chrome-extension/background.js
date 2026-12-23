const SUPABASE_URL = "https://noyocjcltrenwdovqrql.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5veW9jamNsdHJlbndkb3ZxcnFsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzgzMjk5MjUsImV4cCI6MjA5MzkwNTkyNX0.UFs3GHdG2yuqOvPGXr6D8DjbvnTLzgC5-KGilg4Oc94";
// Unified import gateway. NOTE: `/import` must be deployed to production before this
// extension build is reloaded — until the content-import work ships, prod only has
// `/import-recipe` and this URL returns 404. (Deploy the functions, then reload.)
const IMPORT_URL = "https://effervescent-malabi-e0af55.netlify.app/.netlify/functions/import";
const SAVE_ARTICLE_URL = "https://effervescent-malabi-e0af55.netlify.app/.netlify/functions/save-article";
const IMPORT_PDF_URL = "https://effervescent-malabi-e0af55.netlify.app/.netlify/functions/import-pdf-background";
const SAVE_PAGE_ARTICLES_URL = "https://effervescent-malabi-e0af55.netlify.app/.netlify/functions/save-page-articles";
const SIMPLEFIN_URL = "https://effervescent-malabi-e0af55.netlify.app/.netlify/functions/simplefin";
// Recipe Box review queue: recipes added from the extension wait here until they
// are reviewed and saved in the app (they never write eat_recipes directly).
const RECIPE_REVIEW_URL = "https://effervescent-malabi-e0af55.netlify.app/.netlify/functions/recipe-review";
const SESSION_KEY = "eatSupabaseSession";

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handleMessage(message).then(sendResponse).catch((error) => {
    sendResponse({ ok: false, error: error.message || "Something went wrong." });
  });
  return true;
});

async function handleMessage(message) {
  if (message?.type === "sessionStatus") return sessionStatus();
  if (message?.type === "signIn") return signInWithGoogle();
  if (message?.type === "verifyCode") return verifyCode(message.code);
  if (message?.type === "signOut") return signOut();
  if (message?.type === "addToTableplan") return addToTableplan(message.url, message.title, message.tabId);
  if (message?.type === "importRecipe") return importRecipe(message.url);
  if (message?.type === "saveArticle") return saveArticle(message.url, message.title, message.tabId);
  if (message?.type === "importFromPage") return importFromPage(message.tabId, message.publication);
  if (message?.type === "importReceipt") return importReceiptFromPage(message.tabId);
  return { ok: false, error: "Unknown action." };
}

// Grabs the RENDERED text of an order/receipt page (Target purchase history,
// Amazon orders, …) from the user's logged-in session — no credentials, no
// brittle selectors — and lets the server itemize + categorize it.
async function importReceiptFromPage(tabId) {
  const session = await getValidSession(true);
  if (!tabId) throw new Error("Open the receipt page first.");
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => ({ url: location.href, text: (document.body?.innerText || "").slice(0, 20000) })
  });
  const page = results?.[0]?.result;
  if (!page?.text || page.text.length < 40) throw new Error("Could not read this page.");
  const response = await fetch(SIMPLEFIN_URL, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify({ action: "importReceipt", text: page.text, url: page.url })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Import failed (${response.status})`);
  if (!payload.receipt) throw new Error("No itemized receipt found — open a single order's details page.");
  return { ok: true, receipt: payload.receipt };
}

async function sessionStatus() {
  const session = await getValidSession(false);
  return {
    ok: true,
    signedIn: Boolean(session?.access_token),
    needsCode: Boolean(session?.access_token) && await needsCode(session),
    email: session?.user?.email || ""
  };
}

// ---- Authenticator code (MFA) ------------------------------------------------
// Once the owner has an authenticator set up, Liv's functions and tables refuse a token
// that hasn't passed the code step (aal1). The extension signs in with Google on its
// own, so after Google it asks for the 6-digit code here, the way the app does, and
// keeps the stronger (aal2) session; a refresh keeps that level.
function tokenAal(token) {
  try { return JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).aal || "aal1"; }
  catch { return "aal1"; }
}

async function verifiedTotp(session) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: supabaseHeaders(session.access_token) });
  if (!res.ok) return null;
  const user = await res.json().catch(() => ({}));
  return (user.factors || []).find((f) => f.factor_type === "totp" && f.status === "verified") || null;
}

async function needsCode(session) {
  if (tokenAal(session.access_token) === "aal2") return false;
  return Boolean(await verifiedTotp(session));
}

async function verifyCode(code) {
  const clean = String(code || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean)) throw new Error("Enter the 6-digit code from your authenticator app.");
  const session = await getValidSession(true, { allowWeak: true });
  const factor = await verifiedTotp(session);
  if (!factor) return { ok: true };
  const challenge = await fetch(`${SUPABASE_URL}/auth/v1/factors/${encodeURIComponent(factor.id)}/challenge`, { method: "POST", headers: supabaseHeaders(session.access_token), body: "{}" });
  const ch = await challenge.json().catch(() => ({}));
  if (!challenge.ok || !ch.id) throw new Error(ch.msg || ch.error_description || "Couldn't start the code check.");
  const verify = await fetch(`${SUPABASE_URL}/auth/v1/factors/${encodeURIComponent(factor.id)}/verify`, {
    method: "POST", headers: supabaseHeaders(session.access_token), body: JSON.stringify({ challenge_id: ch.id, code: clean })
  });
  const payload = await verify.json().catch(() => ({}));
  if (!verify.ok) throw new Error(payload.msg || payload.error_description || "That code didn't work. Try the current one.");
  await storeSession(normalizeSession(payload));
  return { ok: true };
}

async function signInWithGoogle() {
  const redirectTo = chrome.identity.getRedirectURL("supabase");
  const verifier = randomString(64);
  const challenge = await pkceChallenge(verifier);
  const authUrl = `${SUPABASE_URL}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirectTo)}&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=s256`;

  const callbackUrl = await chrome.identity.launchWebAuthFlow({ url: authUrl, interactive: true });
  const callback = new URL(callbackUrl);
  const error = callback.searchParams.get("error") || new URLSearchParams(callback.hash.slice(1)).get("error");
  if (error) throw new Error(error);

  let session;
  const hashParams = new URLSearchParams(callback.hash.slice(1));
  if (hashParams.get("access_token")) {
    session = sessionFromHash(hashParams);
  } else {
    const code = callback.searchParams.get("code");
    if (!code) throw new Error("Google did not return an auth code.");
    session = await exchangeCodeForSession(code, verifier);
  }

  await storeSession(session);
  return { ok: true, email: session.user?.email || "", needsCode: await needsCode(session) };
}

async function signOut() {
  await chrome.storage.local.remove(SESSION_KEY);
  return { ok: true };
}

async function importRecipe(url) {
  const session = await getValidSession(true);
  const recipeUrl = normalizeRecipeUrlInput(url);
  if (!recipeUrl) throw new Error("Open a supported recipe URL first.");

  const parsedRecipe = await parseRecipe(recipeUrl, session.access_token);
  const recipe = { ...parsedRecipe, sourceUrl: recipeUrl };
  await queueRecipeForReview(recipe, session.access_token);
  return { ok: true, queued: true, name: recipe.name || "Recipe" };
}

async function saveArticle(url, title, tabId) {
  const session = await getValidSession(true);
  if (!url || !url.startsWith("http")) throw new Error("Open a web page first.");

  // A PDF (paper, report, etc.) can't be scraped as HTML — hand its URL to the
  // background importer, which reads the PDF directly and reproduces it as a
  // readable article (lightly condensed for academic papers).
  if (/\.pdf(\?|#|$)/i.test(url)) {
    const res = await fetch(IMPORT_PDF_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ pdfUrl: url, sourceUrl: url, title: (title || "").replace(/\.pdf$/i, "").trim() || "Imported PDF" })
    });
    if (!(res.ok || res.status === 202)) throw new Error(`Import failed with status ${res.status}`);
    return { ok: true, already_saved: false, pdf: true };
  }

  let extracted = null;
  if (tabId) {
    try {
      const results = await chrome.scripting.executeScript({ target: { tabId }, func: extractArticleTextFromDOM });
      extracted = results?.[0]?.result || null;
    } catch { /* tab may not support scripting; proceed without text */ }
  }

  return persistArticle(session.access_token, {
    url,
    title: extracted?.title || title || url,
    publication: detectPublication(url),
    text: extracted?.text || null,
    author: extracted?.author || null,
    date: extracted?.date || null
  });
}

// Save one article via /save-article and optimistically push it into any open
// app tab. Shared by the article button and the unified "Add to Tableplan" flow.
async function persistArticle(accessToken, { url, title, publication, text, author, date }) {
  const body = {
    url,
    title: title || url,
    publication: publication || detectPublication(url),
    text: text || null,
    author: author || null,
    date: date || null
  };
  const response = await fetch(SAVE_ARTICLE_URL, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${accessToken}` },
    body: JSON.stringify(body)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Save failed with status ${response.status}`);

  if (!payload.already_saved && payload.id) {
    pushArticleToAppTabs({
      id: payload.id,
      url: body.url,
      title: body.title,
      publication: body.publication,
      savedAt: new Date().toISOString(),
      author: body.author,
      date: body.date,
      text: body.text
    }).catch(() => {});
  }

  return { ok: true, already_saved: payload.already_saved || false, hasText: Boolean(body.text) };
}

// One action, any page: capture the rendered page (raw HTML for recipe
// structured-data detection + cleaned article text/metadata as a paywalled-page
// fallback), let the /import gateway auto-detect recipe vs article in a single
// call (no server re-fetch), then persist through the matching domain path.
async function addToTableplan(url, title, tabId) {
  const session = await getValidSession(true);
  if (!url || !url.startsWith("http")) throw new Error("Open a web page first.");

  // A PDF can't be scraped as HTML — hand its URL to the background PDF importer,
  // which reproduces it as a readable article.
  if (/\.pdf(\?|#|$)/i.test(url)) {
    const res = await fetch(IMPORT_PDF_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ pdfUrl: url, sourceUrl: url, title: (title || "").replace(/\.pdf$/i, "").trim() || "Imported PDF" })
    });
    if (!(res.ok || res.status === 202)) throw new Error(`Import failed with status ${res.status}`);
    return { ok: true, kind: "pdf" };
  }

  // Capture the rendered page from the user's own session (works on paywalled
  // pages). extractArticleTextFromDOM returns null on non-article pages (e.g. a
  // recipe), which is fine — the raw HTML still carries the recipe's structured
  // data for detection.
  let extracted = null, html = "";
  if (tabId) {
    try {
      const [tRes, hRes] = await Promise.all([
        chrome.scripting.executeScript({ target: { tabId }, func: extractArticleTextFromDOM }),
        chrome.scripting.executeScript({ target: { tabId }, func: grabPageHtml })
      ]);
      extracted = tRes?.[0]?.result || null;
      html = hRes?.[0]?.result || "";
    } catch { /* tab not injectable — fall back to a server-side fetch by URL */ }
  }

  const metadata = {
    title: extracted?.title || title || "",
    author: extracted?.author || "",
    date: extracted?.date || "",
    publication: detectPublication(url)
  };

  // Prefer the captured page content (no server fetch, survives paywalls); if we
  // couldn't inject, fall back to the gateway fetching the URL itself.
  const reqBody = { source: { url, title, sourceClient: "extension" } };
  if (html || extracted?.text) reqBody.extractedContent = { html, text: extracted?.text || "", metadata };

  const response = await fetch(IMPORT_URL, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify(reqBody)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || payload.warnings?.[0] || `Import failed with status ${response.status}`);

  // Recipe → the Recipe Box review queue (like importRecipe); it reaches the
  // recipe book only once it's reviewed and saved in the app.
  if (payload.type === "recipe" && payload.data && (payload.data.name || payload.data.ingredients?.length)) {
    const recipe = { ...payload.data, sourceUrl: url };
    await queueRecipeForReview(recipe, session.access_token);
    return { ok: true, kind: "recipe", queued: true, name: recipe.name || "Recipe" };
  }

  // Article → media.savedArticles (prefer the gateway's cleaned data; fall back
  // to the DOM text we captured).
  if (payload.type === "article") {
    const d = payload.data || {};
    const res = await persistArticle(session.access_token, {
      url,
      title: d.title || metadata.title || url,
      publication: d.publication || metadata.publication,
      text: d.text || extracted?.text || null,
      author: d.author || metadata.author || null,
      date: d.date || metadata.date || null
    });
    return { ok: true, kind: "article", already_saved: res.already_saved, hasText: res.hasText, name: d.title || metadata.title || "Article" };
  }

  throw new Error(payload.warnings?.[0] || "Couldn't find a recipe or article on this page.");
}

// Runs inside the page — must be self-contained. Capped so a very large DOM
// can't exceed the import function's request-body limit; a recipe's JSON-LD/
// microdata lives in <head> or early <body>, well within the cap.
function grabPageHtml() {
  try { return document.documentElement.outerHTML.slice(0, 2000000); }
  catch { return ""; }
}

// Runs inside the article page — must be self-contained (no closures, no imports)
function extractArticleTextFromDOM() {
  function esc(str) {
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function getMeta(name) {
    return (
      document.querySelector('meta[property="' + name + '"]')?.content ||
      document.querySelector('meta[name="' + name + '"]')?.content ||
      ""
    );
  }

  const title = getMeta("og:title") || document.title || "";
  const author = getMeta("author") || getMeta("article:author") || getMeta("byl") || "";
  const date =
    getMeta("article:published_time") ||
    getMeta("date") ||
    document.querySelector("time[datetime]")?.getAttribute("datetime") ||
    "";

  // Wikipedia gets a dedicated path: generic extraction would keep "[edit]"
  // links, [1][2] citation markers, and the References/External-links tail —
  // all garbage when the article is read aloud.
  if (/(^|\.)wikipedia\.org$/i.test(location.hostname)) {
    const src = document.querySelector("#mw-content-text .mw-parser-output");
    if (src) {
      const root = src.cloneNode(true);
      root.querySelectorAll(
        ".mw-editsection, sup.reference, .reference, sup.noprint, .infobox, .navbox, " +
        ".vertical-navbox, .sidebar, table, figure, .thumb, .hatnote, .shortdescription, " +
        ".toc, #toc, .reflist, .mw-references-wrap, style, .gallery, .metadata, .ambox, " +
        ".portalbox, .sistersitebox, .mw-empty-elt, .side-box"
      ).forEach(function (el) { el.remove(); });
      const STOP_H2 = /^(references|external links|see also|further reading|notes|footnotes|bibliography|sources|citations|works cited)$/i;
      const wikiBlocks = [];
      const wikiSeen = new Set();
      let stopped = false;
      root.querySelectorAll("p, h2, h3, h4, blockquote").forEach(function (el) {
        if (stopped) return;
        const raw = (el.innerText || "").replace(/\s+/g, " ").trim();
        if (el.tagName === "H2") {
          if (STOP_H2.test(raw)) { stopped = true; return; }
        }
        // Strip leftover citation markers: [1], [a], [citation needed], [note 2]
        const text = raw.replace(/\[\d+\]|\[[a-z]\]|\[citation needed\]|\[note \d+\]|\[update\]/gi, "").trim();
        if (text.length < 12 || wikiSeen.has(text)) return;
        wikiSeen.add(text);
        const tag = el.tagName.toLowerCase();
        wikiBlocks.push(tag === "p" || tag === "blockquote" ? "<p>" + esc(text) + "</p>" : "<h3>" + esc(text) + "</h3>");
      });
      if (wikiBlocks.length >= 2) {
        const wikiTitle = (document.querySelector("#firstHeading")?.innerText || title).trim();
        return { title: wikiTitle, author: "Wikipedia", date: "", text: wikiBlocks.join("\n") };
      }
    }
  }

  const SELECTORS = [
    '[data-testid="article-body"]',
    'section[name="articleBody"]',
    '[class*="StoryBodyCompanionColumn"]',
    '[class*="article__body-text"]',
    '[class*="article__body"]',
    '[class*="articleBody"]',
    '[class*="article-body"]',
    '[class*="story-body"]',
    '[class*="post-body"]',
    '[class*="entry-content"]',
    "article",
    "main"
  ];

  const SKIP_RE = /^(subscribe|sign in|log in|advertisement|share|follow|newsletter|cookies|more from|read more|listen|related)/i;

  // Extracts blocks from a SET of containers (many sites split one article
  // body across several same-class sections — a single querySelector only
  // caught the first fragment, truncating the save).
  function collectBlocks(containers) {
    const seen = new Set();
    const blocks = [];
    let totalLen = 0;
    containers.forEach(function (container) {
      container.querySelectorAll("p, h2, h3, h4, blockquote").forEach(function (el) {
        if (el.closest("nav, aside, [aria-hidden='true'], [aria-hidden=\"true\"]")) return;
        const cls = (el.getAttribute("class") || "") + " " + (el.parentElement?.getAttribute("class") || "");
        if (/promo|newsletter|ad[-_]|related|recommend|paywall/i.test(cls)) return;
        const text = (el.innerText || "").replace(/\s+/g, " ").trim();
        if (text.length < 12 || seen.has(text)) return;
        // Boilerplate filter only applies to short blocks — a real paragraph
        // can legitimately start with "Listen…" or "Share…"
        if (text.length < 120 && SKIP_RE.test(text)) return;
        seen.add(text);
        const tag = el.tagName.toLowerCase();
        blocks.push(tag === "p" || tag === "blockquote" ? "<p>" + esc(text) + "</p>" : "<h3>" + esc(text) + "</h3>");
        totalLen += text.length;
      });
    });
    return { blocks: blocks, totalLen: totalLen };
  }

  let best = null;
  for (const sel of SELECTORS) {
    try {
      const els = Array.from(document.querySelectorAll(sel));
      if (!els.length) continue;
      const cand = collectBlocks(els);
      if (cand.blocks.length >= 3) { best = cand; break; }
    } catch { /* skip bad selector */ }
  }

  // Sanity check against a broad container: if the page's <article>/<main>
  // yields much more text, the specific selector only matched a fragment.
  const broadRoot = document.querySelector("article") || document.querySelector("main");
  if (broadRoot) {
    const broad = collectBlocks([broadRoot]);
    if (broad.blocks.length >= 3 && (!best || broad.totalLen > best.totalLen * 1.6)) best = broad;
  }

  if (!best || best.blocks.length < 3) return null;
  return { title: title.trim(), author: author.trim(), date: date.trim(), text: best.blocks.join("\n") };
}

async function importFromPage(tabId, publication) {
  const session = await getValidSession(true);

  const extractor = publication === "nyt" ? extractNYTFromDOM : extractEconomistFromDOM;
  const results = await chrome.scripting.executeScript({ target: { tabId }, func: extractor });
  const articles = results?.[0]?.result;
  if (!Array.isArray(articles) || articles.length === 0) {
    throw new Error("No saved articles found on this page. Make sure you're on the saved articles page and it has finished loading.");
  }

  const response = await fetch(SAVE_PAGE_ARTICLES_URL, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify({ articles })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Save failed (${response.status})`);
  return { ok: true, imported: payload.imported, total: articles.length };
}

// Runs inside the NYT page — must be self-contained (no closures, no imports)
function extractNYTFromDOM() {
  const seen = new Set();
  const articles = [];
  const NYT_RE = /nytimes\.com\/(\d{4})\/(\d{2})\/(\d{2})\//;
  const LANG_RE = /\/(es|zh|ar|fr|de)\//;
  const root = document.querySelector("#stream-panel") || document.body;
  root.querySelectorAll("a[href]").forEach((a) => {
    const href = a.href;
    if (!NYT_RE.test(href) || LANG_RE.test(href)) return;
    const url = href.split("?")[0].split("#")[0].replace(/\/$/, "");
    if (seen.has(url)) return;
    seen.add(url);
    const container = a.closest("article, li, [data-testid]") || a;
    const titleEl = container.querySelector("h1,h2,h3,h4") || a;
    const title = titleEl.textContent.trim() || url;
    articles.push({ url, title, publication: "nyt" });
  });
  return articles;
}

// Runs inside the Economist page — must be self-contained
function extractEconomistFromDOM() {
  const seen = new Set();
  const articles = [];
  const ECON_RE = /economist\.com\/[a-z-]+\/\d{4}\/\d{2}\/\d{2}\//;
  const root = document.querySelector('[class*="bookmarks-client"]') || document.body;
  root.querySelectorAll("a[href]").forEach((a) => {
    const href = a.href;
    if (!ECON_RE.test(href)) return;
    const url = href.split("?")[0].split("#")[0].replace(/\/$/, "");
    if (seen.has(url)) return;
    seen.add(url);
    const container = a.closest("article, li, [class*='teaser']") || a;
    const titleEl = container.querySelector("h3, h2, h4") || a;
    const title = titleEl.textContent.trim() || url;
    articles.push({ url, title, publication: "economist" });
  });
  return articles;
}

async function pushArticleToAppTabs(article) {
  const APP_URLS = [
    "https://effervescent-malabi-e0af55.netlify.app/*",
    "http://localhost:4174/*",
    "http://localhost:8888/*"
  ];
  const tabs = await chrome.tabs.query({ url: APP_URLS });
  for (const tab of tabs) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: "MAIN",
        func: function(a) {
          if (typeof window._liveAddArticle === "function") window._liveAddArticle(a);
        },
        args: [article]
      });
    } catch { /* tab may not be injectable; ignore */ }
  }
}

function detectPublication(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    if (h.includes("nytimes.com")) return "nyt";
    if (h.includes("economist.com")) return "economist";
    if (h.includes("startribune.com")) return "startribune";
    if (h === "npr.org" || h.endsWith(".npr.org")) return "npr";
    if (h === "wsj.com" || h.endsWith(".wsj.com")) return "wsj";
    if (h === "barrons.com" || h.endsWith(".barrons.com")) return "barrons";
    if (h === "marketwatch.com" || h.endsWith(".marketwatch.com")) return "marketwatch";
    if (h.includes("wikipedia.org")) return "wikipedia";
  } catch { /* ignore */ }
  return "other";
}

async function parseRecipe(recipeUrl, accessToken) {
  // Unified import gateway: POST the URL, get the import contract back. The gateway
  // verifies the session (401 otherwise), fetches safely, detects the type, and
  // returns { type, status, data, ... }. This action imports recipes, so a recipe
  // result is returned; an article is reported clearly. (Persistence stays here —
  // the gateway is stateless — so saveRecipe still writes eat_recipes as before.)
  const response = await fetch(IMPORT_URL, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ source: { url: recipeUrl, sourceClient: "extension" } })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || payload.warnings?.[0] || `Import failed with status ${response.status}`);
  if (payload.type === "recipe" && payload.data && (payload.data.name || payload.data.ingredients?.length)) {
    return payload.data;
  }
  if (payload.type === "article") throw new Error("That page looks like an article, not a recipe.");
  throw new Error("No recipe data found.");
}

async function queueRecipeForReview(recipe, accessToken) {
  const response = await fetch(RECIPE_REVIEW_URL, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ action: "add", source: "extension", recipe })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Queueing the recipe failed with status ${response.status}`);
  return payload;
}

async function getValidSession(requireSession, { allowWeak = false } = {}) {
  const session = await currentSession(requireSession);
  // Every save needs the code step done when an authenticator is set up.
  if (session && requireSession && !allowWeak && await needsCode(session)) throw new Error("Enter your authenticator code in the extension first.");
  return session;
}

async function currentSession(requireSession) {
  const stored = await chrome.storage.local.get(SESSION_KEY);
  const session = stored[SESSION_KEY];
  if (!session?.access_token) {
    if (requireSession) throw new Error("Connect the extension to Eat first.");
    return null;
  }

  if (session.expires_at && session.expires_at - 60 > Date.now() / 1000) return session;
  if (!session.refresh_token) {
    if (requireSession) throw new Error("Connect the extension to Eat again.");
    return null;
  }

  try {
    const refreshed = await refreshSession(session.refresh_token);
    await storeSession(refreshed);
    return refreshed;
  } catch (error) {
    await chrome.storage.local.remove(SESSION_KEY);
    if (requireSession) throw error;
    return null;
  }
}

async function refreshSession(refreshToken) {
  const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ refresh_token: refreshToken })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error_description || payload.msg || "Could not refresh Eat connection.");
  return normalizeSession(payload);
}

async function exchangeCodeForSession(code, verifier) {
  const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=pkce`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify({ auth_code: code, code_verifier: verifier })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error_description || payload.msg || "Could not finish Google sign-in.");
  return normalizeSession(payload);
}

function sessionFromHash(hashParams) {
  return normalizeSession({
    access_token: hashParams.get("access_token"),
    refresh_token: hashParams.get("refresh_token"),
    expires_in: Number(hashParams.get("expires_in") || 3600),
    token_type: hashParams.get("token_type") || "bearer"
  });
}

function normalizeSession(payload) {
  const accessToken = payload.access_token;
  if (!accessToken) throw new Error("Missing access token.");
  return {
    access_token: accessToken,
    refresh_token: payload.refresh_token || "",
    expires_at: Math.floor(Date.now() / 1000) + Number(payload.expires_in || 3600),
    token_type: payload.token_type || "bearer",
    user: payload.user || userFromJwt(accessToken)
  };
}

async function storeSession(session) {
  await chrome.storage.local.set({ [SESSION_KEY]: session });
}

function authHeaders() {
  return {
    apikey: SUPABASE_ANON_KEY,
    "content-type": "application/json"
  };
}

function supabaseHeaders(accessToken) {
  return {
    apikey: SUPABASE_ANON_KEY,
    Authorization: `Bearer ${accessToken}`,
    "content-type": "application/json"
  };
}

function userFromJwt(token) {
  try {
    const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return { email: payload.email || "" };
  } catch {
    return { email: "" };
  }
}

function normalizeRecipeUrlInput(value) {
  const trimmed = String(value || "").trim();
  const firstUrl = trimmed.match(/https?:\/\/[^\s]+/i)?.[0] || "";
  if (!firstUrl) return "";
  const duplicateStart = firstUrl.slice(8).search(/https?:\/\//i);
  return duplicateStart >= 0 ? firstUrl.slice(0, duplicateStart + 8) : firstUrl;
}

function createId(prefix = "id") {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function randomString(length) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => alphabet[byte % alphabet.length]).join("");
}

async function pkceChallenge(verifier) {
  const bytes = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return base64UrlEncode(new Uint8Array(digest));
}

function base64UrlEncode(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}
