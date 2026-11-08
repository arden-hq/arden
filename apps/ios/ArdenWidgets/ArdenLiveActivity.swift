import ActivityKit
import ArdenKit
import SwiftUI
import WidgetKit

struct ArdenLiveActivity: Widget {
    private let accent = Color(red: 0.788, green: 0.776, blue: 1.0)

    var body: some WidgetConfiguration {
        ActivityConfiguration(for: ArdenActivityAttributes.self) { context in
            LockScreenCard(state: context.state, accent: accent)
                .activityBackgroundTint(Color.black.opacity(0.45))
                .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Mark().padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Counts(state: context.state, accent: accent)
                        .font(.subheadline.weight(.semibold))
                        .padding(.trailing, 4)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.state.line)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(.white.opacity(0.75))
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 4)
                }
            } compactLeading: {
                Mark()
            } compactTrailing: {
                Text(context.state.needsYou > 0 ? "\(context.state.needsYou)" : "\(context.state.working)")
                    .font(.subheadline.weight(.semibold))
                    .monospacedDigit()
                    .foregroundStyle(context.state.needsYou > 0 ? accent : .white)
            } minimal: {
                if context.state.needsYou > 0 {
                    Text("\(context.state.needsYou)")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(accent)
                } else {
                    Image("ArdenMark").resizable().scaledToFit().foregroundStyle(.white).frame(width: 16, height: 16)
                }
            }
            .keylineTint(accent)
        }
    }
}

private struct LockScreenCard: View {
    let state: ArdenActivityAttributes.ContentState
    let accent: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                Mark()
                Text("Arden").font(.subheadline.weight(.semibold))
            }
            Counts(state: state, accent: accent)
                .font(.subheadline.weight(.medium))
            Text(state.line)
                .font(.footnote)
                .foregroundStyle(.white.opacity(0.65))
                .lineLimit(1)
        }
        .foregroundStyle(.white)
        .padding(16)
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
            .padding(5)
            .frame(width: 26, height: 26)
            .background(Color.white.opacity(0.14), in: .rect(cornerRadius: 7))
    }
}
