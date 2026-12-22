import UIKit
import WebKit
import Capacitor

// Hands a title or a game off to the service's own app, exposed as the "LinkOut"
// plugin (native-bridge.js → nativeLinkOut(); link-out.js decides what to open).
// STREAMING_HANDOFF_DESIGN.md §4.1; banks, stores, billers, papers, travel
// and maps use it too (APP_LINKS_DESIGN.md).
//   • open({ appUrls: [String], webUrl }) → { opened: "app" | "web" | "none", index }
//       Each appUrl is tried in order until one opens:
//         https://…  → opened ONLY as a universal link, i.e. only when an
//                      installed app claims it (never Safari at this step).
//         scheme://… → one of `allowedSchemes`; opens the app if it's installed.
//   • "mailPinch" event { phase, scale, x, y } — a pinch anywhere on the web view
//       (MailPinchRelay below); mail-frame.js zooms the email under it, if any.
//   • "mailArticle" event { k } — a tap on an article link inside an email
//       (MAIL_ARTICLE_LINKS_DESIGN.md). The email frame runs no scripts, and
//       WebKit doesn't run the app's click handlers inside it, so app.js points
//       each article link at https://mail-article.liv.invalid/open?k=<token>;
//       shouldOverrideLoad catches that before iOS would hand it to Safari and
//       passes the token back (only the page knows which article it stands for).
//       Holding one of those links shows Liv's own menu instead of iOS's link
//       preview (LivLinkMenuDelegate below): Save to News · Add to Listen · Open in Liv ·
//       Open in browser (Liv's own browser) → "mailArticle" { k, action: "save" | "listen" | "open" | "browser" }.
//       Holding any other link shows Open · Copy Link · Share (Open goes where a tap would).
//       If none opened, webUrl (https only) opens normally — in Safari, or in an
//       app that claims it. `index` is the appUrl that opened (-1 for web).
// Never plays anything here and never loads the service inside this app: the
// service's own app (or website) does the signing in and the playback.
@objc(LinkOutPlugin)
public class LinkOutPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LinkOutPlugin"
    public let jsName = "LinkOut"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "copySecret", returnType: CAPPluginReturnPromise)
    ]

    // copySecret({ text, seconds }) — copies a password or code to THIS iPhone's
    // clipboard only (.localOnly: never Universal Clipboard / Handoff to a Mac) and
    // lets iOS clear it after `seconds` (.expirationDate), even if Liv is closed.
    // Passwords' copy (documents/passwords/ui.js), the owner 2026-12-13.
    @objc func copySecret(_ call: CAPPluginCall) {
        guard let text = call.getString("text"), !text.isEmpty else { call.reject("Nothing to copy."); return }
        let seconds = max(10.0, min(600.0, call.getDouble("seconds") ?? 60.0))
        DispatchQueue.main.async {
            UIPasteboard.general.setItems(
                [["public.utf8-plain-text": text]],
                options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(seconds)]
            )
            call.resolve(["localOnly": true])
        }
    }

    // usbank:// and fidelity:// aren't published by the banks (2026-11-24); an
    // unregistered scheme just fails and the next link is tried.
    // Custom schemes this app may hand off to. Kept short on purpose: anything
    // else must be an https link.
    private static let allowedSchemes: Set<String> = [
        "sportscenter", "xfinitystream", "nflx", "disneyplus", "hulu", "aiv",
        "pplus", "peacock", "videos", "gametime", "youtube", "fubotv", "hbomax",
        "foxone", "nflmobile", "nhl", "mlbatbat", "fsapp",
        // Books (AUDIOBOOKS_DESIGN.md §2)
        "audible",
        // Banks, stores and maps (APP_LINKS_DESIGN.md, out-catalog.js)
        "chase", "bofa", "citiglobal", "usbank", "fidelity", "target", "shoebox", "comgooglemaps"
    ]

    private static func url(_ raw: String?) -> URL? {
        guard let s = raw?.trimmingCharacters(in: .whitespaces), !s.isEmpty,
              let u = URL(string: s), let scheme = u.scheme?.lowercased() else { return nil }
        if scheme == "https" { return u }
        return allowedSchemes.contains(scheme) ? u : nil
    }

    @objc func open(_ call: CAPPluginCall) {
        var raw: [String] = call.getArray("appUrls", String.self) ?? []
        if raw.isEmpty, let one = call.getString("appUrl") { raw = [one] }
        let apps = raw.prefix(4).compactMap { LinkOutPlugin.url($0) }
        let web = LinkOutPlugin.url(call.getString("webUrl")).flatMap { $0.scheme == "https" ? $0 : nil }
        if apps.isEmpty && web == nil {
            call.reject("No usable link", "INVALID")
            return
        }
        DispatchQueue.main.async {
            func openWeb() {
                guard let web = web else { call.resolve(["opened": "none", "index": -1]); return }
                UIApplication.shared.open(web, options: [:]) { ok in
                    call.resolve(["opened": ok ? "web" : "none", "index": -1])
                }
            }
            func tryApp(_ i: Int) {
                guard i < apps.count else { openWeb(); return }
                let u = apps[i]
                let options: [UIApplication.OpenExternalURLOptionsKey: Any] =
                    u.scheme?.lowercased() == "https" ? [.universalLinksOnly: true] : [:]
                UIApplication.shared.open(u, options: options) { ok in
                    if ok { call.resolve(["opened": "app", "index": i]) } else { tryApp(i + 1) }
                }
            }
            tryApp(0)
        }
    }

    // Article links in an email: see the header. Anything else is left to Capacitor.
    static let mailArticleHost = "mail-article.liv.invalid"
    public override func shouldOverrideLoad(_ navigationAction: WKNavigationAction) -> NSNumber? {
        guard let url = navigationAction.request.url, url.scheme?.lowercased() == "https",
              url.host?.lowercased() == LinkOutPlugin.mailArticleHost else { return nil }
        let k = URLComponents(url: url, resolvingAgainstBaseURL: false)?
            .queryItems?.first(where: { $0.name == "k" })?.value ?? ""
        sendMailArticle(k, action: "open")
        return true // never load it anywhere
    }

    func sendMailArticle(_ k: String, action: String) {
        guard !k.isEmpty, k.count <= 64 else { return }
        DispatchQueue.main.async { self.notifyListeners("mailArticle", data: ["k": k, "action": action]) }
    }

    // The long-press menu needs the web view's UI delegate; wrap Capacitor's so
    // everything else still goes to it.
    private var linkMenuDelegate: LivLinkMenuDelegate?
    public override func load() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let webView = self.bridge?.webView, self.linkMenuDelegate == nil else { return }
            let d = LivLinkMenuDelegate(inner: webView.uiDelegate, plugin: self)
            self.linkMenuDelegate = d // the web view holds its UI delegate weakly
            webView.uiDelegate = d
            webView.allowsLinkPreview = true // the hold menu only comes with link previews on
            // Pinch to zoom an email: see MailPinchRelay below.
            let relay = MailPinchRelay(plugin: self)
            self.pinchRelay = relay
            webView.addGestureRecognizer(relay.recognizer)
        }
    }
    private var pinchRelay: MailPinchRelay?

    func sendMailPinch(_ data: [String: Any]) {
        notifyListeners("mailPinch", data: data)
    }

    static func mailArticleParts(_ url: URL?) -> (k: String, title: String)? {
        guard let url = url, url.scheme?.lowercased() == "https", url.host?.lowercased() == mailArticleHost else { return nil }
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let k = items.first(where: { $0.name == "k" })?.value ?? ""
        guard !k.isEmpty else { return nil }
        return (k, String((items.first(where: { $0.name == "t" })?.value ?? "").prefix(200)))
    }
}

