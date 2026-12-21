// "The same article" for the functions that save one: the server's copy of
// news-saved-dupes.js savedArticleKey (test/news-saved-dupes.test.js checks they
// agree). A known paper's article is its host and path; anything else is canonicalizeUrl.
const { NEWS_LINK_SOURCES, canonicalizeArticleUrl } = require("./_news-links.js");
const { canonicalizeUrl } = require("./_import-url.js");

function savedArticleKey(url) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  const paper = NEWS_LINK_SOURCES.some((s) => s.articleRe.test(raw));
  return (paper && canonicalizeArticleUrl(raw)?.key) || canonicalizeUrl(raw);
}
module.exports = { savedArticleKey };
