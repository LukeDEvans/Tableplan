import Foundation
import UIKit
import Capacitor

// What Siri needs from Liv, and what Siri leaves for it (SIRI_DESIGN.md).
//
// An app intent often runs with the phone locked and no web view, so nothing here
// may depend on the page:
//   • the snapshot (siri-link.js) — what to resume, the queue, and the shows,
//     stations, books, sounds and playlists that can be asked for by name;
//   • the inbox — events, tasks and groceries added by voice, kept until the page
//     files them (take → ack).
// Both are files in Application Support, readable once the phone has been unlocked
// after a restart, left out of backups, and deleted at sign-out.
enum LivSiriStore {
    static let changed = Notification.Name("LivSiriChanged")
    private static let queue = DispatchQueue(label: "com.mrlukedevans.live.siri-store")

    private static func file(_ name: String) -> URL? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
        var dir = base.appendingPathComponent("Siri", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)
        return dir.appendingPathComponent(name)
    }

    private static func write(_ data: Data, to name: String) throws {
        guard let url = file(name) else { throw CocoaError(.fileNoSuchFile) }
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    /// Which player last made sound, so "play" doesn't bring back an Apple Music
    /// queue left paused before the podcast that came after it.
    static var musicPlayedLast: Bool {
        get { UserDefaults.standard.bool(forKey: "liv.siri.musicPlayedLast") }
        set { UserDefaults.standard.set(newValue, forKey: "liv.siri.musicPlayedLast") }
    }

    static func saveSnapshot(_ json: String) throws {
        try queue.sync { try write(Data(json.utf8), to: "snapshot.json") }
    }

    /// nil when nobody is signed in (or Liv hasn't been opened since the update).
    static func snapshot() -> JSObject? {
        queue.sync {
            guard let url = file("snapshot.json"), let data = try? Data(contentsOf: url),
                  let raw = (try? JSONSerialization.jsonObject(with: data)) as? NSDictionary,
                  let snap = JSTypes.coerceDictionaryToJSObject(raw), (snap["uid"] as? String)?.isEmpty == false else { return nil }
            return snap
        }
    }

    private static func readInbox() -> [[String: Any]] {
        guard let url = file("inbox.json"), let data = try? Data(contentsOf: url) else { return [] }
        return ((try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]]) ?? []
    }

    static func announce() { NotificationCenter.default.post(name: changed, object: nil) }

    /// Throws when it couldn't be kept, so Siri never says "added" for nothing.
    static func add(_ entry: [String: Any]) throws {
        try queue.sync {
            var all = readInbox()
            all.append(entry)
            try write(try JSONSerialization.data(withJSONObject: all), to: "inbox.json")
        }
    }

    static func inbox() -> [[String: Any]] { queue.sync { readInbox() } }

    static func ack(_ ids: Set<String>) {
        queue.sync {
            let left = readInbox().filter { !ids.contains(($0["id"] as? String) ?? "") }
            if left.isEmpty { if let url = file("inbox.json") { try? FileManager.default.removeItem(at: url) } }
            else if let data = try? JSONSerialization.data(withJSONObject: left) { try? write(data, to: "inbox.json") }
        }
    }

    static func clear() {
        queue.sync {
            for name in ["snapshot.json", "inbox.json"] { if let url = file(name) { try? FileManager.default.removeItem(at: url) } }
        }
    }
}

// Sends what was added by voice straight to Liv's server (SIRI_DESIGN.md §5; the owner,
// 2026-12-22), with this phone's Liv share key — the one the share sheet uses, kept in
// the keychain and revocable in Settings › Assistant. The server only lets the key add
// one event, task or grocery line at a time. Whatever isn't sent (offline, no key,
// refused) stays in the inbox, which the app files the next time it opens; the ids are
// the phone's, so being filed both ways adds it once.
enum LivSiriSync {
    private static let endpoint = URL(string: "https://noyocjcltrenwdovqrql.supabase.co/functions/v1/liv-assistant")!
    // The public (publishable) key, as in ShareViewController: it only names the project.
    private static let anonKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5veW9jamNsdHJlbndkb3ZxcnFsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzgzMjk5MjUsImV4cCI6MjA5MzkwNTkyNX0.UFs3GHdG2yuqOvPGXr6D8DjbvnTLzgC5-KGilg4Oc94"

