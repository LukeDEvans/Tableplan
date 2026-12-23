import UIKit
import WebKit

// Liv's browser readers (BROWSER_DESIGN.md §9.1–9.2): load one list page of the owner's own
// account in a hidden web view on the account's website data (the browser's sign-ins),
// run Liv's fixed reader script in Liv's own content world, and hand back what it read.
// Runs only while Liv is open; one page at a time; never on a site outside `allowedHosts`.
final class LivBrowserReader: NSObject, WKNavigationDelegate {
    static let shared = LivBrowserReader()

    struct Job {
        let account: String
        let url: URL
        let script: String
        let args: [String: Any]
        let desktop: Bool
        let completion: ([String: Any]) -> Void
    }

    // Each reader and the sites it may open (the JS side lists the same).
    static let allowedHosts: [String: [String]] = [
        "watchlist": ["netflix.com", "hbomax.com", "max.com", "hulu.com", "amazon.com", "disneyplus.com",
                      "peacocktv.com", "paramountplus.com"],
        "amazonOrders": ["amazon.com"],
        "amazonOrder": ["amazon.com"]
    ]

    static func script(for reader: String) -> String? {
        switch reader {
        case "watchlist": return LivBrowserScripts.watchlist
        case "amazonOrders": return LivBrowserScripts.amazonOrders
        case "amazonOrder": return LivBrowserScripts.amazonOrder
        default: return nil
        }
    }

    static func hostAllowed(_ url: URL, reader: String) -> Bool {
        guard url.scheme?.lowercased() == "https", let host = url.host?.lowercased(),
              let allowed = allowedHosts[reader] else { return false }
        return allowed.contains { host == $0 || host.hasSuffix("." + $0) }
    }

    private var queue: [Job] = []
    private var current: Job?
    private var webView: WKWebView?
    private var timeout: DispatchWorkItem?
    private var ranScript = false

    func run(_ job: Job) {
        queue.append(job)
        next()
    }

    private func next() {
        guard current == nil, !queue.isEmpty else { return }
        let job = queue.removeFirst()
        current = job
        ranScript = false
        let config = WKWebViewConfiguration()
        config.websiteDataStore = LivBrowserStore.dataStore(account: job.account)
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.allowsInlineMediaPlayback = false
        config.mediaTypesRequiringUserActionForPlayback = .all
        let wv = WKWebView(frame: CGRect(x: -3000, y: 0, width: job.desktop ? 1280 : 390, height: 900), configuration: config)
        wv.navigationDelegate = self
        wv.isInspectable = false
        if job.desktop {
            wv.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15"
        }
        // In the window (off screen) so pages run normally; never seen.
        let window = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }.first { $0.isKeyWindow }
        window?.insertSubview(wv, at: 0)
        webView = wv
        LivBrowserBlocking.ruleList { list in
            if let list = list { wv.configuration.userContentController.add(list) }
            wv.load(URLRequest(url: job.url))
        }
        let t = DispatchWorkItem { [weak self] in self?.finish(["ok": false, "error": "The page took too long"]) }
        timeout = t
        DispatchQueue.main.asyncAfter(deadline: .now() + 40, execute: t)
    }

    private func finish(_ result: [String: Any]) {
        timeout?.cancel()
        timeout = nil
        webView?.stopLoading()
        webView?.navigationDelegate = nil
        webView?.removeFromSuperview()
        webView = nil
        let job = current
        current = nil
        job?.completion(result)
        next()
    }

    private static func looksSignedOut(_ url: URL?) -> Bool {
        let path = (url?.path ?? "").lowercased()
        return path.contains("/ap/signin") || path.contains("/login") || path.contains("/signin") || path.hasSuffix("/sign-in")
    }

    // Only the reader's own sites load (a redirect elsewhere ends the read); no popups.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        let isMain = navigationAction.targetFrame?.isMainFrame ?? false
        if !isMain { decisionHandler(.allow); return }
        let scheme = url.scheme?.lowercased() ?? ""
        guard scheme == "https" else { decisionHandler(.cancel); return }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === self.webView, let job = current, !ranScript else { return }
        if LivBrowserReader.looksSignedOut(webView.url) {
            finish(["ok": false, "signedOut": true])
            return
        }
        // Wait for the page's own scripts to draw the list, then read it once.
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
            guard let self = self, webView === self.webView, !self.ranScript else { return }
            if LivBrowserReader.looksSignedOut(webView.url) {
                self.finish(["ok": false, "signedOut": true])
                return
            }
            self.ranScript = true
            webView.callAsyncJavaScript(job.script, arguments: job.args, in: nil, in: LivBrowserScripts.readerWorld) { [weak self] result in
                switch result {
                case .success(let value):
                    var out: [String: Any] = ["ok": true, "url": webView.url?.absoluteString ?? ""]
                    if let dict = value as? [String: Any] {
                        out["data"] = dict
                        if (dict["signedOut"] as? Bool) == true { out["signedOut"] = true }
                    }
                    self?.finish(out)
                case .failure(let error):
                    self?.finish(["ok": false, "error": error.localizedDescription])
                }
            }
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard webView === self.webView else { return }
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        finish(["ok": false, "error": ns.localizedDescription])
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        guard webView === self.webView, !ranScript else { return }
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        finish(["ok": false, "error": ns.localizedDescription])
    }
}

// Which lists are read into Liv, chosen in the browser's ⋯ menu on the site itself.
// Kept on this phone per account: { "<service>": "personal" | "household", "amazon": true }.
enum LivBrowserReaderPrefs {
    private static func key(_ account: String) -> String { "livBrowser.readers.\(account)" }

    static func get(_ account: String) -> [String: Any] {
        UserDefaults.standard.dictionary(forKey: key(account)) ?? [:]
    }

    static func set(_ account: String, _ name: String, _ value: Any?) {
        var d = get(account)
        d[name] = value
        UserDefaults.standard.set(d, forKey: key(account))
    }

    // The streaming service a page belongs to (only tested services are offered).
    static let services: [(id: String, label: String, host: String)] = [("netflix", "Netflix", "netflix.com")]

    static func service(for host: String) -> (id: String, label: String, host: String)? {
        services.first { host == $0.host || host.hasSuffix("." + $0.host) }
    }
}
