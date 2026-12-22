import Foundation
import AVFoundation
import MediaPlayer
import Capacitor

// Ambient — Listen's sleep and relaxation sounds (AMBIENT_DESIGN.md §5).
//
// One AVAudioEngine with a node per layer: generated noise (white / pink / brown)
// from an AVAudioSourceNode, recordings looped gaplessly on an AVAudioPlayerNode
// (each loop is queued before the one before it ends). Each layer has its own
// volume; the main mixer carries master × duck × fade.
//
// It plays alongside LivTtsPlugin (podcasts, books, articles) in the same app
// session: while that plays Ambient drops to `duckLevel` of its own level
// (LivTtsPlugin posts .livMainPlayback). The lock screen belongs to the podcast
// when there is one; with nothing else loaded, Ambient shows itself there.
//
// The sleep timer runs here because the page is suspended once the phone locks.
// For its last `fade` seconds Ambient fades out and posts .livSleepFade, which
// tells LivTtsPlugin to fade and pause whatever it's playing too.
//
// Methods: play({ layers: [{ id, kind: "noise"|"file", noise?, cacheKey?, url?, vol }], master, label? })
//          stop(), setTimer({ seconds, fade }) → { endsAt }, getState() → { playing, endsAt, layers },
//          cachedFiles({ names }) → { names } (the recordings already on the phone),
//          prefetch({ items: [{ cacheKey, url }] }) — save recordings for offline.
// A recording is kept under its cacheKey (its file name, e.g. "rain-v1.m4a"); the url
// is a short-lived link, sent only when the phone doesn't have the file yet.
// Event:   "ambientState" { playing, endsAt, reason }

extension Notification.Name {
    static let livMainPlayback = Notification.Name("LivMainPlayback") // userInfo: playing, active
    static let livSleepFade = Notification.Name("LivSleepFade")       // userInfo: seconds
}

