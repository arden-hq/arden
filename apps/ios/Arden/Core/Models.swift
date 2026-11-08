import Foundation

struct MacPresence: Equatable, Sendable {
    enum Link: Equatable, Sendable {
        case connected
        case connecting
        case unreachable
        case revoked
    }

    enum Mac: Equatable, Sendable {
        case online
        case asleep(since: Date)
        case offline(since: Date)
    }

    enum State: Equatable, Sendable {
        case online
        case connecting
        case asleep(since: Date)
        case offline(since: Date)
        case unreachable
        case revoked
    }

    var name: String
    var link: Link
    var mac: Mac?

    var state: State {
        switch (link, mac) {
        case (.revoked, _): .revoked
        case (.unreachable, _): .unreachable
        case (.connecting, .none), (.connecting, .online), (.connected, .none): .connecting
        case (_, .online): .online
        case (_, .asleep(let since)): .asleep(since: since)
        case (_, .offline(let since)): .offline(since: since)
        }
    }

    var isReachable: Bool { state == .online }
}

enum Ask: Identifiable, Equatable, Sendable, Codable {
    case question(Question)
    case approval(Approval)

    var id: String {
        switch self {
        case .question(let question): question.id
        case .approval(let approval): approval.id
        }
    }

    var place: String {
        switch self {
        case .question(let question): question.place
        case .approval(let approval): approval.place
        }
    }

    var askedAt: Date {
        switch self {
        case .question(let question): question.askedAt
        case .approval(let approval): approval.askedAt
        }
    }

    var sessionId: String {
        switch self {
        case .question(let question): question.sessionId
        case .approval(let approval): approval.sessionId
        }
    }
}

struct Question: Identifiable, Equatable, Sendable, Codable {
    struct Option: Identifiable, Equatable, Sendable, Codable {
        let id: String
        let label: String
        var detail: String? = nil
    }

    let id: String
    let sessionId: String
    let place: String
    let askedAt: Date
    let text: String
    let options: [Option]
    var detail: String? = nil
    var multiple: Bool? = nil
}

struct Approval: Identifiable, Equatable, Sendable, Codable {
    let id: String
    let runId: String
    let sessionId: String
    let place: String
    let askedAt: Date
    let title: String
    let change: ChangePreview
}

enum ChangePreview: Equatable, Sendable, Codable {
    struct File: Equatable, Sendable, Codable, Identifiable {
        let file: String
        let lines: [DiffLine]
        var id: String { file }
    }

    case diff([File])
    case command(String)
    case summary(String)
}

struct DiffLine: Equatable, Sendable, Codable, Identifiable {
    enum Kind: Equatable, Sendable, Codable { case context, added, removed }
    let id: Int
    let kind: Kind
    let text: String
}

enum Destination: Hashable, Sendable, Codable {
    case space(id: String)
    case session(id: String)
    case web(URL)
}

struct Letter: Equatable, Sendable, Codable {
    struct Segment: Equatable, Sendable, Codable {
        let text: String
        let destination: Destination?
    }

    let paragraphs: [[Segment]]
    let writtenAt: Date
}

struct HomeSnapshot: Equatable, Sendable, Codable {
    var asks: [Ask]
    var letter: Letter?
    var nextLetterAt: Date?
}

struct SpaceSummary: Identifiable, Equatable, Sendable, Codable {
    enum State: Equatable, Sendable, Codable {
        case working
        case asks(String)
        case quiet
    }

    let id: String
    let name: String
    let conversationId: String?
    let state: State
}

struct LooseChat: Identifiable, Equatable, Sendable, Codable {
    let id: String
    let title: String
    let unread: Bool
    var working: Bool? = nil
    let updatedAt: Date
}

struct SpacesSnapshot: Equatable, Sendable, Codable {
    var spaces: [SpaceSummary]
    var loose: [LooseChat]
}

struct ChatRef: Identifiable, Equatable, Sendable, Codable {
    let id: String
    let title: String
    let updatedAt: Date
    let working: Bool
}

enum SenderKind: String, Equatable, Sendable, Codable {
    case agent, automation, workflow, command

    var word: String {
        switch self {
        case .agent: "Agent"
        case .automation: "Automation"
        case .workflow: "Workflow"
        case .command: "Command"
        }
    }

    var symbol: String {
        switch self {
        case .agent: "cpu"
        case .automation: "calendar.badge.clock"
        case .workflow: "square.3.layers.3d"
        case .command: "terminal"
        }
    }
}

