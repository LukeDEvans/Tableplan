// article-native-reader.js — full-text articles from subscriber papers on the
// iPhone app.
//
// The server-side fetch (netlify/functions/fetch-article.js) reads pages as an
// anonymous visitor from a cloud IP, so NYT / The Economist / Star Tribune give it
// a teaser or block it outright. In the iPhone app, the ArticleReader plugin
// (ios/App/App/ArticleReaderPlugin.swift) instead:
//   • login(): opens the paper's site in an in-app browser so the owner signs in once;
//     the session cookies persist on the phone (never sent to our server).
//   • extract(): loads the article in an invisible web view with those cookies,
//     then runs ARTICLE_DOM_EXTRACTOR_SOURCE in the rendered page.
// This file holds the pure parts (paper registry, extractor, result choice) so
// they are testable without a device. app.js wires them into the reader.

export const SUBSCRIBER_PAPERS = [
  {
    key: "nyt",
    name: "The New York Times",
    hostRe: /(^|\.)nytimes\.com$/i,
    cookieDomain: "nytimes.com",
    loginUrl: "https://myaccount.nytimes.com/auth/login"
  },
  {
    key: "economist",
    name: "The Economist",
    hostRe: /(^|\.)economist\.com$/i,
    cookieDomain: "economist.com",
    loginUrl: "https://www.economist.com/"
  },
  {
    key: "startribune",
    name: "Star Tribune",
    hostRe: /(^|\.)startribune\.com$/i,
    cookieDomain: "startribune.com",
    loginUrl: "https://www.startribune.com/"
  },
  // Dow Jones bundle (owner, 2026-12-14). One Dow Jones account signs in to all
  // three; once one is signed in, the others' sheets usually only need a tap.
  {
    key: "wsj",
    name: "The Wall Street Journal",
    hostRe: /(^|\.)wsj\.com$/i,
    cookieDomain: "wsj.com",
    loginUrl: "https://www.wsj.com/"
  },
  {
    key: "barrons",
    name: "Barron's",
    hostRe: /(^|\.)barrons\.com$/i,
    cookieDomain: "barrons.com",
    loginUrl: "https://www.barrons.com/"
  },
  {
    key: "marketwatch",
    name: "MarketWatch",
    hostRe: /(^|\.)marketwatch\.com$/i,
    cookieDomain: "marketwatch.com",
    loginUrl: "https://www.marketwatch.com/"
  }
];

// The subscriber paper an article belongs to (by URL host, then by its
// publication key), or null for anything else.
export function subscriberPaperFor(article) {
  let host = "";
  try { host = new URL(String(article?.url || "")).hostname; } catch { /* not a URL */ }
  if (host) {
    const byHost = SUBSCRIBER_PAPERS.find((p) => p.hostRe.test(host));
    if (byHost) return byHost;
  }
  const pub = String(article?.publication || "").toLowerCase();
  return SUBSCRIBER_PAPERS.find((p) => p.key === pub) || null;
}

// Character count of an HTML body's text (tags and entities stripped).
export function bodyTextLength(html) {
  return String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim().length;
}

// Below this, a news article is almost certainly a paywall teaser. The papers'
// teasers run ~1–3 paragraphs; a full piece is several thousand characters.
export const TEASER_MAX_CHARS = 2500;

export function looksLikeTeaser(html) {
  const n = bodyTextLength(html);
  return n > 0 && n < TEASER_MAX_CHARS;
}

// Pick the better of two extraction results ({ text, ... } or null): the one
// with more body text. Returns null when neither has text.
export function chooseLongerResult(a, b) {
  const la = a?.text ? bodyTextLength(a.text) : 0;
  const lb = b?.text ? bodyTextLength(b.text) : 0;
  if (!la && !lb) return null;
  return la >= lb ? a : b;
}

// Why the phone's page had no article: "challenge" (a bot check), "paywall"
// (the paper's sign-in wall), or "" (not known).
export function nativeExtractBlockReason(res) {
  if (!res || typeof res.json !== "string") return "";
  try {
    const data = JSON.parse(res.json);
    return data && (data.blocked === "challenge" || data.blocked === "paywall") ? data.blocked : "";
  } catch { return ""; }
}

