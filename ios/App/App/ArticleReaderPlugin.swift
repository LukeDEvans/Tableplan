import Foundation
import UIKit
import WebKit
import Capacitor

// Full-text subscriber articles (NYT, The Economist, Star Tribune) for the Media
// reader, exposed to the web app as the "ArticleReader" plugin
// (native-bridge.js → nativeArticleReader()).
//
// Why native: the server fetch reads pages anonymously from a cloud IP, so the
// papers return a teaser or block it. Here the page loads on the phone itself,
// signed in as the owner, in a real WebKit view:
//   • login({ url, title, hint }) — shows the paper's site in an in-app browser
//     sheet, with `hint` (optional) as one line over the page.
//     The owner signs in once; the cookies stay in the app's default website data
//     store (on the phone only — nothing is sent to our server). Resolves when the
//     sheet closes, with `trail`: the pages the sheet went through (host + path
//     only, never a query, fragment or page content), so a sign-in that stalls
//     can be diagnosed.
//   • extract({ url, script, minChars, timeoutMs }) — loads the article in an
//     invisible web view that shares those cookies, waits for it to render, and
//     evaluates `script` (article-native-reader.js's extractor, which returns a
//     JSON string). Retries a few times while the text is still short (paywall
//     scripts hydrate late). Resolves { json, finalUrl }; json is "null" when
//     nothing was found.
//   • logout({ domain }) — deletes the stored website data for that domain.
//   • cookieNames({ domain }) — the NAMES (never the values) of that domain's
//     unexpired cookies in the app's website data. The web app uses them to tell
//     whether a paper is signed in on this phone (news-device-signin.js) and
//     reports only that answer to the server, so News can collect the paper.
@objc(ArticleReaderPlugin)
public class ArticleReaderPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ArticleReaderPlugin"
    public let jsName = "ArticleReader"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "login", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "extract", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "logout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cookieNames", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "useBrowserAccount", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "autoSignIn", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hasPaperLogin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "storePaperLogin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "forgetPaperLogin", returnType: CAPPluginReturnPromise)
    ]

    // News uses the browser's sign-ins (owner, 2026-12-10; BROWSER_DESIGN open question 5):
    // once the app names the signed-in Liv account, the reader, its sign-in sheet and the
    // "is this paper signed in" check all use that account's browser store, so signing in
    // to a paper once — in News or in Liv's browser — works in both. The first time, the
    // papers' cookies already in the app's default store are copied across.
    static var browserAccount: String?
    static func store() -> WKWebsiteDataStore {
        if let a = browserAccount, LivBrowserStore.isValidAccount(a) { return LivBrowserStore.dataStore(account: a) }
        return .default()
    }

    @objc func useBrowserAccount(_ call: CAPPluginCall) {
        let account = call.getString("account") ?? ""
        guard LivBrowserStore.isValidAccount(account) else { call.reject("Unknown account", "INVALID"); return }
        DispatchQueue.main.async {
            ArticleReaderPlugin.browserAccount = account
            let flag = "articleReader.copiedToBrowser.\(account)"
            guard !UserDefaults.standard.bool(forKey: flag) else { call.resolve(["copied": 0]); return }
            let target = LivBrowserStore.dataStore(account: account).httpCookieStore
            WKWebsiteDataStore.default().httpCookieStore.getAllCookies { cookies in
                let now = Date()
                let keep = cookies.filter { !($0.expiresDate.map { $0 < now } ?? false) }
                let group = DispatchGroup()
                for c in keep { group.enter(); target.setCookie(c) { group.leave() } }
                group.notify(queue: .main) {
                    UserDefaults.standard.set(true, forKey: flag)
                    call.resolve(["copied": keep.count])
                }
            }
        }
    }

    // Running extractions, kept alive until they finish.
    private var jobs: [UUID: ArticleExtractJob] = [:]

    @objc func login(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), let url = URL(string: raw),
              url.scheme == "https" || url.scheme == "http" else {
            call.reject("A valid url is required.")
            return
        }
        let title = call.getString("title") ?? ""
        let hint = call.getString("hint") ?? ""
        DispatchQueue.main.async { [weak self] in
            guard let presenter = self?.bridge?.viewController else {
                call.reject("No view to present from.")
                return
            }
            let browser = ArticleLoginViewController(url: url, titleText: title, hintText: hint) { trail in
                call.resolve(["closed": true, "trail": trail])
            }
            let nav = UINavigationController(rootViewController: browser)
            nav.modalPresentationStyle = .pageSheet
            presenter.present(nav, animated: true)
        }
    }

    @objc func extract(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), let url = URL(string: raw),
              url.scheme == "https" || url.scheme == "http" else {
            call.reject("A valid url is required.")
            return
        }
        guard let script = call.getString("script"), !script.isEmpty else {
            call.reject("An extractor script is required.")
            return
        }
        let minChars = call.getInt("minChars") ?? 2500
        let timeout = Double(call.getInt("timeoutMs") ?? 25000) / 1000.0
        // Early text (owner, 2026-12-14: articles open like emails — the top first).
        // With a requestId, the job also reads the page while it is still loading and
        // sends what it finds as "extractPartial" { requestId, json }. The final
        // answer is unchanged; older app code never passes an id and gets none.
        let requestId = call.getString("requestId") ?? ""
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let host: UIView? = self.bridge?.viewController?.view.window ?? self.bridge?.viewController?.view
            guard let hostView = host else {
                call.reject("No view to host the reader.")
                return
            }
            let id = UUID()
            let onPartial: ((String) -> Void)? = requestId.isEmpty ? nil : { [weak self] json in
                self?.notifyListeners("extractPartial", data: ["requestId": requestId, "json": json])
            }
            let job = ArticleExtractJob(script: script, minChars: minChars, onPartial: onPartial) { [weak self] json, finalUrl, error in
                self?.jobs[id] = nil
                if let json = json {
                    call.resolve(["json": json, "finalUrl": finalUrl ?? ""])
                } else {
                    call.reject(error ?? "Could not read the article.")
                }
            }
            self.jobs[id] = job
            job.start(url: url, in: hostView, timeout: timeout)
        }
    }

    @objc func logout(_ call: CAPPluginCall) {
        guard let domain = call.getString("domain")?.lowercased(), !domain.isEmpty else {
            call.reject("A domain is required.")
            return
        }
        DispatchQueue.main.async {
            let store = ArticleReaderPlugin.store()
            let types = WKWebsiteDataStore.allWebsiteDataTypes()
            store.fetchDataRecords(ofTypes: types) { records in
                let matching = records.filter {
                    let name = $0.displayName.lowercased()
                    return name == domain || name.hasSuffix("." + domain)
                }
                store.removeData(ofTypes: types, for: matching) {
                    call.resolve(["removed": matching.count])
                }
            }
        }
    }

    @objc func cookieNames(_ call: CAPPluginCall) {
        guard let domain = call.getString("domain")?.lowercased(), !domain.isEmpty else {
            call.reject("A domain is required.")
            return
        }
        DispatchQueue.main.async {
            ArticleReaderPlugin.store().httpCookieStore.getAllCookies { cookies in
                let now = Date()
                var names = Set<String>()
                for cookie in cookies {
                    var host = cookie.domain.lowercased()
                    if host.hasPrefix(".") { host.removeFirst() }
                    guard host == domain || host.hasSuffix("." + domain) else { continue }
                    if let expires = cookie.expiresDate, expires < now { continue }
                    if cookie.value.isEmpty { continue }
                    names.insert(cookie.name)
                }
                call.resolve(["names": Array(names).sorted()])
            }
        }
    }

    // ── Paper sign-in by email and password (PAPER_AUTO_SIGNIN_DESIGN.md) ──
    //   autoSignIn({ account, config, script, interactive, title, email?, password? })
    //     Signs in to a paper in a hidden web view that shares the reader's cookies,
    //     typing the email and password the web app passes, or — without them — the
    //     Keychain copy (the password then never crosses into the web view). Resolves
    //     { status: "signed-in" | "needs-person" | "rejected" | "failed" | "handed-over", why }.
    //     interactive: when the site needs a person, the page slides up as the sign-in
    //     sheet, filled in, and it resolves "handed-over" once the sheet closes.
    //   hasPaperLogin({ account, group }) → { has }
    //   storePaperLogin({ account, group, email, password }) — the copy for silent re-sign-in
    //   forgetPaperLogin({ account, group })
    private var signInJobs: [UUID: PaperSignInJob] = [:]

    @objc func autoSignIn(_ call: CAPPluginCall) {
        let account = call.getString("account") ?? ""
        guard let config = call.getObject("config"),
              let group = config["group"] as? String,
              let raw = config["loginUrl"] as? String, let url = URL(string: raw), url.scheme == "https",
              let hosts = config["hosts"] as? [String], !hosts.isEmpty,
              PaperSignInJob.hostAllowed(url.host ?? "", hosts) else {
            call.reject("A valid sign-in config is required.", "INVALID")
            return
        }
        guard let script = call.getString("script"), !script.isEmpty else {
            call.reject("A sign-in script is required.", "INVALID")
            return
        }
        var email = call.getString("email") ?? ""
        var password = call.getString("password") ?? ""
        if email.isEmpty || password.isEmpty {
            guard let saved = PaperLoginKeychain.read(account: account, group: group) else {
                call.reject("No saved login for this paper.", "NO_LOGIN")
                return
            }
            email = saved.email
            password = saved.password
        }
        let interactive = call.getBool("interactive") ?? false
        let title = call.getString("title") ?? ""
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            let host: UIView? = self.bridge?.viewController?.view.window ?? self.bridge?.viewController?.view
            guard let hostView = host else { call.reject("No view to host the sign-in."); return }
            let id = UUID()
            let job = PaperSignInJob(url: url, config: config, script: script, email: email, password: password,
                                     keepPageForPerson: interactive) { [weak self] status, why, page in
                self?.signInJobs[id] = nil
                guard status == "needs-person", interactive, let page = page,
                      let presenter = self?.bridge?.viewController else {
                    call.resolve(["status": status, "why": why])
                    return
                }
                // The site wants the owner (a code, a check): show the page as it is, filled in.
                let sheet = ArticleLoginViewController(adopting: page, titleText: title,
                                                       hintText: "Finish signing in, then tap Done") { _ in
                    call.resolve(["status": "handed-over", "why": why])
                }
                let nav = UINavigationController(rootViewController: sheet)
                nav.modalPresentationStyle = .pageSheet
                presenter.present(nav, animated: true)
            }
            self.signInJobs[id] = job
            job.start(in: hostView)
        }
    }

    @objc func hasPaperLogin(_ call: CAPPluginCall) {
        let has = PaperLoginKeychain.read(account: call.getString("account") ?? "", group: call.getString("group") ?? "") != nil
        call.resolve(["has": has])
    }

    @objc func storePaperLogin(_ call: CAPPluginCall) {
        let ok = PaperLoginKeychain.save(account: call.getString("account") ?? "", group: call.getString("group") ?? "",
                                         email: call.getString("email") ?? "", password: call.getString("password") ?? "")
        if ok { call.resolve(["stored": true]) } else { call.reject("Couldn't keep the login on this phone.", "KEYCHAIN") }
    }

    @objc func forgetPaperLogin(_ call: CAPPluginCall) {
        PaperLoginKeychain.delete(account: call.getString("account") ?? "", group: call.getString("group") ?? "")
        call.resolve(["forgotten": true])
    }
}

