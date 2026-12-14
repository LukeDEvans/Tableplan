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
    /// The Liv call (ids from the VoIP push) on iOS's call screen, so the page can find
    /// its invite: { callId, conv }.
    private(set) var livCall: [String: String] = [:]
    /// Called when a VoIP push arrives while the page is running (not queued): the page
    /// fetches its inbox so it holds the invite before anyone answers.
    var onWake: (() -> Void)?
    private var alertWaiters: [(String?) -> Void] = []

    /// Set by the calls plugin once calls are built (CALLS_DESIGN.md): (type, data). Events before that are queued.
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

    private func withLiv(_ data: [String: Any]) -> [String: Any] {
        var out = data
        for (k, v) in livCall { out[k] = v }
        return out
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

    func reportIncoming(name: String, video: Bool, liv: [String: String] = [:], completion: (() -> Void)? = nil) {
        let id = UUID()
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: name)
        update.localizedCallerName = name
        update.hasVideo = video
        // Already in (or ringing for) a call: iOS still needs every VoIP push reported, so
        // report this one and end it at once as unanswered. The page answers it "busy".
        if callId != nil {
            provider.reportNewIncomingCall(with: id, update: update) { [weak self] _ in
                DispatchQueue.main.async {
                    self?.provider.reportCall(with: id, endedAt: nil, reason: .unanswered)
                    self?.onWake?()
                    completion?()
                }
            }
            return
        }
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
                    self.joinedCall = false
                    self.livCall = liv
                    self.lastError = ""
                    self.emit("ringing", self.withLiv(["video": video]))
                    self.onWake?()
                    // Nobody answers (or the invite never reaches the page): stop after 50 s.
                    DispatchQueue.main.asyncAfter(deadline: .now() + 50) { [weak self] in
                        guard let self = self, self.callId == id, !self.answeredPending, !self.joinedCall else { return }
                        self.endLocally(id, reason: .unanswered)
                    }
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
        joinedCall = false
        livCall = [:]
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

    /// The page connected the call (either side).
    private var joinedCall = false
    func joined() {
        answeredPending = false
        joinedCall = true
        if isOutgoing, let id = callId { provider.reportOutgoingCall(with: id, connectedAt: nil) }
    }

    /// The call ended without iOS's End button (timed out): tell iOS and the page.
    private func endLocally(_ id: UUID, reason: CXCallEndedReason) {
        guard callId == id else { return }
        let ended = withLiv([:])
        provider.reportCall(with: id, endedAt: nil, reason: reason)
        callId = nil
        answeredPending = false
        joinedCall = false
        livCall = [:]
        emit("end", ended)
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
        // Liv's ids, only if they look like ids (the page checks them again).
        var liv: [String: String] = [:]
        let idRe = try? NSRegularExpression(pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
        for key in ["callId", "conv"] {
            if let v = dict[key] as? String, let re = idRe, re.firstMatch(in: v, range: NSRange(v.startIndex..., in: v)) != nil { liv[key] = v }
        }
        reportIncoming(name: name.isEmpty ? "Liv" : name, video: video, liv: liv, completion: completion)
    }

    // MARK: CXProviderDelegate

    func providerDidReset(_ provider: CXProvider) {
        callId = nil
        answeredPending = false
        joinedCall = false
        livCall = [:]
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
        emit("answer", withLiv(["video": callIsVideo]))
        // Answered but the page never connects (no invite, no network): end after 30 s.
        let id = action.callUUID
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in
            guard let self = self, self.callId == id, self.answeredPending, !self.joinedCall else { return }
            self.endLocally(id, reason: .failed)
        }
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        guard action.callUUID == callId else { action.fulfill(); return } // a call already ended
        let ended = withLiv([:])
        callId = nil
        answeredPending = false
        joinedCall = false
        livCall = [:]
        action.fulfill()
        emit("end", ended)
    }

    func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        action.fulfill()
        emit("mute", ["muted": action.isMuted])
    }

    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) { emit("audioOn") }
    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) { emit("audioOff") }
}

// Calls on the iPhone, exposed as "LivCall" (native-bridge.js → nativeLivCall();
// messaging/calls.js). iOS's own call screen for Liv calls (CALLS_DESIGN.md §2):
//   • startOutgoing({ name, video }), connected(), end()
//   • pending() → { callId, conv, answered } for a call on the screen now, else {}
//   • events "callEvent" { type: ringing | answer | end | mute | outgoing | audioOn |
//     audioOff | reset | error, callId?, conv? } — kept until the page reads them; and
//     "callWake" — a VoIP push arrived while Liv is running (fetch the inbox now).
@objc(LivCallPlugin)
public class LivCallPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LivCallPlugin"
    public let jsName = "LivCall"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "startOutgoing", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connected", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "end", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pending", returnType: CAPPluginReturnPromise)
    ]

    override public func load() {
        CallCenter.shared.callListener = { [weak self] type, data in
            var payload = data
            payload["type"] = type
            self?.notifyListeners("callEvent", data: payload, retainUntilConsumed: true)
        }
        CallCenter.shared.onWake = { [weak self] in
            self?.notifyListeners("callWake", data: [:])
        }
    }

    @objc func startOutgoing(_ call: CAPPluginCall) {
        let name = String((call.getString("name") ?? "Liv").prefix(60))
        let video = call.getBool("video") ?? true
        DispatchQueue.main.async {
            CallCenter.shared.startOutgoing(name: name.isEmpty ? "Liv" : name, video: video) { error in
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

    @objc func pending(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let c = CallCenter.shared
            guard c.callId != nil, !c.isOutgoing else { call.resolve([:]); return }
            var out: [String: Any] = ["answered": c.answeredPending]
            for (k, v) in c.livCall { out[k] = v }
            call.resolve(out)
        }
    }
}

// This device's push tokens, exposed as "LivPush" (native-bridge.js → nativeLivPush();
// push-device.js uploads them to the `push` Edge Function).
//   • tokens() → { voip, alert, alertStatus, onMac } — alertStatus is iOS's notification
//     permission: authorized | denied | notDetermined | provisional | ephemeral
//   • requestAlerts() → { granted, alert } — asks for permission (once; iOS remembers),
//     then registers and waits up to 10 s for the token
@objc(LivPushPlugin)
public class LivPushPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LivPushPlugin"
    public let jsName = "LivPush"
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
                let status = LivPushPlugin.statusName(settings.authorizationStatus)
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
