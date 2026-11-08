import PhotosUI
import SwiftUI

struct ConversationView: View {
    @ObservedObject var model: ConversationModel
    @EnvironmentObject private var app: AppModel
    @State private var showingChats = false

    var body: some View {
        TranscriptView(model: model)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                ComposerBar(model: model)
            }
            .background(Palette.paper)
            .navigationTitle(model.conversation?.title ?? app.knownTitle(model.id) ?? "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let chats = model.conversation?.chats, !chats.isEmpty {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            showingChats = true
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "bubble.left")
                                Text("\(chats.count)").monospacedDigit()
                                    .contentTransition(.numericText(value: Double(chats.count)))
                                    .animation(Motion.bump, value: chats.count)
                            }
                            .padding(.horizontal, 4)
                        }
                        .accessibilityLabel("\(chats.count) other chats")
                    }
                }
            }
            .sheet(isPresented: $showingChats) {
                SpaceChatsSheet(chats: model.conversation?.chats ?? [])
            }
            .onChange(of: model.finished) { Haptics.finished() }
            .task { await model.load() }
            .onDisappear { app.closeConversation(model.id) }
    }
}

private struct TranscriptView: View {
    @ObservedObject var model: ConversationModel
    @EnvironmentObject private var app: AppModel
    @State private var reviewing: Approval?
    @State private var anchor: String?
    @State private var scroll = ScrollPosition(idType: String.self)
    @State private var atBottom = true
    @State private var unseen = false

    var body: some View {
        ScrollView {
            LoadingSlot(loading: model.conversation == nil && model.phase == .loading, label: "Loading the chat…") {
                transcript
            }
        }
        .defaultScrollAnchor(.bottom)
        .scrollPosition($scroll)
        .onChange(of: model.older.count) {
            guard let anchor else { return }
            var keep = Transaction()
            keep.disablesAnimations = true
            withTransaction(keep) { scroll.scrollTo(id: anchor, anchor: .top) }
        }
        .onScrollGeometryChange(for: Bool.self) { geometry in
            geometry.visibleRect.maxY - geometry.contentInsets.bottom >= geometry.contentSize.height - 40
        } action: { _, bottom in
            atBottom = bottom
            if bottom { unseen = false }
        }
        .onChange(of: model.items.count + model.drafts.count) { old, new in
            if new > old, !atBottom { withAnimation(Motion.arrive) { unseen = true } }
        }
        .overlay(alignment: .bottom) {
            ZStack {
            if !atBottom || unseen {
                Button {
                    withAnimation(Motion.layout) { scroll.scrollTo(edge: .bottom) }
                    unseen = false
                } label: {
                    Group {
                        if unseen {
                            Label("New messages", systemImage: "arrow.down")
                                .padding(.horizontal, 14)
                        } else {
                            Image(systemName: "arrow.down")
                                .frame(width: 36)
                                .accessibilityLabel("Latest message")
                        }
                    }
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Palette.ink)
                    .frame(height: 36)
                    .glassEffect(.regular, in: .capsule)
                }
                .buttonStyle(.plain)
                .padding(.bottom, 10)
                .transition(.arriving)
                .animation(Motion.arrive, value: unseen)
            }
            }
            .animation(Motion.arrive, value: atBottom)
        }
        .scrollDismissesKeyboard(.interactively)
        .sheet(item: $reviewing) { approval in
            ApprovalSheet(approval: approval)
        }
    }

    private var asks: [Ask] {
        app.home.asks.filter { $0.sessionId == model.id }
    }

    private var transcript: some View {
            VStack(alignment: .leading, spacing: 18) {
                if let conversation = model.conversation {
                    if model.olderCursor != nil {
                        ProgressView()
                            .controlSize(.small)
                            .frame(maxWidth: .infinity)
                            .onAppear {
                                anchor = model.items.first(where: \.isVisible)?.id
                                Task { await model.loadOlder() }
                            }
                    }
                    ForEach(model.items.filter(\.isVisible) + model.pending) { item in
                        let pending = model.pending.contains { $0.id == item.id }
                        TranscriptRow(item: item, sessionId: model.id, onReply: { target in
                            withAnimation(Motion.arrive) { model.replyingTo = target }
                        }).equatable()
                            .opacity(pending ? 0.55 : 1)
                            .transition(.landing)
                    }
                    ForEach(model.drafts, id: \.id) { draft in
                        MarkdownText(source: draft.text)
                            .transition(.landing)
                    }
                    if let live = conversation.live {
                        LiveRowView(live: live, stopping: model.stopping)
                            .transition(.arriving)
                    }
                    ForEach(asks) { ask in
                        AskCard(ask: ask, review: { reviewing = $0 }, showsPlace: false)
                            .transition(.asymmetric(insertion: .arriving, removal: .opacity.combined(with: .scale(scale: 0.97))))
                    }
                } else if case .failed(let message) = model.phase {
                    ContentUnavailableView("Can't open this chat", systemImage: "exclamationmark.bubble", description: Text(message))
                        .padding(.top, 80)
                }
            }
            .scrollTargetLayout()
            .padding(.horizontal, 20)
            .padding(.vertical, 16)
            .animation(Motion.layout, value: asks.map(\.id))
    }
}

