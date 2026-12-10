import UIKit
import WebKit
import Capacitor

// Liv's own web browser, exposed as the "LivBrowser" plugin (native-bridge.js →
// nativeBrowser(); browser.js decides what to open). BROWSER_DESIGN.md.
//
// Route (Luke, 2026-12-09): the browser lives inside Liv and Liv is NOT the
// iPhone's default browser, so Liv keeps Photos, Health and Universal Links.
//
//   • open({ url?, account, private, searchEngine, tint, background, ink })
//       Shows the browser full screen over Liv (or loads into it if it's open).
//       No url → the start screen, the address bar ready to type.
//   • setRouting({ enabled, keepHosts })
//       While enabled, a web link TAPPED anywhere in Liv's own web view (pages,
//       Mail's email frame, target=_blank) is caught here before iOS would hand it
//       to Safari, and sent back as "browserLink" { url } — the page then opens it
//       with the signed-in person's website data. keepHosts (Liv's own servers) and the App
//       Store / Maps links are left to Capacitor, as before.
//   • clearAccount({ account }) → removes that account's cookies and site data.
//   • "browserAction" { action, url, title } — the Liv button (Save article, Save
//       recipe). Only the address and title WebKit reports; never the page's script.
//
// Isolation (BROWSER_DESIGN §4), the rules that make this safe inside Liv:
//   • Pages never load in Liv's web view, never in an iframe of it.
//   • One website data store per Liv ACCOUNT, used in every view (Luke,
//     2026-12-09), never the app's default store (which Liv's own pages and the
//     News reader use). Private pages use a store that's thrown away.
//   • NO script message handlers, so a page has no way to call Liv's code. The
//     only script added is Global Privacy Control's one property.
//   • The address bar and toolbar are native: a page can't draw over them, and
//     the address shown is the one WebKit reports.
@objc(LivBrowserPlugin)
public class LivBrowserPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LivBrowserPlugin"
    public let jsName = "LivBrowser"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setRouting", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearAccount", returnType: CAPPluginReturnPromise)
    ]

    private var routingEnabled = false
    private var keepHosts: Set<String> = ["localhost"]
    private weak var browser: LivBrowserViewController?

    // Links that should still leave for their own app (Gmail: "open in Gmail" for big attachments).
    private static let handOffHosts: Set<String> = [
        "apps.apple.com", "itunes.apple.com", "maps.apple.com", "testflight.apple.com", "mail.google.com"
    ]

    @objc func setRouting(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        let hosts = (call.getArray("keepHosts", String.self) ?? []).map { $0.lowercased() }.filter { !$0.isEmpty }
        DispatchQueue.main.async {
            self.routingEnabled = enabled
            self.keepHosts = Set(hosts + ["localhost"])
            call.resolve()
        }
    }

    // Liv's own web view: a tapped web link comes here instead of Safari.
    public override func shouldOverrideLoad(_ navigationAction: WKNavigationAction) -> NSNumber? {
        guard routingEnabled, let url = navigationAction.request.url,
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = url.host?.lowercased() else { return nil }
        // Only taps (and new-window links), never the app's own loads or redirects.
        let tapped = navigationAction.navigationType == .linkActivated || navigationAction.targetFrame == nil
        guard tapped else { return nil }
        if host == LinkOutPlugin.mailArticleHost || keepHosts.contains(host) || LivBrowserPlugin.handOffHosts.contains(host) {
            return nil
        }
        notifyListeners("browserLink", data: ["url": url.absoluteString])
        return true
    }

    @objc func open(_ call: CAPPluginCall) {
        let raw = (call.getString("url") ?? "").trimmingCharacters(in: .whitespaces)
        var url: URL? = nil
        if !raw.isEmpty {
            guard let u = URL(string: raw), let s = u.scheme?.lowercased(), s == "http" || s == "https" else {
                call.reject("Only web addresses open here", "INVALID")
                return
            }
            url = u
        }
        let account = call.getString("account") ?? ""
        guard LivBrowserStore.isValidAccount(account) else {
            call.reject("No signed-in account", "INVALID")
            return
        }
        let isPrivate = call.getBool("private") ?? false
        let engine = LivBrowserSearch(rawValue: call.getString("searchEngine") ?? "") ?? .duckduckgo
        let theme = LivBrowserTheme(tint: UIColor(livCSS: call.getString("tint")),
                                    background: UIColor(livCSS: call.getString("background")),
                                    ink: UIColor(livCSS: call.getString("ink")))
        DispatchQueue.main.async {
            if let open = self.browser, open.presentingViewController != nil {
                open.show(url, account: account, isPrivate: isPrivate)
                call.resolve()
                return
            }
            guard var top = self.bridge?.viewController else {
                call.reject("No screen to show the browser on", "UNAVAILABLE")
                return
            }
            while let next = top.presentedViewController { top = next }
            let vc = LivBrowserViewController(account: account, isPrivate: isPrivate, search: engine, theme: theme)
            vc.onAction = { [weak self] action, pageURL, title in
                self?.notifyListeners("browserAction", data: ["action": action, "url": pageURL, "title": title])
            }
            vc.modalPresentationStyle = .fullScreen
            self.browser = vc
            top.present(vc, animated: true) { vc.show(url, account: account, isPrivate: isPrivate) }
            call.resolve()
        }
    }

    @objc func clearAccount(_ call: CAPPluginCall) {
        let account = call.getString("account") ?? ""
        guard LivBrowserStore.isValidAccount(account) else {
            call.reject("Unknown account", "INVALID")
            return
        }
        DispatchQueue.main.async {
            let store = LivBrowserStore.dataStore(account: account)
            store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {
                call.resolve()
            }
        }
    }
}

