import WidgetKit
import SwiftUI
import AppIntents

// Liv's calendar widget (owner, 2026-12-03). Reads the snapshot the app writes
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

// MARK: - Lock Screen sailboat (owner, 2026-12-04)

// A plain Lock Screen circle with the sailboat logo; a tap opens Liv's landing
// page (liv-widget://home → app.js openFromWidget → showHomeApp). The logo is a
// vector shape (LivLogoShape), so iOS tints it like the clock.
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

/// The sailboat as a vector shape (traced from home-logo.png, strokes thickened so
/// they read at Lock Screen size), in a unit square. A shape rather than an image:
/// the Lock Screen drew the image version as a blank square (owner, 2026-12-04/05),
/// and a shape is never swapped for a placeholder box or affected by how iOS
/// tints images.
struct LivLogoShape: Shape {
    func path(in rect: CGRect) -> Path {
        let side = min(rect.width, rect.height)
        let ox = rect.minX + (rect.width - side) / 2
        let oy = rect.minY + (rect.height - side) / 2
        func P(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: ox + x * side, y: oy + y * side) }
        var p = Path()
        p.move(to: P(0.5674, 0.9059))
        p.addCurve(to: P(0.4308, 0.8647), control1: P(0.5330, 0.8996), control2: P(0.4925, 0.8874))
        p.addCurve(to: P(0.3500, 0.8357), control1: P(0.3785, 0.8454), control2: P(0.3683, 0.8417))
        p.addCurve(to: P(0.2692, 0.8134), control1: P(0.3262, 0.8279), control2: P(0.2893, 0.8177))
        p.addCurve(to: P(0.2458, 0.8083), control1: P(0.2600, 0.8114), control2: P(0.2495, 0.8091))
        p.addCurve(to: P(0.2237, 0.8127), control1: P(0.2282, 0.8044), control2: P(0.2286, 0.8043))
        p.addCurve(to: P(0.1830, 0.8677), control1: P(0.2091, 0.8375), control2: P(0.1960, 0.8552))
        p.addCurve(to: P(0.1065, 0.9000), control1: P(0.1589, 0.8908), control2: P(0.1373, 0.8999))
        p.addCurve(to: P(0.0039, 0.8331), control1: P(0.0604, 0.9001), control2: P(0.0264, 0.8779))
        p.addCurve(to: P(0.0000, 0.8112), control1: P(0.0007, 0.8268), control2: P(-0.0000, 0.8227))
        p.addLine(to: P(0.0000, 0.7970))
        p.addLine(to: P(0.0054, 0.7938))
        p.addCurve(to: P(0.0919, 0.7643), control1: P(0.0225, 0.7839), control2: P(0.0661, 0.7690))
        p.addCurve(to: P(0.1763, 0.7588), control1: P(0.1143, 0.7602), control2: P(0.1502, 0.7578))
        p.addLine(to: P(0.2002, 0.7597))
        p.addLine(to: P(0.2545, 0.6511))
        p.addCurve(to: P(0.3587, 0.4364), control1: P(0.3266, 0.5070), control2: P(0.3602, 0.4378))
        p.addCurve(to: P(0.2911, 0.4150), control1: P(0.3550, 0.4329), control2: P(0.3056, 0.4172))
        p.addCurve(to: P(0.2364, 0.4210), control1: P(0.2749, 0.4126), control2: P(0.2538, 0.4149))
        p.addCurve(to: P(0.2162, 0.4262), control1: P(0.2297, 0.4234), control2: P(0.2206, 0.4257))
        p.addLine(to: P(0.2083, 0.4270))
        p.addLine(to: P(0.2083, 0.4202))
        p.addCurve(to: P(0.2315, 0.4001), control1: P(0.2083, 0.4126), control2: P(0.2105, 0.4107))
        p.addCurve(to: P(0.2908, 0.3875), control1: P(0.2526, 0.3894), control2: P(0.2614, 0.3876))
        p.addCurve(to: P(0.3676, 0.4031), control1: P(0.3217, 0.3875), control2: P(0.3334, 0.3899))
        p.addLine(to: P(0.3760, 0.4064))
        p.addLine(to: P(0.3974, 0.3645))
        p.addCurve(to: P(0.5387, 0.0938), control1: P(0.4450, 0.2714), control2: P(0.5360, 0.0970))
        p.addCurve(to: P(0.5498, 0.0917), control1: P(0.5397, 0.0925), control2: P(0.5443, 0.0917))
        p.addLine(to: P(0.5592, 0.0917))
        p.addLine(to: P(0.5686, 0.1088))
        p.addCurve(to: P(0.6409, 0.2950), control1: P(0.6074, 0.1790), control2: P(0.6315, 0.2412))
        p.addCurve(to: P(0.6483, 0.3892), control1: P(0.6462, 0.3253), control2: P(0.6482, 0.3517))
        p.addCurve(to: P(0.6168, 0.5622), control1: P(0.6484, 0.4537), control2: P(0.6385, 0.5079))
        p.addCurve(to: P(0.4967, 0.7079), control1: P(0.5933, 0.6210), control2: P(0.5464, 0.6779))
        p.addCurve(to: P(0.4057, 0.7434), control1: P(0.4709, 0.7234), control2: P(0.4354, 0.7372))
        p.addCurve(to: P(0.3337, 0.7500), control1: P(0.3904, 0.7465), control2: P(0.3528, 0.7500))
        p.addLine(to: P(0.3233, 0.7500))
        p.addLine(to: P(0.3233, 0.7436))
        p.addLine(to: P(0.3233, 0.7371))
        p.addLine(to: P(0.3371, 0.7343))
        p.addCurve(to: P(0.4900, 0.6613), control1: P(0.3984, 0.7215), control2: P(0.4488, 0.6974))
        p.addCurve(to: P(0.5914, 0.4917), control1: P(0.5365, 0.6206), control2: P(0.5737, 0.5584))
        p.addCurve(to: P(0.6040, 0.3850), control1: P(0.6010, 0.4554), control2: P(0.6039, 0.4308))
        p.addCurve(to: P(0.5780, 0.2292), control1: P(0.6040, 0.3252), control2: P(0.5976, 0.2869))
        p.addCurve(to: P(0.5472, 0.1604), control1: P(0.5678, 0.1992), control2: P(0.5492, 0.1578))
        p.addCurve(to: P(0.4503, 0.3553), control1: P(0.5453, 0.1627), control2: P(0.4973, 0.2594))
        p.addLine(to: P(0.4204, 0.4165))
        p.addLine(to: P(0.4254, 0.4176))
        p.addCurve(to: P(0.4781, 0.4081), control1: P(0.4357, 0.4199), control2: P(0.4630, 0.4150))
        p.addCurve(to: P(0.4952, 0.4033), control1: P(0.4840, 0.4055), control2: P(0.4917, 0.4033))
        p.addCurve(to: P(0.5017, 0.4097), control1: P(0.5016, 0.4033), control2: P(0.5017, 0.4034))
        p.addCurve(to: P(0.4922, 0.4231), control1: P(0.5017, 0.4155), control2: P(0.5008, 0.4167))
        p.addCurve(to: P(0.4238, 0.4450), control1: P(0.4716, 0.4384), control2: P(0.4512, 0.4449))
        p.addLine(to: P(0.4067, 0.4450))
        p.addLine(to: P(0.3910, 0.4763))
        p.addCurve(to: P(0.3625, 0.5350), control1: P(0.3825, 0.4934), control2: P(0.3696, 0.5199))
        p.addCurve(to: P(0.2998, 0.6632), control1: P(0.3554, 0.5501), control2: P(0.3272, 0.6078))
        p.addCurve(to: P(0.2500, 0.7642), control1: P(0.2724, 0.7186), control2: P(0.2500, 0.7640))
        p.addCurve(to: P(0.2579, 0.7657), control1: P(0.2500, 0.7645), control2: P(0.2536, 0.7651))
        p.addCurve(to: P(0.3492, 0.7861), control1: P(0.2781, 0.7686), control2: P(0.3295, 0.7801))
        p.addCurve(to: P(0.4392, 0.8171), control1: P(0.3703, 0.7926), control2: P(0.4134, 0.8075))
        p.addCurve(to: P(0.6278, 0.8691), control1: P(0.5252, 0.8494), control2: P(0.5696, 0.8617))
        p.addCurve(to: P(0.7933, 0.8459), control1: P(0.6833, 0.8762), control2: P(0.7381, 0.8685))
        p.addCurve(to: P(0.8437, 0.8189), control1: P(0.8154, 0.8369), control2: P(0.8257, 0.8314))
        p.addCurve(to: P(0.8633, 0.8100), control1: P(0.8540, 0.8117), control2: P(0.8579, 0.8100))
        p.addCurve(to: P(0.8700, 0.8153), control1: P(0.8697, 0.8100), control2: P(0.8700, 0.8102))
        p.addCurve(to: P(0.7922, 0.8837), control1: P(0.8700, 0.8296), control2: P(0.8311, 0.8639))
        p.addCurve(to: P(0.7289, 0.9059), control1: P(0.7782, 0.8909), control2: P(0.7452, 0.9024))
        p.addCurve(to: P(0.5674, 0.9059), control1: P(0.7136, 0.9091), control2: P(0.5852, 0.9091))
        p.closeSubpath()
        p.move(to: P(0.1251, 0.8534))
        p.addCurve(to: P(0.1731, 0.8064), control1: P(0.1413, 0.8474), control2: P(0.1591, 0.8299))
        p.addCurve(to: P(0.1536, 0.7984), control1: P(0.1777, 0.7986), control2: P(0.1769, 0.7983))
        p.addCurve(to: P(0.0608, 0.8119), control1: P(0.1220, 0.7986), control2: P(0.0878, 0.8036))
        p.addCurve(to: P(0.0436, 0.8176), control1: P(0.0517, 0.8147), control2: P(0.0439, 0.8173))
        p.addCurve(to: P(0.0656, 0.8424), control1: P(0.0418, 0.8193), control2: P(0.0567, 0.8360))
        p.addCurve(to: P(0.1251, 0.8534), control1: P(0.0869, 0.8576), control2: P(0.1049, 0.8609))
        p.closeSubpath()
        p.move(to: P(0.0433, 0.5118))
        p.addCurve(to: P(0.0098, 0.4974), control1: P(0.0295, 0.5080), control2: P(0.0220, 0.5048))
        p.addLine(to: P(-0.0000, 0.4914))
        p.addLine(to: P(-0.0000, 0.4822))
        p.addCurve(to: P(0.0046, 0.4738), control1: P(-0.0000, 0.4730), control2: P(0.0000, 0.4730))
        p.addCurve(to: P(0.0202, 0.4788), control1: P(0.0071, 0.4743), control2: P(0.0141, 0.4765))
        p.addCurve(to: P(0.0904, 0.4859), control1: P(0.0431, 0.4875), control2: P(0.0705, 0.4903))
        p.addCurve(to: P(0.1320, 0.4698), control1: P(0.0990, 0.4841), control2: P(0.1192, 0.4762))
        p.addCurve(to: P(0.2192, 0.4450), control1: P(0.1689, 0.4513), control2: P(0.1911, 0.4450))
        p.addCurve(to: P(0.2874, 0.4649), control1: P(0.2464, 0.4450), control2: P(0.2673, 0.4511))
        p.addCurve(to: P(0.2950, 0.4767), control1: P(0.2943, 0.4696), control2: P(0.2950, 0.4708))
        p.addCurve(to: P(0.2888, 0.4833), control1: P(0.2950, 0.4832), control2: P(0.2949, 0.4833))
        p.addCurve(to: P(0.2700, 0.4780), control1: P(0.2853, 0.4833), control2: P(0.2769, 0.4809))
        p.addCurve(to: P(0.2350, 0.4726), control1: P(0.2581, 0.4730), control2: P(0.2564, 0.4727))
        p.addCurve(to: P(0.1617, 0.4934), control1: P(0.2077, 0.4725), control2: P(0.2020, 0.4741))
        p.addCurve(to: P(0.0794, 0.5148), control1: P(0.1224, 0.5121), control2: P(0.1111, 0.5150))
        p.addCurve(to: P(0.0433, 0.5118), control1: P(0.0609, 0.5147), control2: P(0.0513, 0.5139))
        p.closeSubpath()
        p.move(to: P(0.1383, 0.3923))
        p.addCurve(to: P(0.0938, 0.3729), control1: P(0.1227, 0.3895), control2: P(0.1079, 0.3830))
        p.addCurve(to: P(0.0867, 0.3606), control1: P(0.0873, 0.3682), control2: P(0.0867, 0.3671))
        p.addCurve(to: P(0.0923, 0.3533), control1: P(0.0867, 0.3535), control2: P(0.0868, 0.3533))
        p.addCurve(to: P(0.1085, 0.3582), control1: P(0.0954, 0.3533), control2: P(0.1027, 0.3555))
        p.addCurve(to: P(0.1336, 0.3657), control1: P(0.1144, 0.3608), control2: P(0.1256, 0.3642))
        p.addCurve(to: P(0.1602, 0.3658), control1: P(0.1466, 0.3681), control2: P(0.1491, 0.3681))
        p.addCurve(to: P(0.2051, 0.3499), control1: P(0.1776, 0.3622), control2: P(0.1867, 0.3590))
        p.addCurve(to: P(0.2417, 0.3338), control1: P(0.2233, 0.3409), control2: P(0.2308, 0.3376))
        p.addCurve(to: P(0.3404, 0.3464), control1: P(0.2782, 0.3211), control2: P(0.3128, 0.3256))
        p.addCurve(to: P(0.3483, 0.3588), control1: P(0.3475, 0.3517), control2: P(0.3483, 0.3531))
        p.addLine(to: P(0.3483, 0.3653))
        p.addLine(to: P(0.3404, 0.3646))
        p.addCurve(to: P(0.3217, 0.3591), control1: P(0.3361, 0.3641), control2: P(0.3276, 0.3617))
        p.addCurve(to: P(0.2942, 0.3542), control1: P(0.3122, 0.3549), control2: P(0.3087, 0.3543))
        p.addCurve(to: P(0.2205, 0.3789), control1: P(0.2714, 0.3541), control2: P(0.2646, 0.3564))
        p.addCurve(to: P(0.1650, 0.3925), control1: P(0.2000, 0.3894), control2: P(0.1901, 0.3918))
        p.addCurve(to: P(0.1383, 0.3923), control1: P(0.1526, 0.3928), control2: P(0.1406, 0.3928))
        p.closeSubpath()
        p.move(to: P(0.7375, 0.3685))
        p.addCurve(to: P(0.6745, 0.3245), control1: P(0.7050, 0.3632), control2: P(0.6823, 0.3474))
        p.addCurve(to: P(0.6788, 0.2683), control1: P(0.6695, 0.3094), control2: P(0.6716, 0.2805))
        p.addCurve(to: P(0.7437, 0.2350), control1: P(0.6917, 0.2463), control2: P(0.7137, 0.2350))
        p.addLine(to: P(0.7583, 0.2350))
        p.addLine(to: P(0.7583, 0.2288))
        p.addCurve(to: P(0.8008, 0.1541), control1: P(0.7584, 0.1986), control2: P(0.7757, 0.1681))
        p.addCurve(to: P(0.8533, 0.1437), control1: P(0.8166, 0.1453), control2: P(0.8288, 0.1428))
        p.addCurve(to: P(0.8858, 0.1500), control1: P(0.8729, 0.1443), control2: P(0.8749, 0.1447))
        p.addCurve(to: P(0.9186, 0.1828), control1: P(0.9008, 0.1571), control2: P(0.9133, 0.1697))
        p.addCurve(to: P(0.9225, 0.2125), control1: P(0.9219, 0.1911), control2: P(0.9225, 0.1954))
        p.addCurve(to: P(0.9166, 0.2442), control1: P(0.9225, 0.2320), control2: P(0.9223, 0.2328))
        p.addCurve(to: P(0.9042, 0.2558), control1: P(0.9109, 0.2557), control2: P(0.9108, 0.2558))
        p.addCurve(to: P(0.8969, 0.2518), control1: P(0.8984, 0.2558), control2: P(0.8974, 0.2553))
        p.addCurve(to: P(0.8992, 0.2388), control1: P(0.8966, 0.2496), control2: P(0.8977, 0.2437))
        p.addCurve(to: P(0.8413, 0.1769), control1: P(0.9095, 0.2062), control2: P(0.8752, 0.1697))
        p.addCurve(to: P(0.7897, 0.2228), control1: P(0.8182, 0.1818), control2: P(0.7981, 0.1997))
        p.addCurve(to: P(0.7864, 0.2512), control1: P(0.7869, 0.2307), control2: P(0.7862, 0.2360))
        p.addLine(to: P(0.7866, 0.2700))
        p.addLine(to: P(0.7804, 0.2700))
        p.addCurve(to: P(0.7650, 0.2667), control1: P(0.7769, 0.2700), control2: P(0.7700, 0.2685))
        p.addCurve(to: P(0.7147, 0.2783), control1: P(0.7464, 0.2599), control2: P(0.7298, 0.2637))
        p.addCurve(to: P(0.7257, 0.3300), control1: P(0.6952, 0.2973), control2: P(0.6994, 0.3171))
        p.addCurve(to: P(0.8692, 0.3166), control1: P(0.7520, 0.3430), control2: P(0.7701, 0.3413))
        p.addCurve(to: P(0.9194, 0.3117), control1: P(0.8819, 0.3134), control2: P(0.8993, 0.3117))
        p.addCurve(to: P(0.9910, 0.3286), control1: P(0.9502, 0.3116), control2: P(0.9713, 0.3166))
        p.addLine(to: P(1.0000, 0.3340))
        p.addLine(to: P(1.0000, 0.3429))
        p.addCurve(to: P(0.9826, 0.3476), control1: P(1.0000, 0.3534), control2: P(0.9996, 0.3535))
        p.addCurve(to: P(0.9342, 0.3400), control1: P(0.9673, 0.3423), control2: P(0.9527, 0.3400))
        p.addCurve(to: P(0.8475, 0.3559), control1: P(0.9116, 0.3400), control2: P(0.8971, 0.3427))
        p.addCurve(to: P(0.8075, 0.3658), control1: P(0.8328, 0.3598), control2: P(0.8148, 0.3642))
        p.addCurve(to: P(0.7375, 0.3685), control1: P(0.7924, 0.3689), control2: P(0.7502, 0.3705))
        p.closeSubpath()
        return p
    }
}