private struct TranscriptRow: View, Equatable {
    let item: TranscriptItem
    let sessionId: String
    var onReply: ((ReplyTarget) -> Void)?

    static func == (lhs: TranscriptRow, rhs: TranscriptRow) -> Bool {
        lhs.item == rhs.item && lhs.sessionId == rhs.sessionId
    }

    var body: some View {
        switch item {
        case .user(_, let text, let photos, let quote, let recipe, let files):
            VStack(alignment: .leading, spacing: 6) {
                if let recipe {
                    Label(recipe, systemImage: "book.closed")
                        .font(.footnote)
                        .foregroundStyle(Palette.muted)
                }
                if let quote {
                    QuoteLine(quote: quote)
                }
                if photos > 0 {
                    Label(photos == 1 ? "Photo" : "\(photos) photos", systemImage: "photo")
                        .font(.subheadline)
                        .foregroundStyle(Palette.inkSoft)
                }
                ForEach(Array(files.enumerated()), id: \.offset) { _, name in
                    Label(name, systemImage: "doc")
                        .font(.subheadline)
                        .foregroundStyle(Palette.inkSoft)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                if !text.isEmpty {
                    Text(text).foregroundStyle(Palette.ink)
                }
            }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .bubbleBackground(cornerRadius: 20)
                .contextMenu { MessageActions(text: text, reply: nil) }
                .frame(maxWidth: 300, alignment: .trailing)
                .frame(maxWidth: .infinity, alignment: .trailing)
        case .work(let turnId, let summary, let seconds):
            WorkFold(sessionId: sessionId, turnId: turnId, line: seconds.map { "\(summary) in \(RelativeTime.duration($0))" } ?? summary)
        case .reply(let id, let markdown):
            MarkdownText(source: markdown)
                .contentShape(.rect)
                .contextMenu {
                    MessageActions(
                        text: MessageActions.plain(markdown),
                        reply: onReply.map { reply in { reply(ReplyTarget(messageId: id, fromArden: true, content: markdown)) } }
                    )
                }
        case .handoff(_, let fromSessionId, let fromTitle, let markdown, let at):
            HandoffRow(fromSessionId: fromSessionId, fromTitle: fromTitle, markdown: markdown, at: at)
        case .sender(_, let row):
            SenderRowView(row: row)
        case .sent(_, let sessionId, let title):
            DoorLine(verb: "Sent to", title: title, destination: sessionId.map { .session(id: $0) })
        }
    }
}

private struct HandoffRow: View {
    let fromSessionId: String?
    let fromTitle: String?
    let markdown: String
    let at: Date

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            QuietLine(
                symbol: "arrowshape.turn.up.left",
                destination: fromSessionId.map { .session(id: $0) }
            ) {
                Text("From **\(fromTitle ?? "another chat")** at \(RelativeTime.clock(at))")
            }
            MarkdownText(source: markdown)
        }
    }
}

private struct SenderRowView: View {
    let row: SenderRow
    @State private var reading = false