// Liv's menu for a held article link in an email; every other link (and every other
// UI-delegate call) goes to Capacitor's own delegate, so iOS's usual menu and
// preview are unchanged there.
final class LivLinkMenuDelegate: NSObject, WKUIDelegate {
    weak var inner: WKUIDelegate?
    weak var plugin: LinkOutPlugin?
    init(inner: WKUIDelegate?, plugin: LinkOutPlugin) { self.inner = inner; self.plugin = plugin }

    override func responds(to aSelector: Selector!) -> Bool {
        super.responds(to: aSelector) || (inner?.responds(to: aSelector) ?? false)
    }
    override func forwardingTarget(for aSelector: Selector!) -> Any? {
        (inner?.responds(to: aSelector) ?? false) ? inner : nil
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if LinkOutPlugin.mailArticleParts(navigationAction.request.url) != nil { return nil } // caught in shouldOverrideLoad
        return inner?.webView?(webView, createWebViewWith: configuration, for: navigationAction, windowFeatures: windowFeatures)
    }

    func webView(_ webView: WKWebView, contextMenuConfigurationForElement elementInfo: WKContextMenuElementInfo,
                 completionHandler: @escaping (UIContextMenuConfiguration?) -> Void) {
        guard let parts = LinkOutPlugin.mailArticleParts(elementInfo.linkURL) else {
            // Every other link gets Liv's own Open · Copy Link · Share menu. (An empty
            // configuration, meant to fall back to WebKit's own menu, showed nothing
            // at all when holding a link in an email — the owner, 2026-12-11.)
            // Only web links out of Liv; the app's own links (capacitor://, localhost) keep
            // the old behaviour so its own hold gestures aren't covered by a menu.
            guard let url = elementInfo.linkURL, ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
                  let host = url.host?.lowercased(), host != "localhost" else {
                completionHandler(UIContextMenuConfiguration(identifier: nil, previewProvider: nil, actionProvider: nil))
                return
            }
            completionHandler(linkMenu(url, in: webView))
            return
        }
        let k = parts.k, title = parts.title
        let config = UIContextMenuConfiguration(identifier: k as NSString, previewProvider: {
            LivLinkPreview(title: title.isEmpty ? "Article" : title)
        }, actionProvider: { [weak self] _ in
            UIMenu(title: "", children: [
                UIAction(title: "Save to News", image: UIImage(systemName: "bookmark")) { _ in self?.plugin?.sendMailArticle(k, action: "save") },
                UIAction(title: "Add to Listen", image: UIImage(systemName: "headphones")) { _ in self?.plugin?.sendMailArticle(k, action: "listen") },
                UIAction(title: "Open in Liv", image: UIImage(systemName: "doc.text")) { _ in self?.plugin?.sendMailArticle(k, action: "open") },
                UIAction(title: "Open in browser", image: UIImage(systemName: "safari")) { _ in self?.plugin?.sendMailArticle(k, action: "browser") }
            ])
        })
        completionHandler(config)
    }

