import UIKit
import WebKit

// Liv using her own browser for the person (BROWSER_DESIGN.md §12, step 6; the app
// side is browser-agent.js). The owner, 2026-12-10: she sees pages as a text outline.
//
// Rules this file keeps, whatever the app asks:
//   • Her OWN website data store ("liv-<account>"), never the person's, never
//     private browsing. None of their sign-ins unless they sign in on her screen.
//   • Her screen is on top while she works: what she's doing, the real domain, and
//     Stop. Stop closes it and refuses everything for two minutes.
//   • No script message handlers. Her outline and actions run in their own content
//     world ("LivAgent"); the page can't see or call them.
//   • Never types into password, card or code fields (checked here too).
//   • Only http(s); never opens another app; no downloads; pop-ups load in place.
//   • Confirms ("Liv wants to tap 'Place order'…") are native alerts over the page.
final class LivAgentSession {
    static let shared = LivAgentSession()
    private(set) weak var screen: LivAgentViewController?
    private var stoppedUntil = Date.distantPast

    var isStopped: Bool { Date() < stoppedUntil }
    func stop() { stoppedUntil = Date().addingTimeInterval(120) }

    // Liv's screen for this account, presenting it if needed.
    func screen(account: String, theme: LivBrowserTheme, over host: UIViewController?, _ done: @escaping (LivAgentViewController?) -> Void) {
        if let s = screen, s.account == account, s.presentingViewController != nil { done(s); return }
        guard var top = host else { done(nil); return }
        while let next = top.presentedViewController, !next.isBeingDismissed { top = next }
        let vc = LivAgentViewController(account: account, theme: theme)
        vc.modalPresentationStyle = .fullScreen
        vc.onStop = { [weak self] in self?.stop() }
        screen = vc
        top.present(vc, animated: true) { done(vc) }
    }

    func close() {
        guard let s = screen else { return }
        s.dismiss(animated: true)
        screen = nil
    }
}