// The phone's copy of each paper login, for signing back in without Face ID (owner,
// 2026-12-15, decision 1): this device only, readable after the phone's first unlock,
// never synced to iCloud, used only by autoSignIn. The master copy is the Personal Safe.
enum PaperLoginKeychain {
    static let service = "com.mrlukedevans.live.paper-logins"
    static let groups: Set<String> = ["nyt", "economist", "startribune", "dowjones"]

    private static func itemKey(_ account: String, _ group: String) -> String? {
        guard LivBrowserStore.isValidAccount(account), groups.contains(group) else { return nil }
        return "\(account):\(group)"
    }
    private static func base(_ key: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: key,
         kSecAttrSynchronizable as String: false]
    }

    static func save(account: String, group: String, email: String, password: String) -> Bool {
        guard let key = itemKey(account, group), !email.isEmpty, !password.isEmpty,
              let data = try? JSONSerialization.data(withJSONObject: ["email": email, "password": password]) else { return false }
        SecItemDelete(base(key) as CFDictionary)
        var add = base(key)
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess
    }

    static func read(account: String, group: String) -> (email: String, password: String)? {
        guard let key = itemKey(account, group) else { return nil }
        var q = base(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data,
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: String],
              let email = obj["email"], let password = obj["password"], !email.isEmpty, !password.isEmpty else { return nil }
        return (email, password)
    }

    static func delete(account: String, group: String) {
        guard let key = itemKey(account, group) else { return }
        SecItemDelete(base(key) as CFDictionary)
    }
}

