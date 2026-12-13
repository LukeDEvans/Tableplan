import Foundation
import WebKit

// Liv's own scripts for the browser (BROWSER_DESIGN.md §4). They run in Liv's own
// content worlds, never the page's: the page can't see them, call them or change
// what they return by redefining functions. The DOM is shared, so they can read it.
// A page can still shape what the DOM SAYS — everything read here is untrusted text.
enum LivBrowserScripts {
    static let readerWorld = WKContentWorld.world(name: "LivReader")
    static let fillWorld = WKContentWorld.world(name: "LivFill")

    // Reader view and "Ask Liv about this page": the page's main text.
    // Returns { title, byline, site, html, text } — html is the main block with
    // scripts, styles, frames, forms and event attributes removed (the reader shows it
    // with JavaScript off anyway); text is its plain text, capped at 60,000 characters.
    static let extract = #"""
    (() => {
      const doc = document;
      const meta = (sel) => (doc.querySelector(sel)?.getAttribute("content") || "").trim();
      const title = (meta('meta[property="og:title"]') || doc.title || "").trim().slice(0, 300);
      const byline = (meta('meta[name="author"]') || doc.querySelector('[rel="author"], .byline, [itemprop="author"]')?.textContent || "").trim().slice(0, 200);
      const site = (meta('meta[property="og:site_name"]') || location.hostname).slice(0, 120);
      const textLen = (el) => (el.innerText || "").replace(/\s+/g, " ").trim().length;
      let best = null, bestScore = 0;
      const article = doc.querySelector("article");
      if (article && textLen(article) > 600) best = article;
      if (!best) {
        for (const el of doc.querySelectorAll("main, [role=main], section, div")) {
          const ps = el.querySelectorAll(":scope > p, :scope > div > p");
          if (ps.length < 2) continue;
          let score = 0;
          for (const p of ps) score += Math.min((p.innerText || "").length, 1200);
          if (/comment|footer|sidebar|nav|promo|related|share/i.test(el.className + " " + el.id)) score *= 0.3;
          if (score > bestScore) { bestScore = score; best = el; }
        }
      }
      if (!best) best = doc.body;
      if (!best) return { title, byline, site, html: "", text: "" };
      const clone = best.cloneNode(true);
      clone.querySelectorAll("script,style,noscript,iframe,frame,object,embed,form,input,button,select,textarea,svg,canvas,nav,aside,footer,header [role=navigation]").forEach((n) => n.remove());
      for (const el of clone.querySelectorAll("*")) {
        for (const a of [...el.attributes]) {
          const n = a.name.toLowerCase();
          if (n.startsWith("on") || n === "style" || n === "srcdoc" || n === "class" || n === "id") el.removeAttribute(a.name);
          else if ((n === "href" || n === "src") && /^\s*(javascript|data|vbscript):/i.test(a.value)) el.removeAttribute(a.name);
        }
        if (el.tagName === "IMG" && el.getAttribute("data-src") && !el.getAttribute("src")) el.setAttribute("src", el.getAttribute("data-src"));
      }
      const text = (best.innerText || "").replace(/\n{3,}/g, "\n\n").trim().slice(0, 60000);
      return { title, byline, site, html: clone.innerHTML.slice(0, 400000), text };
    })()
    """#

    // Fill from the Safe (BROWSER_DESIGN §7): fills the visible password box and the
    // username box before it. Called with callAsyncJavaScript, so the username and
    // password arrive as arguments (`u`, `p`), never pasted into the script's text.
    // Sets values through the input's own setter and fires input/change, so pages
    // built with frameworks see the change. Returns which boxes were filled.
    static let fill = #"""
    const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
    const setValue = (el, v) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      el.focus();
      setter.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const pw = [...document.querySelectorAll('input[type="password"]')].find(visible) || null;
    const scope = pw?.form || document;
    const candidates = [...scope.querySelectorAll('input[type="email"], input[type="text"], input[type="tel"], input:not([type])')].filter(visible);
    let user = null;
    if (pw) {
      for (const el of candidates) if (el.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING) user = el;
    } else {
      user = candidates.find((el) => /user|email|login|account/i.test(`${el.name} ${el.id} ${el.autocomplete} ${el.placeholder}`)) || null;
    }
    if (user && u) setValue(user, u);
    if (pw && p) setValue(pw, p);
    return { user: Boolean(user && u), password: Boolean(pw && p) };
    """#

    // MARK: Readers (BROWSER_DESIGN §9.1–9.2) — function bodies for callAsyncJavaScript,
    // run in readerWorld on the hidden reader web view. Untrusted page text in, plain
    // data out; the JS side cleans it again.

    // A streaming service's list page: every link whose address matches `pattern`
    // (the service's own title id in group 1), with its title from the link's label,
    // its picture's alt text, or its text. Scrolls to load more of the list.
    static let watchlist = #"""
    const re = new RegExp(pattern);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const read = () => {
      const out = new Map();
      for (const a of document.querySelectorAll("a[href]")) {
        const m = re.exec(a.getAttribute("href") || "");
        if (!m || !m[1]) continue;
        let title = (a.getAttribute("aria-label") || "").trim();
        if (!title) title = (a.querySelector("img[alt]")?.getAttribute("alt") || "").trim();
        if (!title) title = (a.querySelector(".fallback-text, p, span")?.innerText || a.innerText || "").trim();
        title = title.replace(/\s+/g, " ").slice(0, 200);
        if (title && !out.has(m[1])) out.set(m[1], title);
      }
      return out;
    };
    const until = Date.now() + 9000;
    let found = read();
    while (found.size === 0 && Date.now() < until) { await sleep(700); found = read(); }
    for (let i = 0; i < 8; i++) {
      window.scrollBy(0, window.innerHeight * 2);
      await sleep(600);
      for (const [k, v] of read()) if (!found.has(k)) found.set(k, v);
    }
    const signedOut = /login|signin|sign-in/i.test(location.pathname);
    return { signedOut, items: [...found].slice(0, 500).map(([id, title]) => ({ id, title })) };
    """#

    // Amazon "Your orders": each order card's number, date, total, item names and its
    // details link. Read from the card's text, so a change of class names doesn't break it.
    static let amazonOrders = #"""
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = Date.now() + 9000;
    while (!/order placed/i.test(document.body?.innerText || "") && Date.now() < until) await sleep(600);
    if (/\/ap\/signin/.test(location.pathname)) return { signedOut: true, orders: [] };
    const cards = [...document.querySelectorAll(".order-card, .js-order-card, .a-box-group")]
      .filter((c) => /order\s*(#|number)/i.test(c.innerText || "") && /order placed/i.test(c.innerText || ""));
    const orders = [];
    const seen = new Set();
    for (const c of cards) {
      const t = (c.innerText || "").replace(/ /g, " ");
      const num = (/order\s*#\s*([0-9]{3}-[0-9]{7}-[0-9]{7}|[0-9-]{10,})/i.exec(t) || [])[1];
      if (!num || seen.has(num)) continue;
      seen.add(num);
      const date = (/order placed\s*:?\s*\n?\s*([A-Z][a-z]+ \d{1,2}, \d{4})/i.exec(t) || [])[1] || "";
      const total = (/total\s*:?\s*\n?\s*\$\s?([\d,]+\.\d{2})/i.exec(t) || [])[1] || "";
      const names = [];
      for (const a of c.querySelectorAll('a[href*="/dp/"], a[href*="/gp/product/"]')) {
        const n = (a.innerText || "").replace(/\s+/g, " ").trim();
        if (n.length > 3 && !names.includes(n)) names.push(n);
      }
      const details = c.querySelector('a[href*="order-details"]')?.href || "";
      orders.push({ orderNumber: num, date, total, items: names.slice(0, 40).map((name) => ({ name })), detailsUrl: details.startsWith("https://www.amazon.com/") ? details : "" });
    }
    return { signedOut: false, orders: orders.slice(0, 40) };
    """#

    // One Amazon order's details page: items with prices and quantities, subtotal, tax,
    // total and the card's last four digits.
    static let amazonOrder = #"""
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const until = Date.now() + 9000;
    while (!/grand total|order total/i.test(document.body?.innerText || "") && Date.now() < until) await sleep(600);
    if (/\/ap\/signin/.test(location.pathname)) return { signedOut: true };
    const t = (document.body?.innerText || "").replace(/ /g, " ");
    const pick = (re) => (re.exec(t) || [])[1] || "";
    const priceIn = (s) => (/\$\s?([\d,]+\.\d{2})/.exec(s) || [])[1] || "";
    const items = [];
    const seen = new Set();
    for (const a of document.querySelectorAll('a[href*="/dp/"], a[href*="/gp/product/"]')) {
      const name = (a.innerText || "").replace(/\s+/g, " ").trim();
      if (name.length < 4 || seen.has(name)) continue;
      // The smallest block around this item that shows a price and no other item.
      let box = a, price = "", qty = 1;
      for (let i = 0; i < 6 && box.parentElement; i++) {
        box = box.parentElement;
        const links = [...box.querySelectorAll('a[href*="/dp/"], a[href*="/gp/product/"]')].filter((x) => (x.innerText || "").trim().length > 3);
        if (new Set(links.map((x) => (x.innerText || "").replace(/\s+/g, " ").trim())).size > 1) break;
        const text = (box.innerText || "").replace(name, "");
        price = priceIn(text);
        const q = /(?:qty|quantity)\s*:?\s*(\d+)/i.exec(text) || /^\s*(\d+)\s*of\s/im.exec(text);
        if (q) qty = Number(q[1]) || 1;
        if (price) break;
      }
      seen.add(name);
      items.push({ name, price, quantity: qty });
    }
    return {
      signedOut: false,
      orderNumber: pick(/order\s*#\s*([0-9]{3}-[0-9]{7}-[0-9]{7}|[0-9-]{10,})/i),
      date: pick(/(?:ordered on|order placed)\s*:?\s*([A-Z][a-z]+ \d{1,2}, \d{4})/i),
      subtotal: pick(/item\(s\) subtotal\s*:?\s*\$\s?([\d,]+\.\d{2})/i),
      tax: pick(/estimated tax[^$\n]*:?\s*\$\s?([\d,]+\.\d{2})/i),
      total: pick(/(?:grand total|order total)\s*:?\s*\$\s?([\d,]+\.\d{2})/i),
      cardLast4: pick(/ending in\s*(\d{4})/i),
      items: items.slice(0, 60),
    };
    """#

    // Liv's reader view page around the extracted article. JavaScript is off in the
    // reader; the article markup was cleaned by `extract`.
    static func readerPage(title: String, byline: String, site: String, html: String, dark: Bool) -> String {
        func esc(_ s: String) -> String {
            s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
                .replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;")
        }
        let bg = dark ? "#1c1c1e" : "#fbfaf7", ink = dark ? "#e8e6e1" : "#1f1f1f", muted = dark ? "#9a9a9f" : "#6b6b6b"
        return """
        <!DOCTYPE html><html><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'">
        <style>
        body{margin:0;padding:22px 20px 60px;background:\(bg);color:\(ink);font:19px/1.6 -apple-system-ui-serif, ui-serif, Georgia, serif;}
        h1{font:700 26px/1.25 -apple-system, system-ui, sans-serif;margin:0 0 8px}
        .meta{color:\(muted);font:15px -apple-system, system-ui, sans-serif;margin-bottom:22px}
        img,figure,video{max-width:100%;height:auto} figure{margin:16px 0} figcaption{color:\(muted);font-size:14px}
        a{color:inherit} pre,code{white-space:pre-wrap;font-size:15px} table{max-width:100%;display:block;overflow-x:auto}
        </style></head><body>
        <h1>\(esc(title))</h1><div class="meta">\(esc([site, byline].filter { !$0.isEmpty }.joined(separator: " · ")))</div>
        \(html)
        </body></html>
        """
    }
}
