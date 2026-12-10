import UIKit
import WebKit
import QuickLook

// Liv's browser: bookmarks, history and open tabs (BROWSER_DESIGN.md §8, §10).
//
// Kept by Liv, not inside WebKit, so the engine could change without losing them
// (Luke, 2026-12-08). One file per Liv account on the phone, written with iOS file
// protection; private browsing writes nothing. Step 4 syncs bookmarks, history and
// tabs encrypted (the plugin hands them to Liv's JS, which encrypts them).

struct LivBookmark: Codable, Equatable {
    var id: String
    var url: String
    var title: String
    var updated: Double
    var deleted: Bool?
}

struct LivVisit: Codable, Equatable {
    var id: String
    var url: String
    var title: String
    var at: Double
}

struct LivTabRecord: Codable, Equatable {
    var id: String
    var url: String
    var title: String
}

struct LivBrowserData: Codable {
    var bookmarks: [LivBookmark] = []
    var history: [LivVisit] = []
    var tabs: [LivTabRecord] = []
    var currentTab: String?
    // History cleared at this time: older visits from other devices stay away (step 4).
    var historyClearedAt: Double?
}

final class LivBrowserLibrary {
    static let historyCap = 5000
    private static var open: [String: LivBrowserLibrary] = [:]

    static func forAccount(_ account: String) -> LivBrowserLibrary {
        if let lib = open[account] { return lib }
        let lib = LivBrowserLibrary(account: account)
        open[account] = lib
        return lib
    }

    let account: String
    private(set) var data: LivBrowserData
    // Told after every change (the plugin passes it on to Liv's JS for sync).
    var onChange: (() -> Void)?
    private var saveScheduled = false

    private init(account: String) {
        self.account = account
        self.data = LivBrowserLibrary.read(account) ?? LivBrowserData()
    }

    private static func fileURL(_ account: String) -> URL? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
        let dir = base.appendingPathComponent("LivBrowser", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true,
                                                 attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        return dir.appendingPathComponent("\(account).json")
    }

    private static func read(_ account: String) -> LivBrowserData? {
        guard let url = fileURL(account), let raw = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(LivBrowserData.self, from: raw)
    }