// One hidden sign-in. Main thread only. Each step runs the web app's page script
// (news-auto-signin.js pageStep) with the login as call ARGUMENTS, in WebKit's
// separate client script world, in the main frame only — the page's own scripts can't
// swap the function out, and nothing is typed into another site or a frame.
final class PaperSignInJob: NSObject, WKNavigationDelegate {
    private let url: URL
    private let hosts: [String]
    private let cookieDomain: String
    private let cookieNames: [String]
    private let loginRe: NSRegularExpression?
    private let loginPattern: String
    private let loginFlags: String
    private let maxSeconds: TimeInterval
    private let script: String
    private let email: String
    private let password: String
    private let keepPageForPerson: Bool
    private let completion: (String, String, WKWebView?) -> Void
    private var webView: WKWebView?
    private var finished = false
    private var stepping = false
    private var stepToken = 0
    private var started = Date()
    private var steps = 0
    private var emailSent = 0
    private var passwordSent = 0
    private var linkClicks = 0
    private var quiet = 0 // looks done / nothing to do, in a row
    private static let maxSteps = 30

    static func hostAllowed(_ host: String, _ hosts: [String]) -> Bool {
        let h = host.lowercased()
        return hosts.contains { h == $0.lowercased() || h.hasSuffix("." + $0.lowercased()) }
    }

