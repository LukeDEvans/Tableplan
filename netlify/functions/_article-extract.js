// _article-extract.js — pure, deterministic server-side article extraction.
//
// Moved verbatim from fetch-article.js so the extraction is reusable and
// fixture-testable, independent of Netlify request handling, auth, and HTTP
// formatting. Behavior is intentionally unchanged.
//
// This is the SERVER path (fetched HTML). The Chrome extension keeps its own
// rendered-DOM extractor for logged-in/JS-rendered pages — unifying the two is a
// later phase (see CONTENT_IMPORT.md), NOT part of this change.
//
// Deterministic order (no AI):
//   1. metadata (og:title / author / published_time / JSON-LD fields)
//   2. JSON-LD articleBody
//   3. __NEXT_DATA__ paragraph walker (Next.js apps)
//   4. semantic-HTML block extraction
//
// extractArticleFromHtml(html, publication, { photos, baseUrl }) → { title, author, date, text }
//
// photos (owner, 2026-12-13 — articles opened from an email showed no photos):
// the reader also gets the article's pictures as <figure><img>, in place among
// the paragraphs when the semantic-HTML path found them, else the page's lead
// picture (og:image) on top. Text-free markup, so the spoken text is unchanged.
// Off unless asked for (fetch-article asks; the Dutch reader and imports don't).

function extractArticleFromHtml(html, publication, { photos = false, baseUrl = "" } = {}) {
  const title = extractFirstMatch(html, [
    /property="og:title"\s+content="([^"]+)"/i,
    /content="([^"]+)"\s+property="og:title"/i,
    /name="title"\s+content="([^"]+)"/i,
    /<title>([^<|]+)/i
  ]);

  const author = extractFirstMatch(html, [
    /name="author"\s+content="([^"]+)"/i,
    /content="([^"]+)"\s+name="author"/i,
    /"author"\s*:\s*\{\s*"(?:@type|type)"[^}]*"name"\s*:\s*"([^"]+)"/i,
    /"author"\s*:\s*"([^"]+)"/i,
    /property="article:author"\s+content="([^"]+)"/i
  ]);

  const date = extractFirstMatch(html, [
    /property="article:published_time"\s+content="([^"]+)"/i,
    /content="([^"]+)"\s+property="article:published_time"/i,
    /"datePublished"\s*:\s*"([^"]+)"/i,
    /name="date"\s+content="([^"]+)"/i,
    /"publishDate"\s*:\s*"([^"]+)"/i
  ]);

  // Strategy 1: JSON-LD articleBody (most reliable for many publications)
  let text = extractFromJsonLd(html);
  // Strategy 2: __NEXT_DATA__ paragraph walker (Next.js apps: NYT, etc.)
  if (!text) text = extractFromNextData(html);
  // Strategy 3: Generic semantic HTML extraction
  let inlinePhotos = false;
  if (!text) {
    text = extractFromSemanticHtml(html, photos ? { baseUrl } : null);
    inlinePhotos = !!text && /<img\b/i.test(text);
  }
  if (photos && text && !inlinePhotos) {
    const lead = photoUrlFrom(extractFirstMatch(html, [
      /property="og:image(?::secure_url)?"\s+content="([^"]+)"/i,
      /content="([^"]+)"\s+property="og:image(?::secure_url)?"/i,
      /name="twitter:image"\s+content="([^"]+)"/i,
      /content="([^"]+)"\s+name="twitter:image"/i
    ]), baseUrl);
    if (lead) text = photoFigure(lead, "") + "\n" + text;
  }

  return {
    title: decodeEntities(title?.trim() || null),
    author: decodeEntities(author?.trim() || null),
    date: date?.trim() || null,
    text
  };
}

// ── Strategy 1: JSON-LD ──────────────────────────────────────────────────────
function extractFromJsonLd(html) {
  const re = /<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    try {
      const schema = JSON.parse(m[1]);
      const items = Array.isArray(schema) ? schema : [schema];
      for (const item of items) {
        const body = item.articleBody || item.text || item.description;
        if (typeof body === "string" && body.length > 300) {
          const paras = body
            .split(/\n{2,}/)
            .map(p => p.replace(/\n/g, " ").trim())
            .filter(p => p.length > 30);
          if (paras.length >= 3) return paras.map(p => `<p>${escHtml(p)}</p>`).join("\n");
        }
      }
    } catch { /* malformed JSON-LD */ }
  }
  return null;
}