// MARK: - Website data, search, theme

// One website data store per Liv account, used in every view (Luke, 2026-12-09).
// Named by an id kept on this phone, so it survives app updates (TestFlight builds
// included); another person signed in to Liv on the same phone gets their own.
enum LivBrowserStore {
    private static var stores: [String: WKWebsiteDataStore] = [:]
    // Step 1 kept a store per view. The first account to open this browser takes
    // over the first of those that exists (so its sign-ins, e.g. Amazon, carry
    // over); the others are removed.
    private static let viewStoreKeys = ["livBrowser.storeId.personal", "livBrowser.storeId.household", "livBrowser.storeId.business"]

    static func isValidAccount(_ s: String) -> Bool {
        !s.isEmpty && s.count <= 64 && s.unicodeScalars.allSatisfy {
            CharacterSet.alphanumerics.contains($0) && $0.isASCII || $0 == "-"
        }
    }

    static func dataStore(account: String) -> WKWebsiteDataStore {
        if let s = stores[account] { return s }
        let defaults = UserDefaults.standard
        let key = "livBrowser.storeId.account.\(account)"
        let id: UUID
        if let saved = defaults.string(forKey: key), let u = UUID(uuidString: saved) {
            id = u
        } else if let adopted = adoptViewStore() {
            id = adopted
        } else {
            id = UUID()
        }
        defaults.set(id.uuidString, forKey: key)
        let store = WKWebsiteDataStore(forIdentifier: id)
        stores[account] = store
        return store
    }

    private static func adoptViewStore() -> UUID? {
        let defaults = UserDefaults.standard
        var kept: UUID?
        for key in viewStoreKeys {
            guard let raw = defaults.string(forKey: key), let u = UUID(uuidString: raw) else { continue }
            defaults.removeObject(forKey: key)
            if kept == nil {
                kept = u
            } else {
                WKWebsiteDataStore.remove(forIdentifier: u) { _ in }
            }
        }
        return kept
    }
}

// DuckDuckGo until Luke picks (BROWSER_DESIGN §11). Same list as browser.js.
enum LivBrowserSearch: String {
    case duckduckgo, brave, google
    var base: String {
        switch self {
        case .duckduckgo: return "https://duckduckgo.com/?q="
        case .brave: return "https://search.brave.com/search?q="
        case .google: return "https://www.google.com/search?q="
        }
    }
}

struct LivBrowserTheme {
    var tint: UIColor?
    var background: UIColor?
    var ink: UIColor?
}

extension UIColor {
    // A CSS colour from the app's theme: #rgb, #rrggbb, rgb() or rgba().
    convenience init?(livCSS raw: String?) {
        guard let s = raw?.trimmingCharacters(in: .whitespaces).lowercased(), !s.isEmpty else { return nil }
        if s.hasPrefix("#") {
            var hex = String(s.dropFirst())
            if hex.count == 3 { hex = hex.map { "\($0)\($0)" }.joined() }
            guard hex.count == 6, let v = UInt32(hex, radix: 16) else { return nil }
            self.init(red: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255,
                      blue: CGFloat(v & 0xff) / 255, alpha: 1)
            return
        }
        guard s.hasPrefix("rgb"), let open = s.firstIndex(of: "("), let close = s.lastIndex(of: ")") else { return nil }
        let parts = s[s.index(after: open)..<close]
            .split(whereSeparator: { $0 == "," || $0 == " " || $0 == "/" })
            .compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
        guard parts.count >= 3 else { return nil }
        self.init(red: CGFloat(parts[0] / 255), green: CGFloat(parts[1] / 255), blue: CGFloat(parts[2] / 255),
                  alpha: CGFloat(parts.count > 3 ? parts[3] : 1))
    }
}

