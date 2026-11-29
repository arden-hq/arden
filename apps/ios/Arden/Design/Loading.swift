import SwiftUI

struct LoadingSlot<Content: View>: View {
    let loading: Bool
    let label: String
    @ViewBuilder let content: Content

    @State private var shownAt: Date?
    @State private var holding: Bool

    private static var delay: Duration { .milliseconds(300) }
    private static var minVisible: TimeInterval { 0.2 }

    init(loading: Bool, label: String, @ViewBuilder content: () -> Content) {
        self.loading = loading
        self.label = label
        self.content = content()
        _holding = State(initialValue: loading)
    }

    var body: some View {
        ZStack {
            if !holding {
                content.transition(.opacity)
            }
            if shownAt != nil {
                LoadingMark(label: label)
                    .frame(maxWidth: .infinity)
                    .containerRelativeFrame(.vertical)
                    .transition(.asymmetric(insertion: .opacity, removal: .opacity.animation(Motion.exit)))
            }
        }
        .task(id: loading) {
            if loading {
                holding = true
                guard shownAt == nil else { return }
                try? await Task.sleep(for: Self.delay)
                guard !Task.isCancelled else { return }
                withAnimation(Motion.swap) { shownAt = .now }
            } else if let shownAt {
                let left = Self.minVisible - Date.now.timeIntervalSince(shownAt)
                if left > 0 { try? await Task.sleep(for: .seconds(left)) }
                guard !Task.isCancelled else { return }
                withAnimation(Motion.swap) {
                    self.shownAt = nil
                    holding = false
                }
            } else {
                holding = false
            }
        }
    }
}

struct LoadingMark: View {
    let label: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: Metrics.gap) {
            if reduceMotion {
                mark(opacity: 0.8)
            } else {
                TimelineView(.animation(minimumInterval: 1.0 / 30)) { context in
                    let t = context.date.timeIntervalSinceReferenceDate / 1.6
                    mark(opacity: 0.5 + 0.4 * (0.5 + 0.5 * sin(t * 2 * .pi)))
                }
            }
            Text(label)
                .font(.subheadline)
                .foregroundStyle(Palette.muted)
        }
        .accessibilityElement(children: .combine)
    }

    private func mark(opacity: Double) -> some View {
        Image("ArdenMark")
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .frame(width: Metrics.spinner, height: Metrics.spinner)
            .foregroundStyle(Palette.inkSoft)
            .opacity(opacity)
    }
}