    init(url: URL, config: [String: Any], script: String, email: String, password: String,
         keepPageForPerson: Bool, completion: @escaping (String, String, WKWebView?) -> Void) {
        self.url = url
        self.hosts = (config["hosts"] as? [String]) ?? []
        self.cookieDomain = ((config["cookieDomain"] as? String) ?? "").lowercased()
        self.cookieNames = (config["cookies"] as? [String]) ?? []
        self.loginPattern = (config["loginPattern"] as? String) ?? ""
        self.loginFlags = (config["loginFlags"] as? String) ?? ""
        loginRe = loginPattern.isEmpty ? nil
            : try? NSRegularExpression(pattern: loginPattern, options: loginFlags.contains("i") ? [.caseInsensitive] : [])
        let secs = (config["maxSeconds"] as? NSNumber)?.doubleValue ?? 40
        self.maxSeconds = min(max(secs, 10), 90)
        self.script = script
        self.email = email
        self.password = password
        self.keepPageForPerson = keepPageForPerson
        self.completion = completion
        super.init()
    }

    func start(in host: UIView) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = ArticleReaderPlugin.store() // the reader's (and the browser's) cookies
        config.preferences.javaScriptCanOpenWindowsAutomatically = true
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.applicationNameForUserAgent = ArticleWebIdentity.applicationName
        let wv = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844), configuration: config)
        wv.navigationDelegate = self
        wv.alpha = 0.01
        wv.isUserInteractionEnabled = false
        wv.accessibilityElementsHidden = true
        host.insertSubview(wv, at: 0) // behind the app; must be in a window to run scripts
        webView = wv
        started = Date()
        wv.load(URLRequest(url: url))
        schedule(after: 3.0)
        DispatchQueue.main.asyncAfter(deadline: .now() + maxSeconds + 1) { [weak self] in
            self?.finish("needs-person", "timeout")
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        schedule(after: 1.2)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        if ns.domain == "WebKitErrorDomain" { return }
        if steps == 0 { finish("failed", "offline") }
    }

    // Only web pages, and no app-store or custom-scheme hops out of the hidden view.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let scheme = navigationAction.request.url?.scheme?.lowercased() ?? ""
        decisionHandler(scheme == "https" || scheme == "http" || scheme == "about" || scheme == "blob" || scheme == "data" ? .allow : .cancel)
    }

    private func schedule(after delay: TimeInterval) {
        guard !finished else { return }
        stepToken += 1
        let token = stepToken
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self = self, token == self.stepToken else { return }
            self.step()
        }
    }

    private func step() {
        guard !finished, !stepping, let wv = webView else { return }
        steps += 1
        if steps > Self.maxSteps || Date().timeIntervalSince(started) > maxSeconds {
            finish("needs-person", "timeout")
            return
        }
        stepping = true
        let args: [String: Any] = [
            "creds": ["email": email, "password": password],
            "cfg": ["hosts": hosts, "loginPattern": loginPattern, "loginFlags": loginFlags],
            "progress": ["emailSent": emailSent, "passwordSent": passwordSent, "linkClicks": linkClicks]
        ]
        wv.callAsyncJavaScript(script, arguments: args, in: nil, in: .defaultClient) { [weak self] result in
            guard let self = self else { return }
            self.stepping = false
            guard !self.finished else { return }
            guard case .success(let value) = result, let json = value as? String,
                  let data = json.data(using: .utf8),
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                self.schedule(after: 1.0) // the page was changing under the script
                return
            }
            let action = obj["action"] as? String ?? "idle"
            let why = obj["why"] as? String ?? ""
            let pageUrl = obj["url"] as? String ?? ""
            let linkShowing = obj["link"] as? Bool ?? false
            switch action {
            case "email": self.emailSent += 1; self.quiet = 0; self.schedule(after: 2.0)
            case "password": self.passwordSent += 1; self.quiet = 0; self.schedule(after: 2.5)
            case "link": self.linkClicks += 1; self.quiet = 0; self.schedule(after: 2.0)
            case "person": self.finish("needs-person", why)
            case "rejected": self.finish("rejected", "wrong-login")
            default: self.checkDone(pageUrl, linkShowing: linkShowing)
            }
        }
    }

    private func isLoginPage(_ s: String) -> Bool {
        guard let re = loginRe else { return false }
        return re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    // Nothing left to type: signed in? A known session cookie settles it; for papers
    // without one, a page that has left the sign-in pages after the password went in.
    private func checkDone(_ pageUrl: String, linkShowing: Bool) {
        hasSessionCookie { [weak self] has in
            guard let self = self, !self.finished else { return }
            let unknownCookies = self.cookieNames.isEmpty
            // Off the sign-in pages with no "Sign in" link left: what a signed-in page looks like.
            let left = !self.isLoginPage(pageUrl) && !linkShowing
            self.quiet += 1
            if self.passwordSent > 0 {
                if has || (unknownCookies && left && self.quiet >= 2) { self.finish("signed-in", ""); return }
            } else if self.emailSent == 0 {
                // Never shown a form: already signed in (a shared Dow Jones session, or a
                // Sign in link that came straight back signed in), once the page settles.
                if has || (unknownCookies && left && self.quiet >= 3) { self.finish("signed-in", "already"); return }
            }
            if self.quiet >= 6 { self.finish("needs-person", "stuck"); return }
            self.schedule(after: 1.5)
        }
    }

    private func hasSessionCookie(_ done: @escaping (Bool) -> Void) {
        guard !cookieNames.isEmpty, let store = webView?.configuration.websiteDataStore.httpCookieStore else { done(false); return }
        let domain = cookieDomain
        let wanted = Set(cookieNames)
        store.getAllCookies { cookies in
            let now = Date()
            let found = cookies.contains { c in
                var host = c.domain.lowercased()
                if host.hasPrefix(".") { host.removeFirst() }
                guard host == domain || host.hasSuffix("." + domain) else { return false }
                if let exp = c.expiresDate, exp < now { return false }
                return wanted.contains(c.name) && !c.value.isEmpty
            }
            done(found)
        }
    }

    private func finish(_ status: String, _ why: String) {
        guard !finished else { return }
        finished = true
        stepToken += 1
        let wv = webView
        webView = nil
        wv?.navigationDelegate = nil
        if status == "needs-person" && keepPageForPerson, let page = wv {
            completion(status, why, page) // the sign-in sheet takes the page over
            return
        }
        wv?.stopLoading()
        wv?.removeFromSuperview()
        completion(status, why, nil)
    }
}

