import Foundation
import AlarmKit
import AppIntents

// Shared by the app (LiveClockPlugin.swift) and the widget extension
// (LivTimerActivity.swift): the AlarmKit metadata type, the timer details kept
// beside each alarm, and the Lock Screen / Dynamic Island buttons.
// UTILITIES_MENU_DESIGN.md §6 and §13.

struct LivAlarmMetadata: AlarmMetadata {
    var label: String
}

/// What the Clock list shows for each alarm and timer (label, time, days; for a
/// timer its end time while running or what's left while paused). AlarmKit
/// doesn't hand these back, so they're kept in the app's UserDefaults. Only the
/// app process touches this: the Live Activity's buttons are LiveActivityIntents,
/// which iOS runs in the app.
enum LivTimerStore {
    static let key = "liv.clock.meta.v1"

    static func load() -> [String: [String: Any]] {
        (UserDefaults.standard.dictionary(forKey: key) as? [String: [String: Any]]) ?? [:]
    }

    static func save(_ m: [String: [String: Any]]) {
        UserDefaults.standard.set(m, forKey: key)
    }

    private static var nowMs: Double { Date().timeIntervalSince1970 * 1000 }

    /// A running timer was paused: keep what's left.
    static func markPaused(_ id: String) {
        var meta = load()
        guard var m = meta[id], (m["kind"] as? String) == "timer" else { return }
        if let endsAt = m["endsAt"] as? Double {
            m["remaining"] = max(1000, endsAt - nowMs)
            m.removeValue(forKey: "endsAt")
        }
        meta[id] = m
        save(meta)
    }

    /// A paused timer was resumed: it now ends `remaining` from now.
    static func markResumed(_ id: String) {
        var meta = load()
        guard var m = meta[id], (m["kind"] as? String) == "timer" else { return }
        if let remaining = m["remaining"] as? Double {
            m["endsAt"] = nowMs + remaining
            m.removeValue(forKey: "remaining")
        }
        meta[id] = m
        save(meta)
    }

    static func remove(_ id: String) {
        var meta = load()
        meta.removeValue(forKey: id)
        save(meta)
    }
}

// MARK: - Live Activity buttons

struct LivTimerPauseIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Pause Timer"
    static var description = IntentDescription("Pauses a Liv timer.")
    static var isDiscoverable = false

    @Parameter(title: "Timer") var alarmID: String

    init(alarmID: String) { self.alarmID = alarmID }
    init() { self.alarmID = "" }

    func perform() async throws -> some IntentResult {
        guard let id = UUID(uuidString: alarmID) else { return .result() }
        try AlarmManager.shared.pause(id: id)
        LivTimerStore.markPaused(alarmID)
        return .result()
    }
}

struct LivTimerResumeIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Resume Timer"
    static var description = IntentDescription("Resumes a paused Liv timer.")
    static var isDiscoverable = false

    @Parameter(title: "Timer") var alarmID: String

    init(alarmID: String) { self.alarmID = alarmID }
    init() { self.alarmID = "" }

    func perform() async throws -> some IntentResult {
        guard let id = UUID(uuidString: alarmID) else { return .result() }
        try AlarmManager.shared.resume(id: id)
        LivTimerStore.markResumed(alarmID)
        return .result()
    }
}

/// Cancel while counting down, or Stop once it's ringing.
struct LivTimerCancelIntent: LiveActivityIntent {
    static var title: LocalizedStringResource = "Cancel Timer"
    static var description = IntentDescription("Cancels or stops a Liv timer.")
    static var isDiscoverable = false

    @Parameter(title: "Timer") var alarmID: String

    init(alarmID: String) { self.alarmID = alarmID }
    init() { self.alarmID = "" }

    func perform() async throws -> some IntentResult {
        guard let id = UUID(uuidString: alarmID) else { return .result() }
        try? AlarmManager.shared.stop(id: id)
        try? AlarmManager.shared.cancel(id: id)
        LivTimerStore.remove(alarmID)
        return .result()
    }
}
