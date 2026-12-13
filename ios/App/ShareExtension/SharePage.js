// Safari runs this in the page being shared (NSExtensionJavaScriptPreprocessingFile):
// it hands the share sheet the page's title, visible text and the schema.org types
// the page declares (Recipe, Order, Event…), so Liv can tell what it is — including
// an order page behind the person's own sign-in, which no server could fetch.
// Nothing is sent anywhere from here; ShareViewController decides what to do.
var SharePage = function () {};
SharePage.prototype = {
  run: function (args) {
    var types = [];
    try {
      var scripts = document.querySelectorAll('script[type="application/ld+json"]');
      var add = function (node) {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) { node.forEach(add); return; }
        var t = node["@type"];
        (Array.isArray(t) ? t : [t]).forEach(function (x) { if (typeof x === "string" && types.indexOf(x) < 0 && types.length < 20) types.push(x); });
        if (node["@graph"]) add(node["@graph"]);
      };
      for (var i = 0; i < scripts.length && i < 20; i++) { try { add(JSON.parse(scripts[i].textContent)); } catch (e) {} }
    } catch (e) {}
    var text = "";
    try { text = (document.body && document.body.innerText || "").slice(0, 20000); } catch (e) {}
    args.completionFunction({ url: String(location.href || ""), title: String(document.title || ""), text: text, ld: types });
  }
};
var ExtensionPreprocessingJS = new SharePage();
