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

// LibriVox: free public-domain audiobooks (AUDIOBOOKS_DESIGN.md §3). Each book
// is a podcast feed (one chapter per item, chapter 1 first), so a result is
// shaped like a podcast show and is added the same way. The API matches a
// title only from its start (`title/^…`) and an author by last name, so both
// are asked and merged. It answers 404 when nothing matches — that's an empty
// list, not a failure. On the iPhone the request goes through the native HTTP
// layer; whether the web app's browser is allowed to read it (CORS) is
// unverified, and a refusal shows as "LibriVox unavailable".
const LIBRIVOX = "https://librivox.org/api/feed/audiobooks";

async function librivoxGet(path, fetchImpl) {
  const res = await (fetchImpl || fetch)(`${LIBRIVOX}/${path}`);
  if (res && res.status === 404) return [];
  if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : "?"}`);
  const data = await res.json();
  return Array.isArray(data?.books) ? data.books : [];
}

export function librivoxBookToShow(b) {
  if (!b || !b.id || !/^https:\/\/(www\.)?librivox\.org\/rss\/\d+$/i.test(String(b.url_rss || "").replace(/^http:/i, "https:"))) return null;
  const authors = (Array.isArray(b.authors) ? b.authors : [])
    .map((a) => [a?.first_name, a?.last_name].filter(Boolean).join(" ").trim()).filter(Boolean);
  const hours = Number(b.totaltimesecs) > 0 ? Math.round(Number(b.totaltimesecs) / 360) / 10 : 0;
  return {
    id: `librivox-${b.id}`,
    title: String(b.title || "").trim(),
    author: authors.slice(0, 2).join(", "),
    genre: ["Audiobook · LibriVox", hours ? `${hours} h` : ""].filter(Boolean).join(" · "),
    art: "",
    feedUrl: String(b.url_rss).replace(/^http:/i, "https:"),
    librivox: true,
  };
}

export async function searchLibrivox(query, { limit = 6, fetchImpl } = {}) {
  const q = String(query || "").trim();
  if (q.length < 2) return [];
  const lastWord = q.split(/\s+/).pop();
  const fields = "fields={id,title,authors,url_rss,totaltimesecs}&format=json";
  const [byTitle, byAuthor] = await Promise.allSettled([
    librivoxGet(`title/${encodeURIComponent("^" + q)}?limit=${limit}&${fields}`, fetchImpl),
    lastWord.length >= 3 ? librivoxGet(`author/${encodeURIComponent(lastWord)}?limit=${limit}&${fields}`, fetchImpl) : Promise.resolve([]),
  ]);
  if (byTitle.status === "rejected" && byAuthor.status === "rejected") throw byTitle.reason;
  const out = [];
  const seen = new Set();
  for (const r of [byTitle, byAuthor]) {
    if (r.status !== "fulfilled") continue;
    for (const b of r.value) {
      const show = librivoxBookToShow(b);
      if (!show || !show.title || seen.has(show.feedUrl)) continue;
      seen.add(show.feedUrl);
      out.push(show);
    }
  }
  return out.slice(0, limit);
}

// Settles within `ms` either way, so one slow source can't hold up the page.
export function withTimeout(promise, ms = 6000) {
  let t;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(t)),
    new Promise((_, reject) => { t = setTimeout(() => reject(new Error("timed out")), ms); }),
  ]);
}
