import WidgetKit
import SwiftUI
import AppIntents

// Liv's calendar widget (Luke, 2026-12-03). Reads the snapshot the app writes
// (calendar/widget-snapshot.js → LivWidgetPlugin → WidgetSnapshotStore) and never
// touches the network. Small: what's next today. Medium: today's list. Large: the
// next days. Lock Screen: the next event. Each widget picks a view (Personal,
// Household, Business) or follows the one last used in Liv.

// MARK: - Snapshot (calendar/widget-snapshot.js, version 1)

struct WidgetSnap: Decodable {
    let v: Int
    let view: String
    let label: String
    let at: String
    let days: [WidgetDay]
}

struct WidgetDay: Decodable {
    let d: String
    let items: [WidgetItem]
}

struct WidgetItem: Decodable, Hashable {
    let id: String
    let t: String
    let a: Bool
    let s: String?
    let e: String?
    let r: String
    let c: String?
    let k: String
    let task: Bool?
    let open: Bool?
}

/// One row placed on the clock: its day, and for a timed item its start and end.
struct PlacedItem: Hashable {
    let item: WidgetItem
    let day: Date
    let dayKey: String
    let start: Date?
    let end: Date?

    var allDay: Bool { start == nil }
}

enum SnapReader {
    static let dayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar.current
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone.current
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    static func load(view: String) -> WidgetSnap? {
        guard let data = WidgetSnapshotStore.load(view: view) else { return nil }
        guard let snap = try? JSONDecoder().decode(WidgetSnap.self, from: data), snap.v == 1 else { return nil }
        return snap
    }

    private static func at(_ day: Date, _ hhmm: String?) -> Date? {
        guard let hhmm, hhmm.count == 5,
              let h = Int(hhmm.prefix(2)), let m = Int(hhmm.suffix(2)) else { return nil }
        return Calendar.current.date(bySettingHour: h, minute: m, second: 0, of: day)
    }

    /// Every item from `from`'s day on, in order, with clock times.
    static func placed(_ snap: WidgetSnap, from: Date) -> [PlacedItem] {
        let cal = Calendar.current
        let today = cal.startOfDay(for: from)
        var out: [PlacedItem] = []
        for day in snap.days {
            guard let date = dayFormatter.date(from: day.d) else { continue }
            let start = cal.startOfDay(for: date)
            guard start >= today else { continue }
            for item in day.items {
                if item.a {
                    out.append(PlacedItem(item: item, day: start, dayKey: day.d, start: nil, end: nil))
                    continue
                }
                guard let s = at(start, item.s) else { continue }
                var e = at(start, item.e) ?? s.addingTimeInterval(3600)
                if e <= s { e = cal.date(byAdding: .day, value: 1, to: e) ?? e } // overnight shift
                out.append(PlacedItem(item: item, day: start, dayKey: day.d, start: s, end: e))
            }
        }
        return out
    }

    /// Today's rows still ahead of `now` (all-day ones stay all day), then later days.
    static func upcoming(_ snap: WidgetSnap, now: Date) -> [PlacedItem] {
        placed(snap, from: now).filter { p in
            guard let end = p.end else { return true }
            return end > now
        }
    }
}

// MARK: - Configuration

enum LivViewOption: String, AppEnum {
    case lastUsed, personal, household, business

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "View"
    static let caseDisplayRepresentations: [LivViewOption: DisplayRepresentation] = [
        .lastUsed: "Last used in Liv",
        .personal: "Personal",
        .household: "Household",
        .business: "Business"
    ]
}

struct LivCalendarIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Calendar"
    static let description = IntentDescription("Which of Liv's calendars to show.")

    @Parameter(title: "View", default: .lastUsed)
    var view: LivViewOption

    init() {}
}

// MARK: - Timeline

struct CalendarEntry: TimelineEntry {
    let date: Date
    let view: String
    let snap: WidgetSnap?
}

struct CalendarProvider: AppIntentTimelineProvider {
    private func resolveView(_ option: LivViewOption) -> String {
        switch option {
        case .lastUsed: return WidgetSnapshotStore.lastView() ?? "personal"
        default: return option.rawValue
        }
    }