final class LivAgentViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    static let world = WKContentWorld.world(name: "LivAgent")
    let account: String
    var onStop: (() -> Void)?

    private let theme: LivBrowserTheme
    private var webView: WKWebView!
    private let bar = UIView()
    private let badge = UILabel()
    private let status = UILabel()
    private let hostLabel = UILabel()
    private let stopButton = UIButton(type: .system)
    private let progress = UIProgressView(progressViewStyle: .bar)
    private var observations: [NSKeyValueObservation] = []
    private var loadWaiters: [(Bool) -> Void] = []
    private var navigating = false
    private var lastError: String?

    init(account: String, theme: LivBrowserTheme) {
        self.account = account
        self.theme = theme
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }
    deinit { observations.removeAll() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = theme.background ?? .systemBackground

        bar.backgroundColor = (theme.tint ?? .systemIndigo).withAlphaComponent(0.14)
        badge.text = "Liv is browsing"
        badge.font = .preferredFont(forTextStyle: .headline)
        badge.textColor = theme.ink ?? .label
        status.font = .preferredFont(forTextStyle: .subheadline)
        status.textColor = .secondaryLabel
        status.numberOfLines = 2
        status.text = "Getting ready…"
        hostLabel.font = .preferredFont(forTextStyle: .footnote)
        hostLabel.textColor = .secondaryLabel
        stopButton.setTitle("Stop", for: .normal)
        stopButton.setTitleColor(.systemRed, for: .normal)
        stopButton.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        stopButton.addTarget(self, action: #selector(stopTapped), for: .touchUpInside)
        progress.progressTintColor = theme.tint
        progress.trackTintColor = .clear

        let texts = UIStackView(arrangedSubviews: [badge, status, hostLabel])
        texts.axis = .vertical
        texts.spacing = 2
        [bar, texts, stopButton, progress].forEach { $0.translatesAutoresizingMaskIntoConstraints = false }
        view.addSubview(bar)
        bar.addSubview(texts)
        bar.addSubview(stopButton)
        bar.addSubview(progress)

        let config = WKWebViewConfiguration()
        config.websiteDataStore = LivBrowserStore.dataStore(account: "liv-\(account)")
        config.applicationNameForUserAgent = "Version/26.0 Mobile/15E148 Safari/604.1"
        config.upgradeKnownHostsToHTTPS = true
        config.preferences.isFraudulentWebsiteWarningEnabled = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.dataDetectorTypes = []
        let wv = WKWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.isInspectable = false
        wv.allowsBackForwardNavigationGestures = false
        wv.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(wv)
        webView = wv
        LivBrowserBlocking.ruleList { [weak self] list in
            DispatchQueue.main.async { if let list = list { self?.webView?.configuration.userContentController.add(list) } }
        }

        let g = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            bar.topAnchor.constraint(equalTo: view.topAnchor),
            bar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            texts.topAnchor.constraint(equalTo: g.topAnchor, constant: 8),
            texts.leadingAnchor.constraint(equalTo: g.leadingAnchor, constant: 14),
            texts.trailingAnchor.constraint(lessThanOrEqualTo: stopButton.leadingAnchor, constant: -10),
            stopButton.trailingAnchor.constraint(equalTo: g.trailingAnchor, constant: -14),
            stopButton.centerYAnchor.constraint(equalTo: texts.centerYAnchor),
            progress.topAnchor.constraint(equalTo: texts.bottomAnchor, constant: 8),
            progress.leadingAnchor.constraint(equalTo: bar.leadingAnchor),
            progress.trailingAnchor.constraint(equalTo: bar.trailingAnchor),
            progress.heightAnchor.constraint(equalToConstant: 2),
            bar.bottomAnchor.constraint(equalTo: progress.bottomAnchor),
            wv.topAnchor.constraint(equalTo: bar.bottomAnchor),
            wv.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            wv.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            wv.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        observations = [
            wv.observe(\.estimatedProgress) { [weak self] wv, _ in
                self?.progress.isHidden = !wv.isLoading
                self?.progress.setProgress(Float(wv.estimatedProgress), animated: true)
            },
            wv.observe(\.url) { [weak self] wv, _ in self?.showHost(wv.url) }
        ]
    }

    private func showHost(_ url: URL?) {
        guard let url = url else { hostLabel.text = ""; return }
        let secure = url.scheme?.lowercased() == "https"
        hostLabel.text = "\(secure ? "🔒 " : "⚠︎ ")\(LivBrowserAddress.displayHost(url))"
    }

    func setStatus(_ text: String) { status.text = text }

    @objc private func stopTapped() {
        onStop?()
        loadWaiters.forEach { $0(false) }
        loadWaiters.removeAll()
        webView.stopLoading()
        LivAgentSession.shared.close()
    }

    // MARK: Actions (called by the plugin on the main thread)

    func open(_ url: URL, done: @escaping ([String: Any]) -> Void) {
        setStatus("Opening \(LivBrowserAddress.displayHost(url))…")
        lastError = nil
        waitForLoad(start: { self.webView.load(URLRequest(url: url)) }) { [weak self] _ in self?.readOutline(done) }
    }

    func read(_ done: @escaping ([String: Any]) -> Void) {
        setStatus("Reading the page")
        readOutline(done)
    }

    func scroll(up: Bool, done: @escaping ([String: Any]) -> Void) {
        setStatus(up ? "Scrolling up" : "Scrolling down")
        webView.evaluateJavaScript("window.scrollBy(0, \(up ? "-" : "")Math.round(innerHeight * 0.85)); true", in: nil, in: Self.world) { [weak self] _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { self?.readOutline(done) }
        }
    }

    func back(_ done: @escaping ([String: Any]) -> Void) {
        guard webView.canGoBack else { done(["error": "There's no page to go back to."]); return }
        setStatus("Going back")
        waitForLoad(start: { self.webView.goBack() }) { [weak self] _ in self?.readOutline(done) }
    }

    func describe(ref: String, done: @escaping ([String: Any]) -> Void) {
        act(["op": "describe", "ref": ref], settle: false, done: done)
    }

    func click(ref: String, label: String, done: @escaping ([String: Any]) -> Void) {
        setStatus("Tapping \"\(label.prefix(60))\"")
        act(["op": "click", "ref": ref], settle: true, done: done)
    }

    func type(ref: String, label: String, text: String, submit: Bool, done: @escaping ([String: Any]) -> Void) {
        setStatus("Typing into \"\(label.prefix(60))\"\(submit ? " and sending" : "")")
        act(["op": "type", "ref": ref, "text": text, "submit": submit], settle: true, done: done)
    }

    func choose(ref: String, option: String, done: @escaping ([String: Any]) -> Void) {
        setStatus("Choosing \"\(option.prefix(60))\"")
        act(["op": "choose", "ref": ref, "option": option], settle: true, done: done)
    }

    func confirm(_ message: String, done: @escaping (Bool) -> Void) {
        guard presentedViewController == nil else { done(false); return }
        setStatus("Waiting for your OK")
        let a = UIAlertController(title: "OK for Liv to do this?", message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in done(false) })
        a.addAction(UIAlertAction(title: "Go ahead", style: .default) { _ in done(true) })
        present(a, animated: true)
    }

    // Runs one action in Liv's content world, waits for the page to settle, reads again.
    private func act(_ args: [String: Any], settle: Bool, done: @escaping ([String: Any]) -> Void) {
        let before = webView.url
        navigating = false
        webView.callAsyncJavaScript(LivAgentScripts.action, arguments: args, in: nil, in: Self.world) { [weak self] result in
            guard let self = self else { return }
            var out: [String: Any] = [:]
            switch result {
            case .success(let value):
                if let s = value as? String, let data = s.data(using: .utf8),
                   let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { out = obj }
            case .failure(let e):
                // A navigation can tear the script down mid-call; that's a success here.
                if self.webView.url == before { out = ["error": e.localizedDescription] }
            }
            if out["error"] != nil || !settle { out["url"] = out["url"] ?? self.webView.url?.absoluteString ?? ""; done(out); return }
            // A tap may start a page load: give it a moment, then wait for it to finish.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                if self.navigating || self.webView.isLoading {
                    self.waitForLoad(start: nil) { _ in self.readOutline(done) }
                } else {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { self.readOutline(done) }
                }
            }
        }
    }

    private func readOutline(_ done: @escaping ([String: Any]) -> Void) {
        if let err = lastError { lastError = nil; done(["error": err]); return }
        webView.evaluateJavaScript(LivAgentScripts.outline, in: nil, in: Self.world) { [weak self] result in
            var page: [String: Any] = [:]
            if case .success(let value) = result, let s = value as? String, let data = s.data(using: .utf8),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] { page = obj }
            if page.isEmpty { page = ["url": self?.webView.url?.absoluteString ?? "", "title": self?.webView.title ?? "", "text": "", "items": []] }
            self?.setStatus("Looking at the page")
            done(["page": page])
        }
    }

    // Starts a load (or waits for one already going) and calls back when it ends, or after 15 s.
    private func waitForLoad(start: (() -> Void)?, _ done: @escaping (Bool) -> Void) {
        var finished = false
        let finish: (Bool) -> Void = { ok in if !finished { finished = true; done(ok) } }
        loadWaiters.append(finish)
        start?()
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) { finish(false) }
    }

    private func loadEnded(ok: Bool) {
        navigating = false
        let waiting = loadWaiters
        loadWaiters.removeAll()
        waiting.forEach { $0(ok) }
    }

    // MARK: Navigation rules

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        let scheme = url.scheme?.lowercased() ?? ""
        let isMain = navigationAction.targetFrame?.isMainFrame ?? true
        switch scheme {
        case "https": break
        case "http":
            // HTTPS first; Liv never goes on to a plain-http page.
            if isMain, var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) {
                parts.scheme = "https"
                if parts.port == 80 { parts.port = nil }
                decisionHandler(.cancel)
                if let secure = parts.url { webView.load(URLRequest(url: secure)) }
                return
            }
        case "about", "data", "blob": decisionHandler(.allow); return
        default:
            // Never another app from Liv's browser.
            decisionHandler(.cancel)
            return
        }
        if isMain { navigating = true }
        if isMain, let clean = LivBrowserAddress.stripped(url) {
            decisionHandler(.cancel)
            webView.load(URLRequest(url: clean))
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if navigationResponse.isForMainFrame && !navigationResponse.canShowMIMEType {
            decisionHandler(.cancel)
            lastError = "That link is a download — Liv doesn't download files."
            loadEnded(ok: false)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loadEnded(ok: true) }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        lastError = "The page didn't open: \(ns.localizedDescription)"
        loadEnded(ok: false)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        loadEnded(ok: false)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil, let url = navigationAction.request.url { webView.load(URLRequest(url: url)) }
        return nil
    }

    // Page dialogs are answered quietly (Liv can't read them; the person isn't asked by a page).
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) { completionHandler() }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) { completionHandler(false) }
    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) { completionHandler(nil) }
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) { decisionHandler(.deny) }
}

