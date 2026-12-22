import UIKit
import WebKit
import Capacitor

// Liv's own web browser, exposed as the "LivBrowser" plugin (native-bridge.js →
// nativeBrowser(); browser.js decides what to open). BROWSER_DESIGN.md.
//
// Route (owner, 2026-12-09): the browser lives inside Liv and Liv is NOT the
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
//   • One website data store per Liv ACCOUNT, used in every view (owner,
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
        CAPPluginMethod(name: "clearAccount", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fillLogins", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "exportLibrary", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "mergeLibrary", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readPage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readerPrefs", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "syncKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "askReply", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "agent", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "exportShared", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "mergeShared", returnType: CAPPluginReturnPromise)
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
        let views = (call.getArray("views", String.self) ?? []).filter { $0 == "personal" || $0 == "household" }
        DispatchQueue.main.async {
            self.routingEnabled = enabled
            self.keepHosts = Set(hosts + ["localhost"])
            if !views.isEmpty { self.readerViews = views }
            call.resolve()
            if enabled { self.appBecameActive() } // a share-sheet "Open in Liv" from before Liv was running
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

    // A link opened from the hold menu (LinkOutPlugin's LivLinkMenuDelegate): the same
    // routing a tap gets. false → not ours (routing off, a hand-off host, not web);
    // the caller then hands it to iOS.
    func routeHeldLink(_ url: URL) -> Bool {
        guard routingEnabled, let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = url.host?.lowercased(),
              !keepHosts.contains(host), !LivBrowserPlugin.handOffHosts.contains(host) else { return false }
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
        // The JS default seeds the browser's own search setting once; after that ⋯ › Search with wins.
        if UserDefaults.standard.string(forKey: "livBrowser.searchEngine") == nil,
           let engine = LivBrowserSearch(rawValue: call.getString("searchEngine") ?? "") {
            UserDefaults.standard.set(engine.rawValue, forKey: "livBrowser.searchEngine")
        }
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
            let vc = LivBrowserViewController(account: account, isPrivate: isPrivate, theme: theme)
            vc.onAction = { [weak self] action, pageURL, title in
                self?.notifyListeners("browserAction", data: ["action": action, "url": pageURL, "title": title])
            }
            vc.onFillRequest = { [weak self] id, pageURL in
                self?.notifyListeners("browserFillRequest", data: ["requestId": id, "url": pageURL])
            }
            vc.otherDeviceTabs = self.otherDeviceTabs[account] ?? []
            vc.readerViews = self.readerViews
            vc.syncOn = LivBrowserSyncKey.load(account) != nil
            vc.onSyncSetup = { [weak self] in self?.notifyListeners("browserSyncSetup", data: ["account": account]) }
            vc.onAsk = { [weak self] id, question, pageURL, title, text in
                self?.notifyListeners("browserAsk", data: ["id": id, "question": question, "url": pageURL, "title": title, "text": text])
            }
            self.watchLibrary(account)
            vc.modalPresentationStyle = .fullScreen
            self.browser = vc
            top.present(vc, animated: true) { vc.show(url, account: account, isPrivate: isPrivate) }
            call.resolve()
        }
    }

    // MARK: Liv acting in her own browser (BROWSER_DESIGN §12, step 6; LivBrowserAgent.swift)
    // agent({ op, account, … }): open (url, tint/background/ink), read, scroll (direction),
    // back, describe (ref), click (ref, label), type (ref, label, text, submit), choose
    // (ref, option), confirm (message), close. Resolves { page } / { item, url } /
    // { ok } / { error } / { error, stopped: true }.
    @objc func agent(_ call: CAPPluginCall) {
        let op = call.getString("op") ?? ""
        let account = call.getString("account") ?? ""
        guard LivBrowserStore.isValidAccount(account) else { call.reject("No signed-in account", "INVALID"); return }
        let ref = call.getString("ref") ?? ""
        let refOK = ref.range(of: "^e[0-9]{1,4}$", options: .regularExpression) != nil
        DispatchQueue.main.async {
            let session = LivAgentSession.shared
            if op == "close" { session.close(); call.resolve(["ok": true]); return }
            if session.isStopped { call.resolve(["error": "stopped", "stopped": true]); return }
            if op == "open" {
                guard let url = URL(string: call.getString("url") ?? ""), let sc = url.scheme?.lowercased(), sc == "https" || sc == "http" else {
                    call.resolve(["error": "Only web addresses."]); return
                }
                let theme = LivBrowserTheme(tint: UIColor(livCSS: call.getString("tint")),
                                            background: UIColor(livCSS: call.getString("background")),
                                            ink: UIColor(livCSS: call.getString("ink")))
                session.screen(account: account, theme: theme, over: self.bridge?.viewController) { screen in
                    guard let screen = screen else { call.resolve(["error": "Couldn't show Liv's browser."]); return }
                    screen.open(url) { call.resolve($0) }
                }
                return
            }
            guard let screen = session.screen, screen.account == account, screen.presentingViewController != nil else {
                call.resolve(["error": "Liv's browser isn't open — browse_open a page first."]); return
            }
            switch op {
            case "read": screen.read { call.resolve($0) }
            case "scroll": screen.scroll(up: call.getString("direction") == "up") { call.resolve($0) }
            case "back": screen.back { call.resolve($0) }
            case "confirm":
                screen.confirm(String((call.getString("message") ?? "").prefix(300))) { call.resolve(["ok": $0]) }
            case "describe", "click", "type", "choose":
                guard refOK else { call.resolve(["error": "Give an item number like e12."]); return }
                let label = String((call.getString("label") ?? "").prefix(80))
                if op == "describe" { screen.describe(ref: ref) { call.resolve($0) } }
                else if op == "click" { screen.click(ref: ref, label: label) { call.resolve($0) } }
                else if op == "type" {
                    screen.type(ref: ref, label: label, text: String((call.getString("text") ?? "").prefix(500)), submit: call.getBool("submit") ?? false) { call.resolve($0) }
                } else { screen.choose(ref: ref, option: String((call.getString("option") ?? "").prefix(120))) { call.resolve($0) } }
            default: call.resolve(["error": "Unknown action."])
            }
        }
    }

    // MARK: Readers (BROWSER_DESIGN §9.1–9.2)
    // The Watch lists this person has (the partner: Household only), for the ⋯ menu's choice.
    private var readerViews: [String] = ["household"]

    @objc func readPage(_ call: CAPPluginCall) {
        let account = call.getString("account") ?? ""
        let reader = call.getString("reader") ?? ""
        guard LivBrowserStore.isValidAccount(account), let script = LivBrowserReader.script(for: reader),
              let url = URL(string: call.getString("url") ?? ""), LivBrowserReader.hostAllowed(url, reader: reader) else {
            call.reject("Not a page Liv reads", "INVALID")
            return
        }
        // Only the arguments a reader takes, as plain text.
        var args: [String: Any] = [:]
        if reader == "watchlist" {
            let pattern = (call.getObject("args")?["pattern"] as? String) ?? ""
            guard !pattern.isEmpty, pattern.count < 200 else { call.reject("No pattern", "INVALID"); return }
            args["pattern"] = pattern
        }
        let desktop = call.getBool("desktop") ?? true
        DispatchQueue.main.async {
            LivBrowserReader.shared.run(.init(account: account, url: url, script: script, args: args, desktop: desktop) { result in
                call.resolve(result)
            })
        }
    }

    @objc func readerPrefs(_ call: CAPPluginCall) {
        let account = call.getString("account") ?? ""
        guard LivBrowserStore.isValidAccount(account) else { call.reject("Unknown account", "INVALID"); return }
        var out: [String: Any] = [:]
        for (k, v) in LivBrowserReaderPrefs.get(account) {
            if let s = v as? String { out[k] = s } else if let b = v as? Bool { out[k] = b }
        }
        call.resolve(out)
    }

    // MARK: Sync key (step 4): kept in this phone's Keychain once Liv's JS has derived it
    // from the Personal Safe. get: { account } → { key, version } | {}; set: + key, version.
    @objc func syncKey(_ call: CAPPluginCall) {
        let person = call.getString("account") ?? ""
        guard LivBrowserStore.isValidAccount(person) else { call.reject("Unknown account", "INVALID"); return }
        // slot "household": the key for shared bookmark folders (from the Household Safe),
        // kept beside the person's own in the Keychain on this device only.
        let household = call.getString("slot") == "household"
        let account = household ? "hh-\(person)" : person
        if let key = call.getString("key") {
            guard Data(base64Encoded: key)?.count == 32 else { call.reject("Bad key", "INVALID"); return }
            let version = call.getInt("version") ?? 1
            let ok = LivBrowserSyncKey.save(account, key: key, version: version)
            DispatchQueue.main.async {
                if !household, let b = self.browser, b.account == account { b.syncOn = ok }
                ok ? call.resolve() : call.reject("Keychain refused the key", "KEYCHAIN")
            }
            return
        }
        if let got = LivBrowserSyncKey.load(account) { call.resolve(["key": got.key, "version": got.version]) } else { call.resolve([:]) }
    }

    // MARK: Ask Liv about this page (step 5) — Liv's reply from the app's chat.
    @objc func askReply(_ call: CAPPluginCall) {
        let text = String((call.getString("text") ?? "").prefix(20000))
        let error = call.getString("error")
        DispatchQueue.main.async {
            self.browser?.askReply(text: text, error: (error?.isEmpty ?? true) ? nil : error)
            call.resolve()
        }
    }

    // MARK: Fill from the Safe — Liv's JS answers a "browserFillRequest" here.
    @objc func fillLogins(_ call: CAPPluginCall) {
        let requestId = call.getString("requestId") ?? ""
        let error = call.getString("error")
        let raw = call.getArray("logins", JSObject.self) ?? []
        let logins: [(username: String, password: String, title: String)] = raw.prefix(20).map {
            (($0["username"] as? String) ?? "", ($0["password"] as? String) ?? "", ($0["title"] as? String) ?? "")
        }
        DispatchQueue.main.async {
            self.browser?.completeFill(requestId: requestId, logins: logins, error: error)
            call.resolve()
        }
    }

    // MARK: Sync (step 4) — bookmarks, history and tabs as JSON for Liv's JS to encrypt.
    private var otherDeviceTabs: [String: [LivTabRecord]] = [:]
    private var watchedLibraries: Set<String> = []
    private var changeNotice: DispatchWorkItem?

    private func watchLibrary(_ account: String) {
        guard !watchedLibraries.contains(account) else { return }
        watchedLibraries.insert(account)
        LivBrowserLibrary.forAccount(account).onChange = { [weak self] in
            // At most one notice every few seconds while browsing.
            self?.changeNotice?.cancel()
            let work = DispatchWorkItem { self?.notifyListeners("browserLibraryChanged", data: ["account": account]) }
            self?.changeNotice = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: work)
        }
    }

    @objc func exportLibrary(_ call: CAPPluginCall) {
        let account = call.getString("account") ?? ""
        guard LivBrowserStore.isValidAccount(account) else { call.reject("Unknown account", "INVALID"); return }
        DispatchQueue.main.async {
            self.watchLibrary(account)
            call.resolve(["json": LivBrowserLibrary.forAccount(account).exportJSON()])
        }
    }

    // Shared bookmark folders (owner, 2026-12-10): each one shared with the household,
    // with its bookmarks, for Liv's JS to seal with the household key and send…
    @objc func exportShared(_ call: CAPPluginCall) {
        let account = call.getString("account") ?? ""
        guard LivBrowserStore.isValidAccount(account) else { call.reject("Unknown account", "INVALID"); return }
        DispatchQueue.main.async {
            self.watchLibrary(account)
            call.resolve(["json": LivBrowserLibrary.forAccount(account).exportSharedJSON()])
        }
    }

    // …and one folder back from the household (owner = the member who sent it).
    @objc func mergeShared(_ call: CAPPluginCall) {
        let account = call.getString("account") ?? ""
        let json = call.getString("json") ?? ""
        guard LivBrowserStore.isValidAccount(account), json.utf8.count < 2 * 1024 * 1024 else { call.reject("Bad input", "INVALID"); return }
        let owner = call.getString("owner").flatMap { $0.isEmpty ? nil : String($0.prefix(60)) }
        DispatchQueue.main.async {
            LivBrowserLibrary.forAccount(account).mergeShared(json: json, owner: owner)
            call.resolve()
        }
    }

    @objc func mergeLibrary(_ call: CAPPluginCall) {
        let account = call.getString("account") ?? ""
        let json = call.getString("json") ?? ""
        guard LivBrowserStore.isValidAccount(account), json.utf8.count < 8 * 1024 * 1024 else { call.reject("Bad input", "INVALID"); return }
        DispatchQueue.main.async {
            let tabs = LivBrowserLibrary.forAccount(account).merge(json: json)
            var others = self.otherDeviceTabs[account] ?? []
            for t in tabs where !others.contains(where: { $0.url == t.url }) { others.append(t) }
            self.otherDeviceTabs[account] = Array(others.suffix(60))
            if let b = self.browser, b.account == account { b.otherDeviceTabs = self.otherDeviceTabs[account] ?? [] }
            call.resolve()
        }
    }

    // MARK: "Open in Liv" from the share sheet: the Share Extension leaves the address
    // in the shared keychain; it opens here the next time Liv comes to the front.
    public override func load() {
        LivDownloadPreview.clearHolding()
        NotificationCenter.default.addObserver(self, selector: #selector(appBecameActive), name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    @objc private func appBecameActive() {
        guard routingEnabled, let raw = ShareTokenStore.load(account: ShareTokenStore.browserOpenAccount) else { return }
        ShareTokenStore.clear(account: ShareTokenStore.browserOpenAccount)
        let parts = raw.split(separator: "\n", maxSplits: 1).map(String.init)
        guard parts.count == 2, let at = Double(parts[0]), Date().timeIntervalSince1970 - at < 30 * 60,
              let url = URL(string: parts[1]), let s = url.scheme?.lowercased(), s == "http" || s == "https" else { return }
        notifyListeners("browserLink", data: ["url": url.absoluteString], retainUntilConsumed: true)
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

// One website data store per Liv account, used in every view (owner, 2026-12-09).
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

// DuckDuckGo until the owner picks (BROWSER_DESIGN §11). Same list as browser.js.
enum LivBrowserSearch: String {
    case duckduckgo, brave, google
    var label: String {
        switch self {
        case .duckduckgo: return "DuckDuckGo"
        case .brave: return "Brave Search"
        case .google: return "Google"
        }
    }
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

    // The full list (EasyList / EasyPrivacy hosts, ~50,000; scripts/build-browser-blocklist.mjs)
    // ships compressed in the app. The short list above is the fallback if it's missing
    // or doesn't compile.
    private static func bundledList() -> (id: String, json: String)? {
        guard let url = Bundle.main.url(forResource: "LivBlocklist", withExtension: "deflate"),
              let packed = try? Data(contentsOf: url),
              let raw = try? (packed as NSData).decompressed(using: .zlib) as Data,
              let json = String(data: raw, encoding: .utf8) else { return nil }
        return ("LivBlocklist-\(packed.count)", json)
    }

    private static var compiled: WKContentRuleList?
    private static var waiters: [(WKContentRuleList?) -> Void] = []
    static func ruleList(_ done: @escaping (WKContentRuleList?) -> Void) {
        if let c = compiled { done(c); return }
        waiters.append(done)
        guard waiters.count == 1 else { return } // already working on it
        guard let store = WKContentRuleListStore.default() else { finish(nil); return }
        let full = bundledList()
        let id = full?.id ?? identifier
        store.lookUpContentRuleList(forIdentifier: id) { found, _ in
            if let found = found { finish(found); return }
            store.compileContentRuleList(forIdentifier: id, encodedContentRuleList: full?.json ?? rulesJSON()) { list, _ in
                if let list = list { finish(list); return }
                // The full list failed: fall back to the short one.
                store.compileContentRuleList(forIdentifier: identifier, encodedContentRuleList: rulesJSON()) { short, _ in finish(short) }
            }
        }
    }
    private static func finish(_ list: WKContentRuleList?) {
        DispatchQueue.main.async {
            compiled = list
            let w = waiters
            waiters = []
            for f in w { f(list) }
        }
    }

    // Sites where the owner switched blocking off (a broken page), kept on this phone.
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

// The browser sync key in this phone's Keychain (this device only, after first unlock).
enum LivBrowserSyncKey {
    private static let service = "com.mrlukedevans.live.browser-sync"

    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    static func save(_ account: String, key: String, version: Int) -> Bool {
        guard let data = try? JSONSerialization.data(withJSONObject: ["key": key, "version": version]) else { return false }
        let update: [String: Any] = [kSecValueData as String: data,
                                     kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let status = SecItemUpdate(query(account) as CFDictionary, update as CFDictionary)
        if status == errSecSuccess { return true }
        guard status == errSecItemNotFound else { return false }
        var add = query(account)
        add.merge(update) { _, new in new }
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess
    }

    static func load(_ account: String) -> (key: String, version: Int)? {
        var q = query(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &item) == errSecSuccess, let data = item as? Data,
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let key = obj["key"] as? String else { return nil }
        return (key, (obj["version"] as? Int) ?? 1)
    }
}