// How both web views identify themselves: as Safari. A bare WKWebView user agent
// has no "Version/… Safari/…"; sign-in pages treat it as an embedded browser, and
// bot checks (NYT's) block a page whose user agent differs from the one the
// session was made with — so the hidden reader must match the sign-in sheet.
enum ArticleWebIdentity {
    static let applicationName = "Version/18.0 Mobile/15E148 Safari/604.1"
}

// One invisible page load + extraction. Main thread only.
final class ArticleExtractJob: NSObject, WKNavigationDelegate {
    private let script: String
    private let minChars: Int
    private let completion: (String?, String?, String?) -> Void
    private var webView: WKWebView?
    private var finished = false
    private var attempts = 0
    private var lastJson: String?
    private static let maxAttempts = 5
    private static let retryDelay: TimeInterval = 1.5
    // Early text: read the page every half second from the moment it starts to
    // arrive, and pass on each read that has grown, until it is as long as the
    // final answer needs or the job ends. Bounded: at most 40 reads.
    private let onPartial: ((String) -> Void)?
    private var partialPolling = false
    private var partialReads = 0
    private var partialSent = 0
    private static let partialInterval: TimeInterval = 0.5
    private static let partialMaxReads = 40

    init(script: String, minChars: Int, onPartial: ((String) -> Void)? = nil, completion: @escaping (String?, String?, String?) -> Void) {
        self.script = script
        self.minChars = minChars
        self.onPartial = onPartial
        self.completion = completion
        super.init()
    }

