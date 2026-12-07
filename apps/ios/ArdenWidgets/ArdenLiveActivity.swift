import ActivityKit
import ArdenKit
import SwiftUI
import WidgetKit

struct ArdenLiveActivity: Widget {
    private let accent = Color(red: 0.878, green: 0.647, blue: 0.282)

    var body: some WidgetConfiguration {
        ActivityConfiguration(for: ArdenActivityAttributes.self) { context in
            LockScreenCard(state: context.state, isStale: context.isStale, accent: accent)
                .activityBackgroundTint(Color.black.opacity(0.45))
                .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Mark().padding(.leading, WidgetMetrics.xs)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    if !context.isStale {
                        Counts(state: context.state, accent: accent)
                            .font(.subheadline.weight(.semibold))
                            .padding(.trailing, WidgetMetrics.xs)
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.isStale ? "Open Arden to refresh" : context.state.line)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.white.opacity(0.75))
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, WidgetMetrics.xs)
                }
            } compactLeading: {
                Mark()
            } compactTrailing: {
                if context.isStale {
                    Image(systemName: "arrow.clockwise")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.white.opacity(0.75))
                } else {
                    Text(context.state.needsYou > 0 ? "\(context.state.needsYou)" : "\(context.state.working)")
                        .font(.subheadline.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(context.state.needsYou > 0 ? accent : .white)
                }
            } minimal: {
                if !context.isStale && context.state.needsYou > 0 {
                    Text("\(context.state.needsYou)")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(accent)
                } else {
                    Image("ArdenMark").resizable().scaledToFit().foregroundStyle(.white).frame(width: WidgetMetrics.islandMark, height: WidgetMetrics.islandMark)
                }
            }
            .keylineTint(accent)
        }
    }
}

private struct LockScreenCard: View {
    let state: ArdenActivityAttributes.ContentState
    let isStale: Bool
    let accent: Color

    var body: some View {
        VStack(alignment: .leading, spacing: WidgetMetrics.gap) {
            HStack(spacing: WidgetMetrics.md) {
                Mark()
                Text("Arden").font(.subheadline.weight(.semibold))
            }
            if isStale {
                Text("Open Arden to refresh")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(.white.opacity(0.75))
            } else {
                Counts(state: state, accent: accent)
                    .font(.subheadline.weight(.medium))
                Text(state.line)
                    .font(.footnote)
                    .foregroundStyle(.white.opacity(0.65))
                    .lineLimit(1)
            }
        }
        .foregroundStyle(.white)
        .padding(WidgetMetrics.lg)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct Counts: View {
    let state: ArdenActivityAttributes.ContentState
    let accent: Color

    var body: some View {
        line
            .monospacedDigit()
            .lineLimit(1)
    }

    private var line: Text {
        let asking = Text("\(state.needsYou) asking").foregroundStyle(accent)
        let working = Text("\(state.working) working")
        switch (state.needsYou > 0, state.working > 0) {
        case (true, true): return asking + Text(", ") + working
        case (true, false): return asking
        case (false, true): return working
        case (false, false): return Text("")
        }
    }
}

private struct Mark: View {
    var body: some View {
        Image("ArdenMark")
            .resizable()
            .scaledToFit()
            .foregroundStyle(.white)
            .padding(WidgetMetrics.badgeInset)
            .frame(width: WidgetMetrics.badge, height: WidgetMetrics.badge)
            .background(Color.white.opacity(0.14), in: .rect(cornerRadius: WidgetMetrics.badgeRadius))
    }
}
