// "News email → listenable article" Mail AI features. Daily newsletters
// (NYT "The Morning", Economist "The world in brief") are converted to clean
// reader-mode articles saved into the Media page, then the email is filed
// away. Conversion uses Claude so the article reads well aloud; hyperlinks in
// the newsletter body are preserved as clickable <a> tags.
// Files prefixed with _ are not deployed as individual functions.
const { userGroupQuery } = require("./_group-lookup.js");
const { claudeCallComplete } = require("./_claude");
const SUPABASE_URL = "https://noyocjcltrenwdovqrql.supabase.co";

// One entry per newsletter. `key` doubles as the settings toggle in
// state.mailAiSettings (Mail → gear → Automation).
const NEWS_SOURCES = [
  {
    key: "nytMorningToArticle",
    name: "The Morning (NYT)",
    senderRe: /nytimes\.com/i,
    subjectRe: /^the morning\b/i,
    publication: "The Morning · NYT"
  },
  {
    key: "economistBriefToArticle",
    name: "The world in brief (Economist)",
    senderRe: /economist\.com/i,
    subjectRe: /^the world in brief/i,
    publication: "The Economist"
  },
];

// Newsletter → article for EVERY real newsletter from the three news papers
// (NEWS_INTAKE_DESIGN.md §6), gated by that paper's news-links toggle. The two
// named newsletters above keep their own toggles and labels. Alerts, promos and
// account mail are skipped by subject; anything too short to be a newsletter is
// skipped by length (see conversionTooShort).
const ALERT_OR_PROMO_RE = /breaking|news alert|\balert\b|developing|just in|your (account|subscription|order|receipt|password|payment)|receipt|verify|confirm|welcome to|\boffers?\b|\bsale\b|% off|\bsave\b|limited time|subscribe|renew|\bgift\b|billing|sign in|log in|reset|survey|cooking|recipe|wirecutter|crossword|wordle|\bgames?\b|athletic/i;
const GENERIC_MIN_CHARS = 1500;

function conversionSourceFor(from, subject, mailAiSettings) {
  const named = newsSourceForMessage(from, subject, mailAiSettings);
  if (named) return named;
  const { newsLinkSourceForSender } = require("./_news-links.js");
  const paper = newsLinkSourceForSender(from, mailAiSettings);
  if (!paper || ALERT_OR_PROMO_RE.test(String(subject || ""))) return null;
  return { key: paper.key, name: `${paper.name} newsletter`, publication: paper.name, minChars: GENERIC_MIN_CHARS, generic: true };
}

// The sender's site ("NYT <nl@email.nytimes.com>" → "nytimes.com"), saved on an
// emailed article so Listen shows that publication's logo (app: publication-logo.js
// has the full rule, including country-code domains).
function emailSenderDomain(from) {
  const m = String(from || "").match(/@([a-z0-9.-]+\.[a-z]{2,})/i);
  if (!m) return null;
  const parts = m[1].toLowerCase().split(".");
  const cc = parts.length >= 3 && parts[parts.length - 1].length === 2 && /^(co|com|net|org|gov|ac|edu)$/.test(parts[parts.length - 2]);
  return parts.slice(cc ? -3 : -2).join(".");
}

// A short email isn't a newsletter worth converting: skip it (and still file
// it) instead of throwing, which used to retry the message until quarantine.
function conversionTooShort(source, html) {
  return simplifyNewsletterHtml(html).length < (source?.minChars || 400);
}

function newsSourceForMessage(from, subject, mailAiSettings) {
  // Features default ON: only an explicit false (user toggled off) disables.
  return NEWS_SOURCES.find((s) =>
    mailAiSettings?.[s.key] !== false && s.senderRe.test(from || "") && s.subjectRe.test((subject || "").trim())
  ) || null;
}

// Reduce newsletter HTML to plain text with inline [text](url) link markers —
// small enough for Claude, rich enough to reconstruct hyperlinks.
function simplifyNewsletterHtml(html) {
  let s = String(html || "")
    .replace(/<(style|script|head|title)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<img[^>]*>/gi, " ");
  s = s.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (m, href, inner) => {
    const text = inner.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (!text || /^https?:\/\//i.test(text)) return ` ${text} `;
    if (/^(unsubscribe|view in browser|privacy|advert)/i.test(text)) return " ";
    return ` [${text}](${href}) `;
  });
  s = s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table|section)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#39;|&apos;|&rsquo;/gi, "’")
    .replace(/&quot;|&ldquo;|&rdquo;/gi, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return s.slice(0, 60000);
}

