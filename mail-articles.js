// mail-articles.js — articles linked in an email (MAIL_ARTICLE_LINKS_DESIGN.md).
//
// The owner, 2026-12-07: "a fast and clean way to see an article that is embedded
// inside of an email and send it to the listen page", for every email. Two ways in:
//   • tapping an article link opens it in Liv's reader (with Add to Listen), not Safari;
//   • an "Articles" button on the email lists every article it links to, each with +.
// Pure: no DOM beyond the anchors handed in, no network. A newsletter's links are
// often click-trackers whose real address only shows once followed; the reader
// follows them when it fetches the page (on the phone, signed in), so here a
// tracker counts as an article only when its text reads like a headline and the
// email comes from a news sender.

// Known papers: sender, article address, click-tracker host. Mirrors
// netlify/functions/_news-links.js NEWS_LINK_SOURCES (the email → News intake).
const PAPERS = [
  { paper: "athletic", senderRe: /theathletic\.com|\bthe athletic\b/i,
    articleRe: /^https?:\/\/(?:www\.)?(?:nytimes\.com\/athletic|theathletic\.com)\/\d{4,}\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+/i,
    trackerRe: /^https?:\/\/(?:nl|email|click|e|links?)\.(?:nytimes|theathletic)\.com\//i },
  { paper: "nyt", senderRe: /nytimes\.com/i,
    articleRe: /^https?:\/\/(?:www\.)?nytimes\.com\/(?:interactive\/|live\/)?\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+\/[^?#\s"']+/i,
    trackerRe: /^https?:\/\/(?:nl|email|click|e|links?)\.nytimes\.com\//i },
  { paper: "economist", senderRe: /economist\.com/i,
    articleRe: /^https?:\/\/(?:www\.)?economist\.com\/[a-z0-9-]+\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+/i,
    trackerRe: /^https?:\/\/(?!www\.)[^/]*economist\.com\//i },
  { paper: "startribune", senderRe: /startribune\.com/i,
    articleRe: /^https?:\/\/(?:www\.)?startribune\.com\/[a-z0-9-]+\/\d{6,}(?=[/?#"'\s]|$)/i,
    trackerRe: /^https?:\/\/(?!www\.)[^/]*startribune\.com\//i },
  // Dow Jones (same patterns as _news-links.js dowJones()): Barron's before WSJ.
  ...[["barrons", /barrons\.com|\bbarron'?s\b/i, "barrons\\.com"],
      ["marketwatch", /marketwatch\.com|\bmarketwatch\b/i, "marketwatch\\.com"],
      ["wsj", /wsj\.com|dowjones\.com|\bwall street journal\b/i, "wsj\\.com"]].map(([paper, senderRe, host]) => ({
    paper, senderRe,
    articleRe: new RegExp(`^https?:\\/\\/(?:www\\.)?${host}\\/(?:livecoverage\\/[a-z0-9-]+|(?!buyside|video|podcasts|graphics|market-data|quote|tools)(?:[a-z0-9-]+\\/){1,3}[a-z0-9-]+-[0-9a-f]{8,})(?=[/?#"'\\s]|$)`, "i"),
    trackerRe: new RegExp(`^https?:\\/\\/(?!www\\.)[^/]*(?:${host}|dowjones\\.com)\\/`, "i")
  }))
];
// One of the papers' own article pages (not a tracker): its query never picks the article.
export function isPaperArticleUrl(url) {
  return PAPERS.some((p) => p.articleRe.test(String(url || "")));
}
// Email services' click-trackers (any sender).
const ESP_TRACKER_RE = /^https?:\/\/(?:(?:click|clicks|link|links|email|e|t|go|trk|track|tracking|r)\.[^/]+\/|[^/]*(?:exacttarget|sailthru|cmail\d*|list-manage|sendgrid|braze|bnc\.lt|mailchimp|mcsv\.net|beehiiv|convertkit|ck\.page|mailgun|hubspotlinks|sparkpost|ctrk)[^/]*\/|(?:[^/]*\.)?substack\.com\/redirect\/)/i;
// A click-tracker: which article it leads to isn't known until it's followed.
export function isTrackerUrl(url) {
  const s = String(url || "");
  return !isPaperArticleUrl(s) && (PAPERS.some((p) => p.trackerRe.test(s)) || ESP_TRACKER_RE.test(s));
}
// Newsletters that aren't one of the papers but are still news to read.
const NEWS_SENDER_RE = /substack\.com|beehiiv\.com|ghost\.io|newsletter|\bnews\b|axios\.com|politico\.com|theatlantic\.com|washingtonpost\.com|wsj\.com|barrons\.com|marketwatch\.com|bloomberg\.(?:com|net)|ft\.com|npr\.org|bbc\.co|reuters\.com|apnews\.com|semafor\.com|vox\.com|minnpost\.com|sahanjournal\.com/i;

// Links that are never articles, by address or by their words.
const JUNK_URL_RE = /unsubscribe|opt-?out|optout|\/preferences|email-?prefs|manage[-_]?(?:subscription|account|email)|\/account\b|\/login|\/log-?in|\/sign-?in|\/signin|\/subscribe\b|\/subscriptions?\b|\/privacy|\/terms|\/help\b|\/contact|apps\.apple\.com|itunes\.apple\.com|play\.google\.com|facebook\.com|twitter\.com|\/\/x\.com|instagram\.com|linkedin\.com|youtube\.com|youtu\.be|tiktok\.com|threads\.net|maps\.(?:google|apple)\.|\/(?:products?|shop|store|cart|checkout|deals?|offers?|coupons?|events?\/tickets)\/|\.(?:png|jpe?g|gif|webp|svg|pdf|ics)(?:[?#]|$)/i;
const JUNK_TEXT_RE = /^(?:unsubscribe|manage|update|view|open|read (?:it )?(?:online|in (?:your )?browser)|privacy|terms|contact|help|sign ?in|log ?in|subscribe|download|get the app|forward|share|follow|like us|advertis|sponsor|give a gift|gift|shop|buy|donate|learn more|click here|here|more|see (?:all|more)|view (?:all|more)|watch|listen|play|explore|try|start|join|register|rsvp|reply|feedback)\b/i;
const CONTINUE_TEXT_RE = /^(?:read (?:more|the (?:full )?(?:story|article|piece))|continue reading|full story|keep reading)\b/i;

// Many email services carry the real address inside the tracking link, base64-
// encoded as one path piece (Sailthru: link.email.startribune.com/click/<id>/<base64>/…).
// Returns that address, or the link unchanged.
function decodeBase64Url(seg) {
  try {
    const b64 = seg.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "===".slice((b64.length + 3) % 4);
    return typeof atob === "function" ? atob(padded) : Buffer.from(padded, "base64").toString("binary");
  } catch { return ""; }
}
export function unwrapTrackedUrl(href) {
  let u;
  try { u = new URL(String(href || "").trim()); } catch { return String(href || ""); }
  for (const seg of u.pathname.split("/")) {
    if (seg.length < 24 || !/^[A-Za-z0-9_=+-]+$/.test(seg) || !/^aHR0c/.test(seg)) continue; // "aHR0c" = "http" in base64
    const decoded = decodeBase64Url(seg);
    if (!/^https?:\/\/[^\s"'<>]+$/.test(decoded)) continue;
    try {
      const real = new URL(decoded);
      for (const k of [...real.searchParams.keys()]) if (/^utm_/i.test(k)) real.searchParams.delete(k);
      return real.href;
    } catch { /* not an address */ }
  }
  return u.href;
}

export function paperForSender(from) {
  const s = String(from || "");
  return PAPERS.find((p) => p.senderRe.test(s))?.paper || "";
}
export function isNewsSender(from) {
  const s = String(from || "");
  return !!paperForSender(s) || NEWS_SENDER_RE.test(s);
}

function cleanText(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}
// Reads like a headline: a few words, not a button label.
function headlineLike(text) {
  const t = cleanText(text);
  if (t.length < 20 || t.length > 220) return false;
  if (t.split(" ").length < 4) return false;
  // Button words only rule out short labels: "Here are the winning recipes…" is a headline.
  if (JUNK_TEXT_RE.test(t) && t.split(" ").length <= 6) return false;
  return !/^https?:\/\//i.test(t);
}
// A short phrase linked inside a paper's own prose ("Self-interest gets results" in The
// Economist's climate newsletter, the owner 2026-12-18): too short for a headline, but in the
// paper's own email, on the paper's own click-tracker, it points at one of its articles.
// Two words or more, not a button label, not the paper's name.
const PAPER_NAME_RE = /^(?:the )?(?:economist|new york times|nyt|athletic|star tribune|wall street journal|wsj|barron'?s|marketwatch)$/i;
function phraseLike(text) {
  const t = cleanText(text);
  if (t.length < 10 || t.length > 220 || t.split(" ").length < 2) return false;
  if (JUNK_TEXT_RE.test(t) || PAPER_NAME_RE.test(t)) return false;
  return !/^https?:\/\//i.test(t) && /[a-z]/i.test(t);
}
// The address's last path piece is a readable slug ("how-china-won-the-race").
function hasArticleSlug(u) {
  const parts = u.pathname.split("/").filter(Boolean);
  const last = decodeURIComponent(parts[parts.length - 1] || "").replace(/\.(?:html?|php|aspx?)$/i, "");
  if (/^\d{4}\/\d{2}\/\d{2}$/.test(parts.slice(-3).join("/"))) return false;
  if (last.split("-").filter((w) => /[a-z]/i.test(w)).length >= 3) return true;
  return /\/\d{4}\/\d{2}\/\d{2}\//.test(u.pathname) && parts.length >= 4;
}

// One link: is it an article, and how sure?
// → { kind: "article" | "maybe" | "", paper, url, open }.
//   article — the address itself is an article (a paper's pattern, or a dated / slugged page
//             with a headline);
//   maybe   — a click-tracker with headline words in a news sender's email (or a short
//             phrase on a paper's own tracker in that paper's email — `phrase: true`):
//             probably an article, known for sure only once the reader follows it.
// `open`: a tap should open it in Liv's reader rather than the browser — a paper's
// article, anything from a news sender, or a dated news-style address. A slugged page
// in a shop's email is listed under Articles but a tap still goes to the browser.
// `from` is the email's From header.
export function classifyMailLink(href, text, { from = "" } = {}) {
  const none = { kind: "", paper: "", url: "", open: false };
  let u;
  try { u = new URL(unwrapTrackedUrl(href)); } catch { return none; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return none;
  const url = u.href;
  if (JUNK_URL_RE.test(url)) return none;
  const words = cleanText(text);
  const continueLink = CONTINUE_TEXT_RE.test(words);
  if (words && !continueLink && JUNK_TEXT_RE.test(words) && !headlineLike(words)) return none;
  const known = PAPERS.find((p) => p.articleRe.test(url));
  if (known) return { kind: "article", paper: known.paper, url, open: true };
  const senderPaper = paperForSender(from);
  const paperTracker = PAPERS.find((p) => p.trackerRe.test(url));
  const tracker = paperTracker || (ESP_TRACKER_RE.test(url) ? { paper: senderPaper } : null);
  if (tracker) {
    if ((headlineLike(words) || continueLink) && isNewsSender(from)) return { kind: "maybe", paper: tracker.paper || senderPaper, url, open: true };
    // The paper's own tracker in the paper's own email: a short in-text phrase counts too.
    if (paperTracker && paperTracker.paper === senderPaper && phraseLike(words)) return { kind: "maybe", paper: tracker.paper, url, open: true, phrase: true };
    return none;
  }
  if (hasArticleSlug(u) && (headlineLike(words) || continueLink || isNewsSender(from))) {
    const dated = /\/(?:19|20)\d{2}\/\d{1,2}\/(?:\d{1,2}\/)?/.test(u.pathname);
    return { kind: "article", paper: "", url, open: isNewsSender(from) || dated };
  }
  return none;
}

// Every article an email links to, in order, one per address:
// anchors = [{ href, text, alt }] (alt = an image link's alt text).
// → [{ url, title, paper, sure }]. A "Read more" link takes the headline of a
// neighbouring link to the same address when there is one. An in-text phrase stands in
// as the title until the reader fetches the real headline.
export function articleLinksFromAnchors(anchors, { from = "", limit = 40 } = {}) {
  const byUrl = new Map();
  for (const a of Array.isArray(anchors) ? anchors : []) {
    const text = cleanText(a?.text) || cleanText(a?.alt);
    const c = classifyMailLink(a?.href, text, { from });
    if (!c.kind) continue;
    const title = headlineLike(text) || c.phrase ? text : "";
    const prev = byUrl.get(c.url);
    if (prev) { if (!prev.title && title) prev.title = title; continue; }
    if (byUrl.size >= limit) break;
    byUrl.set(c.url, { url: c.url, title, paper: c.paper, sure: c.kind === "article" });
  }
  // A link with no headline anywhere is only listed when its address says it's an article.
  return [...byUrl.values()].filter((l) => l.title || l.sure);
}

// A short label from an address, for a link with no headline ("economist.com").
export function linkHostLabel(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; }
}