    private func linkMenu(_ url: URL, in webView: WKWebView) -> UIContextMenuConfiguration {
        let shown = LivLinkMenuDelegate.displayAddress(url)
        return UIContextMenuConfiguration(identifier: url.absoluteString as NSString, previewProvider: {
            LivLinkPreview(title: shown)
        }, actionProvider: { [weak self, weak webView] _ in
            var items: [UIMenuElement] = []
            items.append(UIAction(title: "Open", image: UIImage(systemName: "safari")) { _ in self?.openHeld(url) })
            items.append(UIAction(title: "Copy Link", image: UIImage(systemName: "doc.on.doc")) { _ in
                UIPasteboard.general.url = url
            })
            items.append(UIAction(title: "Share…", image: UIImage(systemName: "square.and.arrow.up")) { _ in
                guard let webView = webView, let top = LivLinkMenuDelegate.topController(from: webView) else { return }
                let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
                sheet.popoverPresentationController?.sourceView = webView
                sheet.popoverPresentationController?.sourceRect = CGRect(x: webView.bounds.midX, y: webView.bounds.midY, width: 1, height: 1)
                top.present(sheet, animated: true)
            })
            return UIMenu(title: "", children: items)
        })
    }

    // Same place a tap on the link goes: Liv's browser while it routes links, else iOS.
    private func openHeld(_ url: URL) {
        if let browser = plugin?.bridge?.plugin(withName: "LivBrowser") as? LivBrowserPlugin,
           browser.routeHeldLink(url) { return }
        UIApplication.shared.open(url, options: [:])
    }

