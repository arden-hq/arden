import SwiftUI
import UIKit

enum Palette {
    static let paper = Color(.systemBackground)
    static let panel = Color(.secondarySystemBackground)
    static let card = Color(.secondarySystemBackground)
    static let sunken = Color(.tertiarySystemFill)
    static let line = Color(.separator)
    static let edge = Color(.separator).opacity(0.5)
    static let ink = Color.primary
    static let inkSoft = Color(.label).opacity(0.8)
    static let muted = Color.secondary
    static let whisper = Color(.tertiaryLabel)
    static let accent = Color.accentColor
    static let success = Color.green
    static let danger = Color.red
    static let waiting = Color(UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? UIColor(red: 0.878, green: 0.647, blue: 0.282, alpha: 1)
            : UIColor(red: 0.690, green: 0.439, blue: 0.067, alpha: 1)
    })
    static let tint5 = Color.primary.opacity(0.05)
    static let tint8 = Color.primary.opacity(0.08)
}

enum Metrics {
    static let cardRadius: CGFloat = 22
    static var inset: CGFloat {
        let width = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first?.screen.bounds.width ?? roomyWidth
        return width >= roomyWidth ? roomyInset : tightInset
    }
    private static let roomyInset: CGFloat = 20
    private static let tightInset: CGFloat = 16
    private static let roomyWidth: CGFloat = 420
    static let control: CGFloat = 48
    static let fieldLine: CGFloat = 38
    static let roundAction: CGFloat = 34
    static let hair: CGFloat = 2
    static let xs: CGFloat = 4
    static let sm: CGFloat = 6
    static let gap: CGFloat = 8
    static let md: CGFloat = 12
    static let lg: CGFloat = 16
    static let bubbleX: CGFloat = 14
    static let bubbleY: CGFloat = 10
    static let cellX: CGFloat = 10
    static let cellY: CGFloat = 8
    static let pill: CGFloat = 36
    static let hit: CGFloat = 44
    static let smallHit: CGFloat = 28
    static let tile: CGFloat = 48
    static let thumb: CGFloat = 64
    static let leadSlot: CGFloat = 30
    static let spinner: CGFloat = 18
    static let marker: CGFloat = 14
    static let detailMax: CGFloat = 180
    static let column: CGFloat = 300
    static let emptyTop: CGFloat = 80
    static let fieldInset: CGFloat = (control - fieldLine) / 2
    static let roundActionInset: CGFloat = (control - roundAction) / 2
    static let mark: CGFloat = 64
    static let markGap: CGFloat = 12
    static let markGlyph: CGFloat = 13
    static let markSlot: CGFloat = 22
    static let dot: CGFloat = 8
    static let orb: CGFloat = 44
    static let radiusS: CGFloat = 12
    static let radiusM: CGFloat = 16
    static let radiusL: CGFloat = 20
    static let radiusXL: CGFloat = 28
    static let stroke: CGFloat = 1
    static let glyph: CGFloat = 44
    nonisolated static let minColumn: CGFloat = 60
    static var toggleOptical: CGFloat { UIFontMetrics(forTextStyle: .footnote).scaledValue(for: 3) }
    static let pairingSheet: CGFloat = 540
    static let seenSlack: CGFloat = 40
    static let orbCanvas: CGFloat = 1.4
    static let slideInset: CGFloat = 4
    static let slideKnobRatio: CGFloat = 1.7
    static let slideCommit: CGFloat = 0.85
    static let slideFlickShare: CGFloat = 0.4
    static let slideFlickVelocity: CGFloat = 800
    static let slideResistance: CGFloat = 0.2
    static let slideStretch: CGFloat = 16
    static let photoPreview: CGFloat = 160
    static let lookOrb: CGFloat = 96
    static let swatch: CGFloat = 36
    static let swatchRing: CGFloat = 2
    static let swatchGap: CGFloat = 3
    static let swatchHalo: CGFloat = swatchRing + swatchGap
}

extension Space {
    static let lead: CGFloat = 3
    static let letterLead: CGFloat = 5
}

extension VerticalAlignment {
    private enum CapCentreID: AlignmentID {
        static func defaultValue(in dimensions: ViewDimensions) -> CGFloat { dimensions[VerticalAlignment.center] }
    }

    static let capCentre = VerticalAlignment(CapCentreID.self)
}

extension View {
    func capCentred(_ style: UIFont.TextStyle) -> some View {
        alignmentGuide(.capCentre) { dimensions in
            let scale = UITraitCollection.current.displayScale
            return ((dimensions[.firstTextBaseline] - UIFont.preferredFont(forTextStyle: style).capHeight / 2) * scale).rounded() / scale
        }
    }
}

struct RowMark: View {
    let symbol: String

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: Metrics.markGlyph))
            .frame(width: Metrics.markSlot)
    }
}

struct ControlButtonStyle: ButtonStyle {
    var prominent = false

    func makeBody(configuration: Configuration) -> some View {
        ControlButtonBody(configuration: configuration, prominent: prominent)
    }

    struct ControlButtonBody: View {
        let configuration: Configuration
        let prominent: Bool
        @Environment(\.isEnabled) private var isEnabled

        var body: some View {
            let label = configuration.label
                .font(.body)
                .multilineTextAlignment(.center)
                .foregroundStyle(prominent ? Color.white : Color.primary)
                .padding(.horizontal, Metrics.lg)
                .frame(maxWidth: .infinity, minHeight: Metrics.control)
                .opacity(configuration.isPressed ? 0.6 : 1)
                .opacity(isEnabled ? 1 : 0.4)
                .contentShape(.capsule)
            if prominent {
                label.background { Capsule().fill(Color.accentColor) }
            } else {
                label.glassEffect(.regular, in: .capsule)
            }
        }
    }
}

extension ButtonStyle where Self == ControlButtonStyle {
    static var control: ControlButtonStyle { ControlButtonStyle() }
    static var controlProminent: ControlButtonStyle { ControlButtonStyle(prominent: true) }
}

struct StatusDot: View {
    var color: Color = Palette.waiting

    var body: some View {
        Circle().fill(color).frame(width: Metrics.dot, height: Metrics.dot)
    }
}

struct RoundAction: View {
    let title: String
    let symbol: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.footnote.weight(.bold))
                .foregroundStyle(Color(.systemBackground))
                .frame(width: Metrics.roundAction, height: Metrics.roundAction)
                .background(Color(.label), in: .circle)
                .frame(height: Metrics.fieldLine)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
    }
}

extension View {
    func sheetGround(grouped: Bool = false) -> some View {
        presentationBackground(grouped ? Color(.systemGroupedBackground) : Color(.systemBackground))
    }

    func bubbleBackground(cornerRadius: CGFloat) -> some View { modifier(BubbleBackground(cornerRadius: cornerRadius)) }
}

private struct BubbleBackground: ViewModifier {
    let cornerRadius: CGFloat

    func body(content: Content) -> some View {
        content.background(Color(.secondarySystemFill), in: .rect(cornerRadius: cornerRadius))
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
