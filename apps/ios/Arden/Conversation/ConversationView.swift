import ArdenKit
import PhotosUI
import SwiftUI

struct ConversationView: View {
    @ObservedObject var model: ConversationModel
    @EnvironmentObject private var app: AppModel

    private var asks: [Ask] { app.home.asks.filter { $0.sessionId == model.id } }

    private var question: Question? {
        for case .question(let question) in asks { return question }
        return nil
    }

    var body: some View {
        TranscriptView(model: model)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 0) {
                    MacLine()
                    AskDock(asks: asks)
                    ComposerBar(model: model, question: question)
                }
                .background(Palette.paper, ignoresSafeAreaEdges: .bottom)
            }
            .background(Palette.paper)
            .navigationTitle(model.conversation?.title ?? app.knownTitle(model.id) ?? "")
            .navigationBarTitleDisplayMode(.inline)
            .onChange(of: model.finished) { Haptics.finished() }
            .task { await model.load() }
            .onDisappear { app.closeConversation(model.id) }
    }
}

private struct TranscriptView: View {
    @ObservedObject var model: ConversationModel
    @EnvironmentObject private var app: AppModel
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
        .scrollFade()
        .scrollPosition($scroll)
        .onChange(of: model.older.count) {
            guard let anchor else { return }
            var keep = Transaction()
            keep.disablesAnimations = true
            withTransaction(keep) { scroll.scrollTo(id: anchor, anchor: .top) }
        }
        .onScrollGeometryChange(for: Bool.self) { geometry in
            geometry.visibleRect.maxY - geometry.contentInsets.bottom >= geometry.contentSize.height - Metrics.seenSlack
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
                                .padding(.horizontal, Metrics.bubbleX)
                        } else {
                            Image(systemName: "arrow.down")
                                .frame(width: Metrics.pill)
                                .accessibilityLabel("Latest message")
                        }
                    }
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(Palette.ink)
                    .frame(height: Metrics.pill)
                    .glassEffect(.regular, in: .capsule)
                }
                .buttonStyle(.plain)
                .padding(.bottom, Metrics.gap)
                .transition(.arriving)
                .animation(Motion.arrive, value: unseen)
            }
            }
            .animation(Motion.arrive, value: atBottom)
        }
        .scrollDismissesKeyboard(.interactively)
        .task(id: asks.map(\.id)) {
            try? await Task.sleep(for: .milliseconds(250))
            scroll.scrollTo(edge: .bottom)
        }
    }

    private var asks: [Ask] {
        app.home.asks.filter { $0.sessionId == model.id }
    }

    private var entries: [TranscriptEntry] {
        let items = (model.items.filter(\.isVisible) + model.pending).map { item in
            TranscriptEntry.item(item, pending: model.pending.contains { $0.id == item.id })
        }
        let drafts = model.drafts.map { TranscriptEntry.draft(id: $0.id, text: $0.text) }
        let live = model.conversation?.live.map { [TranscriptEntry.live($0)] } ?? []
        return items + drafts + live + asks.map(TranscriptEntry.ask)
    }

    private var transcript: some View {
            VStack(alignment: .leading, spacing: 0) {
                if model.conversation != nil {
                    if model.olderCursor != nil {
                        ProgressView()
                            .controlSize(.small)
                            .frame(maxWidth: .infinity)
                            .padding(.bottom, Space.turn)
                            .onAppear {
                                anchor = model.items.first(where: \.isVisible)?.id
                                Task { await model.loadOlder() }
                            }
                    }
                    let all = entries
                    ForEach(Array(all.enumerated()), id: \.element.id) { index, entry in
                        entryView(entry)
                            .padding(.top, TurnRole.gap(before: entry.role, after: index == 0 ? nil : all[index - 1].role))
                    }
                } else if case .failed(let message) = model.phase {
                    ContentUnavailableView("Can't open this chat", systemImage: "exclamationmark.bubble", description: Text(message))
                        .padding(.top, Metrics.emptyTop)
                }
            }
            .scrollTargetLayout()
            .padding(.horizontal, Metrics.inset)
            .padding(.vertical, Metrics.lg)
            .animation(Motion.layout, value: asks.map(\.id))
    }

    @ViewBuilder private func entryView(_ entry: TranscriptEntry) -> some View {
        switch entry {
        case .item(let item, let pending):
            TranscriptRow(item: item, sessionId: model.id, onReply: { target in
                withAnimation(Motion.arrive) { model.replyingTo = target }
            }).equatable()
                .opacity(pending ? 0.55 : 1)
                .transition(.landing)
        case .draft(_, let text):
            MarkdownText(source: text)
                .transition(.landing)
        case .live(let live):
            LiveRowView(live: live, stopping: model.stopping)
                .transition(.arriving)
        case .ask(let ask):
            AskContext(ask: ask)
                .transition(.asymmetric(insertion: .arriving, removal: .opacity))
        }
    }
}

