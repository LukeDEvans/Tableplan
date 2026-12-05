import SwiftUI

// The Lock Screen weather widget's picture (Luke, 2026-12-05): the condition's
// symbol fills the circle and the temperature is cut out of it as negative space.
// Each symbol says where its solid body is (unit square), so the number sits in
// the part of the picture that has ink — the cloud's belly, the sun's disc.
// Pure SwiftUI (no WidgetKit), so the layout can be rendered off-device to check.

struct WeatherGlyphLayout {
    let symbol: String
    let x: CGFloat   // the number's centre, as a fraction of the side
    let y: CGFloat
    let size: CGFloat // font size, as a fraction of the side
}

enum WeatherGlyphs {
    static func layout(_ cond: String?, day: Bool) -> WeatherGlyphLayout {
        switch cond {
        case "clear":
            return day ? .init(symbol: "sun.max.fill", x: 0.5, y: 0.5, size: 0.2)
                       : .init(symbol: "moon.fill", x: 0.42, y: 0.55, size: 0.24)
        case "partly-cloudy":
            return day ? .init(symbol: "cloud.sun.fill", x: 0.45, y: 0.62, size: 0.26)
                       : .init(symbol: "cloud.moon.fill", x: 0.45, y: 0.62, size: 0.26)
        case "cloudy", "overcast", "wind", nil:
            return .init(symbol: "cloud.fill", x: 0.5, y: 0.56, size: 0.3)
        case "rain": return .init(symbol: "cloud.rain.fill", x: 0.5, y: 0.38, size: 0.26)
        case "heavy-rain": return .init(symbol: "cloud.heavyrain.fill", x: 0.5, y: 0.38, size: 0.26)
        case "thunderstorm": return .init(symbol: "cloud.bolt.rain.fill", x: 0.5, y: 0.38, size: 0.26)
        case "snow", "heavy-snow": return .init(symbol: "cloud.snow.fill", x: 0.5, y: 0.38, size: 0.26)
        case "sleet": return .init(symbol: "cloud.sleet.fill", x: 0.5, y: 0.38, size: 0.26)
        case "fog": return .init(symbol: "cloud.fog.fill", x: 0.5, y: 0.36, size: 0.26)
        case "haze":
            return day ? .init(symbol: "sun.haze.fill", x: 0.5, y: 0.42, size: 0.2)
                       : .init(symbol: "moon.haze.fill", x: 0.42, y: 0.45, size: 0.22)
        default:
            return .init(symbol: "cloud.fill", x: 0.5, y: 0.56, size: 0.3)
        }
    }
}

struct WeatherGlyph: View {
    let cond: String?
    let day: Bool
    let text: String

    var body: some View {
        GeometryReader { g in
            let side = min(g.size.width, g.size.height)
            let layout = WeatherGlyphs.layout(cond, day: day)
            Image(systemName: layout.symbol)
                .resizable()
                .scaledToFit()
                .frame(width: side, height: side)
                .mask {
                    ZStack {
                        Rectangle()
                        Text(text)
                            .font(.system(size: side * layout.size, weight: .heavy, design: .rounded))
                            .lineLimit(1)
                            .fixedSize()
                            .position(x: side * layout.x, y: side * layout.y)
                            .blendMode(.destinationOut)
                    }
                    .compositingGroup()
                }
                .frame(width: g.size.width, height: g.size.height)
        }
    }
}