    var body: some View {
        Button { reading = true } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: row.kind.symbol)
                    .font(.footnote)
                    .frame(width: 16)
                Text(line)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .font(.subheadline)
            .foregroundStyle(row.failed ? Palette.danger : Palette.muted)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .sheet(isPresented: $reading) {
            SenderSheet(row: row)
        }
    }

    private var line: AttributedString {
        var text = AttributedString(row.kind.word)
        if let name = row.name, !name.isEmpty {
            text += AttributedString(" ")
            var bold = AttributedString(name)
            bold.foregroundColor = row.failed ? Palette.danger : Palette.inkSoft
            text += bold
        }
        let glance = row.kind == .automation ? RelativeTime.clock(row.at) : row.preview
        if !glance.isEmpty {
            text += AttributedString(row.kind == .automation ? " at " : ": ")
            text += MarkdownBlocks.inline(glance)
        }
        return text
    }
}

private struct SenderSheet: View {
    let row: SenderRow
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                MarkdownText(source: row.body)
                    .padding(20)
            }
            .background(Palette.paper)
            .navigationTitle(row.name.map { "\(row.kind.word) \($0)" } ?? row.kind.word)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

private struct DoorLine: View {
    let verb: String
    let title: String
    let destination: Destination?

    var body: some View {
        QuietLine(symbol: "arrow.turn.up.right", destination: destination) {
            Text("\(verb) **\(title)**\(destination == nil ? "" : " ›")")
        }
    }
}

private struct QuietLine<Label: View>: View {
    let symbol: String
    var destination: Destination?
    var tone: Color = Palette.muted
    @ViewBuilder let label: Label
    @Environment(\.openURL) private var openURL

    var body: some View {
        let row = HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: symbol)
                .font(.footnote)
                .frame(width: 16)
            label
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
        }
        .font(.subheadline)
        .foregroundStyle(tone)
        .contentShape(.rect)
        if let destination {
            Button { openURL(destination.url) } label: { row }
                .buttonStyle(.plain)
        } else {
            row
        }
    }
}

private struct WorkFold: View {
    let sessionId: String
    let turnId: String
    let line: String
    @EnvironmentObject private var app: AppModel
    @State private var open = false
    @State private var steps: Phase = .idle

    enum Phase: Equatable {
        case idle
        case loading
        case loaded([TurnSteps.Step])
        case failed
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Button {
                withAnimation(Motion.disclosure) { open.toggle() }
                if open, steps == .idle || steps == .failed { load() }
            } label: {
                HStack(spacing: 4) {
                    Text(line).lineLimit(1)
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.semibold))
                        .rotationEffect(.degrees(open ? 90 : 0))
                }
                .font(.subheadline)
                .foregroundStyle(Palette.muted)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint(open ? "Hides the steps" : "Shows the steps")

            if open {
                Group {
                    switch steps {
                    case .idle, .loading:
                        ProgressView().controlSize(.small)
                    case .failed:
                        Text("Couldn't load the steps.").font(.footnote).foregroundStyle(Palette.muted)
                    case .loaded(let list):
                        StepRail(steps: list)
                    }
                }
                .transition(.opacity)
            }
        }
    }

    private func load() {
        steps = .loading
        Task {
            do {
                steps = .loaded(try await app.turnSteps(sessionId, turnId).steps)
            } catch {
                steps = .failed
            }
        }
    }
}

private struct StepRail: View {
    let steps: [TurnSteps.Step]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(steps.enumerated()), id: \.element.id) { index, step in
                HStack(alignment: .top, spacing: 12) {
                    VStack(spacing: 0) {
                        mark(step)
                            .frame(width: 14, height: 18)
                        if index < steps.count - 1 {
                            Rectangle().fill(Palette.line).frame(width: 1).frame(maxHeight: .infinity)
                        }
                    }
                    content(step)
                        .padding(.bottom, index < steps.count - 1 ? 12 : 0)
                    Spacer(minLength: 0)
                }
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.leading, 2)
    }

    @ViewBuilder private func mark(_ step: TurnSteps.Step) -> some View {
        switch step {
        case .tool(_, _, _, .failed, _):
            Image(systemName: "xmark").font(.caption2.weight(.bold)).foregroundStyle(Palette.danger)
        case .tool(_, _, _, .running, _):
            WorkingArc().frame(width: 11, height: 11)
        case .tool:
            Circle().fill(Palette.whisper).frame(width: 5, height: 5)
        case .note:
            Circle().strokeBorder(Palette.whisper, lineWidth: 1).frame(width: 5, height: 5)
        }
    }

    @ViewBuilder private func content(_ step: TurnSteps.Step) -> some View {
        switch step {
        case .tool(_, let title, let detail, _, let seconds):
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(title).foregroundStyle(Palette.inkSoft)
                    if let seconds, seconds > 0 {
                        Text(RelativeTime.duration(seconds)).monospacedDigit().foregroundStyle(Palette.whisper)
                    }
                }
                .font(.subheadline)
                .lineLimit(1)
                if let detail {
                    Text(detail)
                        .font(.footnote)
                        .foregroundStyle(Palette.muted)
                        .lineLimit(2)
                        .truncationMode(.middle)
                }
            }
        case .note(_, let text):
            Text(MarkdownBlocks.inline(text))
                .font(.subheadline)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