    // Writes are batched (a page load can add a visit and change a tab at once).
    private func changed() {
        onChange?()
        guard !saveScheduled else { return }
        saveScheduled = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
            guard let self = self else { return }
            self.saveScheduled = false
            self.saveNow()
        }
    }

    func saveNow() {
        guard let url = LivBrowserLibrary.fileURL(account), let raw = try? JSONEncoder().encode(data) else { return }
        try? raw.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    private static func now() -> Double { Date().timeIntervalSince1970 * 1000 }

    // MARK: Bookmarks

    var liveBookmarks: [LivBookmark] { data.bookmarks.filter { $0.deleted != true } }

    func bookmark(for url: String) -> LivBookmark? {
        liveBookmarks.first { $0.url == url }
    }

    func addBookmark(url: String, title: String) {
        if let i = data.bookmarks.firstIndex(where: { $0.url == url }) {
            data.bookmarks[i].deleted = nil
            data.bookmarks[i].title = title.isEmpty ? data.bookmarks[i].title : title
            data.bookmarks[i].updated = LivBrowserLibrary.now()
        } else {
            data.bookmarks.insert(LivBookmark(id: UUID().uuidString, url: url, title: title, updated: LivBrowserLibrary.now(), deleted: nil), at: 0)
        }
        changed()
    }

    // Removed bookmarks stay as tombstones, so a sync doesn't bring them back.
    func removeBookmark(id: String) {
        guard let i = data.bookmarks.firstIndex(where: { $0.id == id }) else { return }
        data.bookmarks[i].deleted = true
        data.bookmarks[i].updated = LivBrowserLibrary.now()
        changed()
    }

    // MARK: History

    func addVisit(url: String, title: String) {
        guard url.hasPrefix("http") else { return }
        let t = LivBrowserLibrary.now()
        // The same page again within ten minutes only updates the title and time.
        if let first = data.history.first, first.url == url, t - first.at < 600_000 {
            data.history[0].at = t
            if !title.isEmpty { data.history[0].title = title }
        } else {
            data.history.insert(LivVisit(id: UUID().uuidString, url: url, title: title, at: t), at: 0)
            if data.history.count > LivBrowserLibrary.historyCap { data.history.removeLast(data.history.count - LivBrowserLibrary.historyCap) }
        }
        changed()
    }

    func updateTitle(url: String, title: String) {
        guard !title.isEmpty, let i = data.history.firstIndex(where: { $0.url == url }), i < 5, data.history[i].title != title else { return }
        data.history[i].title = title
        changed()
    }

    func removeVisit(id: String) {
        data.history.removeAll { $0.id == id }
        changed()
    }

    func clearHistory() {
        data.history.removeAll()
        data.historyClearedAt = LivBrowserLibrary.now()
        changed()
    }

    // MARK: Tabs

    func setTabs(_ tabs: [LivTabRecord], current: String?) {
        guard tabs != data.tabs || current != data.currentTab else { return }
        data.tabs = Array(tabs.prefix(50))
        data.currentTab = current
        changed()
    }

    // MARK: Sync (step 4): what Liv's JS encrypts and sends, and what it brings back.

    func exportJSON() -> String {
        guard let raw = try? JSONEncoder().encode(data) else { return "{}" }
        return String(data: raw, encoding: .utf8) ?? "{}"
    }

    // Merges another device's copy: newest edit wins per bookmark (tombstones kept),
    // history is the union (newest first, capped, nothing older than a clear), and
    // tabs from other devices are offered separately (never opened here).
    func merge(json: String) -> [LivTabRecord] {
        guard let raw = json.data(using: .utf8), let other = try? JSONDecoder().decode(LivBrowserData.self, from: raw) else { return [] }
        var byId: [String: LivBookmark] = [:]
        for b in data.bookmarks { byId[b.id] = b }
        for b in other.bookmarks { if let mine = byId[b.id], mine.updated >= b.updated { continue }; byId[b.id] = b }
        // The same address bookmarked on two devices: keep one (the newer).
        var byUrl: [String: LivBookmark] = [:]
        for b in byId.values { if let have = byUrl[b.url], have.updated >= b.updated { continue }; byUrl[b.url] = b }
        let mergedBookmarks = byUrl.values.sorted { $0.updated > $1.updated }
        let cleared = max(data.historyClearedAt ?? 0, other.historyClearedAt ?? 0)
        var seen = Set<String>()
        var hist: [LivVisit] = []
        for v in (data.history + other.history).sorted(by: { $0.at > $1.at }) where v.at > cleared && !seen.contains(v.id) {
            seen.insert(v.id)
            hist.append(v)
        }
        let before = (data.bookmarks.count, data.history.count)
        data.bookmarks = mergedBookmarks
        data.history = Array(hist.prefix(LivBrowserLibrary.historyCap))
        data.historyClearedAt = cleared > 0 ? cleared : nil
        if before != (data.bookmarks.count, data.history.count) { saveNow() }
        return other.tabs
    }
}

// MARK: - Bookmarks & History sheet

final class LivBrowserListController: UITableViewController, UISearchResultsUpdating {
    enum Mode: Int { case bookmarks = 0, history = 1 }

    private let library: LivBrowserLibrary
    private let onOpen: (URL) -> Void
    private var mode: Mode
    private var query = ""
    private let segment = UISegmentedControl(items: ["Bookmarks", "History"])