private enum TranscriptEntry {
    case item(TranscriptItem, pending: Bool)
    case draft(id: String, text: String)
    case live(LiveRow)
    case ask(Ask)

    var id: String {
        switch self {
        case .item(let item, _): item.id
        case .draft(let id, _): "draft:\(id)"
        case .live: "live"
        case .ask(let ask): "ask:\(ask.id)"
        }
    }

    var role: TurnRole {
        switch self {
        case .item(.user, _), .item(.handoff, _), .item(.sender, _): .opener
        default: .continuation
        }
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
        case .user(_, let text, let photos, let quote, let files):
            VStack(alignment: .leading, spacing: Metrics.sm) {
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
                .padding(.horizontal, Metrics.bubbleX)
                .padding(.vertical, Metrics.bubbleY)
                .bubbleBackground(cornerRadius: Metrics.radiusL)
                .contextMenu { MessageActions(text: text, reply: nil) }
                .frame(maxWidth: Metrics.column, alignment: .trailing)
                .frame(maxWidth: .infinity, alignment: .trailing)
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
        case .file(_, let name, let detail):
            FileCard(name: name, detail: detail)
        }
    }
}

private struct FileCard: View {
    let name: String
    let detail: String

    var body: some View {
        HStack(spacing: Metrics.md) {
            Image(systemName: "doc.richtext")
                .font(.title2)
                .foregroundStyle(.secondary)
                .frame(width: Metrics.tile, height: Metrics.tile)
                .background(Palette.sunken, in: .rect(cornerRadius: Metrics.radiusS))
            VStack(alignment: .leading, spacing: Metrics.hair) {
                Text(name).font(.body)
                Text(detail).font(.subheadline).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
        .padding(Metrics.md)
        .background(Palette.card, in: .rect(cornerRadius: Metrics.radiusL))
        .accessibilityElement(children: .combine)
    }
}

private struct HandoffRow: View {
    let fromSessionId: String?
    let fromTitle: String?
    let markdown: String
    let at: Date

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.gap) {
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
            HStack(alignment: .capCentre, spacing: Metrics.gap) {
                RowMark(symbol: row.kind.symbol)
                Text(line)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                    .capCentred(.subheadline)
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
                    .padding(Metrics.inset)
            }
            .scrollFade()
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
        .sheetGround()
    }
}

private struct DoorLine: View {
    let verb: String
    let title: String
    let destination: Destination?

