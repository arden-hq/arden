import ArdenKit
import SwiftUI

struct SpacesView: View {
    @EnvironmentObject private var model: AppModel
    @State private var path: [Destination] = []
    @State private var showingSettings = false
    @State private var lookSpace: SpaceSummary?
    @State private var search = ""
    @State private var spaceChats: [String: [ChatRef]] = [:]

    private var query: String { search.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var spaces: [SpaceSummary] {
        query.isEmpty ? model.spaces.spaces : model.spaces.spaces.filter { $0.name.localizedCaseInsensitiveContains(query) }
    }

    private var chats: [LooseChat] {
        query.isEmpty ? [] : model.spaces.loose.filter { $0.title.localizedCaseInsensitiveContains(query) }
    }

    private var showsArden: Bool { query.isEmpty || "Arden".localizedCaseInsensitiveContains(query) }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if showsArden { ardenRow }
                ForEach(spaces) { space in
                    Button { path.append(.space(id: space.id)) } label: { SpaceRow(space: space) }
                        .hidesRowSeparators()
                        .contextMenu {
                            ForEach(spaceChats[space.id] ?? []) { chat in
                                Button(chat.title, systemImage: "bubble.left") { path.append(.session(id: chat.id)) }
                            }
                            Button("Change Look", systemImage: "paintpalette") { lookSpace = space }
                        }
                }
                if !chats.isEmpty {
                    Section("Chats") {
                        ForEach(chats) { chat in
                            Button { path.append(.session(id: chat.id)) } label: {
                                HStack(alignment: .capCentre) {
                                    Text(chat.title).lineLimit(1).capCentred(.body)
                                    Spacer(minLength: Metrics.gap)
                                    Text(RelativeTime.short(chat.updatedAt)).font(.subheadline).foregroundStyle(.secondary).capCentred(.subheadline)
                                }
                            }
                            .hidesRowSeparators()
                        }
                    }
                }
            }
            .listStyle(.plain)
            .scrollFade()
            .overlay {
                if model.spacesLoaded, spaces.isEmpty, chats.isEmpty, !query.isEmpty {
                    ContentUnavailableView.search(text: query)
                } else if model.spacesLoaded, model.spaces.spaces.isEmpty, model.spaces.loose.isEmpty, query.isEmpty {
                    ContentUnavailableView("No Spaces yet", systemImage: "square.grid.2x2", description: Text("Tell Arden what you want done."))
                }
                LoadingSlot(loading: !model.spacesLoaded && model.waitingOnMac, label: "Loading Spaces…") { EmptyView() }
            }
            .navigationTitle("Spaces")
            .navigationBarTitleDisplayMode(.large)
            .safeAreaInset(edge: .bottom, spacing: 0) { CaptureBar() }
            .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .automatic), prompt: "Search")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Settings", systemImage: "person.crop.circle") { showingSettings = true }
                }
            }
            .refreshable { await model.refresh() }
            .navigationDestination(for: Destination.self) { destination in
                DestinationView(destination: destination)
            }
            .sheet(isPresented: $showingSettings) { SettingsView() }
            .sheet(item: $lookSpace) { SpaceLookSheet(space: $0) }
        }
        .ardenLinks($path)
        .task(id: model.spaces.spaces.map(\.id)) {
            await model.fetchChats(ofConversations: model.spaces.spaces.compactMap(\.conversationId))
            spaceChats = Dictionary(uniqueKeysWithValues: model.spaces.spaces.map { ($0.id, model.chats(ofConversation: $0.conversationId)) })
        }
        .task(id: model.opening) {
            guard let destination = model.opening else { return }
            model.opening = nil
            path = [destination]
        }
    }

    private var ardenRow: some View {
        Button { path.append(.home) } label: {
            SpaceRowLayout(
                orb: SpaceOrb.arden(),
                name: "Arden",
                time: model.home.asks.first.map { RelativeTime.short($0.askedAt) },
                preview: askPreview ?? "Ask me anything",
                tone: model.home.asks.isEmpty ? .quiet : .waiting,
                working: false,
                unread: false
            )
        }
        .hidesRowSeparators()
    }

    private var askPreview: String? {
        guard let first = model.home.asks.first else { return nil }
        switch first {
        case .question(let question): return question.text
        case .approval(let approval): return approval.title
        }
    }
}

private struct CaptureBar: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.isSearching) private var searching

    var body: some View {
        if !searching { composer }
    }

    private var composer: some View {
        VStack(spacing: 0) {
            MacLine()
            bar
        }
    }

    private var bar: some View {
        Composer(
            placeholder: "Tell Arden…",
            working: false,
            stopping: false,
            send: { text, photos in await model.capture(text, target: .arden, photos: photos) },
            stop: {}
        )
        .equatable()
    }
}

private struct SpaceRow: View {
    @EnvironmentObject private var model: AppModel
    let space: SpaceSummary

    var body: some View {
        SpaceRowLayout(
            orb: SpaceOrb(space: space, look: model.looks[space.id]),
            name: space.name,
            time: space.updatedAt.map { RelativeTime.short($0) },
            preview: askText ?? space.preview,
            tone: space.state.asks != nil ? .waiting : .quiet,
            working: space.state == .working,
            unread: space.unread
        )
    }

    private var askText: String? { space.state.asks }
}

extension SpaceSummary.State {
    var asks: String? {
        if case .asks(let text) = self { text } else { nil }
    }
}

private struct SpaceRowLayout: View {
    enum Tone { case quiet, waiting }

    let orb: SpaceOrb
    let name: String
    let time: String?
    let preview: String?
    let tone: Tone
    let working: Bool
    let unread: Bool

    var body: some View {
        HStack(spacing: Metrics.markGap) {
            orb
            VStack(alignment: .leading, spacing: Metrics.hair) {
                HStack(alignment: .capCentre) {
                    Text(name).font(.body).foregroundStyle(.primary).lineLimit(1).capCentred(.body)
                    Spacer(minLength: Metrics.gap)
                    if working {
                        ProgressView().controlSize(.small)
                    } else if let time {
                        Text(time).font(.subheadline).foregroundStyle(.secondary).monospacedDigit().capCentred(.subheadline)
                    }
                }
                .frame(minHeight: Metrics.markSlot)
                HStack(alignment: .capCentre, spacing: Metrics.sm) {
                    Text(preview ?? " ")
                        .font(.subheadline)
                        .foregroundStyle(tone == .waiting ? Palette.waiting : unread ? Palette.ink : Color.secondary)
                        .lineLimit(1)
                        .capCentred(.subheadline)
                    Spacer(minLength: 0)
                    if tone == .waiting {
                        StatusDot()
                    } else if unread {
                        StatusDot(color: Palette.accent)
                    }
                }
            }
        }
        .padding(.vertical, Metrics.sm)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}