// Liv's outline and action scripts. They run only in the LivAgent content world.
enum LivAgentScripts {
    static let outline = #"""
(() => {
  const W = globalThis;
  const refs = W.__livRefs || (W.__livRefs = new Map());
  refs.clear();
  let next = 0;
  const clean = (t) => String(t || "").replace(/\s+/g, " ").trim();
  const SENS = /pass(word|code|phrase)?\b|\bpin\b|card ?(number|no)|cc-?(number|csc|exp)|credit ?card|\bcvv\b|\bcvc\b|\bcsc\b|security ?code|one.?time|\botp\b|verification ?code|2fa|\bssn\b|social security|routing|account ?number|\biban\b/i;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity || 1) > 0.05;
  };
  const labelOf = (el) => {
    const aria = el.getAttribute("aria-label"); if (aria && clean(aria)) return clean(aria);
    const by = el.getAttribute("aria-labelledby");
    if (by) { const t = clean(by.split(/\s+/).map((id) => document.getElementById(id)?.innerText || "").join(" ")); if (t) return t; }
    if (el.labels && el.labels.length) { const t = clean(el.labels[0].innerText); if (t) return t; }
    const tag = el.tagName.toLowerCase();
    if (tag === "input" && /^(submit|button|reset)$/i.test(el.type || "")) return clean(el.value);
    const inner = clean(el.innerText); if (inner) return inner.slice(0, 120);
    return clean(el.getAttribute("placeholder") || el.getAttribute("title") || el.getAttribute("alt") || el.querySelector?.("img[alt]")?.alt || el.name || "");
  };
  const sensitive = (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag !== "input" && tag !== "textarea") return false;
    if ((el.type || "").toLowerCase() === "password") return true;
    if (/password|cc-|one-time-code/i.test(el.getAttribute("autocomplete") || "")) return true;
    return SENS.test(`${labelOf(el)} ${el.name || ""} ${el.id || ""}`);
  };
  const describe = (el, ref) => {
    const tag = el.tagName.toLowerCase();
    const type = tag === "input" ? String(el.type || "text").toLowerCase() : "";
    const form = el.form || el.closest("form");
    const formSensitive = !!(form && [...form.querySelectorAll("input,textarea")].some(sensitive));
    const submit = (tag === "button" && String(el.getAttribute("type") || "submit").toLowerCase() === "submit" && !!form) || (tag === "input" && (type === "submit" || type === "image"));
    const it = { ref, tag, role: el.getAttribute("role") || "", type, label: labelOf(el).slice(0, 120), name: clean(el.name || el.id || "").slice(0, 60),
      autocomplete: el.getAttribute("autocomplete") || "", disabled: !!el.disabled || el.getAttribute("aria-disabled") === "true",
      submit, formSensitive, sensitive: sensitive(el) };
    if ((tag === "input" || tag === "textarea") && !it.sensitive && type !== "checkbox" && type !== "radio") it.value = String(el.value || "").slice(0, 80);
    if (type === "checkbox" || type === "radio") it.checked = !!el.checked;
    if (tag === "select") { it.options = [...el.options].slice(0, 12).map((o) => clean(o.text)); it.value = clean(el.options[el.selectedIndex]?.text || ""); }
    if (tag === "a") it.href = String(el.href || "").slice(0, 200);
    return it;
  };
  W.__livDescribe = describe;
  const sel = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[contenteditable="true"]';
  const items = [];
  let more = false;
  const vh = innerHeight || 800;
  for (const el of document.querySelectorAll(sel)) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.top > vh * 2.5) { more = true; continue; }
    if (r.bottom < -vh) continue;
    if (items.length >= 150) { more = true; break; }
    const ref = "e" + (++next);
    refs.set(ref, el);
    items.push(describe(el, ref));
  }
  const text = String(document.body?.innerText || "").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim().slice(0, 6000);
  return JSON.stringify({ url: location.href, title: document.title, text, items, more });
})()
"""#

    // Arguments: op ("describe" | "click" | "type" | "choose"), ref, text, submit, option.
    static let action = #"""
