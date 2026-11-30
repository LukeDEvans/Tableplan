import UIKit
import Capacitor
import CallKit
import AVFoundation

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

// The native iOS call screen (CallKit) for Settings › Beta › Call Test, exposed as the
// "CallTest" plugin (native-bridge.js → nativeCallTest(); messaging/call-test.js).
// Throwaway: CALLS_DESIGN.md §3 step 0 checks whether a WebRTC call in the web view
// keeps its audio with the phone locked and works with CallKit. The real calls build
// replaces this with a CallKit + PushKit plugin of its own.
//   • reportIncoming({ afterSecs, video, name }) — shows the incoming-call screen after
//     a delay (a background task keeps the timer alive after the phone is locked)
//   • startOutgoing({ name, video }), connected(), end()
//   • status() → { thermal, battery, appState, callKit, onMac }
//   • "callEvent" { type: ringing | answer | outgoing | end | mute | audioOn | audioOff | reset | error }
// Lives in this file so it needs no Xcode project entry of its own.
@objc(CallTestPlugin)
public class CallTestPlugin: CAPPlugin, CAPBridgedPlugin, CXProviderDelegate {
    public let identifier = "CallTestPlugin"
    public let jsName = "CallTest"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "reportIncoming", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startOutgoing", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connected", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "end", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise)
    ]

    private var provider: CXProvider?
    private let controller = CXCallController()
    private var callId: UUID?
    private var callIsVideo = true
    private var bgTask: UIBackgroundTaskIdentifier = .invalid

    private func callProvider() -> CXProvider {
        if let p = provider { return p }
        let config = CXProviderConfiguration()
        config.supportsVideo = true
        config.maximumCallGroups = 1
        config.maximumCallsPerCallGroup = 1
        config.supportedHandleTypes = [.generic]
        config.includesCallsInRecents = false
        let p = CXProvider(configuration: config)
        p.setDelegate(self, queue: nil)
        provider = p
        return p
    }

    private func send(_ type: String, _ data: [String: Any] = [:]) {
        var payload = data
        payload["type"] = type
        // Kept until the page reads it, in case the web view was asleep when it happened.
        notifyListeners("callEvent", data: payload, retainUntilConsumed: true)
    }

    private func endBackgroundTask() {
        if bgTask != .invalid {
            UIApplication.shared.endBackgroundTask(bgTask)
            bgTask = .invalid
        }
    }

    private func configureAudioSession() {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: callIsVideo ? .videoChat : .voiceChat, options: [.allowBluetooth, .allowBluetoothA2DP])
        } catch {
            send("error", ["message": "audio session: \(error.localizedDescription)"])
        }
    }

    @objc func reportIncoming(_ call: CAPPluginCall) {
        let after = max(0, min(60, call.getDouble("afterSecs") ?? 10))
        let video = call.getBool("video") ?? true
        let name = call.getString("name") ?? "Call Test"
        DispatchQueue.main.async {
            self.endBackgroundTask()
            self.bgTask = UIApplication.shared.beginBackgroundTask(withName: "CallTestRing") { [weak self] in
                self?.endBackgroundTask()
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + after) { [weak self] in
                guard let self = self else { return }
                let id = UUID()
                let update = CXCallUpdate()
                update.remoteHandle = CXHandle(type: .generic, value: name)
                update.localizedCallerName = name
                update.hasVideo = video
                self.callIsVideo = video
                self.callProvider().reportNewIncomingCall(with: id, update: update) { error in
                    DispatchQueue.main.async {
                        if let error = error {
                            let ns = error as NSError
                            self.send("error", ["message": "incoming call refused: \(ns.domain) code \(ns.code)"])
                        } else {
                            self.callId = id
                            self.send("ringing")
                        }
                        self.endBackgroundTask()
                    }
                }
            }
            call.resolve()
        }
    }

    @objc func startOutgoing(_ call: CAPPluginCall) {
        let name = call.getString("name") ?? "Call Test"
        let video = call.getBool("video") ?? true
        let id = UUID()
        let action = CXStartCallAction(call: id, handle: CXHandle(type: .generic, value: name))
        action.isVideo = video
        callIsVideo = video
        _ = callProvider()
        controller.request(CXTransaction(action: action)) { error in
            DispatchQueue.main.async {
                if let error = error {
                    let ns = error as NSError
                    call.reject("outgoing call refused: \(ns.domain) code \(ns.code)", "CALLKIT")
                } else {
                    self.callId = id
                    call.resolve()
                }
            }
        }
    }

    @objc func connected(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let id = self.callId { self.provider?.reportOutgoingCall(with: id, connectedAt: nil) }
            call.resolve()
        }
    }

    @objc func end(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let id = self.callId else { call.resolve(); return }
            self.controller.request(CXTransaction(action: CXEndCallAction(call: id))) { _ in }
            call.resolve()
        }
    }

    @objc func status(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            UIDevice.current.isBatteryMonitoringEnabled = true
            let thermal: String
            switch ProcessInfo.processInfo.thermalState {
            case .nominal: thermal = "nominal"
            case .fair: thermal = "fair"
            case .serious: thermal = "serious"
            case .critical: thermal = "critical"
            @unknown default: thermal = "unknown"
            }
            let appState: String
            switch UIApplication.shared.applicationState {
            case .active: appState = "active"
            case .background: appState = "background"
            default: appState = "inactive"
            }
            call.resolve([
                "thermal": thermal,
                "battery": Double(UIDevice.current.batteryLevel),
                "appState": appState,
                "callKit": self.callId != nil,
                "onMac": ProcessInfo.processInfo.isiOSAppOnMac
            ])
        }
    }

    // MARK: CXProviderDelegate

    public func providerDidReset(_ provider: CXProvider) {
        callId = nil
        send("reset")
    }

    public func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        configureAudioSession()
        provider.reportOutgoingCall(with: action.callUUID, startedConnectingAt: nil)
        action.fulfill()
        send("outgoing")
    }

    public func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        configureAudioSession()
        action.fulfill()
        send("answer", ["video": callIsVideo])
    }

    public func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        callId = nil
        action.fulfill()
        send("end")
    }

    public func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        action.fulfill()
        send("mute", ["muted": action.isMuted])
    }

    public func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        send("audioOn")
    }

    public func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        send("audioOff")
    }
}