struct SenderRow: Equatable, Sendable, Codable {
    let kind: SenderKind
    let name: String?
    let preview: String
    let body: String
    let failed: Bool
    let sessionId: String?
    let at: Date
}

struct Quote: Equatable, Sendable, Codable {
    let fromArden: Bool
    let text: String
}

struct ReplyTarget: Equatable, Sendable {
    let messageId: String
    let fromArden: Bool
    let content: String
}

enum TranscriptItem: Identifiable, Equatable, Sendable, Codable {
    case user(id: String, text: String, photos: Int = 0, quote: Quote? = nil, recipe: String? = nil, files: [String] = [])
    case work(id: String, summary: String, seconds: Int?)
    case reply(id: String, markdown: String)
    case handoff(id: String, fromSessionId: String?, fromTitle: String?, markdown: String, at: Date)
    case sender(id: String, row: SenderRow)
    case sent(id: String, sessionId: String?, title: String)

    var id: String {
        switch self {
        case .user(let id, _, _, _, _, _): "user:\(id)"
        case .work(let turnId, _, _): "work:\(turnId)"
        case .reply(let id, _): "reply:\(id)"
        case .handoff(let id, _, _, _, _): "handoff:\(id)"
        case .sender(let id, _): "sender:\(id)"
        case .sent(let id, _, _): "sent:\(id)"
        }
    }

    var isVisible: Bool {
        switch self {
        case .user(_, let text, let photos, _, _, let files): photos > 0 || !files.isEmpty || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .work(_, let summary, _): !summary.isEmpty
        case .reply(_, let markdown): !markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .handoff, .sender, .sent: true
        }
    }
}

struct TurnSteps: Equatable, Sendable {
    enum Step: Identifiable, Equatable, Sendable {
        enum State: Equatable, Sendable { case done, failed, running }
        case tool(id: String, title: String, detail: String?, state: State, seconds: Int?)
        case note(id: String, text: String)

        var id: String {
            switch self {
            case .tool(let id, _, _, _, _), .note(let id, _): id
            }
        }
    }

    let turnId: String
    let steps: [Step]
}

struct LiveRow: Equatable, Sendable, Codable {
    let text: String
    let startedAt: Date
}

struct Conversation: Identifiable, Equatable, Sendable, Codable {
    let id: String
    var title: String
    var spaceId: String?
    var items: [TranscriptItem]
    var live: LiveRow?
    var chats: [ChatRef]
    var before: String? = nil
}

extension Conversation {
    init(from decoder: Decoder) throws {
        enum Keys: String, CodingKey { case id, title, spaceId, items, live, chats, before }
        let c = try decoder.container(keyedBy: Keys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decode(String.self, forKey: .title)
        spaceId = try c.decodeIfPresent(String.self, forKey: .spaceId)
        items = try c.decode(Lossy<TranscriptItem>.self, forKey: .items).wrappedValue
        live = try c.decodeIfPresent(LiveRow.self, forKey: .live)
        chats = try c.decode([ChatRef].self, forKey: .chats)
        before = try c.decodeIfPresent(String.self, forKey: .before)
    }
}

enum CaptureTarget: Hashable, Sendable, Codable {
    case arden
    case space(id: String, name: String)

    var label: String {
        switch self {
        case .arden: "Arden picks"
        case .space(_, let name): name
        }
    }
}

struct OutboxItem: Identifiable, Equatable, Sendable, Codable {
    enum Kind: Equatable, Sendable, Codable {
        case capture(text: String, target: CaptureTarget)
        case send(sessionId: String, text: String)
        case answer(questionId: String, text: String, optionId: String?, optionIds: [String]?)
        case decide(approvalId: String, runId: String, approve: Bool)
    }

    let id: String
    let kind: Kind
    let createdAt: Date

    var askId: String? {
        switch kind {
        case .answer(let id, _, _, _), .decide(let id, _, _): id
        case .capture, .send: nil
        }
    }

    var listedText: String? {
        switch kind {
        case .capture(let text, _), .send(_, let text): text
        case .answer, .decide: nil
        }
    }
}

extension MacPresence.State {
    var words: String {
        switch self {
        case .online: "Connected"
        case .connecting: "Connecting…"
        case .unreachable: "Can't connect"
        case .revoked: "Removed on the Mac"
        case .asleep(let since): "Asleep since \(RelativeTime.clock(since))"
        case .offline(let since): "Offline since \(RelativeTime.clock(since))"
        }
    }
}
