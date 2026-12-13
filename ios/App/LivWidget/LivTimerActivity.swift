import WidgetKit
import SwiftUI
import AlarmKit
import ActivityKit
import AppIntents

// Liv's timers on the Lock Screen and in the Dynamic Island (Luke, 2026-12-13;
// UTILITIES_MENU_DESIGN.md §13). AlarmKit starts this Live Activity for every timer
// LiveClockPlugin schedules (Clock, the recipe timer, Liv's set_timer) and keeps its
// state; this only draws it. The Apple Watch Smart Stack shows the same activity.
// Buttons are the LiveActivityIntents in Shared/LivClockShared.swift.

private let livClockURL = URL(string: "liv-widget://clock")!

struct LivTimerActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: AlarmAttributes<LivAlarmMetadata>.self) { context in
            LivTimerLockView(attributes: context.attributes, state: context.state)
                .padding(.horizontal, 18)
                .padding(.vertical, 14)
                .activityBackgroundTint(Color.black.opacity(0.55))
                .activitySystemActionForegroundColor(.white)
                .widgetURL(livClockURL)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    LivTimerTitle(attributes: context.attributes, state: context.state)
                        .padding(.leading, 6)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    LivTimerCountdown(state: context.state)
                        .multilineTextAlignment(.trailing)
                        .font(.system(size: 34, weight: .light, design: .rounded))
                        .foregroundStyle(context.attributes.tintColor)
                        .padding(.trailing, 6)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    LivTimerButtons(state: context.state, tint: context.attributes.tintColor)
                        .padding(.top, 4)
                }
            } compactLeading: {
                Image(systemName: LivTimerTitle.icon(for: context.state))
                    .foregroundStyle(context.attributes.tintColor)
            } compactTrailing: {
                LivTimerCountdown(state: context.state)
                    .multilineTextAlignment(.trailing)
                    .frame(maxWidth: 52)
                    .foregroundStyle(context.attributes.tintColor)
            } minimal: {
                Image(systemName: LivTimerTitle.icon(for: context.state))
                    .foregroundStyle(context.attributes.tintColor)
            }
            .widgetURL(livClockURL)
            .keylineTint(context.attributes.tintColor)
        }
    }
}

// MARK: - Pieces

/// "9:41" counting down while it runs, the time left while paused, "0:00" once it rings.
struct LivTimerCountdown: View {
    let state: AlarmPresentationState

    var body: some View {
        switch state.mode {
        case .countdown(let c):
            Text(timerInterval: Date.now ... max(Date.now, c.fireDate), countsDown: true)
                .monospacedDigit()
        case .paused(let p):
            Text(Self.format(p.totalCountdownDuration - p.previouslyElapsedDuration))
                .monospacedDigit()
        default:
            Text("0:00").monospacedDigit()
        }
    }

    static func format(_ seconds: TimeInterval) -> String {
        let s = max(0, Int(seconds.rounded(.up)))
        let h = s / 3600, m = (s % 3600) / 60, sec = s % 60
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, sec) : String(format: "%d:%02d", m, sec)
    }
}

struct LivTimerTitle: View {
    let attributes: AlarmAttributes<LivAlarmMetadata>
    let state: AlarmPresentationState

    var label: String {
        let l = attributes.metadata?.label.trimmingCharacters(in: .whitespaces) ?? ""
        return l.isEmpty ? "Timer" : l
    }

    var status: String {
        switch state.mode {
        case .countdown: return "Timer"
        case .paused: return "Paused"
        default: return "Done"
        }
    }

    static func icon(for state: AlarmPresentationState) -> String {
        switch state.mode {
        case .paused: return "pause.fill"
        case .countdown: return "timer"
        default: return "bell.fill"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.headline)
                .lineLimit(1)
            Text(status)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }
}

/// Pause / Resume and Cancel while it runs; Stop once it's ringing.
struct LivTimerButtons: View {
    let state: AlarmPresentationState
    let tint: Color

    private var id: String { state.alarmID.uuidString }

    var body: some View {
        HStack(spacing: 10) {
            switch state.mode {
            case .countdown:
                Button(intent: LivTimerCancelIntent(alarmID: id)) {
                    Image(systemName: "xmark").frame(maxWidth: .infinity)
                }
                .tint(.gray)
                Button(intent: LivTimerPauseIntent(alarmID: id)) {
                    Image(systemName: "pause.fill").frame(maxWidth: .infinity)
                }
                .tint(tint)
            case .paused:
                Button(intent: LivTimerCancelIntent(alarmID: id)) {
                    Image(systemName: "xmark").frame(maxWidth: .infinity)
                }
                .tint(.gray)
                Button(intent: LivTimerResumeIntent(alarmID: id)) {
                    Image(systemName: "play.fill").frame(maxWidth: .infinity)
                }
                .tint(.green)
            default:
                Button(intent: LivTimerCancelIntent(alarmID: id)) {
                    Label("Stop", systemImage: "stop.fill").frame(maxWidth: .infinity)
                }
                .tint(tint)
            }
        }
        .buttonStyle(.borderedProminent)
        .buttonBorderShape(.capsule)
        .controlSize(.large)
        .font(.title3)
    }
}

struct LivTimerLockView: View {
    let attributes: AlarmAttributes<LivAlarmMetadata>
    let state: AlarmPresentationState

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                LivTimerTitle(attributes: attributes, state: state)
                LivTimerCountdown(state: state)
                    .font(.system(size: 40, weight: .light, design: .rounded))
                    .foregroundStyle(attributes.tintColor)
                    .multilineTextAlignment(.leading)
            }
            Spacer(minLength: 8)
            LivTimerButtons(state: state, tint: attributes.tintColor)
                .frame(maxWidth: 150)
        }
        .foregroundStyle(.white)
    }
}