// ── Strategy 2: __NEXT_DATA__ walker ─────────────────────────────────────────
function extractFromNextData(html) {
  const m = html.match(/<script[^>]+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return null;
  try {
    const data = JSON.parse(m[1]);
    const blocks = [];
    walkNextDataNode(data, blocks, 0);
    if (blocks.length >= 3) {
      return blocks.map(b => b.type === "h" ? `<h3>${escHtml(b.text)}</h3>` : `<p>${escHtml(b.text)}</p>`).join("\n");
    }
  } catch { /* malformed JSON */ }
  return null;
}

function walkNextDataNode(node, blocks, depth) {
  if (depth > 30 || !node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) walkNextDataNode(child, blocks, depth + 1);
    return;
  }
  const typeName = (typeof node.__typename === "string" ? node.__typename : "").toLowerCase();

  if (typeName.includes("paragraph") || typeName === "bodyparagraph") {
    const text = extractTextFromNode(node);
    if (text && text.length > 15) { blocks.push({ type: "p", text }); return; }
  }
  if (typeName.includes("heading") && !typeName.includes("image")) {
    const text = extractTextFromNode(node);
    if (text) { blocks.push({ type: "h", text }); return; }
  }
  if (
    typeof node.text === "string" &&
    node.text.length > 80 &&
    !/^https?:\/\//.test(node.text) &&
    !node.url && !node.src && !node.href
  ) {
    blocks.push({ type: "p", text: node.text.trim() });
  }

  for (const val of Object.values(node)) {
    if (val && typeof val === "object") walkNextDataNode(val, blocks, depth + 1);
  }
}

function extractTextFromNode(node) {
  if (typeof node.text === "string") return node.text.trim();
  if (Array.isArray(node.textNodes)) return node.textNodes.map(n => String(n.text || "")).join("").trim();
  if (Array.isArray(node.content)) {
    return node.content.map(n => {
      if (typeof n.text === "string") return n.text;
      if (Array.isArray(n.textNodes)) return n.textNodes.map(x => x.text || "").join("");
      return "";
    }).join("").trim();
  }
  return "";
}

// ── Strategy 3: Semantic HTML ─────────────────────────────────────────────────
function extractFromSemanticHtml(html, photoOpts = null) {
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<nav[\s\S]*?<\/nav>/gi, "")
    .replace(/<header[\s\S]*?<\/header>/gi, "")
    .replace(/<footer[\s\S]*?<\/footer>/gi, "")
    .replace(/<aside[\s\S]*?<\/aside>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");

  const CONTENT_RE = [
    /<article[^>]*>([\s\S]*?)<\/article>/i,
    /<main[^>]*>([\s\S]*?)<\/main>/i,
    /<div[^>]+class="[^"]*(?:article[-_]body|article[-_]content|story[-_]body|post[-_]body|entry[-_]content|content[-_]body)[^"]*"[^>]*>([\s\S]*?)<\/div>/i,
    /<div[^>]+itemprop="articleBody"[^>]*>([\s\S]*?)<\/div>/i
  ];

  let contentHtml = stripped;
  for (const re of CONTENT_RE) {
    const match = stripped.match(re);
    if (match) { contentHtml = match[1]; break; }
  }

  const blocks = [];
  let textBlocks = 0;
  const photoSeen = new Set();
  const addPhotos = (fragment) => {
    if (!photoOpts) return;
    for (const tagHtml of fragment.match(/<img\b[^>]*>/gi) || []) {
      if (photoSeen.size >= 8) return;
      const url = photoFromImgTag(tagHtml, photoOpts.baseUrl);
      if (!url || photoSeen.has(url)) continue;
      photoSeen.add(url);
      blocks.push(photoFigure(url, decodeEntities(attrOf(tagHtml, "alt") || "")));
    }
  };
  const BLOCK_RE = photoOpts
    ? /<(p|h[2-4]|blockquote)[^>]*>([\s\S]*?)<\/\1>|<img\b[^>]*>/gi
    : /<(p|h[2-4]|blockquote)[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = BLOCK_RE.exec(contentHtml)) !== null) {
    if (!m[1]) { addPhotos(m[0]); continue; }
    addPhotos(m[2]);
    const tag = m[1].toLowerCase();
    const inner = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const text = decodeEntities(inner);
    if (text.length < 40) continue;
    if (/^(?:subscribe|sign in|log in|advertisement|share|follow|newsletter|cookies|more from)/i.test(text)) continue;
    if (tag === "p") blocks.push(`<p>${escHtml(text)}</p>`);
    else if (tag === "blockquote") blocks.push(`<blockquote><p>${escHtml(text)}</p></blockquote>`);
    else blocks.push(`<h3>${escHtml(text)}</h3>`);
    textBlocks++;
  }

  if (textBlocks < 3) return null;
  return blocks.join("\n");
}

