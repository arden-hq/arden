import ArdenKit
import Foundation

enum Wire {
    struct Home: Decodable {
        @Lossy var asks: [WireAsk]
        @LossyValue var letter: Letter?
        let next: NextLetter
    }

    struct Letter: Decodable {
        private struct Written: Decodable {
            let generated_at: String
            @Lossy var paragraphs: [Lossy<Segment>]
        }

        private struct Segment: Decodable {
            private enum Keys: String, CodingKey { case kind, text, link }
            private enum Kind: String, Decodable { case text, link }

            let value: ArdenLetter.Segment

            init(from decoder: Decoder) throws {
                let c = try decoder.container(keyedBy: Keys.self)
                let text = try c.decode(String.self, forKey: .text)
                switch try c.decode(Kind.self, forKey: .kind) {
                case .text: value = .init(text: text, destination: nil)
                case .link: value = .init(text: text, destination: Wire.map(try c.decode(Link.self, forKey: .link)))
                }
            }
        }

        private enum Keys: String, CodingKey { case kind }
        private enum Kind: String, Decodable { case awaiting, written }

        let value: ArdenLetter?

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            switch try c.decode(Kind.self, forKey: .kind) {
            case .awaiting: value = nil
            case .written:
                let written = try Written(from: decoder)
                value = ArdenLetter(
                    paragraphs: written.paragraphs.map { $0.wrappedValue.map(\.value) },
                    writtenAt: Wire.date(written.generated_at)
                )
            }
        }
    }

    struct NextLetter: Decodable {
        private enum Keys: String, CodingKey { case kind, at }
        private enum Kind: String, Decodable { case paused, due }

        let at: String?

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            switch try c.decode(Kind.self, forKey: .kind) {
            case .paused: at = nil
            case .due: at = try c.decode(String.self, forKey: .at)
            }
        }
    }

    struct Filing: Decodable {
        private enum Keys: String, CodingKey { case kind, space_id }
        private enum Kind: String, Decodable { case loose, space }

        let spaceId: String?

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            switch try c.decode(Kind.self, forKey: .kind) {
            case .loose: spaceId = nil
            case .space: spaceId = try c.decode(String.self, forKey: .space_id)
            }
        }
    }

    struct ChatLink: Decodable {
        private enum Keys: String, CodingKey { case kind, session_id }
        private enum Kind: String, Decodable { case unlinked, linked }

        let sessionId: String?

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            switch try c.decode(Kind.self, forKey: .kind) {
            case .unlinked: sessionId = nil
            case .linked: sessionId = try c.decode(String.self, forKey: .session_id)
            }
        }
    }

    struct Link: Decodable {
        let kind: String
        let id: String
    }

    struct DiffLine: Decodable { let kind: String; let text: String }
    struct DiffFile: Decodable { let file: String; let lines: [DiffLine] }
    struct Option: Decodable { let id: String; let label: String; let detail: Detail }
    struct QuestionExtras { let detail: Detail; let multiple: Bool }

    struct Detail: Decodable {
        private enum Keys: String, CodingKey { case kind, text }
        private enum Kind: String, Decodable { case plain, detailed }

        let text: String?

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            switch try c.decode(Kind.self, forKey: .kind) {
            case .plain: text = nil
            case .detailed: text = try c.decode(String.self, forKey: .text)
            }
        }
    }

    enum WireAsk: Decodable {
        case question(id: String, runId: String, sessionId: String, place: String, askedAt: String, prompt: String, options: [Option], extras: QuestionExtras)
        case approval(toolId: String, runId: String, sessionId: String, place: String, askedAt: String, title: String, change: Change)

        enum Keys: String, CodingKey {
            case kind, question_id, run_id, tool_id, session_id, place, asked_at, prompt, detail, multiple, options, title, change
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            let runId = try c.decode(String.self, forKey: .run_id)
            let sessionId = try c.decode(String.self, forKey: .session_id)
            let place = try c.decode(String.self, forKey: .place)
            let askedAt = try c.decode(String.self, forKey: .asked_at)
            switch try c.decode(String.self, forKey: .kind) {
            case "question":
                self = .question(
                    id: try c.decode(String.self, forKey: .question_id), runId: runId, sessionId: sessionId,
                    place: place, askedAt: askedAt, prompt: try c.decode(String.self, forKey: .prompt),
                    options: try c.decode([Option].self, forKey: .options),
                    extras: QuestionExtras(
                        detail: try c.decode(Detail.self, forKey: .detail),
                        multiple: try c.decode(Bool.self, forKey: .multiple)
                    )
                )
            case "approval":
                self = .approval(
                    toolId: try c.decode(String.self, forKey: .tool_id), runId: runId, sessionId: sessionId,
                    place: place, askedAt: askedAt, title: try c.decode(String.self, forKey: .title),
                    change: try c.decode(Change.self, forKey: .change)
                )
            case let other:
                throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "unknown ask \(other)")
            }
        }
    }

    enum Change: Decodable {
        case diff([DiffFile])
        case command(String)
        case summary(String)

        enum Keys: String, CodingKey { case kind, files, command, text }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            switch try c.decode(String.self, forKey: .kind) {
            case "diff": self = .diff(try c.decode([DiffFile].self, forKey: .files))
            case "command": self = .command(try c.decode(String.self, forKey: .command))
            default: self = .summary((try? c.decode(String.self, forKey: .text)) ?? "")
            }
        }
    }

    struct Spaces: Decodable {
        struct Space: Decodable {
            struct StateLine: Decodable { let tone: String; let text: String; let more: Int }

            struct HomeChat: Decodable {
                private enum Keys: String, CodingKey { case kind, session_id }
                private enum Kind: String, Decodable { case unopened, opened }

                let sessionId: String?

                init(from decoder: Decoder) throws {
                    let c = try decoder.container(keyedBy: Keys.self)
                    switch try c.decode(Kind.self, forKey: .kind) {
                    case .unopened: sessionId = nil
                    case .opened: sessionId = try c.decode(String.self, forKey: .session_id)
                    }
                }
            }

            let id: String
            let name: String
            let conversation: HomeChat
            let state_line: StateLine
        }

        struct Loose: Decodable {
            let session_id: String
            let title: String
            let has_unread: Bool
            let working: Bool
            let updated_at: String
        }

        @Lossy var spaces: [Space]
        @Lossy var loose: [Loose]
    }

    struct Conversation: Decodable {
        struct Live: Decodable {
            private enum Keys: String, CodingKey { case kind, text, started_at }
            private enum Kind: String, Decodable { case idle, running }

            let row: LiveRow?

            init(from decoder: Decoder) throws {
                let c = try decoder.container(keyedBy: Keys.self)
                switch try c.decode(Kind.self, forKey: .kind) {
                case .idle: row = nil
                case .running:
                    row = LiveRow(
                        text: try c.decode(String.self, forKey: .text),
                        startedAt: Wire.date(try c.decode(String.self, forKey: .started_at))
                    )
                }
            }
        }

        struct Before: Decodable {
            private enum Keys: String, CodingKey { case kind, cursor }
            private enum Kind: String, Decodable { case beginning, earlier }

            let cursor: String?

            init(from decoder: Decoder) throws {
                let c = try decoder.container(keyedBy: Keys.self)
                switch try c.decode(Kind.self, forKey: .kind) {
                case .beginning: cursor = nil
                case .earlier: cursor = try c.decode(String.self, forKey: .cursor)
                }
            }
        }

        struct Chat: Decodable { let session_id: String; let title: String; let updated_at: String; let working: Bool }

        let session_id: String
        let title: String
        let space: Filing
        @Lossy var items: [Item]
        @LossyValue var live: Live?
        @Lossy var chats: [Chat]
        let before: Before
    }

    enum Item: Decodable {
        case user(id: String, text: String, photos: Int, quote: Quote?, files: [String])
        case reply(id: String, markdown: String)
        case handoff(id: String, fromSessionId: String?, fromTitle: String?, markdown: String, at: String)
        case sender(id: String, row: SenderRow)
        case sent(id: String, sessionId: String?, title: String)

        enum Keys: String, CodingKey {
            case kind, id, client, text, photos, files, reply_to, markdown
            case from_session_id, from_title, at, sender, preview, body, failed, chat
            case title
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            switch try c.decode(String.self, forKey: .kind) {
            case "user":
                let id = try c.decode(Client.self, forKey: .client).id ?? c.decode(String.self, forKey: .id)
                self = .user(
                    id: id,
                    text: try c.decode(String.self, forKey: .text),
                    photos: try c.decode(Int.self, forKey: .photos),
                    quote: try c.decode(ReplyTo.self, forKey: .reply_to).quote,
                    files: try c.decode([String].self, forKey: .files)
                )
            case "reply": self = .reply(id: try c.decode(String.self, forKey: .id), markdown: try c.decode(String.self, forKey: .markdown))
            case "handoff":
                self = .handoff(
                    id: try c.decode(String.self, forKey: .id),
                    fromSessionId: try c.decode(String.self, forKey: .from_session_id),
                    fromTitle: try c.decode(ChatTitle.self, forKey: .from_title).title,
                    markdown: try c.decode(String.self, forKey: .markdown),
                    at: try c.decode(String.self, forKey: .at)
                )
            case "sender":
                let sender = try c.decode(Sender.self, forKey: .sender)
                self = .sender(
                    id: try c.decode(String.self, forKey: .id),
                    row: SenderRow(
                        kind: sender.kind,
                        name: sender.name,
                        preview: try c.decode(String.self, forKey: .preview),
                        body: try c.decode(String.self, forKey: .body),
                        failed: try c.decode(Bool.self, forKey: .failed),
                        sessionId: sender.sessionId,
                        at: Wire.date(try c.decode(String.self, forKey: .at))
                    )
                )
            case "sent":
                self = .sent(
                    id: try c.decode(String.self, forKey: .id),
                    sessionId: try c.decode(ChatLink.self, forKey: .chat).sessionId,
                    title: try c.decode(String.self, forKey: .title)
                )
            case let other:
                throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "unknown item \(other)")
            }
        }
    }

    struct Rejection: Decodable { let message: String? }

    private struct Client: Decodable {
        private enum Keys: String, CodingKey { case kind, client_id }
        private enum Kind: String, Decodable { case untracked, tracked }

        let id: String?

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            switch try c.decode(Kind.self, forKey: .kind) {
            case .untracked: id = nil
            case .tracked: id = try c.decode(String.self, forKey: .client_id)
            }
        }
    }

    private struct ReplyTo: Decodable {
        private enum Keys: String, CodingKey { case kind, role, text }
        private enum Kind: String, Decodable { case fresh, quote }
        private enum Role: String, Decodable { case user, assistant }

        let quote: Quote?

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            switch try c.decode(Kind.self, forKey: .kind) {
            case .fresh: quote = nil
            case .quote:
                quote = Quote(
                    fromArden: try c.decode(Role.self, forKey: .role) == .assistant,
                    text: try c.decode(String.self, forKey: .text)
                )
            }
        }
    }

    private struct ChatTitle: Decodable {
        private enum Keys: String, CodingKey { case kind, title }
        private enum Kind: String, Decodable { case unnamed, named }

        let title: String?

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            switch try c.decode(Kind.self, forKey: .kind) {
            case .unnamed: title = nil
            case .named: title = try c.decode(String.self, forKey: .title)
            }
        }
    }

    private struct Sender: Decodable {
        private enum Keys: String, CodingKey { case kind, name, chat }

        let kind: SenderKind
        let name: String?
        let sessionId: String?

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            kind = try c.decode(SenderKind.self, forKey: .kind)
            switch kind {
            case .workflow:
                name = nil
                sessionId = nil
            case .automation, .command:
                name = try c.decode(String.self, forKey: .name)
                sessionId = nil
            case .agent:
                name = try c.decode(String.self, forKey: .name)
                sessionId = try c.decode(ChatLink.self, forKey: .chat).sessionId
            }
        }
    }

    static func date(_ iso: String) -> Date {
        if let date = try? Date(iso, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true)) { return date }
        return (try? Date(iso, strategy: .iso8601)) ?? .now
    }

    static func map(_ home: Home) -> HomeSnapshot {
        HomeSnapshot(
            asks: home.asks.map(map),
            letter: home.letter?.value,
            nextLetterAt: home.next.at.map(date)
        )
    }

    static func map(_ ask: WireAsk) -> Ask {
        switch ask {
        case .question(let id, _, let sessionId, let place, let askedAt, let prompt, let options, let extras):
            .question(Question(
                id: id, sessionId: sessionId, place: place, askedAt: date(askedAt), text: prompt,
                options: options.map { .init(id: $0.id, label: $0.label, detail: $0.detail.text) },
                detail: extras.detail.text, multiple: extras.multiple
            ))
        case .approval(let toolId, let runId, let sessionId, let place, let askedAt, let title, let change):
            .approval(Approval(
                id: toolId, runId: runId, sessionId: sessionId, place: place, askedAt: date(askedAt),
                askedAtStamp: askedAt, title: title,
                change: map(change)
            ))
        }
    }

    static func map(_ change: Change) -> ChangePreview {
        switch change {
        case .diff(let files):
            .diff(files.map { file in
                .init(file: file.file, lines: file.lines.enumerated().map { index, line in
                    ArdenDiffLine(id: index, kind: line.kind == "added" ? .added : line.kind == "removed" ? .removed : .context, text: line.text)
                })
            })
        case .command(let command): .command(command)
        case .summary(let text): .summary(text)
        }
    }

    static func map(_ link: Link) -> Destination? {
        switch link.kind {
        case "session": .session(id: link.id)
        case "space": .space(id: link.id)
        case "url": URL(string: link.id).map { .web($0) }
        default: nil
        }
    }

    static func map(_ spaces: Spaces) -> SpacesSnapshot {
        SpacesSnapshot(
            spaces: spaces.spaces.map { space in
                let line = space.state_line
                let state: SpaceSummary.State = switch line.tone {
                case "working": .working
                case "asks": .asks(line.more > 0 ? "\(line.text) and \(line.more) more" : line.text)
                default: .quiet
                }
                return SpaceSummary(id: space.id, name: space.name, conversationId: space.conversation.sessionId, state: state, preview: line.text.isEmpty ? nil : line.text)
            },
            loose: spaces.loose.map { LooseChat(id: $0.session_id, title: $0.title, unread: $0.has_unread, working: $0.working, updatedAt: date($0.updated_at)) }
        )
    }

    static func map(_ conversation: Conversation) -> ArdenConversation {
        ArdenConversation(
            id: conversation.session_id,
            title: conversation.title,
            spaceId: conversation.space.spaceId,
            items: conversation.items.map { item -> TranscriptItem in
                switch item {
                case .user(let id, let text, let photos, let quote, let files): .user(id: id, text: text, photos: photos, quote: quote, files: files)
                case .reply(let id, let markdown): .reply(id: id, markdown: markdown)
                case .handoff(let id, let from, let title, let markdown, let at):
                    .handoff(id: id, fromSessionId: from, fromTitle: title, markdown: markdown, at: date(at))
                case .sender(let id, let row): .sender(id: id, row: row)
                case .sent(let id, let sessionId, let title): .sent(id: id, sessionId: sessionId, title: title)
                }
            },
            live: conversation.live?.row,
            chats: conversation.chats.map { ChatRef(id: $0.session_id, title: $0.title, updatedAt: date($0.updated_at), working: $0.working) },
            before: conversation.before.cursor
        )
    }
}