private struct LiveRowView: View {
    let live: LiveRow
    let stopping: Bool

    var body: some View {
        HStack(spacing: 8) {
            StateRing(kind: .working)
            SwappingText(key: stopping ? "Stopping…" : live.text, animation: Motion.drift) {
                if stopping {
                    Text("Stopping…").foregroundStyle(Palette.muted)
                } else {
                    ShimmerText(text: live.text)
                }
            }
            TimelineView(.periodic(from: .now, by: 1)) { context in
                Text("\(RelativeTime.duration(max(0, Int(context.date.timeIntervalSince(live.startedAt)))))")
                    .monospacedDigit()
                    .foregroundStyle(Palette.whisper)
            }
        }
        .font(.subheadline)
        .lineLimit(1)
    }
}

private struct ComposerBar: View {
    @ObservedObject var model: ConversationModel
    @EnvironmentObject private var app: AppModel

    var body: some View {
        Composer(
            placeholder: placeholder,
            working: model.conversation?.live != nil,
            stopping: model.stopping,
            send: { text, photos in try await model.send(text, photos: photos) },
            stop: { await model.stop() },
            replyingTo: model.replyingTo,
            clearReply: { withAnimation(Motion.exit) { model.replyingTo = nil } }
        )
        .equatable()
    }

    private var placeholder: String {
        if let title = model.conversation?.title, model.conversation?.spaceId != nil { return "Message \(title)" }
        return "Message"
    }
}

private struct Composer: View, Equatable {
    let placeholder: String
    let working: Bool
    let stopping: Bool
    let send: (String, [Photo]) async throws -> Void
    let stop: () async -> Void

    @State private var text = ""
    @State private var photos: [Photo] = []
    @State private var picked: [PhotosPickerItem] = []
    @State private var sending = false
    @FocusState private var focused: Bool

    var replyingTo: ReplyTarget?
    var clearReply: () -> Void = {}