    func placeholder(in context: Context) -> CalendarEntry {
        CalendarEntry(date: Date(), view: "personal", snap: nil)
    }

    func snapshot(for configuration: LivCalendarIntent, in context: Context) async -> CalendarEntry {
        let view = resolveView(configuration.view)
        return CalendarEntry(date: Date(), view: view, snap: SnapReader.load(view: view))
    }

    func timeline(for configuration: LivCalendarIntent, in context: Context) async -> Timeline<CalendarEntry> {
        let view = resolveView(configuration.view)
        let snap = SnapReader.load(view: view)
        let now = Date()
        let cal = Calendar.current
        let midnight = cal.date(byAdding: .day, value: 1, to: cal.startOfDay(for: now)) ?? now.addingTimeInterval(86_400)
        // Redraw as each of the next day's events starts and ends, so "next up"
        // moves along on its own; the app asks for a full reload when data changes.
        var moments: Set<Date> = [now, midnight]
        if let snap {
            for p in SnapReader.placed(snap, from: now) {
                for t in [p.start, p.end].compactMap({ $0 }) where t > now && t < midnight.addingTimeInterval(86_400) {
                    moments.insert(t)
                }
            }
        }
        let entries = moments.sorted().prefix(40).map { CalendarEntry(date: $0, view: view, snap: snap) }
        return Timeline(entries: Array(entries), policy: .after(midnight.addingTimeInterval(60)))
    }
}

// MARK: - Look

extension Color {
    init(hex: String?, fallback: Color = .accentColor) {
        guard let hex, hex.count == 7, hex.hasPrefix("#"), let v = UInt32(hex.dropFirst(), radix: 16) else {
            self = fallback
            return
        }
        self = Color(red: Double((v >> 16) & 0xff) / 255, green: Double((v >> 8) & 0xff) / 255, blue: Double(v & 0xff) / 255)
    }
}

enum WidgetLinks {
    static func url(view: String, day: String, item: WidgetItem? = nil) -> URL {
        var c = URLComponents()
        c.scheme = "liv-widget"
        c.host = "open"
        var q = [URLQueryItem(name: "view", value: view), URLQueryItem(name: "date", value: day)]
        if let item, item.open == true { q.append(URLQueryItem(name: "event", value: item.id)) }
        c.queryItems = q
        return c.url ?? URL(string: "liv-widget://open")!
    }

    static func todayKey(_ now: Date) -> String { SnapReader.dayFormatter.string(from: now) }
}

struct ItemRow: View {
    let placed: PlacedItem
    var compact = false