// MARK: - Address bar rules (mirrors browser.js; keep the two in step)

enum LivBrowserAddress {
    // Same list as TRACKING_PARAMS in browser.js, plus every utm_* parameter.
    static let trackingParams: Set<String> = [
        "fbclid", "gclid", "gclsrc", "dclid", "gbraid", "wbraid", "msclkid", "twclid", "ttclid",
        "li_fat_id", "igshid", "mc_cid", "mc_eid", "_hsenc", "_hsmi", "mkt_tok", "yclid",
        "oly_anon_id", "oly_enc_id", "vero_id", "rb_clickid", "s_cid", "ref_src"
    ]

    static func isTracking(_ name: String) -> Bool {
        let n = name.lowercased()
        return n.hasPrefix("utm_") || trackingParams.contains(n)
    }

    // The same address without click-tracking parameters, or nil if it had none.
    static func stripped(_ url: URL) -> URL? {
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let items = parts.queryItems, items.contains(where: { isTracking($0.name) }) else { return nil }
        let kept = items.filter { !isTracking($0.name) }
        parts.queryItems = kept.isEmpty ? nil : kept
        return parts.url
    }

    // What was typed → a web address or a search.
    static func url(for typed: String, search: LivBrowserSearch) -> URL? {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        func searchURL() -> URL? {
            let q = text.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
            return URL(string: search.base + q)
        }
        if text.rangeOfCharacter(from: .whitespaces) != nil { return searchURL() }
        let lower = text.lowercased()
        if lower.hasPrefix("http://") || lower.hasPrefix("https://") {
            return URL(string: text) ?? searchURL()
        }
        let host = String(text.split(whereSeparator: { "/?#".contains($0) }).first ?? "")
        let hostNoPort = host.split(separator: ":").first.map(String.init) ?? host
        let labels = hostNoPort.split(separator: ".")
        let isLocal = hostNoPort.lowercased() == "localhost"
        if isLocal || (labels.count >= 2 && labels.allSatisfy({ !$0.isEmpty }) &&
                       (labels.last?.first?.isLetter ?? false) && (labels.last?.count ?? 0) >= 2) {
            if host.contains(":") {
                let port = host.split(separator: ":").dropFirst().first.map(String.init) ?? ""
                if !port.isEmpty && !port.allSatisfy({ $0.isNumber }) { return searchURL() }
            }
            return URL(string: "https://\(text)") ?? searchURL()
        }
        return searchURL()
    }

    // The address bar's resting text: the real domain, as WebKit reports it
    // (a look-alike name stays in its raw xn-- form).
    static func displayHost(_ url: URL?) -> String {
        guard let host = url?.host?.lowercased() else { return url?.absoluteString ?? "" }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }
}

// MARK: - Tracker blocking (BROWSER_DESIGN §6)

// Liv's own short list of tracking and ad hosts, blocked when a page from another
// site loads them. Phase 2 swaps in a full list once its source and licence are
// checked (BROWSER_DESIGN §17). Bump the identifier when the list changes.
enum LivBrowserBlocking {
    static let identifier = "LivTrackers-1"
    static let hosts: [String] = [
        "doubleclick.net", "googlesyndication.com", "googleadservices.com", "google-analytics.com",
        "googletagmanager.com", "googletagservices.com", "adservice.google.com", "connect.facebook.net",
        "analytics.twitter.com", "ads-twitter.com", "bat.bing.com", "clarity.ms", "scorecardresearch.com",
        "quantserve.com", "quantcount.com", "chartbeat.com", "chartbeat.net", "hotjar.com", "mixpanel.com",
        "cdn.segment.com", "api.segment.io", "amplitude.com", "criteo.com", "criteo.net", "taboola.com",
        "outbrain.com", "adnxs.com", "rubiconproject.com", "pubmatic.com", "openx.net", "casalemedia.com",
        "adsrvr.org", "moatads.com", "krxd.net", "bluekai.com", "demdex.net", "omtrdc.net", "everesttech.net",
        "mathtag.com", "rlcdn.com", "tapad.com", "agkn.com", "bidswitch.net", "sharethrough.com", "teads.tv",
        "yieldmo.com", "3lift.com", "amazon-adsystem.com", "adsafeprotected.com", "doubleverify.com",
        "analytics.tiktok.com", "px.ads.linkedin.com", "tr.snapchat.com", "ct.pinterest.com", "nr-data.net"
    ]