struct LivLogoView: View {
    var body: some View {
        LivLogoShape()
            .fill(Color.white, style: FillStyle(eoFill: true))
            .padding(3)
            .widgetAccentable()
            .unredacted()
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

// MARK: - Lock Screen weather (owner, 2026-12-05)

// A Lock Screen circle the size of the sailboat: the condition's picture fills it
// with the temperature cut out of it (WeatherGlyph.swift). The place is the one Liv's dock ticker uses (the app writes it,
// with its latest reading, through LivWidgetPlugin.setWeather). Between app
// visits the widget asks the National Weather Service itself (the same source as
// Liv's Weather page; no key, nothing through Liv's servers), about every 30
// minutes. A tap opens Liv's Weather page.

struct StoredWeather: Codable {
    let v: Int
    let lat: Double
    let lon: Double
    let place: String
    let tempF: Int?
    let cond: String?
    let day: Bool
    let text: String
    let at: String
}

struct WeatherReading {
    let tempF: Int?
    let cond: String?
    let day: Bool
    let at: Date
}

struct WeatherEntry: TimelineEntry {
    let date: Date
    let reading: WeatherReading?
    let hasPlace: Bool
}

enum NWS {
    static let base = "https://api.weather.gov"
    static let userAgent = "LDE Personal App (https://effervescent-malabi-e0af55.netlify.app)"

    static func get(_ url: String) async throws -> [String: Any] {
        guard let u = URL(string: url) else { throw URLError(.badURL) }
        var req = URLRequest(url: u, timeoutInterval: 8)
        req.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        req.setValue("application/geo+json", forHTTPHeaderField: "Accept")
        let (data, response) = try await URLSession.shared.data(for: req)
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw URLError(.badServerResponse) }
        return obj
    }

    /// Same tokens as weather-condition.js ICON_MAP (api.weather.gov/icons):
    /// .../icons/land/{day|night}/{cond}[,{pop}][/{cond2}...]
    static func condition(fromIcon icon: String?) -> (cond: String?, day: Bool?) {
        guard let icon, let path = URL(string: icon)?.path else { return (nil, nil) }
        let parts = path.split(separator: "/").map(String.init)
        guard let i = parts.firstIndex(of: "land"), i + 2 < parts.count else { return (nil, nil) }
        let day = parts[i + 1] == "day"
        let map: [String: String] = [
            "skc": "clear", "few": "clear", "sct": "partly-cloudy", "bkn": "cloudy", "ovc": "overcast",
            "wind_skc": "wind", "wind_few": "wind", "wind_sct": "wind", "wind_bkn": "wind", "wind_ovc": "wind",
            "rain": "rain", "rain_showers": "rain", "rain_showers_hi": "rain",
            "tsra": "thunderstorm", "tsra_sct": "thunderstorm", "tsra_hi": "thunderstorm",
            "snow": "snow", "blizzard": "heavy-snow",
            "rain_snow": "sleet", "rain_sleet": "sleet", "snow_sleet": "sleet", "sleet": "sleet",
            "fzra": "sleet", "rain_fzra": "sleet", "snow_fzra": "sleet",
            "fog": "fog", "haze": "haze", "smoke": "haze", "dust": "haze",
            "hot": "clear", "cold": "clear",
            "tornado": "thunderstorm", "hurricane": "thunderstorm", "tropical_storm": "thunderstorm"
        ]
        // The more serious of up to two conditions, as the app does.
        let order = ["clear", "partly-cloudy", "cloudy", "overcast", "haze", "fog", "wind",
                     "rain", "sleet", "snow", "heavy-rain", "heavy-snow", "thunderstorm"]
        var best: String?
        for token in parts[(i + 2)...] {
            let name = String(token.split(separator: ",").first ?? "")
            guard let c = map[name] else { continue }
            if let b = best, (order.firstIndex(of: b) ?? 0) >= (order.firstIndex(of: c) ?? 0) { continue }
            best = c
        }
        return (best, day)
    }

    /// The nearest station's latest observation, else the hourly forecast's first hour.
    static func reading(lat: Double, lon: Double) async throws -> WeatherReading {
        let point = try await get("\(base)/points/\(String(format: "%.4f", lat)),\(String(format: "%.4f", lon))")
        let props = point["properties"] as? [String: Any] ?? [:]
        if let stationsUrl = props["observationStations"] as? String,
           let stations = try? await get(stationsUrl),
           let features = stations["features"] as? [[String: Any]] {
            for feature in features.prefix(3) {
                guard let id = (feature["properties"] as? [String: Any])?["stationIdentifier"] as? String,
                      let obs = try? await get("\(base)/stations/\(id)/observations/latest"),
                      let op = obs["properties"] as? [String: Any],
                      let celsius = (op["temperature"] as? [String: Any])?["value"] as? Double else { continue }
                let c = condition(fromIcon: op["icon"] as? String)
                // An observation over 2 hours old isn't "now"; try the forecast.
                let stamp = (op["timestamp"] as? String).flatMap { ISO8601DateFormatter().date(from: $0) } ?? Date()
                if Date().timeIntervalSince(stamp) > 2 * 3600 { break }
                return WeatherReading(tempF: Int((celsius * 9 / 5 + 32).rounded()), cond: c.cond, day: c.day ?? true, at: stamp)
            }
        }
        guard let hourlyUrl = props["forecastHourly"] as? String else { throw URLError(.cannotParseResponse) }
        let hourly = try await get(hourlyUrl)
        guard let first = ((hourly["properties"] as? [String: Any])?["periods"] as? [[String: Any]])?.first else {
            throw URLError(.cannotParseResponse)
        }
        let c = condition(fromIcon: first["icon"] as? String)
        let temp = (first["temperature"] as? NSNumber)?.intValue
        return WeatherReading(tempF: temp, cond: c.cond, day: (first["isDaytime"] as? Bool) ?? c.day ?? true, at: Date())
    }
}

struct WeatherProvider: TimelineProvider {
    private func stored() -> StoredWeather? {
        guard let data = WidgetSnapshotStore.loadWeather(),
              let w = try? JSONDecoder().decode(StoredWeather.self, from: data), w.v == 1 else { return nil }
        return w
    }

