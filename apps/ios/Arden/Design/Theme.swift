import SwiftUI
import UIKit

enum Palette {
    static let paper = Color("Paper")
    static let panel = Color("Panel")
    static let card = Color("Card")
    static let sunken = Color("Sunken")
    static let line = Color("Line")
    static let edge = Color("Edge")
    static let ink = Color("Ink")
    static let inkSoft = Color("InkSoft")
    static let muted = Color("Muted")
    static let whisper = Color("Whisper")
    static let accent = Color("Accent")
    static let success = Color("Success")
    static let danger = Color("Danger")
    static let tint5 = Color("Ink").opacity(0.05)
    static let tint8 = Color("Ink").opacity(0.08)
}

extension Font {
    static func display(_ style: Font.TextStyle) -> Font {
        .system(style, design: .serif)
    }
}

enum Metrics {
    static let cardRadius: CGFloat = 22
    static let gutter: CGFloat = 16
}

enum Appearance {
    static func apply() {
        let size = UIFont.preferredFont(forTextStyle: .largeTitle).pointSize
        let base = UIFont.systemFont(ofSize: size, weight: .regular)
        let serif = base.fontDescriptor.withDesign(.serif).map { UIFont(descriptor: $0, size: size) } ?? base
        let metrics = UIFontMetrics(forTextStyle: .largeTitle)
        UINavigationBar.appearance().largeTitleTextAttributes = [.font: metrics.scaledFont(for: serif)]
    }
}

struct CardBackground: ViewModifier {
    func body(content: Content) -> some View {
        content
            .background(Palette.card, in: .rect(cornerRadius: Metrics.cardRadius))
            .overlay {
                RoundedRectangle(cornerRadius: Metrics.cardRadius)
                    .strokeBorder(Palette.edge, lineWidth: 1)
            }
    }
}

extension View {
    func cardBackground() -> some View { modifier(CardBackground()) }

    func bubbleBackground(cornerRadius: CGFloat) -> some View { modifier(BubbleBackground(cornerRadius: cornerRadius)) }
}

private struct BubbleBackground: ViewModifier {
    let cornerRadius: CGFloat
    @Environment(\.colorScheme) private var scheme

    func body(content: Content) -> some View {
        content
            .background(Palette.card, in: .rect(cornerRadius: cornerRadius))
            .overlay {
                RoundedRectangle(cornerRadius: cornerRadius)
                    .strokeBorder(scheme == .dark ? Color.white.opacity(0.06) : Color.black.opacity(0.06), lineWidth: 1)
            }
            .shadow(color: .black.opacity(scheme == .dark ? 0.18 : 0.06), radius: 1.5, y: 1.5)
    }
}

enum RelativeTime {
    static func short(_ date: Date, now: Date = .now) -> String {
        let seconds = now.timeIntervalSince(date)
        if seconds < 60 { return "now" }
        if seconds < 3600 { return "\(Int(seconds / 60))m" }
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return "\(Int(seconds / 3600))h" }
        if calendar.isDateInYesterday(date) { return "Yest." }
        if seconds < 6 * 86400 { return date.formatted(.dateTime.weekday(.abbreviated)) }
        return date.formatted(.dateTime.day().month(.abbreviated))
    }

    static func clock(_ date: Date) -> String {
        date.formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits))
    }

    static func duration(_ seconds: Int) -> String {
        if seconds < 60 { return "\(seconds)s" }
        if seconds < 3600 { return "\(seconds / 60)m \(seconds % 60)s" }
        return "\(seconds / 3600)h \((seconds % 3600) / 60)m"
    }
}