// ── Photos ────────────────────────────────────────────────────────────────────
const PHOTO_SKIP_RE = /logo|icon|avatar|sprite|badge|byline|author|headshot|promo|newsletter|advert|\bads?\b|sponsor|tracking|pixel|placeholder|spacer|blank/i;

function attrOf(tagHtml, name) {
  const m = tagHtml.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
  return m ? (m[1] ?? m[2] ?? "") : "";
}

// An https, non-SVG picture address (resolved against the page), else "".
function photoUrlFrom(raw, baseUrl) {
  let u = decodeEntities(String(raw || "").trim());
  if (!u || /^data:/i.test(u)) return "";
  try { u = new URL(u, baseUrl || undefined).href; } catch { return ""; }
  if (!/^https:\/\//i.test(u) || /\.svg(?:[?#]|$)/i.test(u) || u.length > 1000) return "";
  return u;
}

// The best address an <img> tag offers (widest srcset entry, then lazy-load
// attributes, then src), or "" when it looks like a logo, icon or tracker.
function photoFromImgTag(tagHtml, baseUrl) {
  if (PHOTO_SKIP_RE.test(`${attrOf(tagHtml, "class")} ${attrOf(tagHtml, "src")}`)) return "";
  const w = parseInt(attrOf(tagHtml, "width"), 10);
  const h = parseInt(attrOf(tagHtml, "height"), 10);
  if ((w && w < 200) || (h && h < 120)) return "";
  const cands = [];
  for (const set of [attrOf(tagHtml, "srcset"), attrOf(tagHtml, "data-srcset")]) {
    for (const part of decodeEntities(set || "").split(/,\s+(?=\S)/)) {
      const [u, size] = part.trim().split(/\s+/);
      if (u) cands.push({ u, w: parseInt(size, 10) || 0 });
    }
  }
  cands.sort((a, b) => b.w - a.w);
  const list = [...cands.map((c) => c.u), attrOf(tagHtml, "data-src"), attrOf(tagHtml, "data-original"), attrOf(tagHtml, "data-lazy-src"), attrOf(tagHtml, "src")];
  for (const raw of list) {
    const u = photoUrlFrom(raw, baseUrl);
    if (u) return u;
  }
  return "";
}

function photoFigure(url, alt) {
  return `<figure class="article-photo"><img src="${escHtml(url)}" alt="${escHtml(String(alt || "").slice(0, 300))}"></figure>`;
}

// ── Utilities ─────────────────────────────────────────────────────────────────
function extractFirstMatch(html, patterns) {
  for (const re of patterns) {
    const m = html.match(re);
    if (m?.[1]?.trim()) return m[1];
  }
  return null;
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function decodeEntities(str) {
  if (!str) return str;
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/\s+/g, " ")
    .trim();
}

module.exports = {
  extractArticleFromHtml,
  extractFromJsonLd,
  extractFromNextData,
  extractFromSemanticHtml,
  decodeEntities,
  escHtml,
  photoFromImgTag,
};
