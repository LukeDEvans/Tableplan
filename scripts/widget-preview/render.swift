// Renders the Lock Screen weather glyphs (ios/App/LivWidget/WeatherGlyph.swift) to
// PNGs on a Mac, so their layout can be checked without a phone:
//   swiftc -parse-as-library ios/App/LivWidget/WeatherGlyph.swift scripts/widget-preview/render.swift -o /tmp/render && /tmp/render out
import SwiftUI
import AppKit

@main
struct Render {
    @MainActor static func main() {
        let dir = CommandLine.arguments.dropFirst().first ?? "out"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let conds: [(String?, Bool)] = [
            ("clear", true), ("clear", false), ("partly-cloudy", true), ("partly-cloudy", false),
            ("cloudy", true), ("rain", true), ("heavy-rain", true), ("thunderstorm", true),
            ("snow", true), ("sleet", true), ("fog", true), ("haze", true), ("haze", false)
        ]
        let temps = ["34°", "-12°", "104°"]
        let sheet = VStack(spacing: 6) {
            ForEach(Array(conds.enumerated()), id: \.offset) { _, c in
                HStack(spacing: 6) {
                    Text("\(c.0 ?? "none") \(c.1 ? "day" : "night")").font(.system(size: 9)).frame(width: 90, alignment: .leading).foregroundStyle(.black)
                    ForEach(temps, id: \.self) { t in
                        ZStack {
                            Circle().fill(Color(white: 0.3))
                            WeatherGlyph(cond: c.0, day: c.1, text: t).foregroundStyle(.white).padding(3)
                        }
                        .frame(width: 72, height: 72)
                    }
                }
            }
        }
        .padding(8)
        .background(Color.white)
        let r = ImageRenderer(content: sheet)
        r.scale = 2
        guard let cg = r.cgImage else { print("render failed"); return }
        let rep = NSBitmapImageRep(cgImage: cg)
        try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "\(dir)/weather-glyphs.png"))
        print("wrote \(dir)/weather-glyphs.png")
    }
}
