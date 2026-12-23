// browser.js — Liv's own web browser (BROWSER_DESIGN.md, the owner 2026-12-09).
//
// The browser itself is native (ios/App/App/LivBrowserPlugin.swift): its own
// screen, a native address bar a page can't draw over, a WKWebView with its own
// website data and NO bridge to Liv's code.
//
// One browser for every view (owner, 2026-12-09), kept apart per Liv account: the
// signed-in person's id picks the website data, so another person signed in to
// Liv on the same phone never sees their sign-ins. This module is the JS side: which links go there, what
// to open, and the actions its Liv button sends back.
//
// Route (owner, 2026-12-09): the browser lives inside Liv and is NOT the iPhone's
// default browser, so Liv keeps Photos, Health and Universal Links. Every web
// link inside Liv opens here; links in other apps reach it through the share sheet.
//
// Pure apart from openInLivBrowser, whose plugin is injected. Only the iPhone
// app has the browser; on the web app links keep opening a browser tab.

// DuckDuckGo until the owner picks (BROWSER_DESIGN §11, open question 2).
export const SEARCH_ENGINES = Object.freeze({
  duckduckgo: { label: "DuckDuckGo", url: "https://duckduckgo.com/?q=" },
  brave: { label: "Brave Search", url: "https://search.brave.com/search?q=" },
  google: { label: "Google", url: "https://www.google.com/search?q=" },
});
export const DEFAULT_SEARCH_ENGINE = "duckduckgo";

// The account whose website data the browser opens with: the Liv user's id
// (letters, digits and dashes only), or "" when no one is signed in.
export function browserAccountKey(id) {
  const s = String(id || "").trim();
  return /^[A-Za-z0-9-]{1,64}$/.test(s) ? s : "";
}

// Parameters that only track the click (BROWSER_DESIGN §6). Kept in step with
// TRACKING_PARAMS in LivBrowserPlugin.swift (test/browser.test.js checks).
export const TRACKING_PARAMS = Object.freeze([
  "fbclid", "gclid", "gclsrc", "dclid", "gbraid", "wbraid", "msclkid", "twclid", "ttclid",
  "li_fat_id", "igshid", "mc_cid", "mc_eid", "_hsenc", "_hsmi", "mkt_tok", "yclid",
  "oly_anon_id", "oly_enc_id", "vero_id", "rb_clickid", "s_cid", "ref_src",
]);
// …plus every utm_* parameter.
export function isTrackingParam(name) {
  const n = String(name || "").toLowerCase();
  return n.startsWith("utm_") || TRACKING_PARAMS.includes(n);
}

export function stripTrackingParams(raw) {
  let u;
  try { u = new URL(String(raw || "")); } catch { return String(raw || ""); }
  if (!/^https?:$/.test(u.protocol)) return u.href;
  const drop = [...u.searchParams.keys()].filter(isTrackingParam);
  if (!drop.length) return u.href;
  for (const k of new Set(drop)) u.searchParams.delete(k);
  return u.href;
}

