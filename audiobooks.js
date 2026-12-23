// Audiobooks the owner owns as DRM-free files (Libro.fm, Downpour) — AUDIOBOOKS_DESIGN.md §4.
//
// The files live only on the iPhone (LivAudiobooksPlugin.swift keeps them in the
// app's Application Support folder, which the iPhone backup includes — the owner,
// 2026-12-10). This module is the pure model the page uses:
//   • a book = { id, title, author, narrator, cover, files: [{ url, name, duration }],
//                chapters: [{ title, start, fileIndex }], duration, addedAt }
//     An M4B is one file with chapter marks; an MP3 book is one file per chapter.
//   • each file plays as an "episode" on the native player, so the queue, the
//     lock screen, the mini-player and resume (state.podcastProgress, keyed by the
//     episode id) all work as they do for podcasts. Episode ids: "ab:<book>:<file>".
//
// Pure: no DOM, no plugin calls.

export const AUDIOBOOK_PREFIX = "ab:";

const str = (v) => (typeof v === "string" ? v.trim() : "");
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

export function normalizeAudiobook(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = str(raw.id);
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) return null;
  const files = (Array.isArray(raw.files) ? raw.files : [])
    .map((f) => ({ url: str(f?.url), name: str(f?.name), duration: num(f?.duration) }))
    .filter((f) => /^file:\/\//i.test(f.url));
  if (!files.length) return null;
  let chapters = (Array.isArray(raw.chapters) ? raw.chapters : [])
    .map((c) => ({ title: str(c?.title), start: Math.max(0, Number(c?.start) || 0), fileIndex: Math.max(0, Math.floor(Number(c?.fileIndex) || 0)) }))
    .filter((c) => c.fileIndex < files.length)
    .sort((a, b) => a.fileIndex - b.fileIndex || a.start - b.start);
  // No chapter marks: one chapter per file, named from its tags or file name.
  if (!chapters.length) chapters = files.map((f, i) => ({ title: fileTitle(f.name, i, files.length), start: 0, fileIndex: i }));
  chapters = chapters.map((c, i) => ({ ...c, title: c.title || `Chapter ${i + 1}` }));
  return {
    id,
    title: str(raw.title) || fileTitle(files[0].name, 0, 1) || "Audiobook",
    author: str(raw.author),
    narrator: str(raw.narrator),
    cover: str(raw.cover),
    files,
    chapters,
    duration: num(raw.duration) || files.reduce((s, f) => s + f.duration, 0),
    addedAt: str(raw.addedAt),
  };
}

// "03 - The Dinner Party.mp3" → "The Dinner Party"; a bare number → "Chapter 3".
export function fileTitle(name, index = 0, count = 1) {
  const base = str(name).replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[_]+/g, " ").trim();
  const stripped = base.replace(/^(track|part|chapter|disc)?\s*\d{1,4}\s*(of\s*\d+)?\s*(?:[-.:)\s]\s*|$)/i, "").trim();
  if (stripped && !/^\d+$/.test(stripped)) return stripped;
  if (count > 1) return `Chapter ${index + 1}`;
  return base;
}

// Track order for an MP3 book: natural order of the file names ("2" before "10").
export function sortTrackNames(names) {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  return [...names].sort((a, b) => collator.compare(String(a), String(b)));
}

export function audiobookEpisodeId(bookId, fileIndex) {
  return `${AUDIOBOOK_PREFIX}${bookId}:${fileIndex}`;
}

export function parseAudiobookEpisodeId(id) {
  const m = /^ab:([A-Za-z0-9_-]{4,64}):(\d{1,4})$/.exec(String(id || ""));
  return m ? { bookId: m[1], fileIndex: Number(m[2]) } : null;
}

// The show + episode pair the podcast player code expects, for one file.
export function audiobookEpisode(book, fileIndex) {
  const f = book?.files?.[fileIndex];
  if (!f) return null;
  const many = book.files.length > 1;
  const chapter = many ? book.chapters.find((c) => c.fileIndex === fileIndex) : null;
  return {
    show: { id: `${AUDIOBOOK_PREFIX}${book.id}`, title: book.title, art: book.cover || "", audiobook: true, episodes: [] },
    episode: {
      id: audiobookEpisodeId(book.id, fileIndex),
      title: many ? (chapter?.title || `Chapter ${fileIndex + 1}`) : book.title,
      audioUrl: f.url,
      duration: f.duration || (many ? 0 : book.duration),
      art: book.cover || "",
      pubDate: "",
      audiobookId: book.id,
    },
  };
}

// Find an audiobook episode across the device's books (findPodcastEpisode's hook).
export function findAudiobookEpisode(books, episodeId) {
  const p = parseAudiobookEpisodeId(episodeId);
  if (!p) return null;
  const book = (books || []).find((b) => b.id === p.bookId);
  return book ? audiobookEpisode(book, p.fileIndex) : null;
}

// The next files of the same book, for the native player's look-ahead.
export function nextAudiobookEpisodes(books, episodeId, n = 5) {
  const p = parseAudiobookEpisodeId(episodeId);
  const book = p && (books || []).find((b) => b.id === p.bookId);
  if (!book) return null;
  const out = [];
  for (let i = p.fileIndex + 1; i < book.files.length && out.length < n; i++) out.push(audiobookEpisode(book, i));
  return out;
}

// Where to pick the book up: the first file not finished, at its saved spot.
// progress = state.podcastProgress ({ [episodeId]: { position, duration, played } }).
export function audiobookResume(book, progress = {}) {
  if (!book) return null;
  for (let i = 0; i < book.files.length; i++) {
    const p = progress[audiobookEpisodeId(book.id, i)] || {};
    if (!p.played) return { fileIndex: i, position: Math.max(0, Number(p.position) || 0) };
  }
  return { fileIndex: 0, position: 0, finished: true };
}

// How far through the book, 0…1 (files before the current one count as done).
export function audiobookFraction(book, progress = {}) {
  if (!book || !book.duration) return 0;
  let done = 0;
  for (let i = 0; i < book.files.length; i++) {
    const f = book.files[i];
    const p = progress[audiobookEpisodeId(book.id, i)] || {};
    const len = f.duration || (book.files.length === 1 ? book.duration : 0);
    done += p.played ? len : Math.min(len, Math.max(0, Number(p.position) || 0));
  }
  return Math.max(0, Math.min(1, done / book.duration));
}

// The chapter playing at `position` seconds into file `fileIndex`.
export function chapterIndexAt(book, fileIndex, position) {
  if (!book) return -1;
  let found = -1;
  book.chapters.forEach((c, i) => {
    if (c.fileIndex < fileIndex || (c.fileIndex === fileIndex && c.start <= position + 0.5)) found = i;
  });
  return found;
}

export function formatHours(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
}