    static func displayAddress(_ url: URL) -> String {
        let s = url.absoluteString
        let trimmed = s.replacingOccurrences(of: "^https?://(www\\.)?", with: "", options: .regularExpression)
        return trimmed.count > 160 ? String(trimmed.prefix(160)) + "…" : trimmed
    }

    static func topController(from view: UIView) -> UIViewController? {
        var top = view.window?.rootViewController
        while let next = top?.presentedViewController { top = next }
        return top
    }

    // Tapping the preview opens the article in Liv.
    func webView(_ webView: WKWebView, contextMenuForElement elementInfo: WKContextMenuElementInfo,
                 willCommitWithAnimator animator: UIContextMenuInteractionCommitAnimating) {
        if let parts = LinkOutPlugin.mailArticleParts(elementInfo.linkURL) {
            animator.addCompletion { [weak self] in self?.plugin?.sendMailArticle(parts.k, action: "open") }
            return
        }
        // Any other link: tapping the address card opens it, like Open.
        if let url = elementInfo.linkURL, ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
           url.host?.lowercased() != "localhost" {
            animator.addCompletion { [weak self] in self?.openHeld(url) }
            return
        }
        inner?.webView?(webView, contextMenuForElement: elementInfo, willCommitWithAnimator: animator)
    }
}

// Pinch to zoom an email on the iPhone ("mailPinch" event, the owner 2026-12-11).
// The email frame's sandbox has scripting off, so WebKit runs none of
// mail-frame.js's two-finger listeners inside it, and the app's viewport can't
// zoom (user-scalable=no). This recognizer watches every pinch on the web view
// without taking it over (it recognizes alongside WebKit and never cancels or
// delays touches) and reports { phase: "start"|"move"|"end", scale, x, y }:
// scale is relative to the pinch's start, x/y the point between the fingers in
// the web view's points, which are the page's CSS pixels (contentInset is
// "never"). mail-frame.js decides whether the pinch is over an email; anywhere
// else the event is ignored.
final class MailPinchRelay: NSObject, UIGestureRecognizerDelegate {
    weak var plugin: LinkOutPlugin?
    let recognizer = UIPinchGestureRecognizer()
    init(plugin: LinkOutPlugin) {
        self.plugin = plugin
        super.init()
        recognizer.addTarget(self, action: #selector(pinched(_:)))
        recognizer.delegate = self
        recognizer.cancelsTouchesInView = false
        recognizer.delaysTouchesBegan = false
        recognizer.delaysTouchesEnded = false
    }

    @objc private func pinched(_ g: UIPinchGestureRecognizer) {
        guard let view = g.view else { return }
        let phase: String
        switch g.state {
        case .began: phase = "start"
        case .changed: phase = "move"
        case .ended, .cancelled, .failed: phase = "end"
        default: return
        }
        let p = g.location(in: view)
        let scale = g.scale.isFinite && g.scale > 0 ? Double(g.scale) : 1
        plugin?.sendMailPinch(["phase": phase, "scale": scale, "x": Double(p.x), "y": Double(p.y)])
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
}

// The card above the menu: the headline, instead of a web preview of the link.
final class LivLinkPreview: UIViewController {
    private let text: String
    init(title: String) { self.text = title; super.init(nibName: nil, bundle: nil) }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let label = UILabel()
        label.text = text
        label.font = .preferredFont(forTextStyle: .headline)
        label.numberOfLines = 0
        label.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(label)
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            label.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            label.topAnchor.constraint(equalTo: view.topAnchor, constant: 14)
        ])
        let width: CGFloat = 320
        let size = label.sizeThatFits(CGSize(width: width - 32, height: .greatestFiniteMagnitude))
        preferredContentSize = CGSize(width: width, height: ceil(size.height) + 28)
    }
}
