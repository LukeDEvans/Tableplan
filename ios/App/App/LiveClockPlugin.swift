import Foundation
import Capacitor
import AlarmKit
import ActivityKit
import SwiftUI

// The utilities menu's Clock (UTILITIES_MENU_DESIGN.md §6), exposed as the
// "LiveClock" plugin (native-bridge.js → nativeClock()). Alarms and timers go
// through AlarmKit (iOS 26+): they ring full screen, through silent mode and a
// Focus, on this phone only. The recipe timer uses scheduleTimer too.
//
//   authorization()        → { state: "authorized" | "denied" | "notDetermined" }
//   requestAuthorization() → same shape (shows the iOS prompt once)
//   list()                 → { alarms: [{ id, kind, hour, minute, label, weekdays, endsAt?, state }] }
//   scheduleAlarm({ hour, minute, label, weekdays: ["monday", …] }) → { id }
//   scheduleTimer({ seconds, label })  → { id }   (rings once, `seconds` from now)
//   pause({ id }) / resume({ id })     timers only (AlarmKit pauses the countdown)
//   cancel({ id })
//
// AlarmKit doesn't hand an alarm's details back, so what the list shows (label,
// time, days; a timer's end or what's left) is kept beside it in UserDefaults
// (LivTimerStore, Shared/LivClockShared.swift) and pruned to the alarms that exist.
//
// Timers are AlarmKit countdowns (Luke, 2026-12-13): while one runs it shows on the
// Lock Screen, in the Dynamic Island and on the Apple Watch, with Pause / Resume and
// Cancel (the widget extension's LivTimerActivity.swift draws it).