    static func rulesJSON() -> String {
        var rules: [[String: Any]] = hosts.map { host in
            let escaped = NSRegularExpression.escapedPattern(for: host)
            return [
                "trigger": ["url-filter": "^https?://([^/]*\\.)?\(escaped)[/:]", "load-type": ["third-party"]],
                "action": ["type": "block"]
            ]
        }
        rules.append([
            "trigger": ["url-filter": ".*", "load-type": ["third-party"]],
            "action": ["type": "block-cookies"]
        ])
        let data = (try? JSONSerialization.data(withJSONObject: rules)) ?? Data("[]".utf8)
        return String(data: data, encoding: .utf8) ?? "[]"
    }

    private static var compiled: WKContentRuleList?
    static func ruleList(_ done: @escaping (WKContentRuleList?) -> Void) {
        if let c = compiled { done(c); return }
        guard let store = WKContentRuleListStore.default() else { done(nil); return }
        store.lookUpContentRuleList(forIdentifier: identifier) { found, _ in
            if let found = found { compiled = found; done(found); return }
            store.compileContentRuleList(forIdentifier: identifier, encodedContentRuleList: rulesJSON()) { list, _ in
                compiled = list
                done(list)
            }
        }
    }

    // Sites where Luke switched blocking off (a broken page), kept on this phone.
    private static let offKey = "livBrowser.blockingOff"
    static func isOff(for host: String) -> Bool {
        (UserDefaults.standard.stringArray(forKey: offKey) ?? []).contains(host)
    }
    static func setOff(_ off: Bool, for host: String) {
        var list = Set(UserDefaults.standard.stringArray(forKey: offKey) ?? [])
        if off { list.insert(host) } else { list.remove(host) }
        UserDefaults.standard.set(Array(list).sorted(), forKey: offKey)
    }
}

// MARK: - The browser screen

final class LivBrowserViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, UITextFieldDelegate {
    var onAction: ((String, String, String) -> Void)?

    private(set) var account: String
    private(set) var isPrivate: Bool
    private let search: LivBrowserSearch
    private let theme: LivBrowserTheme

    private var webView: WKWebView!
    private var observations: [NSKeyValueObservation] = []
    private var ruleList: WKContentRuleList?
    // The first page waits for the tracker list (compiled once, then cached).
    private var rulesReady = false
    private var pendingURL: URL?

    // HTTPS first: hosts upgraded on this visit, and hosts Luke let through on plain http.
    private var upgradedHosts: Set<String> = []
    private var httpAllowedHosts: Set<String> = []
    private var dialogTimes: [Date] = []

    private let topBar = UIView()
    private let doneButton = UIButton(type: .system)
    private let addressField = UITextField()
    private let lockIcon = UIImageView()
    private let reloadButton = UIButton(type: .system)
    private let progress = UIProgressView(progressViewStyle: .bar)
    private let toolbar = UIToolbar()
    private let webHolder = UIView()
    private var backItem: UIBarButtonItem!
    private var forwardItem: UIBarButtonItem!
    private var shareItem: UIBarButtonItem!
    private var livItem: UIBarButtonItem!
    private var moreItem: UIBarButtonItem!

    init(account: String, isPrivate: Bool, search: LivBrowserSearch, theme: LivBrowserTheme) {
        self.account = account
        self.isPrivate = isPrivate
        self.search = search
        self.theme = theme
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    deinit { observations.removeAll() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = theme.background ?? .systemBackground
        view.tintColor = theme.tint ?? view.tintColor
        buildChrome()
        makeWebView()
        LivBrowserBlocking.ruleList { [weak self] list in
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.ruleList = list
                self.rulesReady = true
                self.applyBlocking(for: self.webView?.url?.host?.lowercased())
                if let waiting = self.pendingURL {
                    self.pendingURL = nil
                    self.load(waiting)
                }
            }
        }
    }

    // MARK: Layout

    private func buildChrome() {
        let bg = theme.background ?? .systemBackground
        topBar.backgroundColor = bg
        toolbar.barTintColor = bg
        toolbar.tintColor = theme.tint
        [topBar, webHolder, toolbar].forEach { $0.translatesAutoresizingMaskIntoConstraints = false; view.addSubview($0) }

        doneButton.setTitle("Done", for: .normal)
        doneButton.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        doneButton.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)

        addressField.borderStyle = .none
        addressField.backgroundColor = UIColor.secondarySystemFill
        addressField.layer.cornerRadius = 10
        addressField.textColor = theme.ink ?? .label
        addressField.font = .preferredFont(forTextStyle: .body)
        addressField.textAlignment = .center
        addressField.keyboardType = .webSearch
        addressField.returnKeyType = .go
        addressField.autocapitalizationType = .none
        addressField.autocorrectionType = .no
        addressField.spellCheckingType = .no
        addressField.clearButtonMode = .whileEditing
        addressField.delegate = self
        lockIcon.contentMode = .center
        lockIcon.tintColor = .secondaryLabel
        lockIcon.frame = CGRect(x: 0, y: 0, width: 28, height: 20)
        addressField.leftView = lockIcon
        addressField.leftViewMode = .unlessEditing