    var body: some View {
        QuietLine(symbol: "arrow.turn.up.right", destination: destination) {
            if destination == nil {
                Text("\(verb) **\(title)**")
            } else {
                Text("\(verb) **\(title)** \(Image(systemName: "chevron.right"))")
            }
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
        let row = HStack(alignment: .capCentre, spacing: Metrics.gap) {
            RowMark(symbol: symbol)
            label
                .lineLimit(2)
                .multilineTextAlignment(.leading)
                .capCentred(.subheadline)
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

private struct LiveRowView: View {
    let live: LiveRow
    let stopping: Bool

    var body: some View {
        HStack(alignment: .capCentre, spacing: Metrics.gap) {
            ProgressView().controlSize(.small)
            SwappingText(key: stopping ? "Stopping…" : live.text, animation: Motion.drift) {
                if stopping {
                    Text("Stopping…").foregroundStyle(Palette.muted)
                } else {
                    ShimmerText(text: live.text)
                }
            }
            .capCentred(.subheadline)
            TimelineView(.periodic(from: .now, by: 1)) { context in
                Text("\(RelativeTime.duration(max(0, Int(context.date.timeIntervalSince(live.startedAt)))))")
                    .monospacedDigit()
                    .foregroundStyle(Palette.whisper)
                    .capCentred(.subheadline)
            }
        }
        .font(.subheadline)
        .lineLimit(1)
    }
}

private struct ComposerBar: View {
    @ObservedObject var model: ConversationModel
    let question: Question?
    @EnvironmentObject private var app: AppModel

    var body: some View {
        Composer(
            placeholder: placeholder,
            working: model.conversation?.live != nil,
            stopping: model.stopping,
            send: { text, photos in
                if let question { return await app.answer(question, with: text) }
                do {
                    try await model.send(text, photos: photos)
                    return true
                } catch {
                    return false
                }
            },
            stop: { await model.stop() },
            replyingTo: model.replyingTo,
            clearReply: { withAnimation(Motion.exit) { model.replyingTo = nil } }
        )
        .equatable()
    }

    private var placeholder: String {
        if question != nil { return "Or say something else" }
        if let title = model.conversation?.title, model.conversation?.spaceId != nil { return "Message \(title)" }
        return "Message"
    }
}

struct Composer: View, Equatable {
    let placeholder: String
    let working: Bool
    let stopping: Bool
    let send: (String, [Photo]) async -> Bool
    let stop: () async -> Void

    @State private var draft = ComposerDraft<Photo>()
    @State private var picked: [PhotosPickerItem] = []
    @State private var choosingPhotos = false
    @State private var takingPhoto = false
    @State private var cameraHolds = false
    @State private var sending = false
    @FocusState private var focused: Bool

    var replyingTo: ReplyTarget?
    var clearReply: () -> Void = {}

    static func == (lhs: Composer, rhs: Composer) -> Bool {
        lhs.placeholder == rhs.placeholder && lhs.working == rhs.working && lhs.stopping == rhs.stopping
            && lhs.replyingTo == rhs.replyingTo
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.gap) {
            if let replyingTo {
                HStack(spacing: Metrics.gap) {
                    QuoteLine(quote: Quote(fromArden: replyingTo.fromArden, text: MessageActions.plain(replyingTo.content)))
                    Spacer(minLength: 0)
                    Button("Don't reply", systemImage: "xmark", action: clearReply)
                        .labelStyle(.iconOnly)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Palette.muted)
                        .frame(width: Metrics.smallHit, height: Metrics.smallHit)
                }
                .padding(.top, Metrics.xs)
                .padding(.leading, Metrics.sm)
                .transition(.arriving)
            }
            if !draft.attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: Metrics.gap) {
                        ForEach(draft.attachments) { photo in
                            PhotoThumb(photo: photo) { draft.removeAll { $0.id == photo.id } }
                        }
                    }
                    .padding(.top, Metrics.xs)
                }
                .transition(.arriving)
                if draft.overLimit {
                    Text("Remove a photo to send. Up to \(ComposerDraft<Photo>.limit) at a time.")
                        .font(.footnote)
                        .foregroundStyle(Palette.muted)
                }
            }
            HStack(alignment: .bottom, spacing: Metrics.gap) {
                Menu {
                    Button("Take Photo", systemImage: "camera") {
                        draft.reserve(1)
                        cameraHolds = true
                        takingPhoto = true
                    }
                        .disabled(!UIImagePickerController.isSourceTypeAvailable(.camera) || draft.room == 0)
                    Button("Photo Library", systemImage: "photo") { choosingPhotos = true }
                        .disabled(draft.room == 0)
                } label: {
                    Image(systemName: "plus")
                        .font(.body)
                        .foregroundStyle(Palette.inkSoft)
                        .frame(width: Metrics.leadSlot, height: Metrics.fieldLine)
                }
                .accessibilityLabel("Add photos")
                .photosPicker(isPresented: $choosingPhotos, selection: $picked, maxSelectionCount: max(1, draft.room), matching: .images)
                .fullScreenCover(isPresented: $takingPhoto, onDismiss: { fillCamera([]) }) {
                    CameraPicker { data in
                        fillCamera(Photo(from: data).map { [$0] } ?? [])
                    }
                    .ignoresSafeArea()
                }
                TextField(placeholder, text: $draft.text, axis: .vertical)
                    .lineLimit(1...6)
                    .focused($focused)
                    .autocorrectionDisabled(false)
                    .frame(minHeight: Metrics.fieldLine)
                action
            }
        }
        .onChange(of: picked) { _, items in
            guard !items.isEmpty else { return }
            picked = []
            draft.reserve(items.count)
            Task {
                var ready: [Photo] = []
                for item in items {
                    if let data = try? await item.loadTransferable(type: Data.self), let photo = Photo(from: data) { ready.append(photo) }
                }
                withAnimation(Motion.arrive) { draft.fill(items.count, with: ready) }
            }
        }
        .padding(.leading, Metrics.md)
        .padding(.trailing, Metrics.roundActionInset)
        .padding(.vertical, Metrics.fieldInset)
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, Metrics.inset)
        .padding(.bottom, Metrics.gap)
        .animation(Motion.arrive, value: hasText)
        .animation(Motion.arrive, value: working)
    }

    @ViewBuilder private var action: some View {
        if hasText {
            RoundAction(title: "Send", symbol: "arrow.up") { submit() }
                .disabled(sending || !draft.canSend)
                .transition(.scale.combined(with: .opacity))
        } else if working {
            RoundAction(title: stopping ? "Stopping" : "Stop", symbol: "stop.fill") { Task { await stop() } }
                .disabled(stopping)
                .sensoryFeedback(.impact(weight: .medium), trigger: stopping) { _, now in now }
                .transition(.scale.combined(with: .opacity))
        }
    }

    private var hasText: Bool { draft.hasContent }

    private func fillCamera(_ photos: [Photo]) {
        guard cameraHolds else { return }
        draft.fill(1, with: photos)
        cameraHolds = false
    }

    private func submit() {
        guard let sent = draft.take() else { return }
        sending = true
        Haptics.sent()
        Task {
            if await !send(sent.text, sent.attachments) {
                Haptics.failed()
                draft.putBack(sent)
            }
            sending = false
        }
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
        .frame(width: Metrics.thumb, height: Metrics.thumb)
        .clipShape(.rect(cornerRadius: Metrics.radiusS))
        .overlay(alignment: .topTrailing) {
            Button("Remove photo", systemImage: "xmark.circle.fill", action: remove)
                .labelStyle(.iconOnly)
                .foregroundStyle(.white, .black.opacity(0.55))
                .padding(Metrics.xs)
        }
    }
}

struct QuoteLine: View {
    let quote: Quote

    var body: some View {
        HStack(spacing: Metrics.sm) {
            Rectangle().fill(Palette.line).frame(width: Metrics.hair)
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

private struct AskContext: View {
    let ask: Ask

    var body: some View {
        switch ask {
        case .approval(let approval):
            ChangeView(change: approval.change)
        case .question(let question):
            if let detail = question.detail {
                Text(detail)
                    .font(.subheadline)
                    .foregroundStyle(Palette.inkSoft)
                    .padding(Metrics.md)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Palette.sunken, in: .rect(cornerRadius: Metrics.radiusM))
            }
        }
    }
}
