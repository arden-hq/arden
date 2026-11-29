import Foundation

struct SpaceLook: Equatable, Sendable, Codable {
    enum Colour: String, Equatable, Sendable, Codable, CaseIterable {
        case peach, butter, mint, aqua, sky, lavender, orchid, mono
    }

    enum Medium: String, Equatable, Sendable, Codable, CaseIterable {
        case pool, swell

        var slot: Double { self == .pool ? 0 : 1 }
    }

    var colour: Colour?
    var medium: Medium
    var zoom: Double
    var aberration: Double
    var focus: Double

    static let standard = SpaceLook(colour: nil, medium: .pool, zoom: 0.42, aberration: 0.27, focus: 0.42)

    struct Lens: Equatable, Sendable {
        var zoom: Double
        var split: Double
        var sharp: Double
    }

    var lens: Lens {
        func split(_ aberration: Double) -> Double { 0.15 + 8 * pow(aberration, 1.6) }
        return Lens(
            zoom: pow(3.4, zoom - Self.standard.zoom),
            split: split(aberration) / split(Self.standard.aberration),
            sharp: 8 + 12 * (focus - Self.standard.focus)
        )
    }

    init(colour: Colour?, medium: Medium, zoom: Double, aberration: Double, focus: Double) {
        self.colour = colour
        self.medium = medium
        self.zoom = zoom
        self.aberration = aberration
        self.focus = focus
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let base = Self.standard
        colour = (try? c.decodeIfPresent(String.self, forKey: .colour)).flatMap(Colour.init(rawValue:))
        medium = (try? c.decodeIfPresent(String.self, forKey: .medium)).flatMap(Medium.init(rawValue:)) ?? base.medium
        zoom = (try? c.decodeIfPresent(Double.self, forKey: .zoom)) ?? base.zoom
        aberration = (try? c.decodeIfPresent(Double.self, forKey: .aberration)) ?? base.aberration
        focus = (try? c.decodeIfPresent(Double.self, forKey: .focus)) ?? base.focus
    }

    enum CodingKeys: String, CodingKey { case colour, medium, zoom, aberration, focus }
}

enum OrbPalette {
    typealias Rgb = SIMD3<Double>

    struct Pair: Equatable {
        let dark: Rgb
        let light: Rgb
    }

    private static func rgb(_ hex: UInt32) -> Rgb {
        Rgb(Double((hex >> 16) & 0xFF), Double((hex >> 8) & 0xFF), Double(hex & 0xFF)) / 255
    }

    private static func pair(_ dark: UInt32, _ light: UInt32) -> Pair { Pair(dark: rgb(dark), light: rgb(light)) }

    private static let hues: [Pair] = [
        pair(0xFFD6A5, 0xEEBC94),
        pair(0xFCEFA6, 0xD3C17E),
        pair(0xBDEFC8, 0x86C79A),
        pair(0xA9E7EA, 0x77C2C8),
        pair(0xB5D2FF, 0x89AEEC),
        pair(0xCDC0FF, 0xA794EA),
        pair(0xF2C8F2, 0xD298D3),
    ]

    static func pair(_ colour: SpaceLook.Colour) -> Pair {
        switch colour {
        case .peach: hues[0]
        case .butter: hues[1]
        case .mint: hues[2]
        case .aqua: hues[3]
        case .sky: hues[4]
        case .lavender: hues[5]
        case .orchid: hues[6]
        case .mono: pair(0xFFFFFF, 0x1E1E21)
        }
    }

    static let stoppedGrey = Pair(dark: Rgb(0.8, 0.8, 0.82), light: Rgb(0.62, 0.62, 0.64))

    static func keySeed(_ key: String) -> UInt32 {
        var hash: UInt32 = 2_166_136_261
        for scalar in key.unicodeScalars { hash = (hash ^ scalar.value) &* 16_777_619 }
        return hash
    }

    @MainActor private static var assigned: [String: Int] = [:]

    @MainActor static func hue(_ key: String) -> Pair {
        if let known = assigned[key] { return hues[known] }
        let used = Set(assigned.values)
        var index = Int(keySeed("\(key)#hue") % UInt32(hues.count))
        for step in 0..<hues.count where !used.contains((index + step) % hues.count) {
            index = (index + step) % hues.count
            break
        }
        assigned[key] = index
        return hues[index]
    }

    @MainActor static func assign(_ keys: [String]) {
        for key in keys { _ = hue(key) }
    }
}
