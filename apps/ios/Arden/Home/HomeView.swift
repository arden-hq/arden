import SwiftUI

struct HomeView: View {
    @EnvironmentObject private var model: AppModel
    @State private var path: [Destination] = []
    @State private var showingSettings = false
    @State private var reviewing: Approval?

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                LoadingSlot(loading: !model.homeLoaded && model.waitingOnMac, label: "Loading Home…") {
                    if model.homeLoaded { content }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, Metrics.gutter)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .background(Palette.paper)
            .navigationTitle("Home")
            .toolbar(path.isEmpty ? .visible : .hidden, for: .tabBar)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Settings", systemImage: "gearshape") { showingSettings = true }
                }
            }
            .refreshable { await model.refresh() }
            .navigationDestination(for: Destination.self) { destination in
                DestinationView(destination: destination)
            }
            .sheet(item: $reviewing) { approval in
                ApprovalSheet(approval: approval)
            }
            .sheet(isPresented: $showingSettings) {
                SettingsView()
            }
        }
        .ardenLinks($path)
        .task(id: model.opening) {
            guard let destination = model.opening else { return }
            model.opening = nil
            path = [destination]
        }
    }

    private var content: some View {
                VStack(alignment: .leading, spacing: 28) {
                    if !model.home.asks.isEmpty {
                        VStack(spacing: 10) {
                            ForEach(model.home.asks) { ask in
                                AskCard(ask: ask, review: { reviewing = $0 })
                                    .transition(.asymmetric(insertion: .arriving, removal: .opacity.combined(with: .scale(scale: 0.97))))
                            }
                        }
                    }
                    if let letter = model.home.letter {
                        LetterView(letter: letter, nextAt: model.home.nextLetterAt)
                    } else if model.home.asks.isEmpty, let nextAt = model.home.nextLetterAt {
                        Text("The first letter comes at \(RelativeTime.clock(nextAt)).")
                            .font(.body)
                            .foregroundStyle(Palette.muted)
                            .padding(.horizontal, 4)
                            .padding(.top, 4)
                    }
                    let listed = model.outbox.filter { $0.listedText != nil }
                    if !listed.isEmpty {
                        OutboxList(items: listed)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .animation(Motion.layout, value: model.home.asks.map(\.id))
    }
}

struct DestinationView: View {
    @EnvironmentObject private var model: AppModel
    let destination: Destination
    @State private var spaceConversation: String?
    @State private var failed = false

    var body: some View {
        switch destination {
        case .session(let id):
            ConversationView(model: model.conversation(id))
        case .space(let id):
            if let sessionId = spaceConversation ?? model.spaces.spaces.first(where: { $0.id == id })?.conversationId {
                ConversationView(model: model.conversation(sessionId))
            } else if failed {
                ContentUnavailableView("Couldn't open this Space", systemImage: "square.grid.2x2", description: Text("Go back and try again."))
            } else {
                LoadingSlot(loading: true, label: "Opening the Space…") { EmptyView() }
                    .background(Palette.paper)
                    .task {
                        do { spaceConversation = try await model.openSpace(id) } catch { failed = true }
                    }
            }
        case .web(let url):
            ContentUnavailableView {
                Label(url.host() ?? "Link", systemImage: "safari")
            } actions: {
                Link("Open in Safari", destination: url)
            }
        }
    }
}

extension Destination {
    init?(url: URL) {
        guard url.scheme == "arden", let host = url.host() else { return nil }
        let id = url.lastPathComponent
        switch host {
        case "session": self = .session(id: id)
        case "space": self = .space(id: id)
        default: return nil
        }
    }

    var url: URL {
        switch self {
        case .session(let id): URL(string: "arden://session/\(id)")!
        case .space(let id): URL(string: "arden://space/\(id)")!
        case .web(let url): url
        }
    }
}

struct LetterView: View {
    let letter: Letter
    let nextAt: Date?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text(dayLabel)
                Spacer()
                if let nextAt { Text("Next at \(RelativeTime.clock(nextAt))") }
            }
            .font(.footnote)
            .foregroundStyle(Palette.muted)

            ForEach(Array(letter.paragraphs.enumerated()), id: \.offset) { _, paragraph in
                Text(linked: attributed(paragraph))
                    .font(.body)
                    .lineSpacing(5)
                    .foregroundStyle(Palette.inkSoft)
                    .tint(Palette.ink)
            }

            Text("Written at \(RelativeTime.clock(letter.writtenAt))")
                .font(.footnote)
                .monospacedDigit()
                .foregroundStyle(Palette.muted)
        }
        .padding(.horizontal, 4)
    }

    private var dayLabel: String {
        Calendar.current.isDateInToday(letter.writtenAt)
            ? "Today"
            : letter.writtenAt.formatted(.dateTime.weekday(.wide))
    }

    private func attributed(_ paragraph: [Letter.Segment]) -> AttributedString {
        var result = AttributedString()
        for segment in paragraph {
            var piece = AttributedString(segment.text)
            if let destination = segment.destination {
                piece.link = destination.url
                piece.foregroundColor = Palette.ink
                piece.underlineStyle = Text.LineStyle(pattern: .solid, color: Palette.whisper.opacity(0.5))
            }
            result += piece
        }
        return result
    }
}

struct OutboxList: View {
    let items: [OutboxItem]

    var body: some View {
        VStack(spacing: 0) {
            ForEach(items) { item in
                HStack(spacing: 12) {
                    StateRing(kind: .idle)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(item.listedText ?? "").lineLimit(1)
                        Text("Sends when the Mac wakes")
                            .font(.footnote)
                            .foregroundStyle(Palette.muted)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                if item.id != items.last?.id { Divider().overlay(Palette.line).padding(.leading, 44) }
            }
        }
        .cardBackground()
    }
}
