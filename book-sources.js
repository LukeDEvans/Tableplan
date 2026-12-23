// Where a book lives: Libby and Audible, connected the two ways that stay inside
// both services' terms (AUDIOBOOKS_DESIGN.md §7, the owner 2026-12-11):
//   1. share a book from the Libby or Audible app to Liv (the share sheet), and
//   2. import what the service itself exports: Libby's timeline export (a JSON
//      link), Audible's account data (a CSV file).
// Liv never signs in to either service or reads their pages — OverDrive's and
// Amazon's terms forbid automated extraction.
//
// A book (state.readingItems) carries `sources`: [{ service, id, url, at }],
// so its Open in Libby / Open in Audible button goes to the exact title.
//
// Pure: no DOM, no network.

// A small CSV reader (quotes, doubled quotes, CRLF). Kept here rather than
// borrowed from Finance so the two domains stay independent.
export function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const s = String(text || "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ""));
}

const str = (v) => (typeof v === "string" ? v.trim() : "");

// ── Links ────────────────────────────────────────────────────────────────────

const ASIN_RE = /^(B0[A-Z0-9]{8}|\d{9}[\dX])$/i;

/** A Libby or Audible link → { service, id, url }, else null. */
export function parseBookLink(raw) {
  let u;
  try { u = new URL(String(raw || "").trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const url = `https://${u.hostname}${u.pathname}`;
  if (host === "libbyapp.com" || host.endsWith(".libbyapp.com")) {
    // share.libbyapp.com/title/1234567 · libbyapp.com/library/<key>/…/1234567
    const m = /\/title\/(\d{3,12})(?:\/|$)/.exec(u.pathname) || /\/(\d{3,12})\/?$/.exec(u.pathname);
    return { service: "libby", id: m ? m[1] : "", url };
  }
  if (/^audible\.[a-z.]{2,8}$/.test(host)) {
    // audible.com/pd/<Title-Slug>/<ASIN> · audible.com/pd/<ASIN>
    const seg = u.pathname.split("/").filter(Boolean);
    const asin = seg.reverse().find((s) => ASIN_RE.test(s)) || u.searchParams.get("asin") || "";
    return { service: "audible", id: asin.toUpperCase(), url };
  }
  if (host === "adbl.co") return { service: "audible", id: "", url };
  return null;
}

/** The first Libby or Audible link in some shared text. */
export function findBookLink(text) {
  for (const m of String(text || "").matchAll(/https?:\/\/[^\s<>"')]+/g)) {
    const link = parseBookLink(m[0].replace(/[.,;!?]+$/, ""));
    if (link) return link;
  }
  return null;
}

// Title (and author) from what a share sheet hands over: the shared text
// ("Check out Piranesi by Susanna Clarke on Libby!") or a page title
// ("Piranesi Audiobook | Susanna Clarke | Audible.com").
export function titleFromShare(text, pageTitle = "") {
  const clean = (s) => str(s)
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\s*[|·–—-]\s*(Audible(\.[a-z.]+)?|Libby|OverDrive)\b.*$/i, "")
    .replace(/\b(audiobook|ebook)\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  const shared = str(text).replace(/https?:\/\/\S+/g, "").trim();
  let m = /(?:check out|listening to|reading|borrowed|i'?m listening to)\s+[“"']?(.+?)[”"']?\s+by\s+(.+?)(?:\s+(?:on|in|from|with)\s+(?:Libby|Audible|the Libby app)\b.*)?[.!]?$/i.exec(shared);
  if (m) return { title: clean(m[1]), author: clean(m[2]) };
  const page = str(pageTitle);
  if (page) {
    const parts = page.split(/\s+[|]\s+/).map(clean).filter(Boolean);
    if (parts.length >= 2 && !/audible|libby/i.test(parts[1])) return { title: parts[0], author: parts[1] };
    m = /^(.+?)\s+by\s+(.+)$/i.exec(clean(page));
    if (m) return { title: clean(m[1]), author: clean(m[2]) };
    if (parts[0]) return { title: parts[0], author: "" };
  }
  m = /^[“"']?(.+?)[”"']?\s+by\s+(.+?)[.!]?$/i.exec(shared);
  if (m && m[1].length <= 200) return { title: clean(m[1]), author: clean(m[2]) };
  return { title: clean(shared.split("\n")[0]).slice(0, 200), author: "" };
}

// ── Sources on a book ────────────────────────────────────────────────────────

export function normalizeBookSources(raw) {
  const out = [];
  for (const s of Array.isArray(raw) ? raw : []) {
    const service = s?.service === "libby" || s?.service === "audible" ? s.service : null;
    if (!service) continue;
    const link = parseBookLink(s.url);
    const url = link && link.service === service ? link.url : "";
    const id = str(s.id).slice(0, 20);
    if (!url && !id) continue;
    const entry = { service, id, url };
    if (s.at) entry.at = str(s.at);
    if (s.dueAt) entry.dueAt = str(s.dueAt);
    out.push(entry);
  }
  // One entry per service: the last one given wins.
  const byService = new Map(out.map((e) => [e.service, e]));
  return [...byService.values()];
}

export function bookSource(item, service) {
  return (Array.isArray(item?.sources) ? item.sources : []).find((s) => s.service === service) || null;
}

/** What book-links.js needs for the exact title, from a book's sources. */
export function handoffFields(item) {
  const a = bookSource(item, "audible");
  const l = bookSource(item, "libby");
  return {
    title: item?.title || "",
    authors: item?.authors || [],
    audibleAsin: a?.id || "",
    audibleUrl: a && !a.id ? a.url : "",
    libbyId: l?.id || "",
    libbyUrl: l && !l.id ? l.url : "",
  };
}

// ── Exports from the services ────────────────────────────────────────────────

/** Is this a Libby timeline export link (Export Timeline › Data)? */
export function isLibbyTimelineUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    return u.protocol === "https:" && /(^|\.)libbyapp\.com$/i.test(u.hostname) && /\.json$/i.test(u.pathname);
  } catch { return false; }
}

/**
 * Libby's timeline export (JSON) → one entry per title, newest activity first.
 * Each entry: { title, author, isbn, cover, format, libbyId, url, lastActivity, lastAt }.
 * The timeline holds returned and expired loans and holds — not what's out now.
 */
export function parseLibbyTimeline(json) {
  const rows = Array.isArray(json?.timeline) ? json.timeline : Array.isArray(json) ? json : [];
  const byKey = new Map();
  for (const r of rows) {
    const title = str(r?.title?.text ?? r?.title);
    if (!title) continue;
    const author = str(r?.author);
    const link = parseBookLink(r?.title?.url);
    const libbyId = str(r?.title?.titleId) || (link?.service === "libby" ? link.id : "");
    const key = libbyId || `${title.toLowerCase()}|${author.toLowerCase()}`;
    const at = Number.isFinite(Number(r?.timestamp)) ? new Date(Number(r.timestamp)).toISOString() : str(r?.timestamp);
    const prev = byKey.get(key);
    if (prev && prev.lastAt >= at) continue;
    const fmt = str(r?.cover?.format).toLowerCase();
    byKey.set(key, {
      title,
      author,
      isbn: str(r?.isbn),
      cover: /^https:\/\//.test(str(r?.cover?.url)) ? str(r.cover.url) : "",
      format: fmt.includes("audio") ? "audiobook" : fmt.includes("book") ? "ebook" : null,
      libbyId,
      url: link?.service === "libby" ? link.url : libbyId ? `https://share.libbyapp.com/title/${libbyId}` : "",
      lastActivity: str(r?.activity),
      lastAt: at,
    });
  }
  return [...byKey.values()].sort((a, b) => (b.lastAt || "").localeCompare(a.lastAt || ""));
}

// Column names Audible / Amazon data files might use. The exact file is unknown
// until the owner's export arrives, so the header is matched loosely.
const AUDIBLE_COLS = {
  title: ["title", "product name", "product title", "book title", "name"],
  author: ["author", "authors", "author(s)", "author name"],
  asin: ["asin", "product asin", "product id", "productid"],
  finished: ["is finished", "isfinished", "finished", "listening status", "status"],
};
const findCol = (header, names) => header.findIndex((h) => names.includes(h.trim().toLowerCase()));

/** An Audible library file (CSV) → [{ title, author, asin, finished }]. */
export function parseAudibleLibraryCsv(text) {
  const rows = parseCsvRows(String(text || "").replace(/^﻿/, ""));
  if (rows.length < 2) return [];
  const header = rows[0].map(String);
  const col = Object.fromEntries(Object.entries(AUDIBLE_COLS).map(([k, names]) => [k, findCol(header, names)]));
  if (col.title < 0) return [];
  const out = [];
  const seen = new Set();
  for (const r of rows.slice(1)) {
    const title = str(r[col.title]);
    if (!title) continue;
    const asin = col.asin >= 0 && ASIN_RE.test(str(r[col.asin])) ? str(r[col.asin]).toUpperCase() : "";
    const key = asin || title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const fin = col.finished >= 0 ? str(r[col.finished]).toLowerCase() : "";
    out.push({ title, author: col.author >= 0 ? str(r[col.author]).split(/\s*[,;]\s*/)[0] : "", asin, finished: ["true", "yes", "finished", "1"].includes(fin) });
  }
  return out;
}

// ── Merging into Books ───────────────────────────────────────────────────────

const normTitle = (s) => str(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\b(a|an|the)\b/g, "").replace(/\s+/g, " ").trim();

/**
 * Add or update a book from a share or an import. Matches an existing book by
 * the same source id, else by title (+ first author when both have one).
 * Returns { items, item, added }. Never lowers a status (a finished book stays
 * finished) and never overwrites a cover or author that's already there.
 *   incoming: { title, author, cover, format, status, readDate, source: { service, id, url, at, dueAt } }
 */
export function upsertBook(items, incoming, { createId, now = new Date().toISOString() } = {}) {
  const list = Array.isArray(items) ? items : [];
  const src = normalizeBookSources([incoming.source])[0] || null;
  const t = normTitle(incoming.title);
  const author = str(incoming.author);
  let item = src?.id ? list.find((i) => bookSource(i, src.service)?.id === src.id) : null;
  if (!item && t) {
    item = list.find((i) => normTitle(i.title) === t
      && (!author || !i.authors?.length || normTitle(i.authors[0]) === normTitle(author)));
  }
  const rank = { want: 0, reading: 1, read: 2 };
  if (item) {
    const next = { ...item };
    if (src) next.sources = normalizeBookSources([...(item.sources || []), { ...src, at: src.at || now }]);
    if (!next.coverUrl && incoming.cover) next.coverUrl = incoming.cover;
    if (!next.authors?.length && author) next.authors = [author];
    if (!next.format && incoming.format) next.format = incoming.format;
    if (incoming.status && rank[incoming.status] > rank[next.status || "want"]) {
      next.status = incoming.status;
      if (incoming.status === "read" && incoming.readDate && !next.readDate) next.readDate = incoming.readDate;
    }
    return { items: list.map((i) => (i === item ? next : i)), item: next, added: false };
  }
  if (!str(incoming.title)) return { items: list, item: null, added: false };
  const fresh = {
    id: createId ? createId("read") : `read-${Date.now().toString(36)}`,
    title: str(incoming.title).slice(0, 300),
    authors: author ? [author] : [],
    status: rank[incoming.status] != null ? incoming.status : "want",
    googleBooksId: null,
    coverUrl: incoming.cover || null,
    year: null,
    pageCount: null,
    overview: null,
    format: incoming.format || null,
    readDate: incoming.status === "read" ? (incoming.readDate || null) : null,
    rating: null,
    readNotes: null,
    categories: [],
    sources: src ? [{ ...src, at: src.at || now }] : [],
    createdAt: now,
  };
  return { items: [...list, fresh], item: fresh, added: true };
}

/** Which Books tab a book shows under. Libby: books with a Libby source. Audible: an Audible source, or an audiobook not from Libby. */
export function bookOnService(item, service) {
  if (bookSource(item, service)) return true;
  if (service === "audible") return item?.format === "audiobook" && !bookSource(item, "libby");
  return false;
}