    private func storedReading(_ w: StoredWeather) -> WeatherReading {
        let at = ISO8601DateFormatter.withFractions.date(from: w.at) ?? ISO8601DateFormatter().date(from: w.at) ?? .distantPast
        return WeatherReading(tempF: w.tempF, cond: w.cond, day: w.day, at: at)
    }

    func placeholder(in context: Context) -> WeatherEntry {
        WeatherEntry(date: Date(), reading: WeatherReading(tempF: 32, cond: "partly-cloudy", day: true, at: Date()), hasPlace: true)
    }

    func getSnapshot(in context: Context, completion: @escaping (WeatherEntry) -> Void) {
        guard let w = stored() else { completion(placeholder(in: context)); return }
        completion(WeatherEntry(date: Date(), reading: storedReading(w), hasPlace: true))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<WeatherEntry>) -> Void) {
        let next = Date().addingTimeInterval(30 * 60)
        guard let w = stored() else {
            completion(Timeline(entries: [WeatherEntry(date: Date(), reading: nil, hasPlace: false)], policy: .after(next)))
            return
        }
        let saved = storedReading(w)
        // The app's reading is fresh enough: no network.
        if Date().timeIntervalSince(saved.at) < 20 * 60 {
            completion(Timeline(entries: [WeatherEntry(date: Date(), reading: saved, hasPlace: true)], policy: .after(next)))
            return
        }
        Task {
            var reading = saved
            if let fresh = try? await NWS.reading(lat: w.lat, lon: w.lon) { reading = fresh }
            // A reading more than 3 hours old says nothing about now.
            let shown: WeatherReading? = Date().timeIntervalSince(reading.at) < 3 * 3600 ? reading : nil
            completion(Timeline(entries: [WeatherEntry(date: Date(), reading: shown, hasPlace: true)], policy: .after(next)))
        }
    }
}