@objc(LiveClockPlugin)
public class LiveClockPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LiveClockPlugin"
    public let jsName = "LiveClock"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "authorization", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestAuthorization", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scheduleAlarm", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scheduleTimer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pause", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "resume", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise)
    ]

    // MARK: Stored details

    private func loadMeta() -> [String: [String: Any]] { LivTimerStore.load() }
    private func saveMeta(_ m: [String: [String: Any]]) { LivTimerStore.save(m) }

    private static func stateName(_ s: AlarmManager.AuthorizationState) -> String {
        switch s {
        case .authorized: return "authorized"
        case .denied: return "denied"
        case .notDetermined: return "notDetermined"
        @unknown default: return "unknown"
        }
    }

    private static let weekdayMap: [String: Locale.Weekday] = [
        "sunday": .sunday, "monday": .monday, "tuesday": .tuesday, "wednesday": .wednesday,
        "thursday": .thursday, "friday": .friday, "saturday": .saturday
    ]

    private static func alarmStateName(_ s: Alarm.State) -> String {
        switch s {
        case .scheduled: return "scheduled"
        case .countdown: return "countdown"
        case .paused: return "paused"
        case .alerting: return "alerting"
        @unknown default: return "unknown"
        }
    }

    private func attributes(_ label: String) -> AlarmAttributes<LivAlarmMetadata> {
        let stop = AlarmButton(text: "Stop", textColor: .white, systemImageName: "stop.circle")
        let alert = AlarmPresentation.Alert(title: LocalizedStringResource(stringLiteral: label), stopButton: stop)
        return AlarmAttributes(presentation: AlarmPresentation(alert: alert), metadata: LivAlarmMetadata(label: label), tintColor: .orange)
    }

    /// A timer also has a countdown and a paused look, which is what puts it on
    /// the Lock Screen while it runs.
    private func timerAttributes(_ label: String) -> AlarmAttributes<LivAlarmMetadata> {
        let title = LocalizedStringResource(stringLiteral: label)
        let stop = AlarmButton(text: "Stop", textColor: .white, systemImageName: "stop.circle")
        let pause = AlarmButton(text: "Pause", textColor: .white, systemImageName: "pause.fill")
        let resume = AlarmButton(text: "Resume", textColor: .white, systemImageName: "play.fill")
        let presentation = AlarmPresentation(
            alert: AlarmPresentation.Alert(title: title, stopButton: stop),
            countdown: AlarmPresentation.Countdown(title: title, pauseButton: pause),
            paused: AlarmPresentation.Paused(title: title, resumeButton: resume)
        )
        return AlarmAttributes(presentation: presentation, metadata: LivAlarmMetadata(label: label), tintColor: .orange)
    }

    // MARK: Methods

    @objc func authorization(_ call: CAPPluginCall) {
        call.resolve(["state": Self.stateName(AlarmManager.shared.authorizationState)])
    }

    @objc func requestAuthorization(_ call: CAPPluginCall) {
        Task {
            do {
                let s = try await AlarmManager.shared.requestAuthorization()
                call.resolve(["state": Self.stateName(s)])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    /// What each timer's Live Activity shows right now (AlarmKit drives it, so it's
    /// exact even after a pause or resume Liv didn't see, such as the Watch's own
    /// button): alarm id → the end time (counting down) or what's left (paused), in ms.
    private static func presentedTimers() -> [String: (endsAt: Double?, remaining: Double?)] {
        var out: [String: (endsAt: Double?, remaining: Double?)] = [:]
        for activity in Activity<AlarmAttributes<LivAlarmMetadata>>.activities {
            let state = activity.content.state
            switch state.mode {
            case .countdown(let c):
                out[state.alarmID.uuidString] = (c.fireDate.timeIntervalSince1970 * 1000, nil)
            case .paused(let p):
                out[state.alarmID.uuidString] = (nil, max(1000, (p.totalCountdownDuration - p.previouslyElapsedDuration) * 1000))
            default:
                break
            }
        }
        return out
    }

    @objc func list(_ call: CAPPluginCall) {
        do {
            let alarms = try AlarmManager.shared.alarms
            let presented = Self.presentedTimers()
            var meta = loadMeta()
            let live = Set(alarms.map { $0.id.uuidString })
            meta = meta.filter { live.contains($0.key) }
            let nowMs = Date().timeIntervalSince1970 * 1000
            var out: [[String: Any]] = []
            for a in alarms {
                let key = a.id.uuidString
                var row = meta[key] ?? ["kind": "alarm", "label": "Alarm"]
                // A timer paused or resumed somewhere Liv's buttons didn't see (the
                // Watch, say): take the end / what's left from its Live Activity, which is
                // exact; without one, work it out from now (approximate).
                if (row["kind"] as? String) == "timer" {
                    if let shown = presented[key], a.state == .paused, let left = shown.remaining {
                        row["remaining"] = left
                        row.removeValue(forKey: "endsAt")
                    } else if let shown = presented[key], a.state == .countdown, let ends = shown.endsAt {
                        row["endsAt"] = ends
                        row.removeValue(forKey: "remaining")
                    } else if a.state == .paused, let endsAt = row["endsAt"] as? Double {
                        row["remaining"] = max(1000, endsAt - nowMs)
                        row.removeValue(forKey: "endsAt")
                    } else if a.state == .countdown, let remaining = row["remaining"] as? Double {
                        row["endsAt"] = nowMs + remaining
                        row.removeValue(forKey: "remaining")
                    }
                    meta[key] = row
                }
                row["id"] = key
                row["state"] = Self.alarmStateName(a.state)
                out.append(row)
            }
            saveMeta(meta)
            call.resolve(["alarms": out])
        } catch {
            call.reject(error.localizedDescription)
        }
    }

    @objc func scheduleAlarm(_ call: CAPPluginCall) {
        let hour = max(0, min(23, call.getInt("hour") ?? 7))
        let minute = max(0, min(59, call.getInt("minute") ?? 0))
        let label = String((call.getString("label") ?? "Alarm").prefix(40))
        let days = (call.getArray("weekdays", String.self) ?? []).filter { Self.weekdayMap[$0] != nil }
        Task {
            do {
                let time = Alarm.Schedule.Relative.Time(hour: hour, minute: minute)
                let repeats: Alarm.Schedule.Relative.Recurrence = days.isEmpty ? .never : .weekly(days.compactMap { Self.weekdayMap[$0] })
                let schedule = Alarm.Schedule.relative(.init(time: time, repeats: repeats))
                let id = UUID()
                _ = try await AlarmManager.shared.schedule(id: id, configuration: .alarm(schedule: schedule, attributes: attributes(label)))
                var meta = loadMeta()
                meta[id.uuidString] = ["kind": "alarm", "label": label, "hour": hour, "minute": minute, "weekdays": days]
                saveMeta(meta)
                call.resolve(["id": id.uuidString])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func scheduleTimer(_ call: CAPPluginCall) {
        let seconds = max(1, min(86_400, call.getDouble("seconds") ?? 60))
        let label = String((call.getString("label") ?? "Timer").prefix(40))
        Task {
            do {
                let id = UUID()
                let config = AlarmManager.AlarmConfiguration<LivAlarmMetadata>.timer(
                    duration: seconds,
                    attributes: timerAttributes(label),
                    stopIntent: LivTimerCancelIntent(alarmID: id.uuidString)
                )
                _ = try await AlarmManager.shared.schedule(id: id, configuration: config)
                var meta = loadMeta()
                meta[id.uuidString] = ["kind": "timer", "label": label, "seconds": seconds, "endsAt": Date().addingTimeInterval(seconds).timeIntervalSince1970 * 1000]
                saveMeta(meta)
                call.resolve(["id": id.uuidString])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func pause(_ call: CAPPluginCall) {
        guard let raw = call.getString("id"), let id = UUID(uuidString: raw) else { call.reject("No such timer"); return }
        do {
            try AlarmManager.shared.pause(id: id)
            LivTimerStore.markPaused(raw)
            call.resolve()
        } catch {
            call.reject(error.localizedDescription)
        }
    }

    @objc func resume(_ call: CAPPluginCall) {
        guard let raw = call.getString("id"), let id = UUID(uuidString: raw) else { call.reject("No such timer"); return }
        do {
            try AlarmManager.shared.resume(id: id)
            LivTimerStore.markResumed(raw)
            call.resolve()
        } catch {
            call.reject(error.localizedDescription)
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        guard let raw = call.getString("id"), let id = UUID(uuidString: raw) else { call.resolve(); return }
        try? AlarmManager.shared.cancel(id: id)
        LivTimerStore.remove(raw)
        call.resolve()
    }
}
