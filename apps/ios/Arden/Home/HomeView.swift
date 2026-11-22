import ArdenKit
import SwiftUI

struct HomeView: View {
    @EnvironmentObject private var model: AppModel
    @State private var reviewing: Ask?

    var body: some View {
        List {
            if model.homeLoaded { content }
        }
        .listStyle(.insetGrouped)
        .scrollFade()
        .background(Color(.systemGroupedBackground), ignoresSafeAreaEdges: .all)
        .overlay {
            LoadingSlot(loading: !model.homeLoaded && model.waitingOnMac, label: "Loading Arden…") { EmptyView() }
        }
        .navigationTitle("Arden")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await model.refresh() }
        .sheet(item: $reviewing) { ask in
            if case .approval(let approval) = ask { ApprovalSheet(approval: approval) }
        }
    }

    @ViewBuilder private var content: some View {
        ForEach(model.home.asks) { ask in
            Section {
                AskCard(ask: ask, review: { reviewing = .approval($0) })
                    .hidesRowSeparators()
            }
        }
        if let letter = model.home.letter {
            Section {
                LetterView(letter: letter, nextAt: model.home.nextLetterAt)
                    .hidesRowSeparators()
            }
        } else if model.home.asks.isEmpty, let nextAt = model.home.nextLetterAt {
            Section {
                Text("The first letter comes at \(RelativeTime.clock(nextAt)).")
                    .foregroundStyle(.secondary)
                    .hidesRowSeparators()
            }
        }
        let listed = model.outbox.filter { $0.listedText != nil }
        if !listed.isEmpty {
            Section("Sends when the Mac wakes") {
                ForEach(listed) { item in
                    Label(item.listedText ?? "", systemImage: "clock")
                        .lineLimit(2)
                        .hidesRowSeparators()
                }
            }
        }
    }
}

struct DestinationView: View {
    @EnvironmentObject private var model: AppModel
    let destination: Destination
    @State private var spaceConversation: String?
    @State private var failed = false

    var body: some View {
        switch destination {
        case .home:
            HomeView()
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
        case "home": self = .home
        case "space": self = .space(id: id)
        default: return nil
        }
    }

    var url: URL {
        switch self {
        case .session(let id): URL(string: "arden://session/\(id)")!
        case .home: URL(string: "arden://home")!
        case .space(let id): URL(string: "arden://space/\(id)")!
        case .web(let url): url
        }
    }
}

struct LetterView: View {
    let letter: Letter
    let nextAt: Date?

    var body: some View {
        VStack(alignment: .leading, spacing: Space.block) {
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
                    .lineSpacing(Space.letterLead)
                    .foregroundStyle(Palette.inkSoft)
                    .tint(Palette.ink)
            }

            Text("Written at \(RelativeTime.clock(letter.writtenAt))")
                .font(.footnote)
                .monospacedDigit()
                .foregroundStyle(Palette.muted)
        }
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