// Claude turns the simplified newsletter into clean article HTML.
const NEWSLETTER_MODEL = "claude-haiku-5-5";
async function convertNewsEmailToArticle(anthropicKey, source, { subject, date, html }) {
  const text = simplifyNewsletterHtml(html);
  if (text.length < 400) throw new Error("Newsletter body too short after simplification");

  const system = [
    "You convert an email newsletter into a clean article for reading and listening (text-to-speech).",
    "Return ONLY HTML content (no doctype/html/head/body tags, no markdown fences).",
    "Use <h2> for section headings, <p> for prose, <ul>/<li> for genuine lists.",
    'Links appear in the input as [text](url). Reproduce them inline as <a href="url" target="_blank" rel="noopener noreferrer">text</a> within the surrounding sentence.',
    "KEEP: all of the newsletter's actual editorial content — every story, brief, and section, in order.",
    "DROP: greetings/sign-offs by the newsletter staff, subscription and app promotions, 'read more online' footers, sharing links, event ads, games/crossword sections, and legal boilerplate.",
    "Do not summarize or shorten the editorial content. Do not add commentary."
  ].join("\n");

  // Cost + speed: Haiku with a hard token cap. Sonnet-5 at 24k tokens was
  // ~10x the price AND slow enough that the sweep could time out mid-batch
  // before checkpointing — which made it reconvert the same newsletters on
  // every trigger (a runaway spend loop). Haiku is cheap and fast, so the
  // sweep finishes and records the message as processed. maxRounds:1 (Haiku
  // supports prefill continuation, but we cap the spend to a single pass).
  // Haiku 5.5 (2026-10-28; a tenth of Haiku 4.5's price): the same text counts as
  // ~30% more tokens and its thinking counts toward max_tokens, so the cap rises
  // from 12k to 16k; effort "low" keeps the thinking short for a mechanical copy.
  // No prefill and no sampling parameters (both rejected); a refusal throws, which
  // leaves the email for retry until the mail-jobs attempt cap quarantines it.
  const out = await claudeCallComplete(anthropicKey, {
    system,
    user: `Newsletter subject: ${subject}\nDate: ${date}\n\n${text}`,
    maxTokens: 16000,
    maxRounds: 1,
    model: NEWSLETTER_MODEL,
    outputConfig: { effort: "low" }
  });
  const cleaned = out.replace(/^```html?\s*/i, "").replace(/```\s*$/i, "").trim();
  if (cleaned.length < 400) throw new Error("Conversion produced too little content");
  return cleaned;
}

// ── Saving into the media state section (optimistically locked) ──────────────

async function getUserGroupId(serviceKey, userId) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${userGroupQuery(userId)}`, {
    headers: { apikey: serviceKey, authorization: `Bearer ${serviceKey}`, accept: "application/json" }
  });
  const rows = await res.json().catch(() => []);
  return rows[0]?.group_id || null;
}

// Appends an article to savedArticles in the USER'S PERSONAL media section
// (articles converted from someone's Gmail belong to that member, not the
// household). Optimistically locked via the shared helper; the personal row
// is created on first write.
async function saveArticleToMediaSection(serviceKey, userId, article) {
  const { updateSection } = require("./_state-sections.js");
  let duplicate = false;
  await updateSection(serviceKey, `u-${userId}`, "media", (state) => {
    const articles = Array.isArray(state.savedArticles) ? state.savedArticles : [];
    if (articles.some((a) => a?.id === article.id)) { duplicate = true; return null; }
    return { ...state, savedArticles: [...articles, article] };
  });
  return { ok: true, duplicate };
}

module.exports = { emailSenderDomain, NEWSLETTER_MODEL, NEWS_SOURCES, newsSourceForMessage, conversionSourceFor, conversionTooShort, simplifyNewsletterHtml, convertNewsEmailToArticle, saveArticleToMediaSection };
