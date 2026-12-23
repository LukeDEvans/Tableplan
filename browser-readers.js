// browser-readers.js — Liv's browser reads the owner's own lists into Liv (BROWSER_DESIGN.md
// §9.1 streaming watchlists → Watch, §9.2 Amazon orders → Finance).
//
// How it works: while Liv is open, the native plugin loads a list page in a hidden web
// view on the signed-in account's own website data (the browser's sign-ins), runs Liv's
// fixed reader script in Liv's own content world, and hands back what it read. Nothing
// here ever sees a password or cookie, and nothing goes to Liv's server but the normal
// Watch / Finance saves. Readers only ever open the sites listed below (the Swift
// side checks the host too).
//
// Turning a reader on happens in the browser itself: on netflix.com, ⋯ › "Read my list
// into Watch" (and which Watch list); on amazon.com, ⋯ › "Read my orders into Finance".
//
// Pure helpers + createBrowserReaders(deps), whose side effects are all injected.

// The streaming services (owner, 2026-11-22: Netflix first, the rest once each is
// tested on the phone). `pattern` finds a title link on the list page; its first
// group is the service's own title id. Only `tested` services are offered in the menu.
export const WATCH_READERS = Object.freeze({
  netflix:   { label: "Netflix",     host: "netflix.com",       url: "https://www.netflix.com/browse/my-list", pattern: "(?:/watch/|/title/)(\\d+)", tested: true },
  max:       { label: "HBO Max",     host: "hbomax.com",        url: "https://play.hbomax.com/my-stuff",       pattern: "/(?:movie|show|series)/([0-9a-z-]{8,})", tested: false },
  hulu:      { label: "Hulu",        host: "hulu.com",          url: "https://www.hulu.com/my-stuff",          pattern: "/(?:series|movie)/([0-9a-z-]{8,})", tested: false },
  prime:     { label: "Prime Video", host: "amazon.com",        url: "https://www.amazon.com/gp/video/mystuff/watchlist", pattern: "/gp/video/detail/([0-9A-Z]{6,})", tested: false },
  disney:    { label: "Disney+",     host: "disneyplus.com",    url: "https://www.disneyplus.com/watchlist",   pattern: "/(?:movies|series|browse/entity-)[^/]*/?([0-9a-zA-Z-]{8,})", tested: false },
  peacock:   { label: "Peacock",     host: "peacocktv.com",     url: "https://www.peacocktv.com/watch/my-stuff", pattern: "/watch/asset/[^/]+/([0-9a-z-]{8,})", tested: false },
  paramount: { label: "Paramount+",  host: "paramountplus.com", url: "https://www.paramountplus.com/account/watchlist/", pattern: "/(?:shows|movies)/([0-9a-z_-]{3,})", tested: false },
});

export const AMAZON_ORDERS_URL = "https://www.amazon.com/gp/your-account/order-history";
export const READ_EVERY_MS = 4 * 60 * 60 * 1000; // at most every few hours (§9.1)
export const TMDB_LOOKUPS_PER_RUN = 25;
export const ORDER_DETAILS_PER_RUN = 5;

const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();
const normTitle = (s) => clean(s).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .replace(/&/g, "and").replace(/[^a-z0-9 ]/g, "").replace(/\b(the|a|an)\b/g, "").replace(/\s+/g, " ").trim();

// The one TMDB result that is clearly the title, or null when it's unclear (then the
// title waits in "Check these" rather than guessing — §9.1).
export function pickTmdbMatch(title, results) {
  const want = normTitle(title);
  if (!want || !Array.isArray(results)) return null;
  const exact = results.filter((r) => r?.tmdbId != null && normTitle(r.title) === want);
  // Two titles with the same name (a remake, a show and a film): unclear.
  return exact.length === 1 ? exact[0] : null;
}

