// Pictures for News stories whose feed carries none (owner, 2026-12-12: "News page
// should include images from news stories"). The Economist's and the Star
// Tribune's feeds have no images, so the hourly job reads a few of those stories'
// pages for their og:image and stores it on every copy of the story (one row per
// user, same id).
//
// Bounded (CLAUDE.md, egress): one small read per run (recent rows with no image
// yet), at most IMAGE_PAGE_CAP article pages, one PATCH per story. Each story is
// tried once: a page with no picture (or one that wouldn't load) gets image = ""
// so it isn't read again; null means "not tried yet".

const SUPABASE_URL = "https://noyocjcltrenwdovqrql.supabase.co";
const TABLE = `${SUPABASE_URL}/rest/v1/news_articles`;
const IMAGE_PAGE_CAP = 12;
const IMAGE_WINDOW_MS = 36 * 3_600_000;

const headers = (serviceKey, extra = {}) => ({ apikey: serviceKey, authorization: `Bearer ${serviceKey}`, accept: "application/json", "content-type": "application/json", ...extra });

function imageQuery({ nowMs = Date.now(), windowMs = IMAGE_WINDOW_MS } = {}) {
  const since = new Date(nowMs - windowMs).toISOString();
  return `image=is.null&discovered_at=gte.${encodeURIComponent(since)}&select=id,url&order=discovered_at.desc&limit=300`;
}

// Rows (any user) → one { id, url } per story, newest first, at most `cap`. Pure.
function pickStories(rows, cap = IMAGE_PAGE_CAP) {
  const seen = new Set();
  const out = [];
  for (const r of rows || []) {
    if (!r?.id || !/^https:\/\//i.test(r.url || "") || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push({ id: r.id, url: r.url });
    if (out.length >= cap) break;
  }
  return out;
}

// A page's picture, if it's a usable https address. Pure.
function usableImage(meta) {
  const img = String(meta?.image || "").trim();
  return /^https:\/\//i.test(img) && img.length <= 1000 ? img : "";
}

async function fillImages(serviceKey, { fetchImpl = fetch, fetchMeta, nowMs = Date.now(), cap = IMAGE_PAGE_CAP, deadlineMs = Infinity } = {}) {
  const res = await fetchImpl(`${TABLE}?${imageQuery({ nowMs })}`, { headers: headers(serviceKey) });
  if (!res.ok) throw new Error(`news_articles read failed (${res.status})`);
  const stories = pickStories(await res.json(), cap);
  if (!stories.length || Date.now() > deadlineMs - 7000) return { candidates: stories.length, pagesRead: 0, found: 0 };
  const metas = await Promise.all(stories.map((s) => fetchMeta(s.url).catch(() => ({}))));
  let found = 0, patched = 0;
  for (let i = 0; i < stories.length; i++) {
    if (Date.now() > deadlineMs) break;
    const image = usableImage(metas[i]);
    if (image) found++;
    // image=is.null in the filter: never overwrite a picture a feed has since given.
    const r = await fetchImpl(`${TABLE}?id=eq.${encodeURIComponent(stories[i].id)}&image=is.null`, {
      method: "PATCH",
      headers: headers(serviceKey, { prefer: "return=minimal" }),
      body: JSON.stringify({ image, updated_at: new Date().toISOString() })
    }).catch(() => null);
    if (r?.ok) patched++;
  }
  return { candidates: stories.length, pagesRead: stories.length, found, patched };
}

module.exports = { IMAGE_PAGE_CAP, imageQuery, pickStories, usableImage, fillImages };