typealias ArdenConversation = Conversation
typealias ArdenLetter = Letter
typealias ArdenDiffLine = DiffLine

@propertyWrapper
struct Lossy<Element: Decodable>: Decodable {
    var wrappedValue: [Element]

    init(from decoder: Decoder) throws {
        var container = try decoder.unkeyedContainer()
        var elements: [Element] = []
        while !container.isAtEnd {
            do {
                elements.append(try container.decode(Element.self))
            } catch {
                DecodeLog.dropped(Element.self, error)
                _ = try? container.decode(Skip.self)
            }
        }
        wrappedValue = elements
    }

    private struct Skip: Decodable {}
}

@propertyWrapper
struct LossyValue<Value: Decodable>: Decodable {
    var wrappedValue: Value?

    init(wrappedValue: Value?) { self.wrappedValue = wrappedValue }

    init(from decoder: Decoder) throws {
        do {
            wrappedValue = try Value(from: decoder)
        } catch {
            DecodeLog.dropped(Value.self, error)
            wrappedValue = nil
        }
    }
}

extension KeyedDecodingContainer {
    func decode<Value>(_ type: LossyValue<Value>.Type, forKey key: Key) throws -> LossyValue<Value> {
        try decodeIfPresent(type, forKey: key) ?? LossyValue(wrappedValue: nil)
    }
}

enum DecodeLog {
    static func dropped(_ type: Any.Type, _ error: Error) {
        #if DEBUG
        print("[Arden] dropped \(type) from the Mac: \(error)")
        #endif
    }
}