    /// Keep it, then send everything waiting. True when this one reached the household
    /// (or the open app is filing it now); false when it's waiting on this phone.
    static func add(_ entry: [String: Any]) async throws -> Bool {
        try LivSiriStore.add(entry)
        // Liv on screen files it itself, at once.
        if await MainActor.run(body: { UIApplication.shared.applicationState == .active }) {
            LivSiriStore.announce()
            return true
        }
        let id = entry["id"] as? String
        // This one first; then a few older ones left from being offline.
        let waiting = LivSiriStore.inbox().filter { ($0["id"] as? String) != id && ($0["uid"] as? String) == (entry["uid"] as? String) }
        guard await send(entry) else {
            LivSiriStore.announce()
            return false
        }
        for old in waiting.prefix(5) { if await !send(old) { break } }
        LivSiriStore.announce()
        return true
    }

    private static func send(_ entry: [String: Any]) async -> Bool {
        guard let id = entry["id"] as? String, let key = ShareTokenStore.load(account: ShareTokenStore.livAccount),
              let body = try? JSONSerialization.data(withJSONObject: ["siri": entry]) else { return false }
        var request = URLRequest(url: endpoint, timeoutInterval: 6)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(anonKey, forHTTPHeaderField: "apikey")
        request.setValue("Bearer \(anonKey)", forHTTPHeaderField: "Authorization")
        request.setValue(key, forHTTPHeaderField: "x-liv-share-key")
        request.httpBody = body
        guard let (_, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return false }
        LivSiriStore.ack([id])
        return true
    }
}

// Songs Siri started on Apple Music that the page hasn't taken over yet (main thread).
enum LivSiriMusic {
    static var pending: [[String: Any]] = []
}

// Exposed to the page as "LivSiri" (native-bridge.js → nativeSiri()):
//   • setSnapshot({ json })  → replaces the snapshot
//   • take()                 → { playback, progress, entries }: what Siri started
//                              (and is still loaded), what was heard, the inbox
//   • adopted()              → the page has taken the player over
//   • ack({ ids })           → these entries are filed
//   • clear()                → sign-out
//   • "siri" event           → something to take()
@objc(LivSiriPlugin)
public class LivSiriPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LivSiriPlugin"
    public let jsName = "LivSiri"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setSnapshot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "take", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "adopted", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ack", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise)
    ]
    private var observer: NSObjectProtocol?

    override public func load() {
        observer = NotificationCenter.default.addObserver(forName: LivSiriStore.changed, object: nil, queue: .main) { [weak self] _ in
            self?.notifyListeners("siri", data: [:], retainUntilConsumed: true)
        }
    }

    deinit {
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }

    @objc func setSnapshot(_ call: CAPPluginCall) {
        guard let json = call.getString("json"), !json.isEmpty, json.utf8.count < 6 * 1024 * 1024 else {
            call.reject("json required", "INVALID")
            return
        }
        do {
            try LivSiriStore.saveSnapshot(json)
            call.resolve()
        } catch {
            call.reject("Couldn't keep Siri's snapshot: \(error.localizedDescription)")
        }
    }

    @objc func take(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            var out: [String: Any] = ["progress": LivTtsPlugin.siriLog(), "entries": LivSiriStore.inbox()]
            if let playing = LivTtsPlugin.shared.siriTake() {
                out["playback"] = playing
            } else if !LivSiriMusic.pending.isEmpty {
                let songs = LivSiriPlayer.songsFromCurrent(LivSiriMusic.pending)
                if !songs.isEmpty {
                    AppleMusicPlugin.siriHoldUntil = Date().addingTimeInterval(12)
                    out["playback"] = ["kind": "music", "songs": songs]
                }
            }
            LivSiriMusic.pending = []
            call.resolve(out)
        }
    }

    @objc func adopted(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            LivTtsPlugin.shared.siriAdopted()
            AppleMusicPlugin.siriHoldUntil = nil
            call.resolve()
        }
    }

    @objc func ack(_ call: CAPPluginCall) {
        LivSiriStore.ack(Set((call.getArray("ids") ?? []).compactMap { $0 as? String }))
        call.resolve()
    }

    @objc func clear(_ call: CAPPluginCall) {
        LivSiriStore.clear()
        LivTtsPlugin.forgetSiri()
        call.resolve()
    }
}
