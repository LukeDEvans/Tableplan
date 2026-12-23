import UIKit
import Capacitor
import WidgetKit
import AppIntents

// The app's bridge view controller (Main.storyboard's initial scene).
//
// Registers the app's own Swift plugins in code. `npx cap sync` rewrites the
// bundled capacitor.config.json's packageClassList with ONLY the plugins it finds
// in npm packages, so plugins that live in this Xcode project (LivTts,
// AppleMusic, ArticleReader, DocumentScanner, WebAuth, LivLocation, ShareToken, AppIcon, AttachmentPreview, LivLanguage, LinkOut, MessagingKeys, QrScan, DocumentsLock, PdfExport, PhotoLibrary, LivBrowser, LivAmbient, LivSiri) listed there are dropped on every sync and never load. Registering
// them here doesn't depend on that list.
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(LivTtsPlugin.shared) // shared with Siri (SIRI_DESIGN.md)
        bridge?.registerPluginInstance(AppleMusicPlugin())
        bridge?.registerPluginInstance(ArticleReaderPlugin())
        bridge?.registerPluginInstance(DocumentScannerPlugin())
        bridge?.registerPluginInstance(WebAuthPlugin())
        bridge?.registerPluginInstance(LivLocationPlugin())
        bridge?.registerPluginInstance(ShareTokenPlugin())
        bridge?.registerPluginInstance(AppIconPlugin())
        bridge?.registerPluginInstance(AttachmentPreviewPlugin())
        bridge?.registerPluginInstance(LivLanguagePlugin())
        bridge?.registerPluginInstance(LinkOutPlugin())
        bridge?.registerPluginInstance(MessagingKeysPlugin())
        bridge?.registerPluginInstance(QrScanPlugin())
        bridge?.registerPluginInstance(DocumentsLockPlugin())
        bridge?.registerPluginInstance(PdfExportPlugin())
        bridge?.registerPluginInstance(PhotoLibraryPlugin())
        bridge?.registerPluginInstance(LivClockPlugin())
        bridge?.registerPluginInstance(LivCameraPlugin())
        bridge?.registerPluginInstance(SongRecognizerPlugin())
        bridge?.registerPluginInstance(LivHealthPlugin())
        bridge?.registerPluginInstance(StatusBarStylePlugin())
        bridge?.registerPluginInstance(LivPushPlugin())
        bridge?.registerPluginInstance(LivCallPlugin())
        bridge?.registerPluginInstance(LivWidgetPlugin())
        bridge?.registerPluginInstance(LivBrowserPlugin())
        bridge?.registerPluginInstance(LivAudiobooksPlugin())
        bridge?.registerPluginInstance(LivAmbientPlugin.shared) // shared with Siri
        bridge?.registerPluginInstance(LivSiriPlugin())

        // Tap the status bar → scroll to top. iOS only scrolls the web view's own
        // document on that tap, and this app's document never scrolls (each page
        // scrolls inside its own element), so the tap would do nothing. Capacitor
        // core already posts a notification for the tap; forward it to the page
        // as a window "statusTap" event, which status-tap-scroll.js handles.
        statusTapObserver = NotificationCenter.default.addObserver(
            forName: .capacitorStatusBarTapped, object: nil, queue: .main
        ) { [weak self] _ in
            self?.bridge?.triggerWindowJSEvent(eventName: "statusTap")
        }
    }

    private var statusTapObserver: NSObjectProtocol?

    deinit {
        if let observer = statusTapObserver {
            NotificationCenter.default.removeObserver(observer)
        }
    }
}

// The clock / battery text colour, exposed as the "StatusBarStyle" plugin
// (native-bridge.js → nativeStatusBarStyle()). Controls at bottom (owner,
// 2026-11-29) runs the dock's dark colour up behind the status bar, so the text
// goes white there; otherwise it follows the system (dark text in light mode).
//   • set({ style: "light" | "default" })
// Lives in this file so it needs no Xcode project entry of its own.
@objc(StatusBarStylePlugin)
public class StatusBarStylePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "StatusBarStylePlugin"
    public let jsName = "StatusBarStyle"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise)
    ]

    @objc func set(_ call: CAPPluginCall) {
        let style: UIStatusBarStyle = call.getString("style") == "light" ? .lightContent : .default
        DispatchQueue.main.async { [weak self] in
            guard let bridge = self?.bridge else { call.reject("No bridge", "UNAVAILABLE"); return }
            if bridge.statusBarStyle != style {
                bridge.statusBarStyle = style
                bridge.viewController?.setNeedsStatusBarAppearanceUpdate()
            }
            call.resolve()
        }
    }
}

// A tap on the calendar widget opens liv-widget://open?view=…&date=…[&event=…].
// SceneDelegate parks the URL here (a cold launch can arrive before the bridge and
// its plugins exist) and posts a notification for a running app.
enum LivWidgetInbox {
    static let scheme = "liv-widget"
    static let notification = Notification.Name("LivWidgetOpen")
    static var pending: URL?

    /// true when the URL was the widget's (so it isn't handed to Capacitor).
    static func receive(_ url: URL) -> Bool {
        guard url.scheme == scheme else { return false }
        pending = url
        NotificationCenter.default.post(name: notification, object: url)
        return true
    }
}

