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