extension ISO8601DateFormatter {
    static let withFractions: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
}

struct LivWeatherView: View {
    let entry: WeatherEntry

    var body: some View {
        Group {
            if let r = entry.reading {
                // The picture fills the circle; the temperature is cut out of it
                // (WeatherGlyph.swift; the owner, 2026-12-05).
                WeatherGlyph(cond: r.cond, day: r.day, text: r.tempF.map { "\($0)°" } ?? "—")
                    .foregroundStyle(.white)
                    .padding(1)
            } else {
                WeatherGlyph(cond: "cloudy", day: true, text: entry.hasPlace ? "—" : "Liv")
                    .foregroundStyle(.white)
                    .padding(1)
            }
        }
        .widgetAccentable()
        .unredacted()
        .widgetURL(URL(string: "liv-widget://weather"))
    }
}

struct LivWeatherWidget: Widget {
    let kind = "LivWeather"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: WeatherProvider()) { entry in
            LivWeatherView(entry: entry)
                .containerBackground(for: .widget) { Color.clear }
        }
        .configurationDisplayName("Liv Weather")
        .description("The temperature and sky where Liv's weather is set.")
        .supportedFamilies([.accessoryCircular])
    }
}

// MARK: - Liv: chat and talk (AI_ASSISTANT_DESIGN.md #27, step 9)

