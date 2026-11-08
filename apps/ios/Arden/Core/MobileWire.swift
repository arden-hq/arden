import Foundation

enum Wire {
    struct Home: Decodable {
        @Lossy var asks: [WireAsk]
        @LossyValue var letter: Letter?
        let next_at: String?
    }

    struct Letter: Decodable {
        struct Segment: Decodable { let text: String; let link: Link? }
        let run_id: String
        let generated_at: String
        @Lossy var paragraphs: [Lossy<Segment>]
    }

    struct Link: Decodable {
        let kind: String
        let id: String
    }

    struct DiffLine: Decodable { let kind: String; let text: String }
    struct DiffFile: Decodable { let file: String; let lines: [DiffLine] }
    struct Option: Decodable { let id: String; let label: String; let detail: String? }
    struct QuestionExtras: Decodable { let detail: String?; let multiple: Bool? }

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
                        detail: try c.decodeIfPresent(String.self, forKey: .detail),
                        multiple: try c.decodeIfPresent(Bool.self, forKey: .multiple)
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
            let id: String
            let name: String
            let conversation_session_id: String?
            let state_line: StateLine
        }

        struct Loose: Decodable {
            let session_id: String
            let title: String
            let has_unread: Bool
            let working: Bool?
            let updated_at: String
        }

        @Lossy var spaces: [Space]
        @Lossy var loose: [Loose]
    }

    struct Conversation: Decodable {
        struct Live: Decodable { let text: String; let started_at: String }
        struct Chat: Decodable { let session_id: String; let title: String; let updated_at: String; let working: Bool }

        let session_id: String
        let title: String
        let space_id: String?
        @Lossy var items: [Item]
        @LossyValue var live_row: Live?
        @Lossy var chats: [Chat]
        let before: String?
    }

    enum Item: Decodable {
        case user(id: String, text: String, photos: Int, quote: Quote?, recipe: String?, files: [String])
        case work(turnId: String, summary: String, seconds: Int?)
        case reply(id: String, markdown: String)
        case handoff(id: String, fromSessionId: String?, fromTitle: String?, markdown: String, at: String)
        case sender(id: String, sender: String, name: String?, preview: String, body: String, failed: Bool, sessionId: String?, at: String)
        case sent(id: String, sessionId: String?, title: String)

        enum Keys: String, CodingKey {
            case kind, id, client_id, text, photos, files, reply_to, recipe, turn_id, summary, seconds, markdown
            case from_session_id, from_title, at, sender, name, preview, body, failed, session_id
            case title
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: Keys.self)
            switch try c.decode(String.self, forKey: .kind) {
            case "user":
                let id = try c.decodeIfPresent(String.self, forKey: .client_id) ?? c.decode(String.self, forKey: .id)
                let reply = try c.decodeIfPresent(ReplyTo.self, forKey: .reply_to)
                self = .user(
                    id: id,
                    text: try c.decode(String.self, forKey: .text),
                    photos: try c.decodeIfPresent(Int.self, forKey: .photos) ?? 0,
                    quote: reply.map { Quote(fromArden: $0.role == "assistant", text: $0.text) },
                    recipe: try c.decodeIfPresent(String.self, forKey: .recipe),
                    files: try c.decodeIfPresent([String].self, forKey: .files) ?? []
                )
            case "work":
                self = .work(
                    turnId: try c.decode(String.self, forKey: .turn_id),
                    summary: try c.decode(String.self, forKey: .summary),
                    seconds: try c.decodeIfPresent(Int.self, forKey: .seconds)
                )
            case "reply": self = .reply(id: try c.decode(String.self, forKey: .id), markdown: try c.decode(String.self, forKey: .markdown))
            case "handoff":
                self = .handoff(
                    id: try c.decode(String.self, forKey: .id),
                    fromSessionId: try c.decodeIfPresent(String.self, forKey: .from_session_id),
                    fromTitle: try c.decodeIfPresent(String.self, forKey: .from_title),
                    markdown: try c.decode(String.self, forKey: .markdown),
                    at: try c.decode(String.self, forKey: .at)
                )
            case "sender":
                self = .sender(
                    id: try c.decode(String.self, forKey: .id),
                    sender: try c.decode(String.self, forKey: .sender),
                    name: try c.decodeIfPresent(String.self, forKey: .name),
                    preview: try c.decode(String.self, forKey: .preview),
                    body: try c.decode(String.self, forKey: .body),
                    failed: try c.decode(Bool.self, forKey: .failed),
                    sessionId: try c.decodeIfPresent(String.self, forKey: .session_id),
                    at: try c.decode(String.self, forKey: .at)
                )
            case "sent":
                self = .sent(
                    id: try c.decode(String.self, forKey: .id),
                    sessionId: try c.decodeIfPresent(String.self, forKey: .session_id),
                    title: try c.decode(String.self, forKey: .title)
                )
            case let other:
                throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "unknown item \(other)")
            }
        }
    }

    struct Rejection: Decodable { let message: String? }
    struct ReplyTo: Decodable { let role: String; let text: String }

    struct TurnSteps: Decodable {
        enum Step: Decodable {
            case tool(id: String, title: String, detail: String?, state: String, seconds: Int?)
            case note(id: String, text: String)

            enum Keys: String, CodingKey { case kind, id, title, detail, state, seconds, text }

            init(from decoder: Decoder) throws {
                let c = try decoder.container(keyedBy: Keys.self)
                let id = try c.decode(String.self, forKey: .id)
                switch try c.decode(String.self, forKey: .kind) {
                case "note":
                    self = .note(id: id, text: try c.decode(String.self, forKey: .text))
                case "tool":
                    self = .tool(
                        id: id,
                        title: try c.decode(String.self, forKey: .title),
                        detail: try c.decodeIfPresent(String.self, forKey: .detail),
                        state: try c.decode(String.self, forKey: .state),
                        seconds: try c.decodeIfPresent(Int.self, forKey: .seconds)
                    )
                case let other:
                    throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "unknown step \(other)")
                }
            }
        }

        let turn_id: String
        @Lossy var steps: [Step]
    }

    static func map(_ steps: TurnSteps) -> ArdenTurnSteps {
        ArdenTurnSteps(turnId: steps.turn_id, steps: steps.steps.map { step in
            switch step {
            case .tool(let id, let title, let detail, let state, let seconds):
                .tool(id: id, title: title, detail: detail, state: state == "failed" ? .failed : state == "running" ? .running : .done, seconds: seconds)
            case .note(let id, let text):
                .note(id: id, text: text)
            }
        })
    }


    static func date(_ iso: String) -> Date {
        if let date = try? Date(iso, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true)) { return date }
        return (try? Date(iso, strategy: .iso8601)) ?? .now
    }

    static func map(_ home: Home) -> HomeSnapshot {
        HomeSnapshot(
            asks: home.asks.map(map),
            letter: home.letter.map { letter in
                ArdenLetter(
                    paragraphs: letter.paragraphs.map { $0.wrappedValue.map { .init(text: $0.text, destination: $0.link.flatMap(map)) } },
                    writtenAt: date(letter.generated_at)
                )
            },
            nextLetterAt: home.next_at.map(date)
        )
    }

    static func map(_ ask: WireAsk) -> Ask {
        switch ask {
        case .question(let id, _, let sessionId, let place, let askedAt, let prompt, let options, let extras):
            .question(Question(
                id: id, sessionId: sessionId, place: place, askedAt: date(askedAt), text: prompt,
                options: options.map { .init(id: $0.id, label: $0.label, detail: $0.detail) },
                detail: extras.detail, multiple: extras.multiple
            ))
        case .approval(let toolId, let runId, let sessionId, let place, let askedAt, let title, let change):
            .approval(Approval(
                id: toolId, runId: runId, sessionId: sessionId, place: place, askedAt: date(askedAt), title: title,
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
                return SpaceSummary(id: space.id, name: space.name, conversationId: space.conversation_session_id, state: state)
            },
            loose: spaces.loose.map { LooseChat(id: $0.session_id, title: $0.title, unread: $0.has_unread, working: $0.working ?? false, updatedAt: date($0.updated_at)) }
        )
    }

    static func map(_ conversation: Conversation) -> ArdenConversation {
        ArdenConversation(
            id: conversation.session_id,
            title: conversation.title,
            spaceId: conversation.space_id,
            items: conversation.items.compactMap { item -> TranscriptItem? in
                switch item {
                case .user(let id, let text, let photos, let quote, let recipe, let files): .user(id: id, text: text, photos: photos, quote: quote, recipe: recipe, files: files)
                case .work(let turnId, let summary, let seconds): .work(id: turnId, summary: summary, seconds: seconds)
                case .reply(let id, let markdown): .reply(id: id, markdown: markdown)
                case .handoff(let id, let from, let title, let markdown, let at):
                    .handoff(id: id, fromSessionId: from, fromTitle: title, markdown: markdown, at: date(at))
                case .sender(let id, let sender, let name, let preview, let body, let failed, let sessionId, let at):
                    SenderKind(rawValue: sender).map {
                        .sender(id: id, row: SenderRow(kind: $0, name: name, preview: preview, body: body, failed: failed, sessionId: sessionId, at: date(at)))
                    }
                case .sent(let id, let sessionId, let title): .sent(id: id, sessionId: sessionId, title: title)
                }
            },
            live: conversation.live_row.map { LiveRow(text: $0.text, startedAt: date($0.started_at)) },
            chats: conversation.chats.map { ChatRef(id: $0.session_id, title: $0.title, updatedAt: date($0.updated_at), working: $0.working) },
            before: conversation.before
        )
    }
}

typealias ArdenConversation = Conversation
typealias ArdenTurnSteps = TurnSteps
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