// The calendar widget, exposed as the "LivWidget" plugin (native-bridge.js →
// nativeLivWidget()). calendar/widget-snapshot.js builds the snapshot.
//   • set({ view, json })  → stores that view's snapshot (WidgetSnapshotStore)
//                            and asks iOS to redraw the widgets
//   • setWeather({ json }) → the Lock Screen weather widget's place and reading
//   • clearAll()           → removes every snapshot (sign-out)
//   • takePendingOpen()    → { url } of a widget tap that launched the app, once
//   • "widgetOpen" event   → { url } for a tap while the app is running
// Lives in this file so it needs no Xcode project entry of its own.
@objc(LivWidgetPlugin)
public class LivWidgetPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LivWidgetPlugin"
    public let jsName = "LivWidget"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setWeather", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearAll", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takePendingOpen", returnType: CAPPluginReturnPromise)
    ]
    private var observer: NSObjectProtocol?

    override public func load() {
        observer = NotificationCenter.default.addObserver(forName: LivWidgetInbox.notification, object: nil, queue: .main) { [weak self] note in
            guard let url = note.object as? URL else { return }
            LivWidgetInbox.pending = nil // delivered live; don't replay it on takePendingOpen
            self?.notifyListeners("widgetOpen", data: ["url": url.absoluteString], retainUntilConsumed: true)
        }
    }

    deinit {
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let view = call.getString("view"), let json = call.getString("json"),
              !json.isEmpty, json.utf8.count < 256 * 1024 else {
            call.reject("view and json required", "INVALID")
            return
        }
        let status = WidgetSnapshotStore.save(view: view, json: json)
        guard status == errSecSuccess else {
            call.reject("Keychain refused the snapshot (\(status))", "KEYCHAIN")
            return
        }
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve()
    }

    // The Lock Screen weather widget: the dock ticker's place and reading.
    @objc func setWeather(_ call: CAPPluginCall) {
        guard let json = call.getString("json"), !json.isEmpty, json.utf8.count < 8 * 1024 else {
            call.reject("json required", "INVALID")
            return
        }
        let status = WidgetSnapshotStore.saveWeather(json: json)
        guard status == errSecSuccess else {
            call.reject("Keychain refused the weather (\(status))", "KEYCHAIN")
            return
        }
        WidgetCenter.shared.reloadTimelines(ofKind: "LivWeather")
        call.resolve()
    }

    @objc func clearAll(_ call: CAPPluginCall) {
        WidgetSnapshotStore.clearAll()
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve()
    }

    @objc func takePendingOpen(_ call: CAPPluginCall) {
        let url = LivWidgetInbox.pending
        LivWidgetInbox.pending = nil
        call.resolve(url.map { ["url": $0.absoluteString] } ?? [:])
    }
}


// MARK: - Talk to Liv / Chat with Liv (AI_ASSISTANT_DESIGN.md #27, step 9)
//
// App Shortcuts for the Action Button, Siri and Spotlight. Each opens the app and
// hands it a liv-widget://liv link through LivWidgetInbox — the same path as a
// widget tap, so a cold launch is picked up by takePendingOpen and a running app
// by the "widgetOpen" event. app.js openFromWidget opens the chat, or starts
// listening for "talk". (The Control Center / Lock Screen buttons and the Home
// Screen widget open the same links from the widget extension.)
// Lives in this file so it needs no Xcode project entry of its own.
struct TalkToLivIntent: AppIntent {
    static let title: LocalizedStringResource = "Talk to Liv"
    static let description = IntentDescription("Opens Liv listening, ready for you to talk.")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        if let url = URL(string: "liv-widget://liv?mode=talk") { _ = LivWidgetInbox.receive(url) }
        return .result()
    }
}

struct ChatWithLivIntent: AppIntent {
    static let title: LocalizedStringResource = "Chat with Liv"
    static let description = IntentDescription("Opens the chat with Liv.")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        if let url = URL(string: "liv-widget://liv") { _ = LivWidgetInbox.receive(url) }
        return .result()
    }
}

struct LivShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: TalkToLivIntent(),
            phrases: ["Talk to \(.applicationName)", "Ask \(.applicationName)"],
            shortTitle: "Talk to Liv",
            systemImageName: "waveform"
        )
        AppShortcut(
            intent: ChatWithLivIntent(),
            phrases: ["Chat with \(.applicationName)", "Open \(.applicationName) chat"],
            shortTitle: "Chat with Liv",
            systemImageName: "bubble.left.and.bubble.right"
        )
        // SIRI_DESIGN.md: LivSiriIntents.swift. (Naming a song or a show, and adding
        // events and tasks, need no phrase here: Siri knows those from the schemas.)
        AppShortcut(
            intent: LivResumeIntent(),
            phrases: ["Resume \(.applicationName)", "Play \(.applicationName)", "Continue \(.applicationName)"],
            shortTitle: "Resume Listen",
            systemImageName: "play.circle"
        )
        AppShortcut(
            intent: LivAddGroceriesIntent(),
            phrases: ["Add to my \(.applicationName) shopping list", "Add to the \(.applicationName) shopping list", "Add groceries to \(.applicationName)", "Add to my \(.applicationName) grocery list"],
            shortTitle: "Add to Shopping List",
            systemImageName: "cart.badge.plus"
        )
        AppShortcut(
            intent: LivWriteEmailIntent(),
            phrases: ["Write an email with \(.applicationName)", "Write an email in \(.applicationName)", "New \(.applicationName) email"],
            shortTitle: "Write an Email",
            systemImageName: "square.and.pencil"
        )
    }
}
