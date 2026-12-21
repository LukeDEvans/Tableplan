const { getUserIdFromToken, getUserGroupId, updateSection } = require("./_state-sections.js");
const { canonicalizeUrl } = require("./_import-url.js");
const { savedArticleKey } = require("./_news-article-key.js");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return cors(json(200, {}));
  if (event.httpMethod !== "POST") return cors(json(405, { error: "Method not allowed" }));

  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  const authHeader = event.headers.authorization || event.headers.Authorization || "";
  const accessToken = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!accessToken) return cors(json(401, { error: "Not authenticated." }));

  const userId = await getUserIdFromToken(accessToken, serviceKey);
  if (!userId) return cors(json(401, { error: "Invalid session." }));

  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return cors(json(400, { error: "Invalid JSON" })); }

  const { url, title, publication, text, author, date } = body;
  if (!url) return cors(json(400, { error: "url is required" }));

  const groupId = await getUserGroupId(serviceKey, userId);
  if (!groupId) return cors(json(404, { error: "User group not found." }));

  const id = crypto.randomUUID();
  let alreadySaved = false;
  let existingId = null;

  try {
    const canon = canonicalizeUrl(url);
    await updateSection(serviceKey, `u-${userId}`, "media", (state) => {
      const articles = Array.isArray(state.savedArticles) ? state.savedArticles : [];
      // One copy per article, whatever tracking tags the link carries.
      const key = savedArticleKey(url);
      const existing = articles.find((a) => a.url && savedArticleKey(a.url) === key);
      if (existing) {
        alreadySaved = true;
        existingId = existing.id;
        // Fill in a body the saved copy is missing (a news card whose server fetch hit
        // the paywall), or one that's only a teaser — never over a body already kept
        // in the reading-content store (bodyRef). ISSUES 2026-10-01.
        const had = typeof existing.text === "string" ? existing.text.trim() : "";
        const got = typeof text === "string" ? text.trim() : "";
        if (!got || existing.bodyRef || (had && got.length < had.length * 2)) return null;
        return {
          ...state,
          savedArticles: articles.map((a) => (a === existing ? {
            ...a, text: got, author: a.author || author || null, date: a.date || date || null,
            title: a.title && a.title !== a.url ? a.title : (title || a.title),
          } : a)),
        };
      }
      return {
        ...state,
        savedArticles: [...articles, {
          id,
          url,
          canonicalUrl: canon,
          title: title || url,
          publication: publication || detectPublication(url),
          savedAt: new Date().toISOString(),
          author: author || null,
          date: date || null,
          text: text || null
        }]
      };
    });
  } catch (err) {
    return cors(json(500, { error: "Could not save the article: " + err.message }));
  }

  return cors(json(200, { ok: true, already_saved: alreadySaved, id: alreadySaved ? existingId : id }));
};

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
  } catch { /* ignore */ }
  return "other";
}

function json(statusCode, body) {
  return { statusCode, headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" }, body: JSON.stringify(body) };
}

function cors(response) {
  return {
    ...response,
    headers: { ...(response.headers || {}), "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, authorization" }
  };
}
