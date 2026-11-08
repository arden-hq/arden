import SwiftUI

struct SpacesView: View {
    @EnvironmentObject private var model: AppModel
    @State private var path: [Destination] = []
    @State private var startingChat = false

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                LoadingSlot(loading: !model.spacesLoaded && model.waitingOnMac, label: "Loading Spaces…") {
                    if model.spacesLoaded { content }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, Metrics.gutter)
                .padding(.bottom, 24)
            }
            .background(Palette.paper)
            .navigationTitle("Spaces")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("New chat", systemImage: "square.and.pencil") { startingChat = true }
                }
            }
            .sheet(isPresented: $startingChat) {
                CaptureSheet(mode: .chat(started: { path.append(.session(id: $0)) }))
            }
            .toolbar(path.isEmpty ? .visible : .hidden, for: .tabBar)
            .refreshable { await model.refresh() }
            .navigationDestination(for: Destination.self) { destination in
                DestinationView(destination: destination)
            }
        }
        .ardenLinks($path)
    }

    @ViewBuilder private var content: some View {
        if model.spaces.spaces.isEmpty && model.spaces.loose.isEmpty {
            Text("No Spaces or chats yet.")
                .font(.body)
                .foregroundStyle(Palette.muted)
                .padding(.horizontal, 4)
                .padding(.top, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
        } else {
                VStack(alignment: .leading, spacing: 8) {
                    if !model.spaces.spaces.isEmpty {
                    RowGroup {
                        ForEach(model.spaces.spaces) { space in
                            NavigationLink(value: Destination.space(id: space.id)) {
                                SpaceRow(space: space)
                            }
                            .buttonStyle(RowStyle())
                            if space.id != model.spaces.spaces.last?.id { RowDivider(inset: 60) }
                        }
                    }
                    }

                    if !model.spaces.loose.isEmpty {
                        Text("Not in a Space")
                            .font(.footnote)
                            .foregroundStyle(Palette.muted)
                            .padding(.horizontal, 4)
                            .padding(.top, model.spaces.spaces.isEmpty ? 4 : 18)
                        RowGroup {
                            ForEach(model.spaces.loose) { chat in
                                NavigationLink(value: Destination.session(id: chat.id)) {
                                    LooseChatRow(chat: chat)
                                }
                                .buttonStyle(RowStyle())
                                if chat.id != model.spaces.loose.last?.id { RowDivider(inset: 44) }
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

struct SpaceRow: View {
    let space: SpaceSummary

    var body: some View {
        HStack(spacing: 12) {
            SpaceMark(name: space.name, state: space.state)
            VStack(alignment: .leading, spacing: 2) {
                Text(space.name)
                    .fontWeight(.medium)
                    .foregroundStyle(Palette.ink)
                if case .asks(let text) = space.state {
                    Text(text)
                        .font(.footnote)
                        .lineLimit(1)
                        .foregroundStyle(Palette.inkSoft)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(minHeight: 60)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}

struct SpaceMark: View {
    let name: String
    let state: SpaceSummary.State

    var body: some View {
        Text(String(name.prefix(1)))
            .font(.subheadline.weight(.medium))
            .foregroundStyle(Palette.inkSoft)
            .frame(width: 32, height: 32)
            .background(Palette.sunken, in: .rect(cornerRadius: 10))
            .overlay(alignment: .topTrailing) {
                if let dot {
                    Circle()
                        .fill(dot)
                        .frame(width: 10, height: 10)
                        .overlay { Circle().strokeBorder(Palette.card, lineWidth: 2) }
                        .offset(x: 3, y: -3)
                }
            }
    }

    private var dot: Color? {
        switch state {
        case .working: Palette.accent
        case .asks: Palette.ink
        case .quiet: nil
        }
    }
}

struct LooseChatRow: View {
    let chat: LooseChat

    var body: some View {
        HStack(spacing: 12) {
            StateRing(kind: chat.working == true ? .working : chat.unread ? .unread : .idle)
            Text(chat.title)
                .foregroundStyle(Palette.ink)
                .lineLimit(1)
            Spacer(minLength: 8)
            Text(RelativeTime.short(chat.updatedAt))
                .font(.footnote)
                .foregroundStyle(Palette.whisper)
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 52)
        .contentShape(.rect)
    }
}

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

struct RowGroup<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 0) { content }
            .cardBackground()
            .clipShape(.rect(cornerRadius: Metrics.cardRadius))
    }
}

struct RowDivider: View {
    let inset: CGFloat

    var body: some View {
        Rectangle()
            .fill(Palette.line)
            .frame(height: 1)
            .padding(.leading, inset)
    }
}

struct RowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? Palette.tint5 : .clear)
    }
}