    init(library: LivBrowserLibrary, mode: Mode, onOpen: @escaping (URL) -> Void) {
        self.library = library
        self.mode = mode
        self.onOpen = onOpen
        super.init(style: .insetGrouped)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        segment.selectedSegmentIndex = mode.rawValue
        segment.addTarget(self, action: #selector(modeChanged), for: .valueChanged)
        navigationItem.titleView = segment
        navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(done))
        let search = UISearchController(searchResultsController: nil)
        search.searchResultsUpdater = self
        search.obscuresBackgroundDuringPresentation = false
        navigationItem.searchController = search
        navigationItem.hidesSearchBarWhenScrolling = false
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "row")
        updateToolbar()
    }

    private func updateToolbar() {
        if mode == .history {
            let clear = UIBarButtonItem(title: "Clear history", style: .plain, target: self, action: #selector(clearHistory))
            clear.tintColor = .systemRed
            toolbarItems = [UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil), clear]
            navigationController?.setToolbarHidden(false, animated: false)
        } else {
            toolbarItems = []
            navigationController?.setToolbarHidden(true, animated: false)
        }
    }

    @objc private func modeChanged() {
        mode = Mode(rawValue: segment.selectedSegmentIndex) ?? .bookmarks
        updateToolbar()
        tableView.reloadData()
    }
    @objc private func done() { dismiss(animated: true) }

    @objc private func clearHistory() {
        let a = UIAlertController(title: "Clear history?", message: "Every page in your browser history is removed.", preferredStyle: .actionSheet)
        a.addAction(UIAlertAction(title: "Clear history", style: .destructive) { [weak self] _ in
            self?.library.clearHistory()
            self?.tableView.reloadData()
        })
        a.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        a.popoverPresentationController?.barButtonItem = toolbarItems?.last
        present(a, animated: true)
    }

    func updateSearchResults(for searchController: UISearchController) {
        query = (searchController.searchBar.text ?? "").trimmingCharacters(in: .whitespaces).lowercased()
        tableView.reloadData()
    }

    private func matches(_ url: String, _ title: String) -> Bool {
        query.isEmpty || url.lowercased().contains(query) || title.lowercased().contains(query)
    }

    private var bookmarks: [LivBookmark] { library.liveBookmarks.filter { matches($0.url, $0.title) } }
    private var visits: [LivVisit] { Array(library.data.history.filter { matches($0.url, $0.title) }.prefix(500)) }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        mode == .bookmarks ? bookmarks.count : visits.count
    }

    override func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? {
        if mode == .bookmarks && bookmarks.isEmpty { return query.isEmpty ? "No bookmarks yet. Add one from the ⋯ menu on a page." : "No matching bookmarks." }
        if mode == .history && visits.isEmpty { return query.isEmpty ? "No history." : "No matching pages." }
        return nil
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "row", for: indexPath)
        var c = cell.defaultContentConfiguration()
        let (title, url, at): (String, String, Double?) = mode == .bookmarks
            ? (bookmarks[indexPath.row].title, bookmarks[indexPath.row].url, nil)
            : (visits[indexPath.row].title, visits[indexPath.row].url, visits[indexPath.row].at)
        c.text = title.isEmpty ? LivBrowserAddress.displayHost(URL(string: url)) : title
        var sub = LivBrowserAddress.displayHost(URL(string: url))
        if let at = at {
            let f = RelativeDateTimeFormatter()
            f.unitsStyle = .short
            sub += " · " + f.localizedString(for: Date(timeIntervalSince1970: at / 1000), relativeTo: Date())
        }
        c.secondaryText = sub
        c.secondaryTextProperties.color = .secondaryLabel
        c.image = UIImage(systemName: mode == .bookmarks ? "book" : "clock")
        cell.contentConfiguration = c
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        let raw = mode == .bookmarks ? bookmarks[indexPath.row].url : visits[indexPath.row].url
        guard let url = URL(string: raw) else { return }
        dismiss(animated: true) { [onOpen] in onOpen(url) }
    }

    override func tableView(_ tableView: UITableView, trailingSwipeActionsConfigurationForRowAt indexPath: IndexPath) -> UISwipeActionsConfiguration? {
        let remove = UIContextualAction(style: .destructive, title: "Remove") { [weak self] _, _, done in
            guard let self = self else { done(false); return }
            if self.mode == .bookmarks { self.library.removeBookmark(id: self.bookmarks[indexPath.row].id) }
            else { self.library.removeVisit(id: self.visits[indexPath.row].id) }
            self.tableView.reloadData()
            done(true)
        }
        return UISwipeActionsConfiguration(actions: [remove])
    }
}

// MARK: - Tabs sheet

struct LivTabSummary {
    let id: String
    let title: String
    let url: URL?
    let isCurrent: Bool
}

final class LivBrowserTabsController: UITableViewController {
    private var tabs: [LivTabSummary]
    private var otherDevices: [LivTabRecord]
    private let onPick: (String) -> Void
    private let onClose: (String) -> Void
    private let onNew: () -> Void
    private let onOpenURL: (URL) -> Void

