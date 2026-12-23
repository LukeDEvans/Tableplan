import UIKit
import WebKit
import QuickLook

// The browser screen (BROWSER_DESIGN.md §4–8). Native address bar and toolbar; one
// WKWebView per tab, all on the signed-in account's website data store (or a
// throw-away store while browsing privately). No script message handlers, ever.

final class LivBrowserTab {
    let id: String
    let webView: WKWebView
    var observations: [NSKeyValueObservation] = []
    // A restored tab loads only when it's first shown.
    var waitingURL: URL?
    var savedTitle: String

    init(id: String, webView: WKWebView, waitingURL: URL? = nil, title: String = "") {
        self.id = id
        self.webView = webView
        self.waitingURL = waitingURL
        self.savedTitle = title
    }

    var url: URL? { webView.url ?? waitingURL }
    var title: String { webView.title.flatMap { $0.isEmpty ? nil : $0 } ?? savedTitle }
}

final class LivBrowserViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, UITextFieldDelegate,
                                      WKDownloadDelegate, UITableViewDataSource, UITableViewDelegate {
    var onAction: ((String, String, String) -> Void)?
    // "Fill password from Safe": (request id, page address) → Liv's JS opens the Safe.
    var onFillRequest: ((String, String) -> Void)?

    private(set) var account: String
    private(set) var isPrivate: Bool
    private let theme: LivBrowserTheme
    private var library: LivBrowserLibrary? { isPrivate ? nil : LivBrowserLibrary.forAccount(account) }

    private var normalTabs: [LivBrowserTab] = []
    private var privateTabs: [LivBrowserTab] = []
    private var privateStore: WKWebsiteDataStore?
    private var currentId: String?
    private var restored = false
    // Tabs from the person's other devices (step 4 sync), shown in the tabs sheet.
    var otherDeviceTabs: [LivTabRecord] = []
    // The Watch lists this person has, for "Read my list into Watch" (§9.1).
    var readerViews: [String] = ["household"]
    // Step 4: bookmarks, history and tabs synced, encrypted. Turning it on asks Liv's JS
    // to fetch the key from the Personal Safe (Face ID once on this phone).
    var syncOn = false { didSet { if isViewLoaded { refreshMenus() } } }
    var onSyncSetup: (() -> Void)?
    // Step 5: "Ask Liv about this page" → (ask id, question, page address, title, page text or "").
    var onAsk: ((String, String, String, String, String) -> Void)?
    private weak var askPanel: LivAskViewController?
    private var askPageText = ""

    private var ruleList: WKContentRuleList?
    private var rulesReady = false
    private var waitingForRules: [(LivBrowserTab, URL)] = []

    private var upgradedHosts: Set<String> = []
    private var httpAllowedHosts: Set<String> = []
    private var dialogTimes: [Date] = []
    private var pendingFill: (id: String, url: URL)?
    private var downloads: [ObjectIdentifier: URL] = [:]
    private var preview: LivDownloadPreview?

    private let topBar = UIView()
    private let doneButton = UIButton(type: .system)
    private let addressField = UITextField()
    private let lockIcon = UIImageView()
    private let reloadButton = UIButton(type: .system)
    private let progress = UIProgressView(progressViewStyle: .bar)
    private let toolbar = UIToolbar()
    private let webHolder = UIView()
    private let startList = UITableView(frame: .zero, style: .insetGrouped)
    private var backItem: UIBarButtonItem!
    private var forwardItem: UIBarButtonItem!
    private var shareItem: UIBarButtonItem!
    private var livItem: UIBarButtonItem!
    private var tabsItem: UIBarButtonItem!
    private var moreItem: UIBarButtonItem!

    init(account: String, isPrivate: Bool, theme: LivBrowserTheme) {
        self.account = account
        self.isPrivate = isPrivate
        self.theme = theme
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    deinit {
        for t in normalTabs + privateTabs { t.observations.removeAll() }
    }

    private var tabs: [LivBrowserTab] {
        get { isPrivate ? privateTabs : normalTabs }
        set { if isPrivate { privateTabs = newValue } else { normalTabs = newValue } }
    }
    private var current: LivBrowserTab? { tabs.first { $0.id == currentId } ?? tabs.last }
    private var webView: WKWebView? { current?.webView }

    // The search engine (owner, 2026-12-09: DuckDuckGo until he picks; a switch in ⋯).
    private var search: LivBrowserSearch {
        get { LivBrowserSearch(rawValue: UserDefaults.standard.string(forKey: "livBrowser.searchEngine") ?? "") ?? .duckduckgo }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "livBrowser.searchEngine"); refreshMenus() }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = theme.background ?? .systemBackground
        view.tintColor = theme.tint ?? view.tintColor
        buildChrome()
        LivBrowserBlocking.ruleList { [weak self] list in
            DispatchQueue.main.async { self?.rulesArrived(list) }
        }
        // A big list compiles once (a few seconds on first use); pages don't wait longer than this.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
            guard let self = self, !self.rulesReady else { return }
            self.rulesReady = true
            self.flushWaiting()
        }
    }

    private func rulesArrived(_ list: WKContentRuleList?) {
        ruleList = list
        rulesReady = true
        for t in normalTabs + privateTabs { applyBlocking(t.webView, host: t.webView.url?.host?.lowercased()) }
        flushWaiting()
    }

    private func flushWaiting() {
        let waiting = waitingForRules
        waitingForRules = []
        for (tab, url) in waiting { load(url, in: tab) }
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

        startList.dataSource = self
        startList.delegate = self
        startList.register(UITableViewCell.self, forCellReuseIdentifier: "row")
        startList.backgroundColor = bg
        startList.keyboardDismissMode = .onDrag
        startList.translatesAutoresizingMaskIntoConstraints = false

        backItem = UIBarButtonItem(image: UIImage(systemName: "chevron.backward"), style: .plain, target: self, action: #selector(backTapped))
        forwardItem = UIBarButtonItem(image: UIImage(systemName: "chevron.forward"), style: .plain, target: self, action: #selector(forwardTapped))
        shareItem = UIBarButtonItem(image: UIImage(systemName: "square.and.arrow.up"), style: .plain, target: self, action: #selector(shareTapped))
        livItem = UIBarButtonItem(title: "Liv", image: UIImage(systemName: "sparkles"), primaryAction: nil, menu: nil)
        tabsItem = UIBarButtonItem(image: UIImage(systemName: "square.on.square"), style: .plain, target: self, action: #selector(tabsTapped))
        moreItem = UIBarButtonItem(title: "More", image: UIImage(systemName: "ellipsis.circle"), primaryAction: nil, menu: nil)
        let flex = { UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil) }
        toolbar.items = [backItem, flex(), forwardItem, flex(), shareItem, flex(), livItem, flex(), tabsItem, flex(), moreItem]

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

    // MARK: Web views and tabs

    private func makeWebView() -> WKWebView {
        let config = WKWebViewConfiguration()
        if isPrivate {
            if privateStore == nil { privateStore = .nonPersistent() }
            config.websiteDataStore = privateStore!
        } else {
            config.websiteDataStore = LivBrowserStore.dataStore(account: account)
        }
        config.applicationNameForUserAgent = "Version/26.0 Mobile/15E148 Safari/604.1"
        config.upgradeKnownHostsToHTTPS = true
        config.preferences.isFraudulentWebsiteWarningEnabled = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.allowsInlineMediaPlayback = true
        config.dataDetectorTypes = []
        // Global Privacy Control (the only script added to pages; no message handlers, ever).
        let gpc = "try{Object.defineProperty(Navigator.prototype,'globalPrivacyControl',{get:function(){return true},configurable:true})}catch(e){}"
        config.userContentController.addUserScript(WKUserScript(source: gpc, injectionTime: .atDocumentStart, forMainFrameOnly: false))

        let wv = WKWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.allowsBackForwardNavigationGestures = true
        wv.allowsLinkPreview = true
        wv.isInspectable = false
        wv.isFindInteractionEnabled = true
        wv.translatesAutoresizingMaskIntoConstraints = false
        let refresh = UIRefreshControl()
        refresh.addTarget(self, action: #selector(pulledToRefresh(_:)), for: .valueChanged)
        wv.scrollView.refreshControl = refresh
        applyBlocking(wv, host: nil)
        return wv
    }

    @discardableResult
    private func newTab(url: URL?, select: Bool = true, id: String = UUID().uuidString, title: String = "", lazy: Bool = false) -> LivBrowserTab {
        let tab = LivBrowserTab(id: id, webView: makeWebView(), waitingURL: url, title: title)
        observe(tab)
        tabs.append(tab)
        if select { show(tab) }
        if let url = url, !lazy || select { tab.waitingURL = nil; load(url, in: tab) }
        saveTabs()
        return tab
    }

    private func observe(_ tab: LivBrowserTab) {
        let wv = tab.webView
        tab.observations = [
            wv.observe(\.estimatedProgress) { [weak self, weak tab] _, _ in if tab === self?.current { self?.updateProgress() } },
            wv.observe(\.isLoading) { [weak self, weak tab] _, _ in if tab === self?.current { self?.updateProgress(); self?.updateReloadButton() } },
            wv.observe(\.url) { [weak self, weak tab] _, _ in if tab === self?.current { self?.updateAddress() }; self?.saveTabs() },
            wv.observe(\.title) { [weak self, weak tab] wv, _ in
                guard let self = self, let tab = tab else { return }
                if let u = wv.url?.absoluteString, let t = wv.title { self.library?.updateTitle(url: u, title: t) }
                tab.savedTitle = tab.title
                self.saveTabs()
            },
            wv.observe(\.hasOnlySecureContent) { [weak self, weak tab] _, _ in if tab === self?.current { self?.updateAddress() } },
            wv.observe(\.canGoBack) { [weak self, weak tab] _, _ in if tab === self?.current { self?.updateNavButtons() } },
            wv.observe(\.canGoForward) { [weak self, weak tab] _, _ in if tab === self?.current { self?.updateNavButtons() } }
        ]
    }

    private func show(_ tab: LivBrowserTab) {
        for v in webHolder.subviews where v !== tab.webView { v.removeFromSuperview() }
        currentId = tab.id
        if tab.webView.superview !== webHolder {
            webHolder.addSubview(tab.webView)
            NSLayoutConstraint.activate([
                tab.webView.topAnchor.constraint(equalTo: webHolder.topAnchor),
                tab.webView.leadingAnchor.constraint(equalTo: webHolder.leadingAnchor),
                tab.webView.trailingAnchor.constraint(equalTo: webHolder.trailingAnchor),
                tab.webView.bottomAnchor.constraint(equalTo: webHolder.bottomAnchor)
            ])
        }
        if let waiting = tab.waitingURL, tab.webView.url == nil {
            tab.waitingURL = nil
            load(waiting, in: tab)
        }
        updateStartPage()
        updateAddress()
        updateProgress()
        updateReloadButton()
        saveTabs()
    }

    private func closeTab(id: String) {
        guard let i = tabs.firstIndex(where: { $0.id == id }) else { return }
        let tab = tabs[i]
        tab.observations.removeAll()
        tab.webView.stopLoading()
        tab.webView.removeFromSuperview()
        tabs.remove(at: i)
        if tabs.isEmpty { newTab(url: nil) }
        else if currentId == id { show(tabs[min(i, tabs.count - 1)]) }
        updateTabsButton()
        saveTabs()
    }

    private func saveTabs() {
        updateTabsButton()
        guard !isPrivate else { return }
        let records = normalTabs.compactMap { t -> LivTabRecord? in
            guard let u = t.url?.absoluteString, u.hasPrefix("http") else { return nil }
            return LivTabRecord(id: t.id, url: u, title: t.title)
        }
        library?.setTabs(records, current: currentId)
    }

    // Shows a page (or the start page), switching account or private mode first if asked.
    func show(_ url: URL?, account: String, isPrivate: Bool) {
        loadViewIfNeeded()
        if account != self.account {
            for t in normalTabs { t.observations.removeAll(); t.webView.removeFromSuperview() }
            normalTabs = []
            restored = false
            self.account = account
        }
        if isPrivate != self.isPrivate { setPrivate(isPrivate, carrying: nil) }
        restoreTabsOnce()
        if let url = url {
            // A link from Liv opens in a new tab, unless the current one is empty.
            if let cur = current, cur.url == nil { load(url, in: cur) } else { newTab(url: url) }
        } else if tabs.isEmpty {
            newTab(url: nil)
        } else if let cur = current {
            show(cur)
        }
        if current?.url == nil { addressField.becomeFirstResponder() }
    }

    private func restoreTabsOnce() {
        guard !restored, !isPrivate else { return }
        restored = true
        guard let data = library?.data, !data.tabs.isEmpty, normalTabs.isEmpty else { return }
        for rec in data.tabs {
            guard let url = URL(string: rec.url) else { continue }
            newTab(url: url, select: false, id: rec.id, title: rec.title, lazy: true)
        }
        if let cur = normalTabs.first(where: { $0.id == data.currentTab }) ?? normalTabs.last { show(cur) }
    }

    private func setPrivate(_ on: Bool, carrying url: URL?) {
        guard on != isPrivate else { return }
        if !on {
            // Leaving private browsing closes its pages and throws its data away.
            for t in privateTabs { t.observations.removeAll(); t.webView.removeFromSuperview() }
            privateTabs = []
            privateStore = nil
        }
        isPrivate = on
        restoreTabsOnce()
        if let url = url { newTab(url: url) }
        else if let cur = current { show(cur) }
        else { newTab(url: nil) }
        updateAddress()
    }

    private func load(_ url: URL, in tab: LivBrowserTab) {
        guard rulesReady else { waitingForRules.append((tab, url)); return }
        let clean = LivBrowserAddress.stripped(url) ?? url
        var request = URLRequest(url: clean)
        request.setValue("1", forHTTPHeaderField: "Sec-GPC")
        tab.webView.load(request)
        if tab === current { updateStartPage() }
    }

    private func load(_ url: URL) {
        if let cur = current { load(url, in: cur) } else { newTab(url: url) }
    }

    private func applyBlocking(_ wv: WKWebView, host: String?) {
        guard let list = ruleList else { return }
        let controller = wv.configuration.userContentController
        controller.removeAllContentRuleLists()
        if let host = host, LivBrowserBlocking.isOff(for: host) { return }
        controller.add(list)
    }

    // MARK: Start page (an empty tab): bookmarks, then recent pages

    private var startBookmarks: [LivBookmark] { Array((library?.liveBookmarks ?? []).prefix(24)) }
    private var startRecent: [LivVisit] { Array((library?.data.history ?? []).prefix(8)) }

    private func updateStartPage() {
        let empty = current?.url == nil
        if empty {
            if startList.superview == nil {
                webHolder.addSubview(startList)
                NSLayoutConstraint.activate([
                    startList.topAnchor.constraint(equalTo: webHolder.topAnchor),
                    startList.leadingAnchor.constraint(equalTo: webHolder.leadingAnchor),
                    startList.trailingAnchor.constraint(equalTo: webHolder.trailingAnchor),
                    startList.bottomAnchor.constraint(equalTo: webHolder.bottomAnchor)
                ])
            }
            webHolder.bringSubviewToFront(startList)
            startList.reloadData()
        } else {
            startList.removeFromSuperview()
        }
    }

    func numberOfSections(in tableView: UITableView) -> Int { 2 }
    func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
        if isPrivate { return section == 0 ? "Private browsing — nothing is kept" : nil }
        if section == 0 { return startBookmarks.isEmpty ? nil : "Bookmarks" }
        return startRecent.isEmpty ? nil : "Recently visited"
    }
    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        if isPrivate { return 0 }
        return section == 0 ? startBookmarks.count : startRecent.count
    }
    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "row", for: indexPath)
        var c = cell.defaultContentConfiguration()
        let (title, url) = indexPath.section == 0
            ? (startBookmarks[indexPath.row].title, startBookmarks[indexPath.row].url)
            : (startRecent[indexPath.row].title, startRecent[indexPath.row].url)
        c.text = title.isEmpty ? LivBrowserAddress.displayHost(URL(string: url)) : title
        c.secondaryText = LivBrowserAddress.displayHost(URL(string: url))
        c.secondaryTextProperties.color = .secondaryLabel
        c.image = UIImage(systemName: indexPath.section == 0 ? "book" : "clock")
        cell.contentConfiguration = c
        return cell
    }
    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        let raw = indexPath.section == 0 ? startBookmarks[indexPath.row].url : startRecent[indexPath.row].url
        guard let url = URL(string: raw) else { return }
        addressField.resignFirstResponder()
        load(url)
    }

    // MARK: Chrome updates

    private func updateProgress() {
        guard let wv = webView else { progress.isHidden = true; return }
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

    private func updateTabsButton() {
        let n = tabs.count
        tabsItem?.image = UIImage(systemName: n > 0 && n <= 50 ? "\(n).square" : "square.on.square")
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
        updateTabsButton()
        updateStartPage()
        refreshMenus()
    }

    // A show or film's own page — same rules as browser.js `isWatchTitlePage`.
    static func isWatchTitlePage(_ url: URL?) -> Bool {
        guard let url = url, let host = url.host?.lowercased() else { return false }
        let path = url.path.lowercased()
        func under(_ base: String) -> Bool { host == base || host.hasSuffix("." + base) }
        if under("netflix.com") { return path.contains("/title/") }
        if under("imdb.com") { return path.hasPrefix("/title/tt") }
        if under("themoviedb.org") { return path.hasPrefix("/movie/") || path.hasPrefix("/tv/") }
        if under("hulu.com") { return path.hasPrefix("/series/") || path.hasPrefix("/movie/") }
        if under("max.com") || under("hbomax.com") { return path.contains("/shows/") || path.contains("/movies/") }
        if under("disneyplus.com") { return path.contains("/series/") || path.contains("/movies/") || path.contains("/browse/entity") }
        if under("tv.apple.com") { return path.contains("/show/") || path.contains("/movie/") }
        if under("primevideo.com") { return path.contains("/detail/") }
        if under("amazon.com") { return path.contains("/gp/video/detail/") }
        if under("peacocktv.com") { return path.contains("/watch/asset/") || path.contains("/stream-tv/") || path.contains("/stream-movies/") }
        if under("paramountplus.com") { return path.hasPrefix("/shows/") || path.hasPrefix("/movies/") }
        return false
    }

    // The Liv button's menu and the ⋯ menu, rebuilt for the page showing.
    private func refreshMenus() {
        var livItems: [UIMenuElement] = []
        if !isPrivate {
            livItems.append(UIAction(title: "Ask Liv about this page", image: UIImage(systemName: "bubble.left.and.text.bubble.right")) { [weak self] _ in self?.openAsk() })
        }
        livItems.append(UIAction(title: "Save article", image: UIImage(systemName: "newspaper")) { [weak self] _ in self?.send("saveArticle", done: "Saved to News") })
        livItems.append(UIAction(title: "Save recipe", image: UIImage(systemName: "fork.knife")) { [weak self] _ in self?.send("saveRecipe", done: "Sent to the Recipe Box") })
        // Save to Watch (§9): on a show or film's own page (streaming services, IMDb, TMDB).
        if LivBrowserViewController.isWatchTitlePage(webView?.url) {
            livItems.append(UIAction(title: "Save to Watch", image: UIImage(systemName: "tv")) { [weak self] _ in self?.send("saveToWatch", done: "Sent to Watch") })
        }
        livItem?.menu = UIMenu(title: "Liv", children: livItems)

        let page = webView?.url
        let host = page?.host?.lowercased()
        var pageItems: [UIMenuElement] = []
        if let page = page, let lib = library {
            if let mark = lib.bookmark(for: page.absoluteString) {
                pageItems.append(UIAction(title: "Remove bookmark", image: UIImage(systemName: "book.fill")) { [weak self] _ in
                    lib.removeBookmark(id: mark.id); self?.flash("Bookmark removed"); self?.refreshMenus()
                })
            } else {
                pageItems.append(UIAction(title: "Add bookmark", image: UIImage(systemName: "book")) { [weak self] _ in
                    lib.addBookmark(url: page.absoluteString, title: self?.webView?.title ?? ""); self?.flash("Bookmarked"); self?.refreshMenus()
                })
            }
        }
        if library != nil {
            pageItems.append(UIAction(title: "Bookmarks & history", image: UIImage(systemName: "clock")) { [weak self] _ in self?.openLists(.bookmarks) })
            if !syncOn {
                pageItems.append(UIAction(title: "Sync bookmarks & history", image: UIImage(systemName: "arrow.triangle.2.circlepath")) { [weak self] _ in
                    self?.flash("Opening your Safe for the sync key…")
                    self?.onSyncSetup?()
                })
            }
        }
        if page != nil {
            pageItems.append(UIAction(title: "Find on page", image: UIImage(systemName: "magnifyingglass")) { [weak self] _ in
                self?.webView?.findInteraction?.presentFindNavigator(showingReplace: false)
            })
            pageItems.append(UIAction(title: "Reader view", image: UIImage(systemName: "doc.plaintext")) { [weak self] _ in self?.openReader() })
            pageItems.append(UIAction(title: "Fill password from Safe", image: UIImage(systemName: "key")) { [weak self] _ in self?.requestFill() })
        }

        var siteItems: [UIMenuElement] = []
        if let host = host, !isPrivate { siteItems.append(contentsOf: readerMenuItems(host: host, path: page?.path ?? "")) }
        if let host = host {
            let off = LivBrowserBlocking.isOff(for: host)
            siteItems.append(UIAction(title: off ? "Block trackers on this site" : "Turn off blocking for this site",
                                      image: UIImage(systemName: off ? "shield" : "shield.slash")) { [weak self] _ in
                LivBrowserBlocking.setOff(!off, for: host)
                if let wv = self?.webView { self?.applyBlocking(wv, host: host); wv.reload() }
                self?.refreshMenus()
            })
            if !isPrivate {
                siteItems.append(UIAction(title: "Clear this site's data", image: UIImage(systemName: "trash"), attributes: .destructive) { [weak self] _ in
                    self?.clearSite(host)
                })
            }
        }

        let engines: [UIMenuElement] = [LivBrowserSearch.duckduckgo, .brave, .google].map { e in
            UIAction(title: e.label, state: e == search ? .on : .off) { [weak self] _ in self?.search = e }
        }
        let modeItems: [UIMenuElement] = [
            UIAction(title: "New tab", image: UIImage(systemName: "plus.square")) { [weak self] _ in self?.newTab(url: nil); self?.addressField.becomeFirstResponder() },
            UIAction(title: isPrivate ? "Leave private browsing" : "Private browsing",
                     image: UIImage(systemName: isPrivate ? "hand.raised.slash" : "hand.raised")) { [weak self] _ in
                guard let self = self else { return }
                self.setPrivate(!self.isPrivate, carrying: nil)
                if self.current?.url == nil { self.addressField.becomeFirstResponder() }
            },
            UIMenu(title: "Search with \(search.label)", image: UIImage(systemName: "magnifyingglass.circle"), children: engines)
        ]
        moreItem?.menu = UIMenu(title: "", children: [
            UIMenu(title: "", options: .displayInline, children: pageItems),
            UIMenu(title: "", options: .displayInline, children: siteItems),
            UIMenu(title: "", options: .displayInline, children: modeItems)
        ])
    }

    // Reading lists into Liv, offered on the site itself (BROWSER_DESIGN §9.1–9.2).
    private func readerMenuItems(host: String, path: String) -> [UIMenuElement] {
        var items: [UIMenuElement] = []
        let prefs = LivBrowserReaderPrefs.get(account)
        if let svc = LivBrowserReaderPrefs.service(for: host) {
            let now = prefs[svc.id] as? String
            let label = { (v: String) in v == "personal" ? "Personal Watch list" : "Household Watch list" }
            var choices: [UIMenuElement] = readerViews.map { v in
                UIAction(title: label(v), state: now == v ? .on : .off) { [weak self] _ in
                    guard let self = self else { return }
                    LivBrowserReaderPrefs.set(self.account, svc.id, v)
                    self.flash("Your \(svc.label) list will fill the \(label(v))")
                    self.refreshMenus()
                }
            }
            choices.append(UIAction(title: "Don't read my list", state: now == nil ? .on : .off) { [weak self] _ in
                guard let self = self else { return }
                LivBrowserReaderPrefs.set(self.account, svc.id, nil)
                self.refreshMenus()
            })
            items.append(UIMenu(title: "Read my \(svc.label) list into Watch", image: UIImage(systemName: "tv"), children: choices))
        }
        if (host == "amazon.com" || host.hasSuffix(".amazon.com")) && !path.hasPrefix("/gp/video") {
            let on = (prefs["amazon"] as? Bool) == true
            items.append(UIAction(title: on ? "Stop reading my orders into Finance" : "Read my orders into Finance",
                                  image: UIImage(systemName: on ? "cart.badge.minus" : "cart.badge.plus")) { [weak self] _ in
                guard let self = self else { return }
                LivBrowserReaderPrefs.set(self.account, "amazon", on ? nil : true)
                self.flash(on ? "Amazon orders won't be read" : "Your orders come into Finance when you open it")
                self.refreshMenus()
            })
        }
        return items
    }

    // MARK: Ask Liv about this page (step 5)

    private func openAsk() {
        guard let wv = webView, let url = wv.url, !isPrivate else { return }
        let title = wv.title ?? LivBrowserAddress.displayHost(url)
        // Liv's reader script reads the page once, when the person asks.
        wv.evaluateJavaScript(LivBrowserScripts.extract, in: nil, in: LivBrowserScripts.readerWorld) { [weak self] result in
            guard let self = self else { return }
            var text = ""
            if case .success(let v) = result, let d = v as? [String: Any] { text = String((d["text"] as? String ?? "").prefix(12000)) }
            self.askPageText = text
            let panel = LivAskViewController(pageTitle: title)
            panel.onSend = { [weak self] question, includePage in
                guard let self = self else { return }
                // The page must still be the one asked about.
                guard self.webView?.url == url else {
                    self.askPanel?.receive(text: "", error: "The page changed — close this and ask again.")
                    return
                }
                self.onAsk?(UUID().uuidString, question, url.absoluteString, title, includePage ? self.askPageText : "")
            }
            self.askPanel = panel
            let nav = UINavigationController(rootViewController: panel)
            if let sheet = nav.sheetPresentationController {
                sheet.detents = [.medium(), .large()]
                sheet.prefersGrabberVisible = true
                sheet.largestUndimmedDetentIdentifier = .medium
            }
            self.present(nav, animated: true)
        }
    }

    func askReply(text: String, error: String?) {
        askPanel?.receive(text: text, error: error)
    }

    private func send(_ action: String, done: String) {
        guard let url = webView?.url?.absoluteString else { return }
        onAction?(action, url, webView?.title ?? "")
        flash(done)
    }

    private func clearSite(_ host: String) {
        guard let wv = webView else { return }
        let store = wv.configuration.websiteDataStore
        let base = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
        store.fetchDataRecords(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes()) { [weak self] records in
            let mine = records.filter { $0.displayName == base || $0.displayName.hasSuffix("." + base) || base.hasSuffix("." + $0.displayName) }
            store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), for: mine) {
                self?.flash("Cleared \(base)")
                self?.webView?.reload()
            }
        }
    }

    // A short note over the page ("Saved to News").
    func flash(_ text: String) {
        let label = LivPaddedLabel()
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

    // MARK: Sheets

    private func openLists(_ mode: LivBrowserListController.Mode) {
        guard let lib = library else { return }
        let list = LivBrowserListController(library: lib, mode: mode) { [weak self] url in self?.load(url) }
        let nav = UINavigationController(rootViewController: list)
        present(nav, animated: true)
    }

    @objc private func tabsTapped() {
        let summaries = tabs.map { LivTabSummary(id: $0.id, title: $0.title, url: $0.url, isCurrent: $0.id == currentId) }
        let mine = Set(normalTabs.compactMap { $0.url?.absoluteString })
        let others = isPrivate ? [] : otherDeviceTabs.filter { !mine.contains($0.url) }
        let sheet = LivBrowserTabsController(
            tabs: summaries, otherDevices: Array(others.prefix(30)),
            onPick: { [weak self] id in if let t = self?.tabs.first(where: { $0.id == id }) { self?.show(t) } },
            onClose: { [weak self] id in self?.closeTab(id: id) },
            onNew: { [weak self] in self?.newTab(url: nil); self?.addressField.becomeFirstResponder() },
            onOpenURL: { [weak self] url in self?.newTab(url: url) })
        present(UINavigationController(rootViewController: sheet), animated: true)
    }

    private func openReader() {
        guard let wv = webView else { return }
        wv.evaluateJavaScript(LivBrowserScripts.extract, in: nil, in: LivBrowserScripts.readerWorld) { [weak self] result in
            guard let self = self else { return }
            guard case .success(let value) = result, let dict = value as? [String: Any],
                  let html = dict["html"] as? String, (dict["text"] as? String)?.count ?? 0 > 200 else {
                self.flash("No article to show in Reader")
                return
            }
            let page = LivBrowserScripts.readerPage(
                title: dict["title"] as? String ?? "", byline: dict["byline"] as? String ?? "",
                site: dict["site"] as? String ?? "", html: html,
                dark: self.traitCollection.userInterfaceStyle == .dark)
            let reader = LivReaderViewController(html: page) { [weak self] url in self?.newTab(url: url) }
            self.present(UINavigationController(rootViewController: reader), animated: true)
        }
    }

    // MARK: Fill from the Safe

    private func requestFill() {
        guard let url = webView?.url else { return }
        let id = UUID().uuidString
        pendingFill = (id, url)
        onFillRequest?(id, url.absoluteString)
    }

    // Liv's JS answers with the Safe's matching logins (after Face ID).
    func completeFill(requestId: String, logins: [(username: String, password: String, title: String)], error: String?) {
        guard let pending = pendingFill, pending.id == requestId else { return }
        pendingFill = nil
        // The page changed while the Safe was opening: fill nothing.
        guard let wv = webView, wv.url?.host == pending.url.host else { return }
        if let error = error {
            if error != "cancelled" { alert("Couldn't open the Safe", error) }
            return
        }
        let host = LivBrowserAddress.displayHost(pending.url)
        if logins.isEmpty {
            alert("No saved login", "Your Safe has no login for \(host).")
            return
        }
        if logins.count == 1 { fill(logins[0].username, logins[0].password); return }
        let sheet = UIAlertController(title: "Fill which login?", message: host, preferredStyle: .actionSheet)
        for l in logins.prefix(8) {
            let label = l.username.isEmpty ? (l.title.isEmpty ? "Login" : l.title) : l.username
            sheet.addAction(UIAlertAction(title: label, style: .default) { [weak self] _ in self?.fill(l.username, l.password) })
        }
        sheet.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        sheet.popoverPresentationController?.barButtonItem = moreItem
        present(sheet, animated: true)
    }

    private func fill(_ username: String, _ password: String) {
        webView?.callAsyncJavaScript(LivBrowserScripts.fill, arguments: ["u": username, "p": password],
                                     in: nil, in: LivBrowserScripts.fillWorld) { [weak self] result in
            if case .success(let v) = result, let d = v as? [String: Any], (d["password"] as? Bool) == true || (d["user"] as? Bool) == true {
                return
            }
            self?.flash("No login form found on this page")
        }
    }

    // MARK: Buttons

    @objc private func closeTapped() {
        view.endEditing(true)
        library?.saveNow()
        dismiss(animated: true)
    }
    @objc private func reloadTapped() {
        guard let wv = webView else { return }
        if wv.isLoading { wv.stopLoading() } else if wv.url != nil { wv.reload() }
    }
    @objc private func pulledToRefresh(_ sender: UIRefreshControl) {
        if let wv = webView, wv.url != nil { wv.reload() } else { sender.endRefreshing() }
    }
    @objc private func backTapped() { webView?.goBack() }
    @objc private func forwardTapped() { webView?.goForward() }
    @objc private func shareTapped() {
        guard let url = webView?.url else { return }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        sheet.popoverPresentationController?.barButtonItem = shareItem
        present(sheet, animated: true)
    }

    // MARK: Address field

    func textFieldDidBeginEditing(_ textField: UITextField) {
        textField.textAlignment = .left
        textField.text = webView?.url?.absoluteString ?? ""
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

    private func tab(for wv: WKWebView) -> LivBrowserTab? { (normalTabs + privateTabs).first { $0.webView === wv } }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        let scheme = url.scheme?.lowercased() ?? ""
        let isMain = navigationAction.targetFrame?.isMainFrame ?? true

        if navigationAction.shouldPerformDownload { decisionHandler(.download); return }

        switch scheme {
        case "http", "https":
            break
        case "about", "data", "blob", "javascript":
            decisionHandler(.allow)
            return
        default:
            decisionHandler(.cancel)
            if navigationAction.navigationType == .linkActivated || isMain { askToOpenOtherApp(url) }
            return
        }

        guard isMain else { decisionHandler(.allow); return }
        let host = url.host?.lowercased() ?? ""
        let thisTab = tab(for: webView)

        if scheme == "http" && !httpAllowedHosts.contains(host),
           var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) {
            parts.scheme = "https"
            if parts.port == 80 { parts.port = nil }
            if let secure = parts.url, let t = thisTab {
                decisionHandler(.cancel)
                upgradedHosts.insert(host)
                load(secure, in: t)
                return
            }
        }
        if let clean = LivBrowserAddress.stripped(url), let t = thisTab {
            decisionHandler(.cancel)
            load(clean, in: t)
            return
        }
        applyBlocking(webView, host: host)
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let disposition = (navigationResponse.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        if navigationResponse.isForMainFrame && (!navigationResponse.canShowMIMEType || disposition.lowercased().hasPrefix("attachment")) {
            decisionHandler(.download)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let url = webView.url?.absoluteString else { return }
        library?.addVisit(url: url, title: webView.title ?? "")
        saveTabs()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        if ns.domain == "WebKitErrorDomain" && ns.code == 102 { return } // "frame load interrupted" by a download
        let failed = (ns.userInfo[NSURLErrorFailingURLErrorKey] as? URL)
        let host = failed?.host?.lowercased() ?? ""
        let secureFailures: Set<Int> = [
            NSURLErrorSecureConnectionFailed, NSURLErrorServerCertificateHasBadDate, NSURLErrorServerCertificateUntrusted,
            NSURLErrorServerCertificateHasUnknownRoot, NSURLErrorServerCertificateNotYetValid, NSURLErrorCannotConnectToHost,
            NSURLErrorClientCertificateRejected
        ]
        if let failed = failed, upgradedHosts.contains(host), ns.domain == NSURLErrorDomain, secureFailures.contains(ns.code),
           let t = tab(for: webView) {
            let sheet = UIAlertController(title: "This site isn't secure",
                                          message: "\(host) doesn't offer a secure connection. Anything you see or type there can be read along the way.",
                                          preferredStyle: .alert)
            sheet.addAction(UIAlertAction(title: "Go back", style: .cancel))
            sheet.addAction(UIAlertAction(title: "Open anyway", style: .destructive) { [weak self] _ in
                guard let self = self, var parts = URLComponents(url: failed, resolvingAgainstBaseURL: false) else { return }
                self.httpAllowedHosts.insert(host)
                parts.scheme = "http"
                if let plain = parts.url { self.load(plain, in: t) }
            })
            present(sheet, animated: true)
            return
        }
        guard tab(for: webView) === current else { return }
        alert("Couldn't open the page", ns.localizedDescription)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        webView.scrollView.refreshControl?.endRefreshing()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }

    // target=_blank and window.open from a tap: a new tab. Never a window of the page's making.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil, let url = navigationAction.request.url {
            newTab(url: url)
        }
        return nil
    }

    private func dialogAllowed() -> Bool {
        let now = Date()
        dialogTimes = dialogTimes.filter { now.timeIntervalSince($0) < 10 } + [now]
        return dialogTimes.count <= 3 && presentedViewController == nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        guard webView === self.webView, dialogAllowed() else { completionHandler(); return }
        let a = UIAlertController(title: frame.securityOrigin.host, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(a, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard webView === self.webView, dialogAllowed() else { completionHandler(false); return }
        let a = UIAlertController(title: frame.securityOrigin.host, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(a, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        guard webView === self.webView, dialogAllowed() else { completionHandler(nil); return }
        let a = UIAlertController(title: frame.securityOrigin.host, message: prompt, preferredStyle: .alert)
        a.addTextField { $0.text = defaultText }
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { [weak a] _ in completionHandler(a?.textFields?.first?.text) })
        present(a, animated: true)
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.prompt)
    }

    // MARK: Downloads (BROWSER_DESIGN §7): a holding folder, Quick Look, Share to save

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let safeName = suggestedFilename.replacingOccurrences(of: "/", with: "-").trimmingCharacters(in: .whitespaces)
        let folder = LivDownloadPreview.holdingFolder().appendingPathComponent(UUID().uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let dest = folder.appendingPathComponent(safeName.isEmpty ? "download" : safeName)
        downloads[ObjectIdentifier(download)] = dest
        flash("Downloading…")
        completionHandler(dest)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let url = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        let p = LivDownloadPreview(url: url)
        preview = p
        let ql = QLPreviewController()
        ql.dataSource = p
        present(ql, animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloads.removeValue(forKey: ObjectIdentifier(download))
        alert("Download failed", error.localizedDescription)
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

    func alert(_ title: String, _ message: String) {
        guard presentedViewController == nil else { return }
        let a = UIAlertController(title: title, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default))
        present(a, animated: true)
    }
}

// The toast's label, with room around the text.
final class LivPaddedLabel: UILabel {
    var insets = UIEdgeInsets(top: 8, left: 14, bottom: 8, right: 14)
    override func drawText(in rect: CGRect) { super.drawText(in: rect.inset(by: insets)) }
    override var intrinsicContentSize: CGSize {
        let s = super.intrinsicContentSize
        return CGSize(width: s.width + insets.left + insets.right, height: s.height + insets.top + insets.bottom)
    }
}