        reloadButton.setImage(UIImage(systemName: "arrow.clockwise"), for: .normal)
        reloadButton.addTarget(self, action: #selector(reloadTapped), for: .touchUpInside)

        [doneButton, addressField, reloadButton, progress].forEach {
            $0.translatesAutoresizingMaskIntoConstraints = false
            topBar.addSubview($0)
        }
        progress.progressTintColor = theme.tint
        progress.trackTintColor = .clear

        backItem = UIBarButtonItem(image: UIImage(systemName: "chevron.backward"), style: .plain, target: self, action: #selector(backTapped))
        forwardItem = UIBarButtonItem(image: UIImage(systemName: "chevron.forward"), style: .plain, target: self, action: #selector(forwardTapped))
        shareItem = UIBarButtonItem(image: UIImage(systemName: "square.and.arrow.up"), style: .plain, target: self, action: #selector(shareTapped))
        livItem = UIBarButtonItem(title: "Liv", image: UIImage(systemName: "sparkles"), primaryAction: nil, menu: nil)
        moreItem = UIBarButtonItem(title: "More", image: UIImage(systemName: "ellipsis.circle"), primaryAction: nil, menu: nil)
        let flex = { UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil) }
        toolbar.items = [backItem, flex(), forwardItem, flex(), shareItem, flex(), livItem, flex(), moreItem]
        refreshMenus()

        let g = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            topBar.topAnchor.constraint(equalTo: view.topAnchor),
            topBar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            topBar.trailingAnchor.constraint(equalTo: view.trailingAnchor),

            doneButton.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 12),
            doneButton.centerYAnchor.constraint(equalTo: addressField.centerYAnchor),
            addressField.topAnchor.constraint(equalTo: g.topAnchor, constant: 6),
            addressField.leadingAnchor.constraint(equalTo: doneButton.trailingAnchor, constant: 10),
            addressField.trailingAnchor.constraint(equalTo: reloadButton.leadingAnchor, constant: -8),
            addressField.heightAnchor.constraint(equalToConstant: 38),
            reloadButton.trailingAnchor.constraint(equalTo: g.trailingAnchor, constant: -12),
            reloadButton.centerYAnchor.constraint(equalTo: addressField.centerYAnchor),
            reloadButton.widthAnchor.constraint(equalToConstant: 32),
            progress.topAnchor.constraint(equalTo: addressField.bottomAnchor, constant: 6),
            progress.leadingAnchor.constraint(equalTo: topBar.leadingAnchor),
            progress.trailingAnchor.constraint(equalTo: topBar.trailingAnchor),
            progress.heightAnchor.constraint(equalToConstant: 2),
            topBar.bottomAnchor.constraint(equalTo: progress.bottomAnchor),

            webHolder.topAnchor.constraint(equalTo: topBar.bottomAnchor),
            webHolder.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webHolder.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webHolder.bottomAnchor.constraint(equalTo: toolbar.topAnchor),

            toolbar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            toolbar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            toolbar.bottomAnchor.constraint(equalTo: g.bottomAnchor)
        ])
    }

    // MARK: The web view (rebuilt when the account or private mode changes)

    private func makeWebView() {
        observations.removeAll()
        webView?.removeFromSuperview()

        let config = WKWebViewConfiguration()
        config.websiteDataStore = isPrivate ? .nonPersistent() : LivBrowserStore.dataStore(account: account)
        config.applicationNameForUserAgent = "Version/26.0 Mobile/15E148 Safari/604.1"
        config.upgradeKnownHostsToHTTPS = true
        config.preferences.isFraudulentWebsiteWarningEnabled = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.allowsInlineMediaPlayback = true
        config.dataDetectorTypes = []
        // Global Privacy Control (the only script added; no message handlers, ever).
        let gpc = "try{Object.defineProperty(Navigator.prototype,'globalPrivacyControl',{get:function(){return true},configurable:true})}catch(e){}"
        config.userContentController.addUserScript(WKUserScript(source: gpc, injectionTime: .atDocumentStart, forMainFrameOnly: false))

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.allowsBackForwardNavigationGestures = true
        wv.allowsLinkPreview = true
        wv.isInspectable = false
        wv.translatesAutoresizingMaskIntoConstraints = false
        let refresh = UIRefreshControl()
        refresh.addTarget(self, action: #selector(pulledToRefresh(_:)), for: .valueChanged)
        wv.scrollView.refreshControl = refresh
        webHolder.addSubview(wv)
        NSLayoutConstraint.activate([
            wv.topAnchor.constraint(equalTo: webHolder.topAnchor),
            wv.leadingAnchor.constraint(equalTo: webHolder.leadingAnchor),
            wv.trailingAnchor.constraint(equalTo: webHolder.trailingAnchor),
            wv.bottomAnchor.constraint(equalTo: webHolder.bottomAnchor)
        ])
        webView = wv

        observations = [
            wv.observe(\.estimatedProgress) { [weak self] wv, _ in self?.updateProgress(wv) },
            wv.observe(\.isLoading) { [weak self] wv, _ in self?.updateProgress(wv); self?.updateReloadButton() },
            wv.observe(\.url) { [weak self] _, _ in self?.updateAddress() },
            wv.observe(\.hasOnlySecureContent) { [weak self] _, _ in self?.updateAddress() },
            wv.observe(\.canGoBack) { [weak self] _, _ in self?.updateNavButtons() },
            wv.observe(\.canGoForward) { [weak self] _, _ in self?.updateNavButtons() }
        ]
        applyBlocking(for: nil)
        updateAddress()
        updateNavButtons()
        refreshMenus()
    }

    // Shows a page (or the start screen), switching account or private mode first if asked.
    func show(_ url: URL?, account: String, isPrivate: Bool) {
        loadViewIfNeeded()
        if account != self.account || isPrivate != self.isPrivate {
            self.account = account
            self.isPrivate = isPrivate
            makeWebView()
        }
        if let url = url {
            load(url)
        } else if webView.url == nil {
            addressField.becomeFirstResponder()
        }
    }

    private func load(_ url: URL) {
        guard rulesReady else { pendingURL = url; return }
        let clean = LivBrowserAddress.stripped(url) ?? url
        var request = URLRequest(url: clean)
        request.setValue("1", forHTTPHeaderField: "Sec-GPC")
        webView.load(request)
    }

    private func applyBlocking(for host: String?) {
        guard let wv = webView, let list = ruleList else { return }
        let controller = wv.configuration.userContentController
        controller.removeAllContentRuleLists()
        if let host = host, LivBrowserBlocking.isOff(for: host) { return }
        controller.add(list)
    }

    // MARK: Chrome updates

    private func updateProgress(_ wv: WKWebView) {
        progress.isHidden = !wv.isLoading
        progress.setProgress(Float(wv.estimatedProgress), animated: wv.isLoading)
        if !wv.isLoading { wv.scrollView.refreshControl?.endRefreshing() }
    }

    private func updateReloadButton() {
        let loading = webView?.isLoading ?? false
        reloadButton.setImage(UIImage(systemName: loading ? "xmark" : "arrow.clockwise"), for: .normal)
    }

    private func updateNavButtons() {
        backItem?.isEnabled = webView?.canGoBack ?? false
        forwardItem?.isEnabled = webView?.canGoForward ?? false
        let hasPage = webView?.url != nil
        shareItem?.isEnabled = hasPage
        livItem?.isEnabled = hasPage
    }

    private func updateAddress() {
        let url = webView?.url
        if !addressField.isEditing {
            addressField.text = LivBrowserAddress.displayHost(url)
        }
        let secure = url?.scheme?.lowercased() == "https" && (webView?.hasOnlySecureContent ?? false)
        if url == nil {
            lockIcon.image = nil
        } else {
            lockIcon.image = UIImage(systemName: secure ? "lock.fill" : "exclamationmark.triangle.fill")
            lockIcon.tintColor = secure ? .secondaryLabel : .systemOrange
        }
        addressField.placeholder = isPrivate ? "Private — search or enter address" : "Search or enter address"
        addressField.backgroundColor = isPrivate ? UIColor.systemIndigo.withAlphaComponent(0.18) : UIColor.secondarySystemFill
        updateNavButtons()
        refreshMenus()
    }

    // The Liv button's menu and the ⋯ menu, rebuilt for the page showing.
    private func refreshMenus() {
        livItem?.menu = UIMenu(title: "Send to Liv", children: [
            UIAction(title: "Save article", image: UIImage(systemName: "newspaper")) { [weak self] _ in self?.send("saveArticle", done: "Saved to News") },
            UIAction(title: "Save recipe", image: UIImage(systemName: "fork.knife")) { [weak self] _ in self?.send("saveRecipe", done: "Sent to the Recipe Box") }
        ])
        let host = webView?.url?.host?.lowercased()
        var siteItems: [UIMenuElement] = []
        if let host = host {
            let off = LivBrowserBlocking.isOff(for: host)
            siteItems.append(UIAction(title: off ? "Block trackers on this site" : "Turn off blocking for this site",
                                      image: UIImage(systemName: off ? "shield" : "shield.slash")) { [weak self] _ in
                LivBrowserBlocking.setOff(!off, for: host)
                self?.applyBlocking(for: host)
                self?.webView.reload()
                self?.refreshMenus()
            })
            if !isPrivate {
                siteItems.append(UIAction(title: "Clear this site's data", image: UIImage(systemName: "trash"), attributes: .destructive) { [weak self] _ in
                    self?.clearSite(host)
                })
            }
        }
        let privateItem = UIAction(title: isPrivate ? "Leave private browsing" : "Private browsing",
                                   image: UIImage(systemName: isPrivate ? "hand.raised.slash" : "hand.raised")) { [weak self] _ in
            guard let self = self else { return }
            let current = self.webView.url
            self.isPrivate.toggle()
            self.makeWebView()
            if let current = current { self.load(current) } else { self.addressField.becomeFirstResponder() }
        }
        var modeItems: [UIMenuElement] = [privateItem]
        if isPrivate {
            modeItems.append(UIAction(title: "Private · nothing kept", image: UIImage(systemName: "eye.slash"), attributes: .disabled) { _ in })
        }
        moreItem?.menu = UIMenu(title: "", children: [
            UIMenu(title: "", options: .displayInline, children: siteItems),
            UIMenu(title: "", options: .displayInline, children: modeItems)
        ])
    }

    private func send(_ action: String, done: String) {
        guard let url = webView.url?.absoluteString else { return }
        onAction?(action, url, webView.title ?? "")
        flash(done)
    }

    private func clearSite(_ host: String) {
        let store = webView.configuration.websiteDataStore
        let base = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
        store.fetchDataRecords(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes()) { [weak self] records in
            let mine = records.filter { $0.displayName == base || $0.displayName.hasSuffix("." + base) || base.hasSuffix("." + $0.displayName) }
            store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), for: mine) {
                self?.flash("Cleared \(base)")
                self?.webView.reload()
            }
        }
    }

    // A short note over the page ("Saved to News").
    private func flash(_ text: String) {
        let label = PaddedLabel()
        label.text = text
        label.font = .preferredFont(forTextStyle: .subheadline)
        label.textColor = .white
        label.backgroundColor = UIColor.black.withAlphaComponent(0.78)
        label.layer.cornerRadius = 14
        label.clipsToBounds = true
        label.alpha = 0
        label.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            label.bottomAnchor.constraint(equalTo: toolbar.topAnchor, constant: -16)
        ])
        UIView.animate(withDuration: 0.2, animations: { label.alpha = 1 }) { _ in
            UIView.animate(withDuration: 0.3, delay: 1.6, options: [], animations: { label.alpha = 0 }) { _ in
                label.removeFromSuperview()
            }
        }
    }

    // MARK: Buttons

    @objc private func closeTapped() {
        view.endEditing(true)
        dismiss(animated: true)
    }
    @objc private func reloadTapped() {
        if webView.isLoading { webView.stopLoading() } else if webView.url != nil { webView.reload() }
    }
    @objc private func pulledToRefresh(_ sender: UIRefreshControl) {
        if webView.url != nil { webView.reload() } else { sender.endRefreshing() }
    }
    @objc private func backTapped() { webView.goBack() }
    @objc private func forwardTapped() { webView.goForward() }
    @objc private func shareTapped() {
        guard let url = webView.url else { return }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        sheet.popoverPresentationController?.barButtonItem = shareItem
        present(sheet, animated: true)
    }

    // MARK: Address field

    func textFieldDidBeginEditing(_ textField: UITextField) {
        textField.textAlignment = .left
        textField.text = webView.url?.absoluteString ?? ""
        DispatchQueue.main.async { textField.selectAll(nil) }
    }
    func textFieldDidEndEditing(_ textField: UITextField) {
        textField.textAlignment = .center
        updateAddress()
    }
    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        if let url = LivBrowserAddress.url(for: textField.text ?? "", search: search) {
            textField.resignFirstResponder()
            load(url)
        }
        return false
    }

    // MARK: Navigation rules (BROWSER_DESIGN §6–7)

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        let scheme = url.scheme?.lowercased() ?? ""
        let isMain = navigationAction.targetFrame?.isMainFrame ?? true

        switch scheme {
        case "http", "https":
            break
        case "about", "data", "blob", "javascript":
            decisionHandler(.allow)
            return
        default:
            // Another app (tel:, mailto:, an app's own scheme): only from a tap, and always ask.
            decisionHandler(.cancel)
            if navigationAction.navigationType == .linkActivated || isMain { askToOpenOtherApp(url) }
            return
        }

        guard isMain else { decisionHandler(.allow); return }
        let host = url.host?.lowercased() ?? ""

        // HTTPS first: try the secure address; plain http only once Luke says so.
        if scheme == "http" && !httpAllowedHosts.contains(host),
           var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) {
            parts.scheme = "https"
            if parts.port == 80 { parts.port = nil }
            if let secure = parts.url {
                decisionHandler(.cancel)
                upgradedHosts.insert(host)
                load(secure)
                return
            }
        }
        // Click-tracking parameters come off before the page loads.
        if let clean = LivBrowserAddress.stripped(url) {
            decisionHandler(.cancel)
            load(clean)
            return
        }
        applyBlocking(for: host)
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if navigationResponse.isForMainFrame && !navigationResponse.canShowMIMEType {
            decisionHandler(.cancel)
            alert("Can't open this file here", "Downloads come in a later update. Use Share › Open in Safari for now.")
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        let failed = (ns.userInfo[NSURLErrorFailingURLErrorKey] as? URL)
        let host = failed?.host?.lowercased() ?? ""
        let secureFailures: Set<Int> = [
            NSURLErrorSecureConnectionFailed, NSURLErrorServerCertificateHasBadDate, NSURLErrorServerCertificateUntrusted,
            NSURLErrorServerCertificateHasUnknownRoot, NSURLErrorServerCertificateNotYetValid, NSURLErrorCannotConnectToHost,
            NSURLErrorClientCertificateRejected
        ]
        if let failed = failed, upgradedHosts.contains(host), ns.domain == NSURLErrorDomain, secureFailures.contains(ns.code) {
            // The http site has no working secure version: say so, and let Luke choose.
            let sheet = UIAlertController(title: "This site isn't secure",
                                          message: "\(host) doesn't offer a secure connection. Anything you see or type there can be read along the way.",
                                          preferredStyle: .alert)
            sheet.addAction(UIAlertAction(title: "Go back", style: .cancel))
            sheet.addAction(UIAlertAction(title: "Open anyway", style: .destructive) { [weak self] _ in
                guard let self = self, var parts = URLComponents(url: failed, resolvingAgainstBaseURL: false) else { return }
                self.httpAllowedHosts.insert(host)
                parts.scheme = "http"
                if let plain = parts.url { self.load(plain) }
            })
            present(sheet, animated: true)
            return
        }
        // Certificate errors never get a click-through (BROWSER_DESIGN §7).
        alert("Couldn't open the page", ns.localizedDescription)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        webView.scrollView.refreshControl?.endRefreshing()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }

    // target=_blank and window.open from a tap: same screen. Never a second window.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil, let url = navigationAction.request.url {
            load(url)
        }
        return nil
    }

    // Page dialogs, with a brake so a page can't stack them up.
    private func dialogAllowed() -> Bool {
        let now = Date()
        dialogTimes = dialogTimes.filter { now.timeIntervalSince($0) < 10 } + [now]
        return dialogTimes.count <= 3 && presentedViewController == nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        guard dialogAllowed() else { completionHandler(); return }
        let a = UIAlertController(title: frame.securityOrigin.host, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(a, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard dialogAllowed() else { completionHandler(false); return }
        let a = UIAlertController(title: frame.securityOrigin.host, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(a, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        guard dialogAllowed() else { completionHandler(nil); return }
        let a = UIAlertController(title: frame.securityOrigin.host, message: prompt, preferredStyle: .alert)
        a.addTextField { $0.text = defaultText }
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { [weak a] _ in completionHandler(a?.textFields?.first?.text) })
        present(a, animated: true)
    }

    // Camera / microphone: asked each time (BROWSER_DESIGN §6).
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.prompt)
    }

    // MARK: Helpers

    private func askToOpenOtherApp(_ url: URL) {
        guard presentedViewController == nil else { return }
        let scheme = url.scheme?.lowercased() ?? ""
        let what: String
        switch scheme {
        case "tel": what = "Call \(url.absoluteString.dropFirst(4))?"
        case "mailto": what = "Write an email in Mail?"
        case "sms": what = "Send a message?"
        default: what = "This page wants to open another app (\(scheme))."
        }
        let a = UIAlertController(title: "Leave Liv?", message: what, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        a.addAction(UIAlertAction(title: "Open", style: .default) { _ in UIApplication.shared.open(url) })
        present(a, animated: true)
    }

    private func alert(_ title: String, _ message: String) {
        guard presentedViewController == nil else { return }
        let a = UIAlertController(title: title, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default))
        present(a, animated: true)
    }
}

// The toast's label, with room around the text.
final class PaddedLabel: UILabel {
    var insets = UIEdgeInsets(top: 8, left: 14, bottom: 8, right: 14)
    override func drawText(in rect: CGRect) { super.drawText(in: rect.inset(by: insets)) }
    override var intrinsicContentSize: CGSize {
        let s = super.intrinsicContentSize
        return CGSize(width: s.width + insets.left + insets.right, height: s.height + insets.top + insets.bottom)
    }
}
