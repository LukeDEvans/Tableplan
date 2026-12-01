import UIKit
import Capacitor

// The app's bridge view controller (Main.storyboard's initial scene).
//
// Registers the app's own Swift plugins in code. `npx cap sync` rewrites the
// bundled capacitor.config.json's packageClassList with ONLY the plugins it finds
// in npm packages, so plugins that live in this Xcode project (LiveTts,
// AppleMusic, ArticleReader, DocumentScanner, WebAuth, LiveLocation, ShareToken, AppIcon, AttachmentPreview, LiveLanguage, LinkOut, MessagingKeys, QrScan, DocumentsLock, PdfExport, PhotoLibrary) listed there are dropped on every sync and never load. Registering
// them here doesn't depend on that list.
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(LiveTtsPlugin())
        bridge?.registerPluginInstance(AppleMusicPlugin())
        bridge?.registerPluginInstance(ArticleReaderPlugin())
        bridge?.registerPluginInstance(DocumentScannerPlugin())
        bridge?.registerPluginInstance(WebAuthPlugin())
        bridge?.registerPluginInstance(LiveLocationPlugin())
        bridge?.registerPluginInstance(ShareTokenPlugin())
        bridge?.registerPluginInstance(AppIconPlugin())
        bridge?.registerPluginInstance(AttachmentPreviewPlugin())
        bridge?.registerPluginInstance(LiveLanguagePlugin())
        bridge?.registerPluginInstance(LinkOutPlugin())
        bridge?.registerPluginInstance(MessagingKeysPlugin())
        bridge?.registerPluginInstance(QrScanPlugin())
        bridge?.registerPluginInstance(DocumentsLockPlugin())
        bridge?.registerPluginInstance(PdfExportPlugin())
        bridge?.registerPluginInstance(PhotoLibraryPlugin())
        bridge?.registerPluginInstance(LiveClockPlugin())
        bridge?.registerPluginInstance(LiveCameraPlugin())
        bridge?.registerPluginInstance(SongRecognizerPlugin())
        bridge?.registerPluginInstance(LiveHealthPlugin())
        bridge?.registerPluginInstance(StatusBarStylePlugin())
        bridge?.registerPluginInstance(CallTestPlugin())
        bridge?.registerPluginInstance(LivePushPlugin())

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
// (native-bridge.js → nativeStatusBarStyle()). Controls at bottom (Luke,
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