    // The first bytes of the page are in: start reading it early.
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard onPartial != nil, !partialPolling else { return }
        partialPolling = true
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.partialInterval) { [weak self] in
            self?.readPartial()
        }
    }

    private func readPartial() {
        guard !finished, let wv = webView, partialReads < Self.partialMaxReads, partialSent < minChars else { return }
        partialReads += 1
        wv.evaluateJavaScript(script) { [weak self] result, _ in
            guard let self = self, !self.finished else { return }
            if let json = result as? String, json != "null", json.count >= 400, json.count > self.partialSent + 300 {
                self.partialSent = json.count
                self.onPartial?(json)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + Self.partialInterval) { [weak self] in
                self?.readPartial()
            }
        }
    }

    func start(url: URL, in host: UIView, timeout: TimeInterval) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = ArticleReaderPlugin.store() // shares the login sheet's cookies (the browser's, once set)
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.allowsInlineMediaPlayback = false
        config.applicationNameForUserAgent = ArticleWebIdentity.applicationName
        // A phone-sized frame so the site renders its normal mobile layout.
        let wv = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844), configuration: config)
        wv.navigationDelegate = self
        wv.alpha = 0.01
        wv.isUserInteractionEnabled = false
        wv.accessibilityElementsHidden = true
        host.insertSubview(wv, at: 0) // behind the app; must be in a window to run scripts
        webView = wv
        wv.load(URLRequest(url: url))
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [weak self] in
            self?.runExtractor(final: true)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.retryDelay) { [weak self] in
            self?.runExtractor(final: false)
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleLoadError(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        handleLoadError(error)
    }

    // Only web pages: no app-store / custom-scheme hops out of the hidden view.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let scheme = navigationAction.request.url?.scheme?.lowercased() ?? ""
        decisionHandler(scheme == "https" || scheme == "http" || scheme == "about" || scheme == "blob" || scheme == "data" ? .allow : .cancel)
    }

    private func handleLoadError(_ error: Error) {
        let ns = error as NSError
        // -999 = a load cancelled by a redirect or a newer load; not a failure.
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        // Frame-load interruptions (e.g. a policy cancel) — the page may still be usable.
        if ns.domain == "WebKitErrorDomain" { return }
        runExtractor(final: true, loadError: error.localizedDescription)
    }

    private func runExtractor(final: Bool, loadError: String? = nil) {
        guard !finished, let wv = webView else { return }
        attempts += 1
        wv.evaluateJavaScript(script) { [weak self] result, _ in
            guard let self = self, !self.finished else { return }
            let json = result as? String
            if let json = json, json != "null" {
                if self.lastJson == nil || json.count > (self.lastJson?.count ?? 0) { self.lastJson = json }
            }
            let longEnough = (self.lastJson?.count ?? 0) >= self.minChars
            if final || longEnough || self.attempts >= Self.maxAttempts {
                if let best = self.lastJson {
                    self.finish(json: best, error: nil)
                } else if final || self.attempts >= Self.maxAttempts {
                    self.finish(json: "null", error: loadError)
                }
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + Self.retryDelay) { [weak self] in
                self?.runExtractor(final: false)
            }
        }
    }

    private func finish(json: String?, error: String?) {
        guard !finished else { return }
        finished = true
        let finalUrl = webView?.url?.absoluteString
        webView?.stopLoading()
        webView?.navigationDelegate = nil
        webView?.removeFromSuperview()
        webView = nil
        if let error = error, json == "null" {
            completion(nil, nil, error)
        } else {
            completion(json, finalUrl, nil)
        }
    }
}

