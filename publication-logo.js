// publication-logo.js — the logo shown for a publication or an emailed article
// (Listen queue rows, the mini-player, News's publication tiles and sidebar).
//
// The owner, 2026-12-08: the Star Tribune logo looked pixelated in Listen, and emails
// sent to Listen showed a small newspaper emoji instead of the sender's logo.
//
// - Every logo comes from the publication's own site icon through Google's
//   favicon service at 256px (it serves the largest icon the site publishes,
//   usually its 180px apple-touch-icon). It used to ask for 64px, which a 58px
//   queue tile on a 3× phone stretched about three times over.
// - The hand-drawn NYT "T" and Economist text tiles are gone; those papers get
//   their real site icons the same way.
// - If a site only has a small icon, `installLogoSharpness` notices once it
//   loads and shows it smaller, centred on a plain tile, instead of blowing it up.
// - An emailed article (publication "email") uses its sender's domain
//   (`senderDomain`, saved with new emails), or — for ones saved before that —
//   the paper its author / title names. Personal mailboxes (gmail.com …) have
//   no logo; those fall back to an envelope icon.

export const LOGO_SOURCE_SIZE = 256;
const LOGO_URL_MARK = "google.com/s2/favicons";

// Sites whose icon Google only has tiny. Checked 2026-12-10 from CI: Google's
// favicon service returns startribune.com at 24×24 (the site's own icon link is
// empty, "data:,"), while nytimes.com is 144 and economist.com 180. So the Star
// Tribune uses its iPhone app's icon from its App Store listing instead (app id
// 476107280, "The Minnesota Star Tribune"), at 256px. If Apple ever retires
// that address the image fails to load, and installLogoSharpness falls back to
// Google's icon rather than leaving the tile empty.
const LOGO_OVERRIDES = {
  "startribune.com": "https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/b0/9c/da/b09cda14-7cde-b93a-8395-8fab8cab4d00/mst-app-icon-0-0-1x_U007epad-0-1-sRGB-85-220.png/256x256bb.jpg",
};
const OVERRIDE_FALLBACK = new Map(Object.entries(LOGO_OVERRIDES).map(([d, u]) => [u, googleLogoUrl(d)]));

function googleLogoUrl(d) {
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(d)}&sz=${LOGO_SOURCE_SIZE}`;
}

/** The URL to try instead when a logo URL fails to load, or null. */
export function logoFallbackUrl(src) {
  return OVERRIDE_FALLBACK.get(String(src || "")) || null;
}

// Papers an older emailed article can be matched to by name.
const KNOWN_PAPERS = [
  { domain: "theathletic.com", re: /\bthe athletic\b/i },
  { domain: "nytimes.com", re: /\bnew york times\b|\bnyt\b|\bthe morning\b/i },
  { domain: "economist.com", re: /\beconomist\b|\bworld in brief\b/i },
  { domain: "startribune.com", re: /\bstar ?tribune\b|\bstrib\b/i },
  { domain: "barrons.com", re: /\bbarron'?s\b/i },
  { domain: "marketwatch.com", re: /\bmarketwatch\b/i },
  { domain: "wsj.com", re: /\bwall street journal\b|\bwsj\b/i },
];

// Mailbox providers: a sender there is a person, not a publication.
const PERSONAL_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "outlook.com", "hotmail.com",
  "live.com", "msn.com", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me",
  "protonmail.com", "gmx.com", "fastmail.com", "comcast.net",
]);

// Second-level labels used under a country code (bbc.co.uk, abc.net.au).
const SECOND_LEVEL = new Set(["co", "com", "net", "org", "gov", "ac", "edu"]);

/** "nl.email.nytimes.com" → "nytimes.com"; "news.bbc.co.uk" → "bbc.co.uk". */
export function registrableDomain(host) {
  const parts = String(host || "").trim().toLowerCase().replace(/\.$/, "").split(".").filter(Boolean);
  if (parts.length < 2) return null;
  const tld = parts[parts.length - 1];
  const sld = parts[parts.length - 2];
  const keep = parts.length >= 3 && tld.length === 2 && SECOND_LEVEL.has(sld) ? 3 : 2;
  return parts.slice(-keep).join(".");
}

/** The sender's domain from a From header ("NYT <nl@nytimes.com>"), or null. */
export function senderDomain(from) {
  const m = String(from || "").match(/@([a-z0-9.-]+\.[a-z]{2,})/i);
  return m ? registrableDomain(m[1]) : null;
}

/** The logo URL for a site's domain, or null. */
export function publicationLogoUrl(domain) {
  const d = registrableDomain(String(domain || "").replace(/^https?:\/\//i, "").split("/")[0]);
  if (!d) return null;
  return LOGO_OVERRIDES[d] || googleLogoUrl(d);
}

/** Which site's logo an emailed article should carry, or null for none. */
export function emailArticleLogoDomain(a) {
  if (!a) return null;
  const own = registrableDomain(a.senderDomain || "");
  if (own) return PERSONAL_MAIL_DOMAINS.has(own) ? null : own;
  const text = `${a.author || ""} ${a.title || ""}`;
  return KNOWN_PAPERS.find((p) => p.re.test(text))?.domain || null;
}

/** Is a loaded logo too small to fill its box without looking blocky? */
export function isLowResLogo(naturalWidth, boxWidth, dpr = 1) {
  if (!naturalWidth || !boxWidth) return false;
  return naturalWidth < boxWidth * Math.max(1, dpr) * 0.75;
}

/**
 * Watches every logo image app-wide (they're rendered from template strings in
 * many places) and marks one that is too small for its box with
 * `.logo-low-res`, which CSS shows smaller and centred rather than stretched.
 */
export function installLogoSharpness(doc = globalThis.document) {
  if (!doc || doc.__livLogoSharpness) return;
  doc.__livLogoSharpness = true;
  doc.addEventListener("load", (e) => {
    const img = e.target;
    if (!img || img.tagName !== "IMG" || !String(img.currentSrc || img.src || "").includes(LOGO_URL_MARK)) {
      if (img?.classList?.contains("logo-low-res")) img.classList.remove("logo-low-res");
      return;
    }
    const box = img.getBoundingClientRect().width || img.clientWidth || 0;
    const dpr = globalThis.devicePixelRatio || 1;
    img.classList.toggle("logo-low-res", isLowResLogo(img.naturalWidth, box, dpr));
  }, true);
  // A logo override that fails: swap to Google's icon. This capture listener runs
  // before the image's own onerror (which hides it), so show it again after that.
  doc.addEventListener("error", (e) => {
    const img = e.target;
    if (!img || img.tagName !== "IMG") return;
    const next = logoFallbackUrl(img.getAttribute("src"));
    if (!next) return;
    img.src = next;
    queueMicrotask(() => { img.style.display = ""; img.style.visibility = ""; img.hidden = false; });
  }, true);
}
