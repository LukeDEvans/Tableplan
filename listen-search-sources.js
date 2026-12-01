// listen-search-sources.js — the non-music catalogs Listen's one search bar asks
// (LISTEN_SEARCH_DESIGN.md §5): podcast shows and episodes (the iTunes Search
// API, which the Podcasts tab's search used) and books (Open Library, which the
// Books tab's search used). Radio stations come from the radio registry and music
// from the music providers, both in app.js. Every call goes straight from the
// device to a free, keyless service: no Supabase or Netlify traffic.
//
// `fetchImpl` is injectable for tests; each function throws on a failed request
// so the caller can say which source was unavailable.

const ITUNES = "https://itunes.apple.com/search";

async function getJson(url, fetchImpl) {
  const res = await (fetchImpl || fetch)(url);
  if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : "?"}`);
  return res.json();
}

export async function searchPodcastShows(query, { limit = 8, fetchImpl } = {}) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await getJson(`${ITUNES}?term=${encodeURIComponent(q)}&entity=podcast&limit=${limit}`, fetchImpl);
  return (data.results || []).filter((r) => r && r.feedUrl).map((r) => ({
    id: `itunes-show-${r.collectionId || r.trackId}`,
    title: r.collectionName || r.trackName || "",
    author: r.artistName || "",
    genre: r.primaryGenreName || "",
    art: (r.artworkUrl600 || r.artworkUrl100 || "").replace("100x100", "300x300"),
    feedUrl: r.feedUrl,
  }));
}

// Episodes from any show (not only ones you follow); played from their audio
// link like any other episode.
export async function searchPodcastEpisodes(query, { limit = 8, fetchImpl } = {}) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await getJson(`${ITUNES}?term=${encodeURIComponent(q)}&media=podcast&entity=podcastEpisode&limit=${limit}`, fetchImpl);
  return (data.results || []).filter((r) => r && (r.episodeUrl || r.previewUrl)).map((r) => ({
    id: `itunes-ep-${r.trackId}`,
    title: r.trackName || "",
    showTitle: r.collectionName || "",
    pubDate: r.releaseDate || "",
    duration: r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : 0,
    description: r.description || r.shortDescription || "",
    audioUrl: r.episodeUrl || r.previewUrl || "",
    art: r.artworkUrl600 || r.artworkUrl100 || "",
  }));
}

export async function searchBooks(query, { limit = 8, fetchImpl } = {}) {
  const q = String(query || "").trim();
  if (!q) return [];
  const fields = "key,title,author_name,first_publish_year,number_of_pages_median,cover_i";
  const data = await getJson(`https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=${limit}&fields=${fields}`, fetchImpl);
  return (data.docs || []).filter((d) => d && d.title).map((d) => ({
    olKey: d.key || null,
    title: d.title,
    authors: (d.author_name || []).slice(0, 3),
    year: d.first_publish_year ? String(d.first_publish_year) : "",
    cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : null,
    pageCount: d.number_of_pages_median || null,
    overview: null,
  }));
}

// Settles within `ms` either way, so one slow source can't hold up the page.
export function withTimeout(promise, ms = 6000) {
  let t;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(t)),
    new Promise((_, reject) => { t = setTimeout(() => reject(new Error("timed out")), ms); }),
  ]);
}