// What the address bar does with what was typed: a web address, or a search.
// Mirrored by LivBrowserPlugin.swift `addressURL` (keep the two in step).
export function addressToUrl(input, engine = DEFAULT_SEARCH_ENGINE) {
  const text = String(input || "").trim();
  if (!text) return "";
  const search = (SEARCH_ENGINES[engine] || SEARCH_ENGINES[DEFAULT_SEARCH_ENGINE]).url;
  if (/\s/.test(text)) return search + encodeURIComponent(text);
  if (/^https?:\/\//i.test(text)) {
    try { return new URL(text).href; } catch { return search + encodeURIComponent(text); }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[^/:]+:\d+(\/|$)/.test(text)) return search + encodeURIComponent(text);
  // A host: has a dot with letters after it, or is localhost; typed bare → https.
  const host = text.split(/[/?#]/)[0];
  if (/^localhost(:\d+)?$/i.test(host) || /^[^.\s]+(\.[^.\s]+)*\.[a-z][a-z0-9-]{1,62}(:\d+)?$/i.test(host)) {
    try { return new URL(`https://${text}`).href; } catch { /* a search */ }
  }
  return search + encodeURIComponent(text);
}

// Hosts that are Liv's own placeholders, caught natively — never browsed.
const LIV_INTERNAL_HOSTS = ["mail-article.liv.invalid"];

// Should a tapped link open in Liv's browser? `link` = { href, target, download,
// linkOut, appOrigin } read off the <a>. Only web links that would have left the
// app: app hand-offs (data-link-out) keep opening the service's app, downloads
// keep their own path, and Liv's own pages stay in Liv.
export function shouldOpenInBrowser({ href = "", download = false, linkOut = false, appOrigin = "" } = {}) {
  if (download || linkOut) return false;
  let u;
  try { u = new URL(String(href)); } catch { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  if (LIV_INTERNAL_HOSTS.includes(u.hostname.toLowerCase())) return false;
  if (appOrigin && u.origin === appOrigin) return false;
  return true;
}

// What the browser's Liv button can send back (BROWSER_DESIGN §9). Each carries
// { url, title } of the page as WebKit reports it — never the page's own script.
// Article, recipe, and Save to Watch on a show or film's own page.
export const BROWSER_ACTIONS = Object.freeze(["saveArticle", "saveRecipe", "saveToWatch"]);

// Save to Watch (§9): a show or film's own page. Same rules as
// LivBrowserViewController.isWatchTitlePage (test/browser.test.js keeps them in step).
export const WATCH_TITLE_PAGES = Object.freeze([
  ["netflix.com", (p) => p.includes("/title/")],
  ["imdb.com", (p) => p.startsWith("/title/tt")],
  ["themoviedb.org", (p) => p.startsWith("/movie/") || p.startsWith("/tv/")],
  ["hulu.com", (p) => p.startsWith("/series/") || p.startsWith("/movie/")],
  ["max.com", (p) => p.includes("/shows/") || p.includes("/movies/")],
  ["hbomax.com", (p) => p.includes("/shows/") || p.includes("/movies/")],
  ["disneyplus.com", (p) => p.includes("/series/") || p.includes("/movies/") || p.includes("/browse/entity")],
  ["tv.apple.com", (p) => p.includes("/show/") || p.includes("/movie/")],
  ["primevideo.com", (p) => p.includes("/detail/")],
  ["amazon.com", (p) => p.includes("/gp/video/detail/")],
  ["peacocktv.com", (p) => p.includes("/watch/asset/") || p.includes("/stream-tv/") || p.includes("/stream-movies/")],
  ["paramountplus.com", (p) => p.startsWith("/shows/") || p.startsWith("/movies/")],
]);
export function isWatchTitlePage(raw) {
  let u;
  try { u = new URL(String(raw || "")); } catch { return false; }
  const host = u.hostname.toLowerCase();
  const path = u.pathname.toLowerCase();
  const hit = WATCH_TITLE_PAGES.find(([base]) => host === base || host.endsWith(`.${base}`));
  return Boolean(hit && hit[1](path));
}

// The show or film's name from its page title: "Severance | Netflix" → "Severance",
// "The Bear (TV Series 2022– ) - IMDb" → "The Bear", "Watch Andor | Disney+" → "Andor".
// A TMDB page's own id comes back too, so the exact title can be picked.
export function watchTitleFromPage(title, url = "") {
  let t = String(title || "").replace(/\s+/g, " ").trim();
  t = t.replace(/\s*[|\-–—]\s*(netflix|imdb|the movie database \(tmdb\)|tmdb|hulu|max|hbo max|disney\+|apple tv\+?|prime video|amazon\.com|peacock|paramount\+)\s*$/i, "");
  t = t.replace(/^(watch|stream)\s+/i, "").replace(/\s+(online|on netflix|streaming)$/i, "");
  t = t.replace(/\s*\((tv (mini )?series|tv movie|movie|film)?\s*\d{4}[^)]*\)\s*$/i, "").replace(/\s*\(\d{4}\)\s*$/, "");
  t = t.replace(/\s*[|:]\s*(official site|watch now).*$/i, "").trim();
  let tmdbId = null;
  const m = /themoviedb\.org\/(movie|tv)\/(\d+)/i.exec(String(url || ""));
  if (m) tmdbId = Number(m[2]);
  return { title: t, tmdbId };
}

export function cleanBrowserAction(data) {
  const action = String(data?.action || "");
  if (!BROWSER_ACTIONS.includes(action)) return null;
  let url;
  try { url = new URL(String(data?.url || "")); } catch { return null; }
  if (!/^https?:$/.test(url.protocol)) return null;
  const title = String(data?.title || "").replace(/\s+/g, " ").trim().slice(0, 300);
  return { action, url: stripTrackingParams(url.href), title };
}

/**
 * Open a page in Liv's browser. deps.browser = nativeBrowser() (null on the web
 * or an older app build → false, and the caller keeps its old path).
 * Leave `url` empty to open the start screen (the address bar, ready to type).
 * `account` is the signed-in Liv user's id (browserAccountKey).
 */
export async function openInLivBrowser(url = "", { browser = null, account = "", privateMode = false, searchEngine = DEFAULT_SEARCH_ENGINE, theme = null } = {}) {
  if (!browser || typeof browser.open !== "function") return false;
  const who = browserAccountKey(account);
  if (!who) return false; // no one signed in: no website data to use
  const clean = url ? stripTrackingParams(url) : "";
  if (clean && !/^https?:\/\//i.test(clean)) return false;
  try {
    await browser.open({
      url: clean,
      account: who,
      private: Boolean(privateMode),
      searchEngine: SEARCH_ENGINES[searchEngine] ? searchEngine : DEFAULT_SEARCH_ENGINE,
      ...(theme ? { tint: theme.tint || "", background: theme.background || "", ink: theme.ink || "" } : {}),
    });
    return true;
  } catch {
    return false;
  }
}

// "Ask Liv about this page" (BROWSER_DESIGN §12, rule 1): never bank, card, bill or tax
// pages. `places` = out-catalog.js PLACES (banks and billers Liv already knows); plus a
// few hosts no catalog lists.
const NEVER_READ = ["paypal.com", "venmo.com", "irs.gov", "revenue.state.mn.us", "studentaid.gov", "ssa.gov", "simplefin.org", "coinbase.com", "zelle.com"];
export function pageReadAllowed(url, places = {}) {
  let u;
  try { u = new URL(String(url || "")); } catch { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  const host = u.hostname.toLowerCase();
  const under = (base) => host === base || host.endsWith(`.${base}`);
  if (NEVER_READ.some(under)) return false;
  if (/(^|\.)(bank|banking|creditunion|cu)\b|bank\./.test(host)) return false;
  for (const p of Object.values(places || {})) {
    if (p?.kind !== "bank" && p?.kind !== "biller") continue;
    let h = "";
    try { h = new URL(p.web).hostname.toLowerCase(); } catch { continue; }
    if (h.startsWith("www.")) {
      // A bank's whole site; a biller's public site (Spotify, Verizon) stays readable.
      if (p.kind === "bank" && under(h.slice(4))) return false;
    } else if (under(h)) {
      // An account site of its own (card.apple.com, myaccount.nytimes.com).
      return false;
    }
  }
  return true;
}

// Liv's reply for the browser's ask panel: plain text (cards like [[recipe:12]] dropped).
export function askReplyText(content) {
  return String(content || "").replace(/\[\[[a-z]+:[^\]]+\]\]/gi, "").replace(/\n{3,}/g, "\n\n").trim().slice(0, 20000);
}
