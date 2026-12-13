import UIKit
import Capacitor
import CallKit
import PushKit
import AVFoundation
import UserNotifications

// The app's one CallKit provider and PushKit registry (CALLS_DESIGN.md §2 "Ringing"),
// plus its APNs alert token (IOS_NOTIFICATIONS_DESIGN.md §6).
//
// Started from AppDelegate at launch, before the web view exists, because iOS can
// launch Liv in the background for a VoIP push and requires the call to be reported to
// CallKit at once — otherwise it stops delivering VoIP pushes to the app. Events the
// page hasn't listened for yet are queued and handed over when it does.
//
// The Mac app ("Designed for iPad") never registers for VoIP pushes or rings.
final class CallCenter: NSObject, CXProviderDelegate, PKPushRegistryDelegate {
    static let shared = CallCenter()

    let provider: CXProvider
    let controller = CXCallController()
    private var registry: PKPushRegistry?

    private(set) var callId: UUID?
    private(set) var callIsVideo = true
    private(set) var isOutgoing = false
    /// Answered on the call screen but the page hasn't joined yet (it may still be loading).
    private(set) var answeredPending = false
    private(set) var voipToken: String?
    private(set) var alertToken: String?
    private(set) var lastError = ""
    private var alertWaiters: [(String?) -> Void] = []

    /// Set by the CallTest plugin: (type, data). Events before that are queued.
    var callListener: ((String, [String: Any]) -> Void)? {
        didSet { flushQueued() }
    }
    private var queued: [(String, [String: Any])] = []

    var onMac: Bool { ProcessInfo.processInfo.isiOSAppOnMac }

    private override init() {
        let config = CXProviderConfiguration()
        config.supportsVideo = true
        config.maximumCallGroups = 1
        config.maximumCallsPerCallGroup = 1
        config.supportedHandleTypes = [.generic]
        config.includesCallsInRecents = false
        provider = CXProvider(configuration: config)
        super.init()
        provider.setDelegate(self, queue: nil)
    }

    /// From AppDelegate's didFinishLaunching.
    func start() {
        guard !onMac, registry == nil else { return }
        let r = PKPushRegistry(queue: .main)
        r.delegate = self
        r.desiredPushTypes = [.voIP]
        registry = r
    }

    private func emit(_ type: String, _ data: [String: Any] = [:]) {
        if type == "error", let m = data["message"] as? String { lastError = m }
        if let listener = callListener { listener(type, data) } else {
            queued.append((type, data))
            if queued.count > 20 { queued.removeFirst(queued.count - 20) }
        }
    }
    private func flushQueued() {
        guard let listener = callListener, !queued.isEmpty else { return }
        let items = queued
        queued.removeAll()
        for (t, d) in items { listener(t, d) }
    }

    private static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

    private func configureAudioSession() {
        do {
            try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: callIsVideo ? .videoChat : .voiceChat, options: [.allowBluetooth, .allowBluetoothA2DP])
        } catch {
            emit("error", ["message": "audio session: \(error.localizedDescription)"])
        }
    }

    // MARK: incoming / outgoing

    func reportIncoming(name: String, video: Bool, completion: (() -> Void)? = nil) {
        let id = UUID()
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: name)
        update.localizedCallerName = name
        update.hasVideo = video
        callIsVideo = video
        isOutgoing = false
        provider.reportNewIncomingCall(with: id, update: update) { [weak self] error in
            DispatchQueue.main.async {
                guard let self = self else { completion?(); return }
                if let error = error {
                    let ns = error as NSError
                    self.emit("error", ["message": "incoming call refused: \(ns.domain) code \(ns.code)"])
                } else {
                    self.callId = id
                    self.lastError = ""
                    self.emit("ringing", ["video": video])
                }
                completion?()
            }
        }
    }

    func startOutgoing(name: String, video: Bool, done: @escaping (String?) -> Void) {
        let id = UUID()
        let action = CXStartCallAction(call: id, handle: CXHandle(type: .generic, value: name))
        action.isVideo = video
        callIsVideo = video
        isOutgoing = true
        controller.request(CXTransaction(action: action)) { [weak self] error in
            DispatchQueue.main.async {
                if let error = error {
                    let ns = error as NSError
                    done("outgoing call refused: \(ns.domain) code \(ns.code)")
                } else {
                    self?.callId = id
                    done(nil)
                }
            }
        }
    }

    /// The page has joined (or connected an outgoing call).
    func joined() {
        answeredPending = false
        if isOutgoing, let id = callId { provider.reportOutgoingCall(with: id, connectedAt: nil) }
    }

    func end() {
        answeredPending = false
        guard let id = callId else { return }
        controller.request(CXTransaction(action: CXEndCallAction(call: id))) { _ in }
    }

    // MARK: APNs alert token (AppDelegate forwards these)

    func alertTokenArrived(_ token: Data) {
        alertToken = CallCenter.hex(token)
        let waiters = alertWaiters
        alertWaiters.removeAll()
        waiters.forEach { $0(alertToken) }
    }
    func alertTokenFailed(_ error: Error) {
        lastError = "alerts: \(error.localizedDescription)"
        let waiters = alertWaiters
        alertWaiters.removeAll()
        waiters.forEach { $0(nil) }
    }
    /// Registers for alerts and calls back with the token (or nil after 10 s).
    func registerForAlerts(_ done: @escaping (String?) -> Void) {
        if let t = alertToken { done(t); return }
        var finished = false
        let once: (String?) -> Void = { t in if !finished { finished = true; done(t) } }
        alertWaiters.append(once)
        UIApplication.shared.registerForRemoteNotifications()
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { once(self.alertToken) }
    }

    // MARK: PKPushRegistryDelegate

    func pushRegistry(_ registry: PKPushRegistry, didUpdate pushCredentials: PKPushCredentials, for type: PKPushType) {
        guard type == .voIP else { return }
        voipToken = CallCenter.hex(pushCredentials.token)
    }

    func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
        if type == .voIP { voipToken = nil }
    }

    func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType, completion: @escaping () -> Void) {
        guard type == .voIP else { completion(); return }
        // Always report a call, even for a payload we can't read: iOS ends apps that don't.
        let dict = payload.dictionaryPayload
        let name = (dict["from"] as? String).map { String($0.prefix(60)) } ?? "Liv"
        let video = (dict["video"] as? Bool) ?? true
        reportIncoming(name: name.isEmpty ? "Liv" : name, video: video, completion: completion)
    }

    // MARK: CXProviderDelegate

    func providerDidReset(_ provider: CXProvider) {
        callId = nil
        answeredPending = false
        emit("reset")
    }

    func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        configureAudioSession()
        provider.reportOutgoingCall(with: action.callUUID, startedConnectingAt: nil)
        action.fulfill()
        emit("outgoing")
    }

    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        configureAudioSession()
        answeredPending = true
        action.fulfill()
        emit("answer", ["video": callIsVideo])
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        callId = nil
        answeredPending = false
        action.fulfill()
        emit("end")
    }

    func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        action.fulfill()
        emit("mute", ["muted": action.isMuted])
    }

    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) { emit("audioOn") }
    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) { emit("audioOff") }
}

