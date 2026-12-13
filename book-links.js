// Open a book in Audible or Libby (AUDIOBOOKS_DESIGN.md §2) — the same
// hand-off Watch uses for streaming apps (link-out.js): on the iPhone the
// service's own app opens on the book when it's installed; otherwise the
// website. Liv never plays an Audible or Libby book itself (§0: inside every
// service's terms — their apps and websites do the signing in and playing).
//
// A book is found by an exact id when Liv has one (an Audible ASIN, a Libby
// title id — none are stored yet; step 4 brings them in from Audible's data
// export and Libby's emails), else by a search for its title and author.
//
// Libby's website plays loans in a browser, so when the Libby app isn't there
// the phone opens libbyapp.com in Liv's own browser (Browse) rather than in
// Safari: the spec carries `browse: true` and link-out.js does the rest.
//
// Pure. UNVERIFIED until tapped on the phone from Settings › Admin › Beta ›
// Link Test (rows "Audible · search" and "Libby · search").

import { outTarget } from "./link-out.js";

const ASIN = /^[A-Z0-9]{10}$/;
const LIBBY_ID = /^\d{3,12}$/;

const cleanKey = (k) => (/^[a-z0-9-]{2,40}$/i.test(String(k || "")) ? String(k).toLowerCase() : "hclib");
const query = (title, authors) => [String(title || "").trim(), ...(Array.isArray(authors) ? authors : []).slice(0, 1)]
  .filter(Boolean).join(" ");

// An https link on an allowed host, else "".
function httpsOn(raw, hostRe) {
  try {
    const u = new URL(String(raw || ""));
    return u.protocol === "https:" && hostRe.test(u.hostname) ? u.href : "";
  } catch { return ""; }
}

export function audibleTitleUrl(asin) {
  const a = String(asin || "").trim().toUpperCase();
  return ASIN.test(a) ? `https://www.audible.com/pd/${a}` : "";
}

export function audibleSearchUrl(title, authors) {
  const q = query(title, authors);
  return q ? `https://www.audible.com/search?keywords=${encodeURIComponent(q)}` : "https://www.audible.com/";
}

export function libbyTitleUrl(libraryKey, titleId) {
  const id = String(titleId || "").trim();
  // Libby's own share links have this form (share.libbyapp.com/title/<id>).
  return LIBBY_ID.test(id) ? `https://share.libbyapp.com/title/${id}` : "";
}

// Libby's search takes the title only: the author in the query often finds nothing.
export function libbySearchUrl(libraryKey, title) {
  const t = String(title || "").trim();
  return t ? `https://libbyapp.com/library/${cleanKey(libraryKey)}/search/query-${encodeURIComponent(t)}` : `https://libbyapp.com/library/${cleanKey(libraryKey)}`;
}

/**
 * The hand-off for a book on "audible" or "libby".
 *   book: { title, authors, audibleAsin?, libbyId? }
 *   opts: { libraryKey }
 * Returns a link-out spec (appUrls, webUrl, label, note, exact, browse?) or null.
 */
export function bookHandoff(service, book = {}, { libraryKey } = {}) {
  const t = outTarget(service);
  if (!t) return null;
  const title = String(book.title || "").trim();
  if (service === "audible") {
    // An ASIN, else the exact link a share handed over (e.g. an adbl.co short link).
    const exact = audibleTitleUrl(book.audibleAsin) || httpsOn(book.audibleUrl, /^(www\.)?(audible\.[a-z.]{2,8}|adbl\.co)$/i);
    const search = audibleSearchUrl(title, book.authors);
    const url = exact || search;
    return {
      // Audible's app claims its title pages; whether it claims search pages
      // is unverified, so its home (audible://) is the next try.
      appUrls: [...new Set([url, ...t.app])],
      webUrl: url,
      label: t.label,
      note: exact || !title ? "" : `Opening Audible — search for “${title}” there`,
      exact: Boolean(exact),
    };
  }
  if (service === "libby") {
    const exact = libbyTitleUrl(libraryKey, book.libbyId) || httpsOn(book.libbyUrl, /(^|\.)libbyapp\.com$/i);
    const url = exact || libbySearchUrl(libraryKey, title);
    return {
      // Libby's app claims libbyapp.com pages; when it isn't installed the
      // same page opens in Liv's browser, where Libby's website plays loans.
      appUrls: [url],
      webUrl: url,
      label: t.label,
      note: "",
      exact: Boolean(exact),
      browse: true,
    };
  }
  return null;
}

/** "Open in Audible" / "Open in Libby" — the button's words. */
export function bookOpenLabel(service) {
  const t = outTarget(service);
  return t ? `Open in ${t.label}` : "";
}
