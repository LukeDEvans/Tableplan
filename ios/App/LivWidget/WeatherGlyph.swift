import SwiftUI

// The Lock Screen weather widget's picture (Luke, 2026-12-05): the condition's
// picture fills the circle and the temperature is cut out of it as negative
// space. Each picture says where its solid body is (unit square), so the number
// sits where there's ink — the cloud's belly, the sun's disc. The sun and moon
// are drawn here rather than taken from SF Symbols: the symbols' disc and
// crescent left too little ink for a readable number (checked by rendering,
// scripts/widget-preview/render.swift). Pure SwiftUI, no WidgetKit.

enum GlyphArt {
    case symbol(String)
    case sun, moon, sunHaze, moonHaze
}

struct WeatherGlyphLayout {
    let art: GlyphArt
    let x: CGFloat     // the number's centre, as a fraction of the side
    let y: CGFloat
    let size: CGFloat  // font size, as a fraction of the side
    let width: CGFloat // the widest the number may be (it shrinks to fit)
}

enum WeatherGlyphs {
    static func layout(_ cond: String?, day: Bool) -> WeatherGlyphLayout {
        switch cond {
        case "clear":
            return day ? .init(art: .sun, x: 0.5, y: 0.5, size: 0.24, width: 0.5)
                       : .init(art: .moon, x: 0.42, y: 0.58, size: 0.26, width: 0.56)
        case "partly-cloudy":
            return day ? .init(art: .symbol("cloud.sun.fill"), x: 0.41, y: 0.64, size: 0.24, width: 0.46)
                       : .init(art: .symbol("cloud.moon.fill"), x: 0.42, y: 0.62, size: 0.25, width: 0.5)
        case "rain": return .init(art: .symbol("cloud.rain.fill"), x: 0.5, y: 0.38, size: 0.26, width: 0.62)
        case "heavy-rain": return .init(art: .symbol("cloud.heavyrain.fill"), x: 0.5, y: 0.38, size: 0.26, width: 0.62)
        case "thunderstorm": return .init(art: .symbol("cloud.bolt.rain.fill"), x: 0.5, y: 0.38, size: 0.26, width: 0.62)
        case "snow", "heavy-snow": return .init(art: .symbol("cloud.snow.fill"), x: 0.5, y: 0.38, size: 0.26, width: 0.62)
        case "sleet": return .init(art: .symbol("cloud.sleet.fill"), x: 0.5, y: 0.38, size: 0.26, width: 0.62)
        case "fog": return .init(art: .symbol("cloud.fog.fill"), x: 0.5, y: 0.36, size: 0.26, width: 0.62)
        case "haze":
            return day ? .init(art: .sunHaze, x: 0.5, y: 0.38, size: 0.21, width: 0.44)
                       : .init(art: .moonHaze, x: 0.44, y: 0.42, size: 0.22, width: 0.46)
        default: // cloudy, overcast, wind, unknown
            return .init(art: .symbol("cloud.fill"), x: 0.5, y: 0.56, size: 0.3, width: 0.7)
        }
    }
}

/// A sun: a large disc with short rays (only the upper ones when `topRaysOnly`).
private struct SunShape: Shape {
    var center = CGPoint(x: 0.5, y: 0.5)
    var radius: CGFloat = 0.3
    var topRaysOnly = false

    func path(in rect: CGRect) -> Path {
        let s = min(rect.width, rect.height)
        let c = CGPoint(x: rect.minX + center.x * s, y: rect.minY + center.y * s)
        var p = Path()
        p.addEllipse(in: CGRect(x: c.x - radius * s, y: c.y - radius * s, width: radius * 2 * s, height: radius * 2 * s))
        let inner = (radius + 0.06) * s, outer = (radius + 0.17) * s, w = 0.075 * s
        for i in 0..<8 {
            let a = CGFloat(i) * .pi / 4
            if topRaysOnly && sin(a) > 0.01 { continue } // screen y grows downward
            let mid = CGPoint(x: c.x + cos(a) * (inner + outer) / 2, y: c.y + sin(a) * (inner + outer) / 2)
            let ray = Path(roundedRect: CGRect(x: -w / 2, y: -(outer - inner) / 2, width: w, height: outer - inner), cornerRadius: w / 2)
            p.addPath(ray, transform: CGAffineTransform(rotationAngle: a + .pi / 2).concatenating(CGAffineTransform(translationX: mid.x, y: mid.y)))
        }
        return p
    }
}

/// Two horizontal haze bars along the bottom.
private struct HazeBars: Shape {
    func path(in rect: CGRect) -> Path {
        let s = min(rect.width, rect.height)
        var p = Path()
        let h = 0.085 * s
        p.addRoundedRect(in: CGRect(x: rect.minX + 0.1 * s, y: rect.minY + 0.72 * s, width: 0.8 * s, height: h), cornerSize: CGSize(width: h / 2, height: h / 2))
        p.addRoundedRect(in: CGRect(x: rect.minX + 0.22 * s, y: rect.minY + 0.86 * s, width: 0.56 * s, height: h), cornerSize: CGSize(width: h / 2, height: h / 2))
        return p
    }
}

/// A fat crescent: a large disc with a bite out of its upper right.
private struct MoonArt: View {
    var center = CGPoint(x: 0.5, y: 0.5)
    var radius: CGFloat = 0.44

    var body: some View {
        GeometryReader { g in
            let s = min(g.size.width, g.size.height)
            ZStack {
                Circle()
                    .frame(width: radius * 2 * s, height: radius * 2 * s)
                    .position(x: center.x * s, y: center.y * s)
                Circle()
                    .frame(width: radius * 1.3 * s, height: radius * 1.3 * s)
                    .position(x: (center.x + radius * 0.62) * s, y: (center.y - radius * 0.62) * s)
                    .blendMode(.destinationOut)
            }
            .compositingGroup()
        }
    }
}

private struct ArtView: View {
    let art: GlyphArt

    var body: some View {
        switch art {
        case .symbol(let name):
            Image(systemName: name).resizable().scaledToFit()
        case .sun:
            SunShape()
        case .moon:
            MoonArt()
        case .sunHaze:
            ZStack {
                SunShape(center: CGPoint(x: 0.5, y: 0.4), radius: 0.25, topRaysOnly: true)
                HazeBars()
            }
        case .moonHaze:
            ZStack {
                MoonArt(center: CGPoint(x: 0.5, y: 0.4), radius: 0.33)
                HazeBars()
            }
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
            ArtView(art: layout.art)
                .frame(width: side, height: side)
                .mask {
                    ZStack {
                        Rectangle()
                        Text(text)
                            .font(.system(size: side * layout.size, weight: .heavy, design: .rounded))
                            .lineLimit(1)
                            .minimumScaleFactor(0.4)
                            .frame(width: side * layout.width)
                            .position(x: side * layout.x, y: side * layout.y)
                            .blendMode(.destinationOut)
                    }
                    .compositingGroup()
                }
                .frame(width: g.size.width, height: g.size.height)
        }
    }
}