// Settings › Beta › Call Test's bridge to CallCenter, exposed as "CallTest"
// (native-bridge.js → nativeCallTest(); messaging/call-test.js). Throwaway with the test.
//   • reportIncoming({ afterSecs, video, name }) — a local ring (no push), after a delay
//   • startOutgoing({ name, video }), connected(), end()
//   • status() → { thermal, battery, appState, callKit, onMac, answeredPending, lastError }
//   • "callEvent" { type: ringing | answer | outgoing | end | mute | audioOn | audioOff | reset | error }
@objc(CallTestPlugin)
public class CallTestPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CallTestPlugin"
    public let jsName = "CallTest"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "reportIncoming", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startOutgoing", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connected", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "end", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise)
    ]

    override public func load() {
        CallCenter.shared.callListener = { [weak self] type, data in
            var payload = data
            payload["type"] = type
            // Kept until the page reads it, in case the web view was asleep when it happened.
            self?.notifyListeners("callEvent", data: payload, retainUntilConsumed: true)
        }
    }

    @objc func reportIncoming(_ call: CAPPluginCall) {
        let after = max(0, min(60, call.getDouble("afterSecs") ?? 10))
        let video = call.getBool("video") ?? true
        let name = call.getString("name") ?? "Call Test"
        DispatchQueue.main.asyncAfter(deadline: .now() + after) {
            CallCenter.shared.reportIncoming(name: name, video: video)
        }
        call.resolve()
    }

    @objc func startOutgoing(_ call: CAPPluginCall) {
        let name = call.getString("name") ?? "Call Test"
        let video = call.getBool("video") ?? true
        DispatchQueue.main.async {
            CallCenter.shared.startOutgoing(name: name, video: video) { error in
                if let error = error { call.reject(error, "CALLKIT") } else { call.resolve() }
            }
        }
    }

    @objc func connected(_ call: CAPPluginCall) {
        DispatchQueue.main.async { CallCenter.shared.joined(); call.resolve() }
    }

    @objc func end(_ call: CAPPluginCall) {
        DispatchQueue.main.async { CallCenter.shared.end(); call.resolve() }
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
            let c = CallCenter.shared
            call.resolve([
                "thermal": thermal,
                "battery": Double(UIDevice.current.batteryLevel),
                "appState": appState,
                "callKit": c.callId != nil,
                "onMac": c.onMac,
                "answeredPending": c.answeredPending,
                "lastError": c.lastError
            ])
        }
    }
}

// This device's push tokens, exposed as "LivePush" (native-bridge.js → nativeLivePush();
// push-device.js uploads them to the `push` Edge Function).
//   • tokens() → { voip, alert, alertStatus, onMac } — alertStatus is iOS's notification
//     permission: authorized | denied | notDetermined | provisional | ephemeral
//   • requestAlerts() → { granted, alert } — asks for permission (once; iOS remembers),
//     then registers and waits up to 10 s for the token
@objc(LivePushPlugin)
public class LivePushPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LivePushPlugin"
    public let jsName = "LivePush"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "tokens", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestAlerts", returnType: CAPPluginReturnPromise)
    ]

    private static func statusName(_ s: UNAuthorizationStatus) -> String {
        switch s {
        case .authorized: return "authorized"
        case .denied: return "denied"
        case .notDetermined: return "notDetermined"
        case .provisional: return "provisional"
        case .ephemeral: return "ephemeral"
        @unknown default: return "unknown"
        }
    }

    @objc func tokens(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            DispatchQueue.main.async {
                let c = CallCenter.shared
                let status = LivePushPlugin.statusName(settings.authorizationStatus)
                // Already allowed but no token this launch: ask for it (arrives shortly).
                if status == "authorized" && c.alertToken == nil { UIApplication.shared.registerForRemoteNotifications() }
                var out: [String: Any] = ["alertStatus": status, "onMac": c.onMac]
                if let v = c.voipToken { out["voip"] = v }
                if let a = c.alertToken { out["alert"] = a }
                call.resolve(out)
            }
        }
    }

    @objc func requestAlerts(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
            DispatchQueue.main.async {
                guard granted else { call.resolve(["granted": false]); return }
                CallCenter.shared.registerForAlerts { token in
                    var out: [String: Any] = ["granted": true]
                    if let t = token { out["alert"] = t }
                    call.resolve(out)
                }
            }
        }
    }
}
