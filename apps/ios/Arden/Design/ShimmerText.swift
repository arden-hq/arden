import SwiftUI

struct ShimmerText: View {
    let text: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if reduceMotion {
            Text(text).foregroundStyle(Palette.muted)
        } else {
            TimelineView(.animation(minimumInterval: 1.0 / 30)) { context in
                let phase = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.8) / 1.8
                let center = phase * 1.6 - 0.3
                let clamp = { (x: Double) in min(1, max(0, x)) }
                Text(text)
                    .foregroundStyle(
                        LinearGradient(
                            stops: [
                                .init(color: Palette.muted, location: 0),
                                .init(color: Palette.muted, location: clamp(center - 0.15)),
                                .init(color: Palette.ink, location: clamp(center)),
                                .init(color: Palette.muted, location: clamp(center + 0.15)),
                                .init(color: Palette.muted, location: 1),
                            ],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                    )
            }
        }
    }
}