const W = globalThis;
const el = W.__livRefs && W.__livRefs.get(ref);
if (!el || !el.isConnected) return JSON.stringify({ error: "That item isn't on the page any more — read the page again." });
const info = W.__livDescribe ? W.__livDescribe(el, ref) : null;
if (op === "describe") return JSON.stringify({ item: info, url: location.href });
try { el.scrollIntoView({ block: "center", inline: "nearest" }); } catch (e) {}
const fire = (name) => el.dispatchEvent(new Event(name, { bubbles: true }));
if (op === "click") {
  if (info && info.disabled) return JSON.stringify({ error: "That button is greyed out." });
  try { el.focus({ preventScroll: true }); } catch (e) {}
  el.click();
  return JSON.stringify({ ok: true });
}
if (op === "type") {
  if (!info || info.sensitive) return JSON.stringify({ error: "Liv doesn't type into password, card or code fields." });
  el.focus();
  if (el.isContentEditable) {
    el.textContent = String(text);
  } else {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, String(text)); else el.value = String(text);
  }
  fire("input"); fire("change");
  if (submit) {
    const form = el.form || el.closest("form");
    if (form) { if (form.requestSubmit) form.requestSubmit(); else form.submit(); }
    else {
      const o = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true };
      el.dispatchEvent(new KeyboardEvent("keydown", o)); el.dispatchEvent(new KeyboardEvent("keypress", o)); el.dispatchEvent(new KeyboardEvent("keyup", o));
    }
  }
  return JSON.stringify({ ok: true });
}
if (op === "choose") {
  if (el.tagName !== "SELECT") return JSON.stringify({ error: "That isn't a drop-down." });
  const want = String(option || "").trim().toLowerCase();
  const opts = [...el.options];
  const hit = opts.find((o) => o.text.trim().toLowerCase() === want) || opts.find((o) => o.text.toLowerCase().includes(want));
  if (!hit) return JSON.stringify({ error: `No option like "${option}".` });
  el.value = hit.value; fire("input"); fire("change");
  return JSON.stringify({ ok: true });
}
return JSON.stringify({ error: "Unknown action." });
"""#
}