// The in-app browser sheet used to sign in to a paper.
final class ArticleLoginViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private let startUrl: URL?
    // A hidden sign-in's page, handed over when the site needs a person (autoSignIn).
    private var adopted: WKWebView?
    private let titleText: String
    // One line over the page, e.g. how to sign in ("Google sign-in doesn't work here").
    private let hintText: String
    private let onClose: ([String]) -> Void
    private var reported = false
    // Steps the sheet went through ("main"/"popup" + event + host/path), capped.
    private var trail: [String] = []
    private static let trailCap = 80
    private var webView: WKWebView!
    // A sign-in provider's popup (Sign in with Apple), shown over the page.
    private var popupView: WKWebView?
    private let progress = UIProgressView(progressViewStyle: .bar)
    private var progressObservation: NSKeyValueObservation?

    init(url: URL, titleText: String, hintText: String = "", onClose: @escaping ([String]) -> Void) {
        self.startUrl = url
        self.titleText = titleText
        self.hintText = hintText
        self.onClose = onClose
        super.init(nibName: nil, bundle: nil)
    }

    init(adopting page: WKWebView, titleText: String, hintText: String = "", onClose: @escaping ([String]) -> Void) {
        self.startUrl = nil
        self.adopted = page
        self.titleText = titleText
        self.hintText = hintText
        self.onClose = onClose
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        title = titleText.isEmpty ? "Sign in" : titleText
        if !hintText.isEmpty { navigationItem.prompt = hintText }
        navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(done))
        navigationItem.leftBarButtonItems = [
            UIBarButtonItem(image: UIImage(systemName: "chevron.backward"), style: .plain, target: self, action: #selector(goBack)),
            UIBarButtonItem(barButtonSystemItem: .refresh, target: self, action: #selector(reload))
        ]

        if let page = adopted {
            // Already loaded and filled in by the hidden sign-in: bring it on screen.
            page.removeFromSuperview()
            page.alpha = 1
            page.isUserInteractionEnabled = true
            page.accessibilityElementsHidden = false
            webView = page
        } else {
            let config = WKWebViewConfiguration()
            config.websiteDataStore = ArticleReaderPlugin.store()
            // A provider's popup may open a moment after the tap (after the page asks
            // its own server for the sign-in request), not directly inside it.
            config.preferences.javaScriptCanOpenWindowsAutomatically = true
            // Identify as Safari. A bare WKWebView user agent has no "Version/… Safari/…",
            // and sign-in pages (Apple's included) treat it as an embedded browser and
            // can take a path that never finishes.
            config.applicationNameForUserAgent = ArticleWebIdentity.applicationName
            webView = WKWebView(frame: .zero, configuration: config)
        }
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.translatesAutoresizingMaskIntoConstraints = false
        progress.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        view.addSubview(progress)
        NSLayoutConstraint.activate([
            progress.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            progress.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            progress.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        progressObservation = webView.observe(\.estimatedProgress, options: [.new]) { [weak self] wv, _ in
            self?.progress.progress = Float(wv.estimatedProgress)
            self?.progress.isHidden = wv.estimatedProgress >= 1
        }
        if adopted == nil, let startUrl = startUrl { webView.load(URLRequest(url: startUrl)) }
        adopted = nil
    }

    // ── Sign-in trail (diagnostics) ──
    private func where_(_ url: URL?) -> String {
        guard let url = url else { return "-" }
        let host = url.host ?? (url.scheme ?? "?")
        let path = url.path.isEmpty ? "/" : url.path
        return host + String(path.prefix(80))
    }
    private func note(_ wv: WKWebView?, _ event: String, _ url: URL? = nil) {
        guard trail.count < Self.trailCap else { return }
        let which = (wv != nil && wv === popupView) ? "popup" : "main"
        let t = Int(Date().timeIntervalSince1970) % 100000
        trail.append("\(t) \(which) \(event) \(url == nil ? "" : where_(url))")
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        note(webView, "start", webView.url)
    }
    func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
        note(webView, "redirect", webView.url)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        note(webView, "loaded", webView.url)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        let ns = error as NSError
        note(webView, "failed \(ns.domain)#\(ns.code)", webView.url)
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let ns = error as NSError
        note(webView, "failed-early \(ns.domain)#\(ns.code)", webView.url)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        note(webView, "process-ended", webView.url)
    }

    // Login pages open their provider (Sign in with Apple) in a popup and wait for
    // it to hand the result back to the page that opened it (window.opener). So
    // the popup must be a real second web view on top of the page: loading it in
    // place of the page loses the opener, and the sign-in then ends at Apple's
    // checkmark with nothing to receive it. WebKit requires the popup to be built
    // from the configuration it passes in (that is what links it to its opener).
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard navigationAction.targetFrame == nil else { return nil }
        note(webView, "opens-popup", navigationAction.request.url)
        // A popup opening another window: keep it in the popup.
        if let popup = popupView, webView === popup {
            popup.load(navigationAction.request)
            return nil
        }
        closePopup()
        let popup = WKWebView(frame: .zero, configuration: configuration)
        popup.navigationDelegate = self
        popup.uiDelegate = self
        popup.allowsBackForwardNavigationGestures = true
        popup.translatesAutoresizingMaskIntoConstraints = false
        view.insertSubview(popup, belowSubview: progress)
        NSLayoutConstraint.activate([
            popup.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            popup.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            popup.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            popup.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        popupView = popup
        return popup
    }

    // The popup closed itself (window.close()) once it handed its result back.
    func webViewDidClose(_ webView: WKWebView) {
        note(webView, "closed-itself")
        if let popup = popupView, webView === popup { closePopup() }
    }

    private func closePopup() {
        guard let popup = popupView else { return }
        popupView = nil
        popup.stopLoading()
        popup.navigationDelegate = nil
        popup.uiDelegate = nil
        popup.removeFromSuperview()
    }

    @objc private func done() { dismiss(animated: true) }
    // Back steps the popup back, or closes it; otherwise it steps the page back.
    @objc private func goBack() {
        if let popup = popupView {
            if popup.canGoBack { popup.goBack() } else { closePopup() }
            return
        }
        if webView.canGoBack { webView.goBack() }
    }
    @objc private func reload() {
        if let popup = popupView { popup.reload() } else { webView.reload() }
    }

    // Fires for Done and for a swipe-down dismiss alike.
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        let dismissed = isBeingDismissed || (navigationController?.isBeingDismissed ?? false) || presentingViewController == nil
        if dismissed && !reported {
            reported = true
            progressObservation = nil
            let last: WKWebView? = popupView ?? webView
            note(last, "sheet-closed", last?.url)
            onClose(trail)
        }
    }
}