// Parse what the native extract() call returned: { json } holding the
// extractor's JSON (or "null"), plus finalUrl. Returns { title, author, date,
// text, finalUrl } or null.
export function parseNativeExtractResult(res) {
  if (!res || typeof res.json !== "string") return null;
  let data;
  try { data = JSON.parse(res.json); } catch { return null; }
  if (!data || typeof data.text !== "string" || !data.text.trim()) return null;
  return {
    title: typeof data.title === "string" ? data.title : "",
    author: typeof data.author === "string" ? data.author : "",
    date: typeof data.date === "string" ? data.date : "",
    text: data.text,
    finalUrl: typeof res.finalUrl === "string" ? res.finalUrl : "",
    audioUrl: pickNarrationUrl(data.audioCandidates)
  };
}

// The paper's own narration of the article (The Economist reads every article in
// the weekly edition aloud; ECONOMIST_AUDIO_DESIGN.md). The extractor hands back
// every audio-file URL it saw on the page — <audio>/<source> elements first, then
// any in the page's embedded JSON — and this picks the narration: https only, an
// audio file, not a podcast host (a related-podcast embed is not the article),
// the paper's own host first. "" when there's none; Listen then uses Liv's voice.
const PODCAST_HOST_RE = /(^|\.)(acast\.com|megaphone\.fm|omny\.fm|omnycontent\.com|simplecast\.com|podtrac\.com|art19\.com|libsyn\.com|buzzsprout\.com|spotify\.com|anchor\.fm|podbean\.com|captivate\.fm|transistor\.fm|pinecast\.com|soundcloud\.com|chrt\.fm|pdst\.fm|adswizz\.com|tritondigital\.com|spreaker\.com|iheart\.com|doubleclick\.net|googlesyndication\.com|googlevideo\.com)$/i;
// Services that narrate articles for publishers (human or AI voices). A file on one
// of these is the article's narration, not a podcast.
const NARRATION_VENDOR_RE = /(^|\.)(beyondwords\.io|trinitymedia\.ai|instaread\.co|elevenlabs\.io|adauris\.ai|speechkit\.io|curio\.io|noa\.fm|audm\.com|readwise\.io|wondercraft\.ai)$/i;
const AUDIO_PATH_RE = /\.(mp3|m4a|aac)$/i;
export function pickNarrationUrl(candidates) {
  if (!Array.isArray(candidates)) return "";
  const ok = [];
  for (const raw of candidates.slice(0, 30)) {
    let u;
    try { u = new URL(String(raw || "")); } catch { continue; }
    if (u.protocol !== "https:" || !AUDIO_PATH_RE.test(u.pathname) || PODCAST_HOST_RE.test(u.hostname)) continue;
    if (!ok.some((x) => x.href === u.href)) ok.push(u);
  }
  // The papers' own narration first: a person reading (NYT's non-synthetic
  // narrated-articles), then NYT's automated voice (…/narrated-articles/synthetic/…,
  // The owner 2026-12-08: either kind beats Liv's voice), then The Economist's, then anything else.
  const nyt = ok.filter((u) => /(^|\.)nytimes\.com$/i.test(u.hostname) && /\/narrated-articles\//i.test(u.pathname));
  const own = nyt.find((u) => !/\/synthetic\//i.test(u.pathname)) || nyt[0]
    || ok.find((u) => /(^|\.)economist\.com$/i.test(u.hostname))
    // Any other site (§7): a narration service's file, or one the address calls narration, before the rest.
    || ok.find((u) => NARRATION_VENDOR_RE.test(u.hostname))
    || ok.find((u) => /narrat|read-?aloud|tts|listen/i.test(u.pathname));
  return (own || ok[0])?.href || "";
}

// Audio only, from whatever the page returned — for a site whose text Liv takes
// from elsewhere (the server's fetch), where the phone loads the page just to find
// its narration (§7). "" when there's none.
export function parseNativeAudio(res) {
  if (!res || typeof res.json !== "string") return "";
  try { return pickNarrationUrl(JSON.parse(res.json)?.audioCandidates); } catch { return ""; }
}

// Does a narration file's length fit the article? Narrators read ~130–190 words a
// minute; a file far shorter (an ad, a teaser clip, a 30-second promo) or far longer
// (a whole podcast episode) isn't this article's reading, and Liv's voice takes over.
// Unknown length or no text → trust it.
export function narrationLengthFits(durationSec, html) {
  const chars = bodyTextLength(html);
  if (!(durationSec > 0) || !Number.isFinite(durationSec) || chars < 600) return true;
  const words = chars / 6; // ~6 characters a word, spaces included
  const expected = (words / 160) * 60;
  return durationSec >= expected * 0.35 && durationSec <= expected * 3 && durationSec >= 20;
}

// Runs INSIDE the publisher's page (evaluated by the native web view), so it must
// be self-contained: no imports, no closure over this module. Returns a JSON
// string of { title, author, date, text } (text = <p>/<h3> HTML plus the
// article's photos as <figure><img>), or "null".
// Adapted from the Chrome extension's extractArticleTextFromDOM
// (chrome-extension/background.js), plus selectors for the three papers.
export function articleDomExtractor() {
  function esc(str) {
    return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function getMeta(name) {
    const el = document.querySelector('meta[property="' + name + '"]') || document.querySelector('meta[name="' + name + '"]');
    return (el && el.getAttribute("content")) || "";
  }
  function textOf(el) {
    return String(el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
  }
  const timeEl = document.querySelector("time[datetime]");
  const title = getMeta("og:title") || document.title || "";
  const author = getMeta("author") || getMeta("article:author") || getMeta("byl") || "";
  const date = getMeta("article:published_time") || getMeta("date") || (timeEl && timeEl.getAttribute("datetime")) || "";

  const SELECTORS = [
    // The Economist
    '[data-component="paragraph"]',
    '[class*="article__body-text"]',
    '[data-test-id="Article Body"]',
    // NYT
    'section[name="articleBody"]',
    '[data-testid="article-body"]',
    '[class*="StoryBodyCompanionColumn"]',
    // Star Tribune + generic
    '[class*="article-body"]',
    '[class*="articleBody"]',
    '[class*="article__body"]',
    '[class*="story-body"]',
    '[class*="entry-content"]',
    "article",
    "main"
  ];
  const SKIP_RE = /^(subscribe|sign in|log in|advertisement|share|follow|newsletter|cookies|more from|read more|listen|related)/i;

  // Many sites split one body across several same-class nodes (or make each
  // paragraph its own match), so collect from ALL matches.
  function collectBlocks(containers) {
    const seen = new Set();
    const blocks = [];
    const blockEls = []; // the element behind each block, for placing photos among them
    let totalLen = 0;
    containers.forEach(function (container) {
      const els = /^(P|H2|H3|H4|BLOCKQUOTE)$/.test(container.tagName)
        ? [container]
        : Array.from(container.querySelectorAll("p, h2, h3, h4, blockquote"));
      els.forEach(function (el) {
        if (el.closest("nav, aside, footer, [aria-hidden='true']")) return;
        const cls = (el.getAttribute("class") || "") + " " + ((el.parentElement && el.parentElement.getAttribute("class")) || "");
        if (/promo|newsletter|ad[-_]|related|recommend|paywall/i.test(cls)) return;
        const text = textOf(el);
        if (text.length < 12 || seen.has(text)) return;
        if (text.length < 120 && SKIP_RE.test(text)) return;
        seen.add(text);
        const tag = el.tagName.toLowerCase();
        blocks.push(tag === "p" || tag === "blockquote" ? "<p>" + esc(text) + "</p>" : "<h3>" + esc(text) + "</h3>");
        blockEls.push(el);
        totalLen += text.length;
      });
    });
    return { blocks: blocks, els: blockEls, totalLen: totalLen };
  }

  // ── Photos ──
  const PHOTO_SKIP_RE = /logo|icon|avatar|sprite|badge|byline|author|headshot|promo|newsletter|advert|\bads?\b|sponsor|tracking|pixel|placeholder|spacer|blank/i;
  // The largest picture an <img> (or its <picture>) offers: srcset/data-srcset
  // widest first, then the loaded or lazy-load address. https only, no SVG.
  function photoUrl(img) {
    const cands = [];
    function fromSrcset(v) {
      String(v || "").split(/,\s+(?=\S)/).forEach(function (part) {
        const bits = part.trim().split(/\s+/);
        const w = parseInt(bits[1], 10);
        if (bits[0]) cands.push({ u: bits[0], w: isNaN(w) ? 0 : w });
      });
    }
    const pic = img.closest ? img.closest("picture") : null;
    if (pic) Array.prototype.forEach.call(pic.querySelectorAll("source"), function (sEl) {
      fromSrcset(sEl.getAttribute("srcset") || sEl.getAttribute("data-srcset"));
    });
    fromSrcset(img.getAttribute("srcset"));
    fromSrcset(img.getAttribute("data-srcset"));
    cands.sort(function (a, b) { return b.w - a.w; });
    const singles = [img.currentSrc, img.getAttribute("data-src"), img.getAttribute("data-original"), img.getAttribute("data-lazy-src"), img.getAttribute("src")];
    const list = cands.map(function (c) { return c.u; }).concat(singles);
    for (let i = 0; i < list.length; i++) {
      let u = String(list[i] || "").trim();
      if (!u || /^data:/i.test(u)) continue;
      try { u = new URL(u, location.href).href; } catch (e) { continue; }
      if (!/^https:\/\//i.test(u) || /\.svg(?:[?#]|$)/i.test(u) || u.length > 1000) continue;
      return u;
    }
    return "";
  }
  function isArticlePhoto(img) {
    if (img.closest && img.closest("nav, aside, footer, header, [aria-hidden='true']")) return false;
    const cls = (img.getAttribute("class") || "") + " " +
      ((img.parentElement && img.parentElement.getAttribute("class")) || "") + " " + (img.getAttribute("src") || "");
    if (PHOTO_SKIP_RE.test(cls)) return false;
    const w = img.naturalWidth || parseInt(img.getAttribute("width"), 10) || 0;
    const h = img.naturalHeight || parseInt(img.getAttribute("height"), 10) || 0;
    if ((w && w < 200) || (h && h < 120)) return false;
    return true;
  }
  function photoHtml(url, alt) {
    return '<figure class="article-photo"><img src="' + esc(url) + '" alt="' + esc(String(alt || "").replace(/\s+/g, " ").trim().slice(0, 300)) + '"></figure>';
  }
  function addArticlePhotos(found) {
    const first = found.els[0];
    const last = found.els[found.els.length - 1];
    let root = first && first.parentElement;
    while (root && last && !root.contains(last)) root = root.parentElement;
    if (!root || root === document.body || root === document.documentElement) {
      root = document.querySelector("article") || document.querySelector("main") || root;
    }
    // Paragraph-per-match pages (The Economist) give a tight root; widen one step
    // so a lead figure just above the body counts too.
    if (root && root.parentElement && root.parentElement !== document.body && root.querySelectorAll("img").length === 0) root = root.parentElement;
    const photos = [];
    const used = {};
    if (root && root.querySelectorAll) {
      Array.prototype.forEach.call(root.querySelectorAll("img"), function (img) {
        if (photos.length >= 8 || !isArticlePhoto(img)) return;
        const url = photoUrl(img);
        if (!url || used[url]) return;
        used[url] = 1;
        const anchor = (img.closest && (img.closest("figure") || img.closest("picture"))) || img;
        photos.push({ el: anchor, html: photoHtml(url, img.getAttribute("alt")) });
      });
    }
    if (photos.length && first && first.compareDocumentPosition) {
      const items = found.els.map(function (el, i) { return { el: el, html: found.blocks[i] }; }).concat(photos);
      items.sort(function (a, b) {
        if (a.el === b.el) return 0;
        return a.el.compareDocumentPosition(b.el) & 4 ? -1 : 1; // 4 = b follows a
      });
      found.blocks = items.map(function (it) { return it.html; });
      return;
    }
    // None inside the article: the page's lead picture, above the text.
    const lead = getMeta("og:image") || getMeta("og:image:secure_url") || getMeta("twitter:image");
    let leadUrl = "";
    try { leadUrl = lead ? new URL(lead, location.href).href : ""; } catch (e) { leadUrl = ""; }
    if (/^https:\/\//i.test(leadUrl) && leadUrl.length <= 1000 && !/\.svg(?:[?#]|$)/i.test(leadUrl)) {
      found.blocks.unshift(photoHtml(leadUrl, ""));
    }
  }

  let best = null;
  for (let i = 0; i < SELECTORS.length; i++) {
    try {
      const els = Array.from(document.querySelectorAll(SELECTORS[i]));
      if (!els.length) continue;
      const cand = collectBlocks(els);
      if (cand.blocks.length >= 3) { best = cand; break; }
    } catch (e) { /* skip bad selector */ }
  }
  // If the page's <article>/<main> yields much more, the specific selector only
  // caught a fragment.
  const broadRoot = document.querySelector("article") || document.querySelector("main");
  if (broadRoot) {
    const broad = collectBlocks([broadRoot]);
    if (broad.blocks.length >= 3 && (!best || broad.totalLen > best.totalLen * 1.6)) best = broad;
  }
  // Audio files on the page: the publisher's narration of the article, when it
  // has one (ECONOMIST_AUDIO_DESIGN.md §3, §6, §7). In rough order of trust:
  // <audio>/<source>, the page's declared audio (og:audio, enclosure links), JSON
  // data blocks (JSON-LD AudioObject, __NEXT_DATA__…), inline scripts whose text
  // calls the file narration / listen / audio (NYT's __preloadedData and many
  // narration players' settings), then audio files the page's own player already
  // started loading. pickNarrationUrl (outside this function) chooses; the length
  // check at playback (narrationLengthFits) catches the wrong file.
  const audioCandidates = [];
  function addAudio(u) { if (u && audioCandidates.length < 30 && audioCandidates.indexOf(u) < 0) audioCandidates.push(String(u)); }
  try {
    document.querySelectorAll("audio[src], audio source[src], source[type^='audio'][src]").forEach(function (el) {
      addAudio(el.src || el.getAttribute("src"));
    });
    ["og:audio", "og:audio:secure_url", "og:audio:url", "twitter:player:stream"].forEach(function (n) { addAudio(getMeta(n)); });
    document.querySelectorAll('link[rel="enclosure"][href], link[type^="audio"][href]').forEach(function (el) { addAudio(el.href); });
    const AUDIO_URL_RE = /https?:\/\/[^"'\s<>\\]+?\.(?:mp3|m4a|aac)(?:\?[^"'\s<>\\]*)?/gi;
    function unescapeJs(t) { return String(t || "").slice(0, 2000000).replace(/\\u002F/gi, "/").replace(/\\\//g, "/"); }
    document.querySelectorAll('script#__NEXT_DATA__, script[type="application/json"], script[type="application/ld+json"]').forEach(function (sc) {
      (unescapeJs(sc.textContent).match(AUDIO_URL_RE) || []).forEach(addAudio);
    });
    // Other inline scripts: only a file whose surroundings name it as the article's audio.
    const NARRATION_KEY_RE = /narrat|read[-_ ]?aloud|listen|audio|speech|tts|voice/i;
    Array.prototype.forEach.call(document.querySelectorAll("script:not([src])"), function (sc) {
      if (sc.type && !/javascript|module/i.test(sc.type)) return;
      const text = unescapeJs(sc.textContent);
      let m;
      AUDIO_URL_RE.lastIndex = 0;
      while ((m = AUDIO_URL_RE.exec(text)) && audioCandidates.length < 30) {
        if (NARRATION_KEY_RE.test(text.slice(Math.max(0, m.index - 160), m.index)) || /narrat/i.test(m[0])) addAudio(m[0]);
      }
    });
    // A narration player that already fetched its file (preload) shows in the page's resource list.
    try {
      if (typeof performance !== "undefined" && performance.getEntriesByType) {
        performance.getEntriesByType("resource").forEach(function (r) {
          if (/\.(?:mp3|m4a|aac)(?:[?#]|$)/i.test(r.name) || r.initiatorType === "audio") addAudio(r.name);
        });
      }
    } catch (e) { /* no resource list */ }
  } catch (e) { /* no audio is fine */ }
  // The article's photos (owner, 2026-12-13: articles opened from an email showed
  // no photos). Figures inside the article, in place among its paragraphs, else
  // the page's lead picture on top. Text-free markup, so the spoken text, word
  // highlighting and the TTS cache key are unchanged.
  if (best && best.blocks.length >= 3) {
    try { addArticlePhotos(best); } catch (e) { /* photos are optional */ }
  }
  if (!best || best.blocks.length < 3) {
    // No article: say why when the page shows it. A bot check (NYT uses
    // DataDome; others Cloudflare) or the paper's sign-in wall.
    const html = String((document.documentElement && document.documentElement.outerHTML) || "").slice(0, 300000);
    if (/captcha-delivery\.com|geo\.captcha|\/cdn-cgi\/challenge-platform|cf-chl-|id="challenge-/i.test(html)) return JSON.stringify({ blocked: "challenge" });
    if (document.querySelector('#gateway-content, [data-testid="gateway-content"], [data-testid="paywall"]')) return JSON.stringify({ blocked: "paywall" });
    // No article text here, but the page may still have its audio (the text then comes from elsewhere).
    return audioCandidates.length ? JSON.stringify({ text: "", audioCandidates: audioCandidates.slice(0, 30) }) : "null";
  }
  return JSON.stringify({ title: title.trim(), author: author.trim(), date: date.trim(), text: best.blocks.join("\n"), audioCandidates: audioCandidates.slice(0, 30) });
}

// The script string handed to the native side.
export const ARTICLE_DOM_EXTRACTOR_SOURCE = "(" + articleDomExtractor.toString() + ")()";

// ── Recipe pages ────────────────────────────────────────────────────────────
// Also runs INSIDE the page (same rules as articleDomExtractor). Hands back only
// the recipe's own markup as a small HTML page, which the import gateway reads
// exactly as if it had fetched the site: the JSON-LD recipe data plus title and
// photo, or the schema.org microdata block. "null" when the page has neither yet
// (the native side looks again as the page loads).
export function recipePageExtractor() {
  const parts = [];
  document.querySelectorAll('script[type="application/ld+json"]').forEach(function (s) {
    const t = String(s.textContent || "");
    if (/"Recipe"/.test(t)) parts.push('<script type="application/ld+json">' + t.replace(/<\//g, "<\\/") + "</" + "script>");
  });
  if (!parts.length) {
    const scope = document.querySelector('[itemtype*="schema.org/Recipe"]');
    if (scope) parts.push(scope.outerHTML);
  }
  if (!parts.length) return "null";
  const photo = document.querySelector('meta[property="og:image"]');
  const head = "<title>" + String(document.title || "").replace(/&/g, "&amp;").replace(/</g, "&lt;") + "</title>" + (photo ? photo.outerHTML : "");
  const html = "<html><head>" + head + "</head><body>" + parts.join("") + "</body></html>";
  return html.length > 1000000 ? "null" : JSON.stringify({ html: html });
}

export const RECIPE_PAGE_EXTRACTOR_SOURCE = "(" + recipePageExtractor.toString() + ")()";

export function parseRecipePageResult(res) {
  if (!res || typeof res.json !== "string") return "";
  try { return String(JSON.parse(res.json)?.html || ""); } catch { return ""; }
}