// The Home Screen widget is a chat box and a mic: "Ask Liv…" opens the chat,
// the mic opens Liv listening. The Lock Screen circle and the Control Center /
// Lock Screen buttons open her listening. All of them are links the app already
// handles (liv-widget://liv → app.js openFromWidget); nothing here touches the
// network.
let livChatURL = URL(string: "liv-widget://liv")!
let livTalkURL = URL(string: "liv-widget://liv?mode=talk")!
let livAccent = Color(red: 0.18, green: 0.69, blue: 0.55)

struct LivAskEntry: TimelineEntry {
    let date: Date
}

struct LivAskProvider: TimelineProvider {
    func placeholder(in context: Context) -> LivAskEntry { LivAskEntry(date: Date()) }
    func getSnapshot(in context: Context, completion: @escaping (LivAskEntry) -> Void) { completion(LivAskEntry(date: Date())) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<LivAskEntry>) -> Void) {
        completion(Timeline(entries: [LivAskEntry(date: Date())], policy: .never))
    }
}

struct LivAskView: View {
    @Environment(\.widgetFamily) var family

    var body: some View {
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: "waveform")
                    .font(.system(size: 22, weight: .semibold))
                    .widgetAccentable()
            }
            .widgetURL(livTalkURL)
        case .systemSmall:
            // A small widget opens one link: the chat (the mic is the medium size,
            // the Lock Screen circle and the Control Center button).
            VStack(alignment: .leading, spacing: 8) {
                LivLogoShape()
                    .fill(livAccent, style: FillStyle(eoFill: true))
                    .frame(width: 30, height: 30)
                Spacer(minLength: 0)
                Text("Ask Liv")
                    .font(.headline)
                Text("Chat, or say what you need")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .widgetURL(livChatURL)
        default:
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    LivLogoShape()
                        .fill(livAccent, style: FillStyle(eoFill: true))
                        .frame(width: 26, height: 26)
                    Text("Liv")
                        .font(.headline)
                }
                Spacer(minLength: 0)
                HStack(spacing: 10) {
                    Link(destination: livChatURL) {
                        HStack {
                            Text("Ask Liv…")
                                .foregroundStyle(.secondary)
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 14)
                        .frame(height: 44)
                        .background(Capsule().fill(Color.secondary.opacity(0.15)))
                    }
                    Link(destination: livTalkURL) {
                        Image(systemName: "mic.fill")
                            .font(.system(size: 18, weight: .semibold))
                            .foregroundStyle(.white)
                            .frame(width: 44, height: 44)
                            .background(Circle().fill(livAccent))
                    }
                    .accessibilityLabel("Talk to Liv")
                }
            }
            .widgetURL(livChatURL)
        }
    }
}

struct LivAskWidget: Widget {
    let kind = "LivAsk"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: LivAskProvider()) { _ in
            LivAskView()
                .containerBackground(.background, for: .widget)
        }
        .configurationDisplayName("Ask Liv")
        .description("A chat box and a mic for Liv.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular])
    }
}

// Control Center and Lock Screen buttons.
struct LivTalkControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "LivTalk") {
            ControlWidgetButton(action: OpenURLIntent(livTalkURL)) {
                Label("Talk to Liv", systemImage: "waveform")
            }
        }
        .displayName("Talk to Liv")
        .description("Opens Liv listening.")
    }
}

struct LivChatControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "LivChat") {
            ControlWidgetButton(action: OpenURLIntent(livChatURL)) {
                Label("Chat with Liv", systemImage: "bubble.left.and.bubble.right")
            }
        }
        .displayName("Chat with Liv")
        .description("Opens the chat with Liv.")
    }
}

@main
struct LivWidgetBundle: WidgetBundle {
    var body: some Widget {
        LivCalendarWidget()
        LivLogoWidget()
        LivWeatherWidget()
        LivAskWidget()
        LivTalkControl()
        LivChatControl()
        LivTimerActivity()
    }
}