    init(tabs: [LivTabSummary], otherDevices: [LivTabRecord], onPick: @escaping (String) -> Void,
         onClose: @escaping (String) -> Void, onNew: @escaping () -> Void, onOpenURL: @escaping (URL) -> Void) {
        self.tabs = tabs
        self.otherDevices = otherDevices
        self.onPick = onPick
        self.onClose = onClose
        self.onNew = onNew
        self.onOpenURL = onOpenURL
        super.init(style: .insetGrouped)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = tabs.count == 1 ? "1 tab" : "\(tabs.count) tabs"
        navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(done))
        navigationItem.leftBarButtonItem = UIBarButtonItem(image: UIImage(systemName: "plus"), style: .plain, target: self, action: #selector(newTab))
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "row")
    }

    @objc private func done() { dismiss(animated: true) }
    @objc private func newTab() { dismiss(animated: true) { [onNew] in onNew() } }

    override func numberOfSections(in tableView: UITableView) -> Int { otherDevices.isEmpty ? 1 : 2 }
    override func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
        section == 1 ? "On your other devices" : nil
    }
    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        section == 0 ? tabs.count : otherDevices.count
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "row", for: indexPath)
        var c = cell.defaultContentConfiguration()
        if indexPath.section == 0 {
            let t = tabs[indexPath.row]
            c.text = t.title.isEmpty ? (t.url == nil ? "Start page" : LivBrowserAddress.displayHost(t.url)) : t.title
            c.secondaryText = t.url == nil ? nil : LivBrowserAddress.displayHost(t.url)
            c.image = UIImage(systemName: t.isCurrent ? "square.fill.on.square" : "square.on.square")
        } else {
            let t = otherDevices[indexPath.row]
            c.text = t.title.isEmpty ? LivBrowserAddress.displayHost(URL(string: t.url)) : t.title
            c.secondaryText = LivBrowserAddress.displayHost(URL(string: t.url))
            c.image = UIImage(systemName: "laptopcomputer.and.iphone")
        }
        c.secondaryTextProperties.color = .secondaryLabel
        cell.contentConfiguration = c
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        if indexPath.section == 0 {
            let id = tabs[indexPath.row].id
            dismiss(animated: true) { [onPick] in onPick(id) }
        } else if let url = URL(string: otherDevices[indexPath.row].url) {
            dismiss(animated: true) { [onOpenURL] in onOpenURL(url) }
        }
    }

    override func tableView(_ tableView: UITableView, trailingSwipeActionsConfigurationForRowAt indexPath: IndexPath) -> UISwipeActionsConfiguration? {
        guard indexPath.section == 0 else { return nil }
        let close = UIContextualAction(style: .destructive, title: "Close") { [weak self] _, _, done in
            guard let self = self else { done(false); return }
            let id = self.tabs[indexPath.row].id
            self.onClose(id)
            self.tabs.remove(at: indexPath.row)
            self.title = self.tabs.count == 1 ? "1 tab" : "\(self.tabs.count) tabs"
            self.tableView.reloadData()
            done(true)
            if self.tabs.isEmpty { self.dismiss(animated: true) }
        }
        return UISwipeActionsConfiguration(actions: [close])
    }
}

// MARK: - Reader view

final class LivReaderViewController: UIViewController, WKNavigationDelegate {
    private let html: String
    private let onLink: (URL) -> Void

    init(html: String, onLink: @escaping (URL) -> Void) {
        self.html = html
        self.onLink = onLink
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(done))
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        let wv = WKWebView(frame: .zero, configuration: config)
        wv.navigationDelegate = self
        wv.isInspectable = false
        wv.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(wv)
        NSLayoutConstraint.activate([
            wv.topAnchor.constraint(equalTo: view.topAnchor),
            wv.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            wv.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            wv.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        wv.loadHTMLString(html, baseURL: nil)
    }

    @objc private func done() { dismiss(animated: true) }

    // A link in the article opens in the browser, never inside the reader.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if navigationAction.navigationType == .linkActivated, let url = navigationAction.request.url,
           let s = url.scheme?.lowercased(), s == "http" || s == "https" {
            decisionHandler(.cancel)
            dismiss(animated: true) { [onLink] in onLink(url) }
            return
        }
        decisionHandler(navigationAction.navigationType == .other ? .allow : .cancel)
    }
}

// MARK: - Downloads (Quick Look, then Share › Save to Files or Liv)

final class LivDownloadPreview: NSObject, QLPreviewControllerDataSource {
    let url: URL
    init(url: URL) { self.url = url }
    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { url as NSURL }

    // Downloads wait in a holding folder of their own, cleared on each launch.
    static func holdingFolder() -> URL {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("LivDownloads", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    static func clearHolding() {
        try? FileManager.default.removeItem(at: holdingFolder())
    }
}