// "December 3, 2026" → "2026-12-03" (Amazon's order pages, US English).
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
export function usDate(s) {
  const m = /([a-z]+)\s+(\d{1,2}),\s*(\d{4})/i.exec(String(s || ""));
  if (!m) return "";
  const mi = MONTHS.indexOf(m[1].toLowerCase());
  if (mi < 0) return "";
  return `${m[3]}-${String(mi + 1).padStart(2, "0")}-${String(Number(m[2])).padStart(2, "0")}`;
}

export const money = (s) => {
  const n = Number(String(s ?? "").replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

// An order read from Amazon → Finance's receipt inbox shape (receipt-domain.js
// receiptFromFinanceInbox). Source "share": a later read with more prices replaces an
// earlier one (shareReceiptUpgrade), as when the order list is read before its details.
export function amazonOrderToInbox(order, { view = "", at = new Date().toISOString() } = {}) {
  const number = clean(order?.orderNumber).replace(/[^0-9-]/g, "");
  const total = money(order?.total);
  if (!number || !total) return null;
  const items = (Array.isArray(order?.items) ? order.items : [])
    .map((it) => ({ name: clean(it?.name).slice(0, 200), price: money(it?.price) * Math.max(1, Number(it?.quantity) || 1) }))
    .filter((it) => it.name);
  return {
    id: `amazon-${number}`,
    source: "share",
    merchant: "Amazon",
    date: usDate(order?.date) || "",
    total,
    subtotal: money(order?.subtotal) || undefined,
    tax: money(order?.tax) || undefined,
    cardLast4: /^\d{4}$/.test(String(order?.cardLast4 || "")) ? String(order.cardLast4) : "",
    orderNumber: number,
    view,
    at,
    items,
  };
}

// Has this order been read with item prices yet? (Then its details page isn't needed.)
export const orderPriced = (o) => (o?.items || []).length > 0 && (o.items || []).every((it) => money(it?.price) > 0);

// Where a service's titles go: "personal" | "household" | "off" (owner, 2026-12-09: one
// browser for every view, so one sign-in fills one Watch list — picked per service).
export function readerTarget(prefs, id) {
  const v = prefs?.[id];
  return v === "personal" || v === "household" ? v : "off";
}

/**
 * The runners. deps:
 *   browser       — nativeBrowser() (readPage, readerPrefs)
 *   account       — () => the signed-in Liv user's id
 *   storage       — localStorage-like (what was read, when, the "Check these" list)
 *   now           — () => ms
 *   tmdbSearch    — async (title) => results[]
 *   inWatch       — (tmdbId) => boolean (already on the list showing)
 *   addToWatch    — (tmdbResult, serviceId) => void
 *   importReceipts — (inboxReceipts[]) => count
 *   toast         — (text) => void
 */
export function createBrowserReaders(deps) {
  const { browser, storage, now = () => Date.now() } = deps;
  const key = (k) => `livBrowserReader:${deps.account()}:${k}`;
  const getJson = (k, fallback) => { try { return JSON.parse(storage.getItem(key(k)) || "null") ?? fallback; } catch { return fallback; } };
  const setJson = (k, v) => { try { storage.setItem(key(k), JSON.stringify(v)); } catch { /* full */ } };
  let running = false;

  function due(k, force) {
    if (force) return true;
    const raw = storage.getItem(key(`at:${k}`));
    return !raw || now() - Number(raw) >= READ_EVERY_MS;
  }
  function stamp(k, status) {
    try { storage.setItem(key(`at:${k}`), String(now())); } catch { /* full */ }
    setJson(`status:${k}`, { ...status, at: now() });
  }

  async function prefs() {
    try { return (await browser.readerPrefs({ account: deps.account() })) || {}; } catch { return {}; }
  }

  // Streaming lists → the Watch list showing (`view`), for the services aimed at it.
  async function runWatch(view, { force = false } = {}) {
    if (!browser || running || !deps.account()) return;
    running = true;
    try {
      const p = await prefs();
      for (const [id, svc] of Object.entries(WATCH_READERS)) {
        if (!svc.tested || readerTarget(p, id) !== view || !due(id, force)) continue;
        let res;
        try {
          res = await browser.readPage({ account: deps.account(), url: svc.url, reader: "watchlist", args: { pattern: svc.pattern }, desktop: true });
        } catch (e) {
          stamp(id, { ok: false, error: e?.message || "Couldn't read the list" });
          continue;
        }
        if (res?.signedOut) { stamp(id, { ok: false, signedOut: true }); deps.toast?.(`Sign in to ${svc.label} in Liv's browser to read your list.`); continue; }
        const items = Array.isArray(res?.data?.items) ? res.data.items : [];
        const seen = getJson(`seen:${id}`, {});
        const pending = getJson("checkThese", []);
        let added = 0, lookups = 0;
        for (const it of items) {
          const sid = String(it?.id || ""), title = clean(it?.title);
          if (!sid || !title || seen[sid]) continue;
          if (lookups >= TMDB_LOOKUPS_PER_RUN) break;
          lookups++;
          let results = [];
          try { results = await deps.tmdbSearch(title); } catch { continue; } // try again next run
          const match = pickTmdbMatch(title, results);
          if (!match) {
            seen[sid] = "check";
            if (!pending.some((x) => x.service === id && x.id === sid)) pending.push({ service: id, id: sid, title, view });
            continue;
          }
          seen[sid] = String(match.tmdbId);
          if (!deps.inWatch(match.tmdbId)) { deps.addToWatch(match, id); added++; }
        }
        setJson(`seen:${id}`, seen);
        setJson("checkThese", pending.slice(-60));
        stamp(id, { ok: true, count: items.length, added });
        if (added) deps.toast?.(`Added ${added} from your ${svc.label} list`);
      }
    } finally {
      running = false;
    }
  }

  // Amazon orders → Finance receipts (§9.2).
  async function runAmazon(view, { force = false } = {}) {
    if (!browser || running || !deps.account()) return;
    const p = await prefs();
    if (p.amazon !== true || !due("amazon", force)) return;
    running = true;
    try {
      let res;
      try {
        res = await browser.readPage({ account: deps.account(), url: AMAZON_ORDERS_URL, reader: "amazonOrders", args: {}, desktop: true });
      } catch (e) { stamp("amazon", { ok: false, error: e?.message || "Couldn't read your orders" }); return; }
      if (res?.signedOut) { stamp("amazon", { ok: false, signedOut: true }); deps.toast?.("Sign in to Amazon in Liv's browser to read your orders."); return; }
      const orders = Array.isArray(res?.data?.orders) ? res.data.orders : [];
      const seen = getJson("seen:amazon", {});
      const out = [];
      let details = 0;
      for (const o of orders) {
        const num = clean(o?.orderNumber);
        if (!num || seen[num] === "priced") continue;
        let order = o;
        if (!orderPriced(o) && o.detailsUrl && details < ORDER_DETAILS_PER_RUN) {
          details++;
          try {
            const d = await browser.readPage({ account: deps.account(), url: o.detailsUrl, reader: "amazonOrder", args: {}, desktop: true });
            if (d?.data && !d.signedOut) order = { ...o, ...Object.fromEntries(Object.entries(d.data).filter(([, v]) => v != null && v !== "" && !(Array.isArray(v) && !v.length))) };
          } catch { /* the list's read stands */ }
        }
        const inbox = amazonOrderToInbox(order, { view });
        if (!inbox) continue;
        out.push(inbox);
        seen[num] = orderPriced(order) ? "priced" : "listed";
      }
      const n = out.length ? deps.importReceipts(out) : 0;
      setJson("seen:amazon", seen);
      stamp("amazon", { ok: true, count: orders.length, added: n });
      if (n) deps.toast?.(`${n} Amazon order${n === 1 ? "" : "s"} added to Finance`);
    } finally {
      running = false;
    }
  }

  return {
    runWatch,
    runAmazon,
    status: (k) => getJson(`status:${k}`, null),
    checkThese: () => getJson("checkThese", []),
    dismissCheck: (service, id) => setJson("checkThese", getJson("checkThese", []).filter((x) => !(x.service === service && x.id === id))),
  };
}