@objc(LivAmbientPlugin)
public class LivAmbientPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LivAmbientPlugin"
    public let jsName = "LivAmbient"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "play", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setTimer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cachedFiles", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "prefetch", returnType: CAPPluginReturnPromise),
    ]

    private static let duckLevel: Float = 0.6

    private final class Layer {
        let id: String
        let key: String           // "noise:pink" or the file URL
        let node: AVAudioNode
        var volume: Float
        var file: AVAudioFile?
        var looping = true
        init(id: String, key: String, node: AVAudioNode, volume: Float) {
            self.id = id; self.key = key; self.node = node; self.volume = volume
        }
    }

    // Noise state lives per layer and is touched only on the render thread.
    private final class NoiseGen {
        let colour: String
        var b0: Float = 0, b1: Float = 0, b2: Float = 0, b3: Float = 0, b4: Float = 0, b5: Float = 0, b6: Float = 0
        var last: Float = 0
        var seed: UInt32
        init(_ colour: String) { self.colour = colour; self.seed = UInt32.random(in: 1...UInt32.max) }
        // xorshift32: no locks or system calls on the render thread.
        @inline(__always) func white() -> Float {
            seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5
            return Float(seed) / Float(UInt32.max) * 2 - 1
        }
        @inline(__always) func next() -> Float {
            let w = white()
            switch colour {
            case "pink":
                b0 = 0.99886 * b0 + w * 0.0555179
                b1 = 0.99332 * b1 + w * 0.0750759
                b2 = 0.969 * b2 + w * 0.153852
                b3 = 0.8665 * b3 + w * 0.3104856
                b4 = 0.55 * b4 + w * 0.5329522
                b5 = -0.7616 * b5 - w * 0.016898
                let out = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362
                b6 = w * 0.115926
                return out * 0.11
            case "brown":
                last = (last + 0.02 * w) / 1.02
                return last * 3.5
            default:
                return w * 0.35
            }
        }
    }

    private var engine = AVAudioEngine()
    private var layers: [String: Layer] = [:]
    private var order: [String] = []
    private var lastSpec: [JSObject] = []
    private var master: Float = 0.8
    private var duck: Float = 1
    private var fade: Float = 1
    private var playing = false
    private var label = "Ambient"
    private var mainActive = false
    private var wasPlayingBeforeInterruption = false

    private var timer: Timer?
    private var fadeTimer: Timer?
    private var fadeTick: Timer?
    private var endsAt: Double = 0

    private var remoteTargets: [(MPRemoteCommand, Any)] = []
    private var downloads: [String: URLSessionDownloadTask] = [:]

    // One engine for the page and for Siri (SIRI_DESIGN.md), as in LivTtsPlugin.
    static let shared = LivAmbientPlugin()
    private var didLoad = false

    /// Siri: play one sound. False for a recording this phone hasn't saved yet.
    func siriPlay(_ layer: JSObject, label: String) -> Bool {
        load()
        guard LivAmbientPlugin.siriCanPlay(layer) else { return false }
        self.label = label
        apply([layer])
        return true
    }

    static func siriCanPlay(_ layer: JSObject) -> Bool {
        if (layer["kind"] as? String) == "noise" { return true }
        guard let name = layer["cacheKey"] as? String, let f = cachedFile(named: name) else { return false }
        return FileManager.default.fileExists(atPath: f.path)
    }

    override public func load() {
        guard !didLoad else { return }
        didLoad = true
        let nc = NotificationCenter.default
        nc.addObserver(self, selector: #selector(mainPlaybackChanged(_:)), name: .livMainPlayback, object: nil)
        nc.addObserver(self, selector: #selector(handleInterruption(_:)), name: AVAudioSession.interruptionNotification, object: nil)
        nc.addObserver(self, selector: #selector(handleRouteChange(_:)), name: AVAudioSession.routeChangeNotification, object: nil)
        nc.addObserver(self, selector: #selector(handleMediaReset(_:)), name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
        observeEngine()
    }

    private func observeEngine() {
        NotificationCenter.default.addObserver(self, selector: #selector(engineConfigChanged(_:)),
                                               name: .AVAudioEngineConfigurationChange, object: engine)
    }

    // MARK: - Methods

    @objc func play(_ call: CAPPluginCall) {
        let spec = call.getArray("layers", JSObject.self) ?? []
        let m = Float(call.getDouble("master") ?? Double(master))
        let newLabel = call.getString("label")
        DispatchQueue.main.async {
            self.master = max(0, min(1, m))
            if let l = newLabel, !l.isEmpty { self.label = l }
            self.apply(spec)
            call.resolve(["playing": self.playing])
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.stopAll(reason: "stopped")
            call.resolve()
        }
    }

    @objc func setTimer(_ call: CAPPluginCall) {
        let seconds = max(0, call.getDouble("seconds") ?? 0)
        let fadeSecs = max(1, call.getDouble("fade") ?? 30)
        DispatchQueue.main.async {
            self.armTimer(seconds: seconds, fadeSeconds: fadeSecs)
            self.emit("timer-set")
            call.resolve(["endsAt": self.endsAt])
        }
    }

    @objc func getState(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let ls: [JSObject] = self.order.compactMap { id in
                guard let l = self.layers[id] else { return nil }
                return ["id": l.id, "vol": Double(l.volume)]
            }
            call.resolve(["playing": self.playing, "endsAt": self.endsAt, "layers": ls])
        }
    }

    // MARK: - Mix (main thread)

    private func apply(_ spec: [JSObject]) {
        lastSpec = spec
        if spec.isEmpty { stopAll(reason: "stopped"); return }
        activateSession()
        var wanted: [String] = []
        for s in spec {
            guard let id = s["id"] as? String, let kind = s["kind"] as? String else { continue }
            let vol = Float((s["vol"] as? Double) ?? 0.7)
            let key: String
            if kind == "noise" { key = "noise:\((s["noise"] as? String) ?? "white")" }
            else if let name = s["cacheKey"] as? String, LivAmbientPlugin.validName(name) { key = name }
            else { continue }
            wanted.append(id)
            if let have = layers[id], have.key == key {
                have.volume = max(0, min(1, vol))
                setNodeVolume(have)
                continue
            }
            if layers[id] != nil { removeLayer(id) }
            if kind == "noise" { addNoise(id: id, key: key, colour: String(key.dropFirst(6)), volume: vol) }
            else { addFile(id: id, key: key, url: (s["url"] as? String) ?? "", volume: vol) }
        }
        for id in order where !wanted.contains(id) { removeLayer(id) }
        order = wanted.filter { layers[$0] != nil || downloads[keyFor($0, in: spec)] != nil }
        if layers.isEmpty && downloads.isEmpty { stopAll(reason: "stopped"); return }
        startEngine()
        updateMixer()
        refreshNowPlaying()
        emit("mix")
    }

    private func keyFor(_ id: String, in spec: [JSObject]) -> String {
        for s in spec where (s["id"] as? String) == id { return (s["cacheKey"] as? String) ?? "" }
        return ""
    }

    private func setNodeVolume(_ l: Layer) {
        (l.node as? AVAudioMixing)?.volume = l.volume
    }

    private func addNoise(id: String, key: String, colour: String, volume: Float) {
        let rate = engine.outputNode.outputFormat(forBus: 0).sampleRate > 0 ? engine.outputNode.outputFormat(forBus: 0).sampleRate : 44100
        guard let fmt = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1) else { return }
        let gen = NoiseGen(colour)
        let node = AVAudioSourceNode(format: fmt) { _, _, frameCount, audioBufferList -> OSStatus in
            let abl = UnsafeMutableAudioBufferListPointer(audioBufferList)
            for buffer in abl {
                guard let data = buffer.mData?.assumingMemoryBound(to: Float.self) else { continue }
                for i in 0..<Int(frameCount) { data[i] = gen.next() }
            }
            return noErr
        }
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: fmt)
        let layer = Layer(id: id, key: key, node: node, volume: max(0, min(1, volume)))
        layers[id] = layer
        setNodeVolume(layer)
    }

    // Recordings are kept in Application Support/Ambient (works offline; can be
    // fetched again, so it's left out of the backup).
    private static func cacheDir() -> URL? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
        var dir = base.appendingPathComponent("Ambient", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)
        return dir
    }

    // File names only, like "rain-v1.m4a" — never a path.
    static func validName(_ name: String) -> Bool {
        return name.range(of: "^[a-z0-9-]+-v[0-9]+\\.m4a$", options: .regularExpression) != nil
    }

    private static func cachedFile(named name: String) -> URL? {
        guard validName(name), let dir = cacheDir() else { return nil }
        return dir.appendingPathComponent(name)
    }

    @objc func cachedFiles(_ call: CAPPluginCall) {
        let names = call.getArray("names", String.self) ?? []
        let have = names.filter { name in
            guard let f = LivAmbientPlugin.cachedFile(named: name) else { return false }
            return FileManager.default.fileExists(atPath: f.path)
        }
        call.resolve(["names": have])
    }

    @objc func prefetch(_ call: CAPPluginCall) {
        let items = call.getArray("items", JSObject.self) ?? []
        let group = DispatchGroup()
        var saved = 0
        let lock = NSLock()
        for item in items {
            guard let name = item["cacheKey"] as? String, let urlString = item["url"] as? String,
                  let remote = URL(string: urlString), remote.scheme == "https",
                  let local = LivAmbientPlugin.cachedFile(named: name),
                  !FileManager.default.fileExists(atPath: local.path) else { continue }
            group.enter()
            URLSession.shared.downloadTask(with: remote) { tmp, response, error in
                if LivAmbientPlugin.keep(tmp, response, error, at: local) { lock.lock(); saved += 1; lock.unlock() }
                group.leave()
            }.resume()
        }
        group.notify(queue: .main) { call.resolve(["saved": saved]) }
    }

    private static func keep(_ tmp: URL?, _ response: URLResponse?, _ error: Error?, at local: URL) -> Bool {
        let ok = (response as? HTTPURLResponse).map { (200..<300).contains($0.statusCode) } ?? false
        guard let tmp = tmp, ok, error == nil else { return false }
        try? FileManager.default.removeItem(at: local)
        return (try? FileManager.default.moveItem(at: tmp, to: local)) != nil
    }

    private func addFile(id: String, key: String, url: String, volume: Float) {
        guard let local = LivAmbientPlugin.cachedFile(named: key) else { return }
        if FileManager.default.fileExists(atPath: local.path) {
            attachFile(id: id, key: key, file: local, volume: volume)
            return
        }
        guard let remote = URL(string: url), remote.scheme == "https" else {
            notifyListeners("ambientState", data: ["playing": playing, "endsAt": endsAt, "reason": "download-failed", "id": id])
            return
        }
        if downloads[key] != nil { return }
        let task = URLSession.shared.downloadTask(with: remote) { [weak self] tmp, response, error in
            _ = LivAmbientPlugin.keep(tmp, response, error, at: local)
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.downloads[key] = nil
                // Still wanted? (The person may have turned it off meanwhile.)
                guard self.lastSpec.contains(where: { ($0["id"] as? String) == id && ($0["cacheKey"] as? String) == key }) else { return }
                if FileManager.default.fileExists(atPath: local.path) {
                    self.attachFile(id: id, key: key, file: local, volume: volume)
                    if !self.order.contains(id) { self.order.append(id) }
                    self.startEngine()
                    self.emit("mix")
                } else {
                    self.notifyListeners("ambientState", data: ["playing": self.playing, "endsAt": self.endsAt, "reason": "download-failed", "id": id])
                }
            }
        }
        downloads[key] = task
        task.resume()
    }

    private func attachFile(id: String, key: String, file url: URL, volume: Float) {
        guard let file = try? AVAudioFile(forReading: url) else { return }
        let node = AVAudioPlayerNode()
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: file.processingFormat)
        let layer = Layer(id: id, key: key, node: node, volume: max(0, min(1, volume)))
        layer.file = file
        layers[id] = layer
        setNodeVolume(layer)
        // Two loops queued ahead: each time one is used up, queue another, so
        // there's never a gap at the loop point.
        scheduleLoop(layer)
        scheduleLoop(layer)
        if engine.isRunning { node.play() }
    }

    private func scheduleLoop(_ layer: Layer) {
        guard layer.looping, let file = layer.file, let node = layer.node as? AVAudioPlayerNode else { return }
        node.scheduleFile(file, at: nil, completionCallbackType: .dataConsumed) { [weak self, weak layer] _ in
            DispatchQueue.main.async {
                guard let self = self, let layer = layer, self.layers[layer.id] === layer else { return }
                self.scheduleLoop(layer)
            }
        }
    }

    private func removeLayer(_ id: String) {
        guard let l = layers.removeValue(forKey: id) else { return }
        l.looping = false
        (l.node as? AVAudioPlayerNode)?.stop()
        engine.disconnectNodeOutput(l.node)
        engine.detach(l.node)
        order.removeAll { $0 == id }
    }

    private func startEngine() {
        if layers.isEmpty { playing = false; return }
        if !engine.isRunning {
            engine.prepare()
            do { try engine.start() } catch { playing = false; return }
        }
        for l in layers.values { (l.node as? AVAudioPlayerNode)?.play() }
        playing = true
    }

    private func stopAll(reason: String) {
        cancelTimers()
        for id in Array(layers.keys) { removeLayer(id) }
        for (_, t) in downloads { t.cancel() }
        downloads = [:]
        lastSpec = []
        order = []
        engine.stop()
        playing = false
        fade = 1
        updateMixer()
        clearNowPlaying()
        emit(reason)
    }

    private func updateMixer() {
        engine.mainMixerNode.outputVolume = master * duck * fade
    }

    private func activateSession() {
        let session = AVAudioSession.sharedInstance()
        // LivTtsPlugin may already have set the category for a podcast (or mixing
        // for Apple Music); keep its choice, just make sure it's .playback.
        if session.category != .playback {
            try? session.setCategory(.playback, mode: .default, options: [])
        }
        try? session.setActive(true)
    }

    private func emit(_ reason: String) {
        notifyListeners("ambientState", data: ["playing": playing, "endsAt": endsAt, "reason": reason])
    }

    // MARK: - Sleep timer

    private func cancelTimers() {
        timer?.invalidate(); timer = nil
        fadeTimer?.invalidate(); fadeTimer = nil
        fadeTick?.invalidate(); fadeTick = nil
        endsAt = 0
        if fade < 1 { fade = 1; updateMixer() }
    }

    private func armTimer(seconds: Double, fadeSeconds: Double) {
        cancelTimers()
        guard seconds > 0 else { return }
        endsAt = (Date().timeIntervalSince1970 + seconds) * 1000
        let fadeLen = min(fadeSeconds, seconds)
        fadeTimer = Timer.scheduledTimer(withTimeInterval: max(0, seconds - fadeLen), repeats: false) { [weak self] _ in
            guard let self = self else { return }
            NotificationCenter.default.post(name: .livSleepFade, object: nil, userInfo: ["seconds": fadeLen])
            let started = Date()
            self.fadeTick = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] t in
                guard let self = self else { t.invalidate(); return }
                let p = Float(min(1, Date().timeIntervalSince(started) / fadeLen))
                self.fade = 1 - p
                self.updateMixer()
                if p >= 1 { t.invalidate() }
            }
        }
        timer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in
            self?.stopAll(reason: "timer")
        }
    }

    // MARK: - Alongside the main player

    @objc private func mainPlaybackChanged(_ note: Notification) {
        let isPlaying = (note.userInfo?["playing"] as? Bool) ?? false
        let isActive = (note.userInfo?["active"] as? Bool) ?? false
        DispatchQueue.main.async {
            let wasActive = self.mainActive
            self.mainActive = isActive
            self.duck = isPlaying ? LivAmbientPlugin.duckLevel : 1
            self.updateMixer()
            if wasActive != isActive { self.refreshNowPlaying() }
        }
    }

    private func refreshNowPlaying() {
        if playing && !mainActive {
            MPNowPlayingInfoCenter.default().nowPlayingInfo = [
                MPMediaItemPropertyTitle: "Ambient",
                MPMediaItemPropertyArtist: label,
                MPNowPlayingInfoPropertyIsLiveStream: true,
                MPNowPlayingInfoPropertyPlaybackRate: 1.0,
            ]
            wireRemote()
        } else {
            unwireRemote()
            if !mainActive && !playing { MPNowPlayingInfoCenter.default().nowPlayingInfo = nil }
        }
    }

    private func clearNowPlaying() {
        unwireRemote()
        if !mainActive { MPNowPlayingInfoCenter.default().nowPlayingInfo = nil }
    }

    private func wireRemote() {
        if !remoteTargets.isEmpty { return }
        let c = MPRemoteCommandCenter.shared()
        func add(_ cmd: MPRemoteCommand, _ h: @escaping (MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus) {
            cmd.isEnabled = true
            remoteTargets.append((cmd, cmd.addTarget(handler: h)))
        }
        add(c.pauseCommand) { [weak self] _ in self?.pauseFromLockScreen(); return .success }
        add(c.playCommand) { [weak self] _ in self?.resumeFromLockScreen(); return .success }
        add(c.togglePlayPauseCommand) { [weak self] _ in
            guard let self = self else { return .commandFailed }
            if self.engine.isRunning { self.pauseFromLockScreen() } else { self.resumeFromLockScreen() }
            return .success
        }
        c.nextTrackCommand.isEnabled = false
        c.skipForwardCommand.isEnabled = false
        c.skipBackwardCommand.isEnabled = false
        c.changePlaybackPositionCommand.isEnabled = false
    }

    private func unwireRemote() {
        for (cmd, token) in remoteTargets { cmd.removeTarget(token) }
        remoteTargets = []
    }

    private func pauseFromLockScreen() {
        engine.pause()
        playing = false
        var info = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
        info[MPNowPlayingInfoPropertyPlaybackRate] = 0.0
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        emit("paused")
    }

    private func resumeFromLockScreen() {
        activateSession()
        startEngine()
        refreshNowPlaying()
        emit("resumed")
    }

    // MARK: - Interruptions, routes, resets

    @objc private func handleInterruption(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        DispatchQueue.main.async {
            if type == .began {
                self.wasPlayingBeforeInterruption = self.playing
                if self.playing { self.playing = false; self.emit("interrupted") }
            } else if self.wasPlayingBeforeInterruption && !self.layers.isEmpty {
                // A call or alarm at night: bring the sound back afterwards.
                self.wasPlayingBeforeInterruption = false
                self.activateSession()
                self.startEngine()
                self.emit("resumed")
            }
        }
    }

    // Headphones unplugged: pause rather than suddenly play out loud.
    @objc private func handleRouteChange(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
              AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable else { return }
        DispatchQueue.main.async {
            if self.playing { self.pauseFromLockScreen() }
        }
    }

    // A category change or route change can stop the engine; start it again.
    @objc private func engineConfigChanged(_ note: Notification) {
        DispatchQueue.main.async {
            guard self.playing, !self.layers.isEmpty, !self.engine.isRunning else { return }
            self.startEngine()
        }
    }

    // The phone's audio system restarted: rebuild everything from the last mix.
    @objc private func handleMediaReset(_ note: Notification) {
        DispatchQueue.main.async {
            let spec = self.lastSpec
            let wasPlaying = self.playing
            NotificationCenter.default.removeObserver(self, name: .AVAudioEngineConfigurationChange, object: self.engine)
            self.layers = [:]
            self.order = []
            self.engine = AVAudioEngine()
            self.observeEngine()
            if wasPlaying && !spec.isEmpty { self.apply(spec) }
        }
    }
}