    static func == (lhs: Composer, rhs: Composer) -> Bool {
        lhs.placeholder == rhs.placeholder && lhs.working == rhs.working && lhs.stopping == rhs.stopping
            && lhs.replyingTo == rhs.replyingTo
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let replyingTo {
                HStack(spacing: 8) {
                    QuoteLine(quote: Quote(fromArden: replyingTo.fromArden, text: MessageActions.plain(replyingTo.content)))
                    Spacer(minLength: 0)
                    Button("Don't reply", systemImage: "xmark", action: clearReply)
                        .labelStyle(.iconOnly)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Palette.muted)
                        .frame(width: 28, height: 28)
                }
                .padding(.top, 4)
                .padding(.leading, 6)
                .transition(.arriving)
            }
            if !photos.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(photos) { photo in
                            PhotoThumb(photo: photo) { photos.removeAll { $0.id == photo.id } }
                        }
                    }
                    .padding(.top, 4)
                }
                .transition(.arriving)
            }
            HStack(alignment: .bottom, spacing: 8) {
                PhotosPicker(selection: $picked, maxSelectionCount: 4, matching: .images) {
                    Text(Image(systemName: "photo"))
                        .font(.body)
                        .foregroundStyle(Palette.inkSoft)
                        .frame(width: 30)
                        .padding(.vertical, 8)
                }
                .accessibilityLabel("Add photos")
                TextField(placeholder, text: $text, axis: .vertical)
                    .lineLimit(1...6)
                    .focused($focused)
                    .autocorrectionDisabled(false)
                    .padding(.vertical, 8)
                action
            }
        }
        .onChange(of: picked) { _, items in
            guard !items.isEmpty else { return }
            Task {
                var ready: [Photo] = []
                for item in items {
                    if let data = try? await item.loadTransferable(type: Data.self), let photo = Photo(from: data) { ready.append(photo) }
                }
                withAnimation(Motion.arrive) { photos = Array((photos + ready).prefix(4)) }
                picked = []
            }
        }
        .padding(.leading, 12)
        .padding(.trailing, 6)
        .padding(.vertical, 6)
        .glassEffect(.regular, in: .rect(cornerRadius: 24))
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .animation(Motion.arrive, value: hasText)
        .animation(Motion.arrive, value: working)
    }

    @ViewBuilder private var action: some View {
        if hasText {
            Button("Send", systemImage: "arrow.up") { submit() }
                .labelStyle(.iconOnly)
                .buttonStyle(SendStyle())
                .padding(.bottom, 4)
                .disabled(sending)
                .transition(.scale.combined(with: .opacity))
        } else if working {
            Button {
                Task { await stop() }
            } label: {
                HStack(spacing: 6) {
                    RoundedRectangle(cornerRadius: 2).frame(width: 10, height: 10)
                    Text(stopping ? "Stopping…" : "Stop")
                }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Palette.paper)
                .padding(.horizontal, 14)
                .frame(height: 34)
                .background(Palette.ink, in: .capsule)
            }
            .disabled(stopping)
            .padding(.bottom, 2)
            .sensoryFeedback(.impact(weight: .medium), trigger: stopping) { _, now in now }
            .transition(.scale.combined(with: .opacity))
        }
    }

    private var hasText: Bool { !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !photos.isEmpty }

    private func submit() {
        let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let attached = photos
        guard !message.isEmpty || !attached.isEmpty else { return }
        sending = true
        text = ""
        photos = []
        Haptics.sent()
        Task {
            do {
                try await send(message, attached)
            } catch {
                Haptics.failed()
                text = message
                photos = attached
            }
            sending = false
        }
    }
}

private struct SpaceChatsSheet: View {
    let chats: [ChatRef]
    @EnvironmentObject private var app: AppModel

    var body: some View {
        NavigationStack {
            List(chats) { chat in
                NavigationLink {
                    ConversationView(model: app.conversation(chat.id))
                } label: {
                    HStack(spacing: 12) {
                        StateRing(kind: chat.working ? .working : .idle)
                        Text(chat.title).lineLimit(1)
                        Spacer(minLength: 8)
                        Text(RelativeTime.short(chat.updatedAt))
                            .font(.footnote)
                            .foregroundStyle(Palette.whisper)
                    }
                }
            }
            .navigationTitle("Chats")
            .navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents([.medium, .large])
    }
}

struct PhotoThumb: View {
    let photo: Photo
    let remove: () -> Void

    var body: some View {
        Group {
            if let image = UIImage(data: photo.preview) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Palette.tint8
            }
        }
        .frame(width: 64, height: 64)
        .clipShape(.rect(cornerRadius: 12))
        .overlay(alignment: .topTrailing) {
            Button("Remove photo", systemImage: "xmark.circle.fill", action: remove)
                .labelStyle(.iconOnly)
                .foregroundStyle(.white, .black.opacity(0.55))
                .padding(3)
        }
    }
}

struct QuoteLine: View {
    let quote: Quote

    var body: some View {
        HStack(spacing: 6) {
            Rectangle().fill(Palette.line).frame(width: 2)
            Text("\(quote.fromArden ? "Arden" : "You"): \(quote.text)")
                .font(.footnote)
                .foregroundStyle(Palette.muted)
                .lineLimit(1)
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

struct MessageActions: View {
    let text: String
    let reply: (() -> Void)?

    var body: some View {
        if let reply {
            Button("Reply", systemImage: "arrowshape.turn.up.left", action: reply)
        }
        Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = text }
        ShareLink(item: text)
    }

    static func plain(_ markdown: String) -> String {
        let parsed = (try? AttributedString(markdown: markdown, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(markdown)
        return String(parsed.characters)
    }
}