    var body: some View {
        HStack(alignment: .top, spacing: 6) {
            RoundedRectangle(cornerRadius: 1.5)
                .fill(Color(hex: placed.item.c))
                .frame(width: 3)
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 3) {
                    if placed.item.task == true {
                        Image(systemName: "circle").font(.system(size: compact ? 8 : 9, weight: .semibold))
                    }
                    Text(placed.item.t)
                        .font(.system(size: compact ? 12 : 13, weight: .semibold))
                        .lineLimit(1)
                }
                Text(placed.allDay ? "All day" : placed.item.r)
                    .font(.system(size: compact ? 10 : 11))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

struct EmptyNote: View {
    let text: String
    var body: some View {
        Text(text)
            .font(.system(size: 12))
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

struct DateBadge: View {
    let date: Date
    var body: some View {
        VStack(alignment: .leading, spacing: -2) {
            Text(date, format: .dateTime.weekday(.abbreviated))
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(.red)
                .textCase(.uppercase)
            Text(date, format: .dateTime.day())
                .font(.system(size: 30, weight: .regular))
        }
    }
}

func dayHeading(_ day: Date, now: Date) -> String {
    let cal = Calendar.current
    if cal.isDate(day, inSameDayAs: now) { return "Today" }
    if let t = cal.date(byAdding: .day, value: 1, to: cal.startOfDay(for: now)), cal.isDate(day, inSameDayAs: t) { return "Tomorrow" }
    return day.formatted(.dateTime.weekday(.wide).month(.abbreviated).day())
}

// MARK: - Families

struct SmallView: View {
    let entry: CalendarEntry
    var body: some View {
        let now = entry.date
        let rows = entry.snap.map { SnapReader.upcoming($0, now: now) } ?? []
        let today = rows.filter { Calendar.current.isDate($0.day, inSameDayAs: now) }
        VStack(alignment: .leading, spacing: 6) {
            DateBadge(date: now)
            if entry.snap == nil {
                EmptyNote(text: "Open Liv's \(entry.view.capitalized) calendar to fill this in.")
            } else if today.isEmpty {
                if let next = rows.first {
                    Text(dayHeading(next.day, now: now)).font(.system(size: 10, weight: .semibold)).foregroundStyle(.secondary)
                    ItemRow(placed: next, compact: true)
                    Spacer(minLength: 0)
                } else {
                    EmptyNote(text: "Nothing coming up")
                }
            } else {
                ForEach(today.prefix(2), id: \.self) { ItemRow(placed: $0, compact: true) }
                if today.count > 2 {
                    Text("+\(today.count - 2) more").font(.system(size: 10)).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .widgetURL(WidgetLinks.url(view: entry.view, day: WidgetLinks.todayKey(now)))
    }
}

struct MediumView: View {
    let entry: CalendarEntry
    var body: some View {
        let now = entry.date
        let rows = entry.snap.map { SnapReader.upcoming($0, now: now) } ?? []
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                DateBadge(date: now)
                Spacer(minLength: 0)
                if let label = entry.snap?.label, !label.isEmpty {
                    Text(label).font(.system(size: 10, weight: .medium)).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .frame(width: 64, alignment: .leading)
            VStack(alignment: .leading, spacing: 5) {
                if entry.snap == nil {
                    EmptyNote(text: "Open Liv's \(entry.view.capitalized) calendar to fill this in.")
                } else if rows.isEmpty {
                    EmptyNote(text: "Nothing coming up")
                } else {
                    AgendaList(entry: entry, rows: Array(rows.prefix(4)), showFirstHeading: false)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        .widgetURL(WidgetLinks.url(view: entry.view, day: WidgetLinks.todayKey(now)))
    }
}

struct LargeView: View {
    let entry: CalendarEntry
    var body: some View {
        let now = entry.date
        let rows = entry.snap.map { SnapReader.upcoming($0, now: now) } ?? []
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Text(now, format: .dateTime.weekday(.wide).month(.wide).day())
                    .font(.system(size: 15, weight: .semibold))
                Spacer()
                if let label = entry.snap?.label, !label.isEmpty {
                    Text(label).font(.system(size: 11, weight: .medium)).foregroundStyle(.secondary)
                }
            }
            if entry.snap == nil {
                EmptyNote(text: "Open Liv's \(entry.view.capitalized) calendar to fill this in.")
            } else if rows.isEmpty {
                EmptyNote(text: "Nothing in the next two weeks")
            } else {
                AgendaList(entry: entry, rows: Array(rows.prefix(9)), showFirstHeading: true)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .widgetURL(WidgetLinks.url(view: entry.view, day: WidgetLinks.todayKey(now)))
    }
}

/// Rows grouped under day headings; each row opens that day (and the event, when
/// the Calendar can edit it) in Liv.
struct AgendaList: View {
    let entry: CalendarEntry
    let rows: [PlacedItem]
    let showFirstHeading: Bool

    var body: some View {
        let now = entry.date
        VStack(alignment: .leading, spacing: 5) {
            ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                let firstOfDay = index == 0 || rows[index - 1].dayKey != row.dayKey
                let isToday = Calendar.current.isDate(row.day, inSameDayAs: now)
                if firstOfDay && (index > 0 || showFirstHeading || !isToday) {
                    Text(dayHeading(row.day, now: now))
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .textCase(.uppercase)
                        .padding(.top, index == 0 ? 0 : 2)
                }
                Link(destination: WidgetLinks.url(view: entry.view, day: row.dayKey, item: row.item)) {
                    ItemRow(placed: row)
                }
            }
        }
    }
}

struct RectangularView: View {
    let entry: CalendarEntry
    var body: some View {
        let now = entry.date
        let rows = entry.snap.map { SnapReader.upcoming($0, now: now) } ?? []
        // The next timed event, else whatever is first (an all-day item).
        let next = rows.first(where: { !$0.allDay }) ?? rows.first
        VStack(alignment: .leading, spacing: 1) {
            if let next {
                Text(next.item.t).font(.headline).lineLimit(1).widgetAccentable()
                Text(next.allDay ? "\(dayHeading(next.day, now: now)) · All day" : "\(dayHeading(next.day, now: now)) · \(next.item.r)")
                    .font(.caption).lineLimit(1)
                if let after = rows.first(where: { $0 != next && !$0.allDay }) {
                    Text("Then \(after.item.t)").font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            } else {
                Text("Liv").font(.headline).widgetAccentable()
                Text(entry.snap == nil ? "Open the calendar in Liv" : "Nothing coming up").font(.caption)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .widgetURL(WidgetLinks.url(view: entry.view, day: next?.dayKey ?? WidgetLinks.todayKey(now), item: next?.item))
    }
}

struct InlineView: View {
    let entry: CalendarEntry
    var body: some View {
        let rows = entry.snap.map { SnapReader.upcoming($0, now: entry.date) } ?? []
        if let next = rows.first(where: { !$0.allDay }) {
            Text("\(next.item.r) \(next.item.t)")
        } else {
            Text(entry.date, format: .dateTime.weekday(.abbreviated).month(.abbreviated).day())
        }
    }
}

struct LivCalendarView: View {
    @Environment(\.widgetFamily) private var family
    let entry: CalendarEntry

    var body: some View {
        switch family {
        case .systemSmall: SmallView(entry: entry)
        case .systemMedium: MediumView(entry: entry)
        case .systemLarge: LargeView(entry: entry)
        case .accessoryRectangular: RectangularView(entry: entry)
        case .accessoryInline: InlineView(entry: entry)
        default: MediumView(entry: entry)
        }
    }
}

struct LivCalendarWidget: Widget {
    let kind = "LivCalendar"

    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: kind, intent: LivCalendarIntent.self, provider: CalendarProvider()) { entry in
            LivCalendarView(entry: entry)
                .containerBackground(.background, for: .widget)
        }
        .configurationDisplayName("Liv Calendar")
        .description("What's next on your Liv calendar.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryInline])
    }
}

// MARK: - Lock Screen sailboat (Luke, 2026-12-04)

// A plain Lock Screen circle with the sailboat logo; a tap opens Liv's landing
// page (liv-widget://home → app.js openFromWidget → showHomeApp). The image is the
// logo's silhouette (home-logo.png's alpha, strokes thickened so they read at
// Lock Screen size), drawn as a template so iOS tints it like the clock.
struct LogoEntry: TimelineEntry {
    let date: Date
}

struct LogoProvider: TimelineProvider {
    func placeholder(in context: Context) -> LogoEntry { LogoEntry(date: Date()) }
    func getSnapshot(in context: Context, completion: @escaping (LogoEntry) -> Void) { completion(LogoEntry(date: Date())) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<LogoEntry>) -> Void) {
        completion(Timeline(entries: [LogoEntry(date: Date())], policy: .never))
    }
}

struct LivLogoView: View {
    var body: some View {
        // The Lock Screen draws accessory widgets by brightness, not transparency,
        // so the PNG alone showed as a pale square (its see-through pixels were
        // white; Luke, 2026-12-04). Fill white through the logo's shape instead,
        // and the PNG's clear pixels are black too, so either way only the boat shows.
        Rectangle()
            .fill(Color.white)
            .mask {
                Image("LivLogo")
                    .resizable()
                    .scaledToFit()
            }
            .padding(3)
            .widgetAccentable()
            .widgetURL(URL(string: "liv-widget://home"))
    }
}

struct LivLogoWidget: Widget {
    let kind = "LivLogo"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: LogoProvider()) { _ in
            LivLogoView()
                .containerBackground(for: .widget) { Color.clear }
        }
        .configurationDisplayName("Liv")
        .description("The sailboat. Tap to open Liv.")
        .supportedFamilies([.accessoryCircular])
    }
}

@main
struct LivWidgetBundle: WidgetBundle {
    var body: some Widget {
        LivCalendarWidget()
        LivLogoWidget()
    }
}
