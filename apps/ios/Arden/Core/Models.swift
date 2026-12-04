import ArdenKit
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
    var preview: String? = nil
    var updatedAt: Date? = nil
    var unread: Bool = false

    init(
        id: String,
        name: String,
        conversationId: String?,
        state: State,
        preview: String? = nil,
        updatedAt: Date? = nil,
        unread: Bool = false
    ) {
        self.id = id
        self.name = name
        self.conversationId = conversationId
        self.state = state
        self.preview = preview
        self.updatedAt = updatedAt
        self.unread = unread
    }

    init(from decoder: Decoder) throws {
        enum Keys: String, CodingKey { case id, name, conversationId, state, preview, updatedAt, unread }
        let c = try decoder.container(keyedBy: Keys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        conversationId = try c.decodeIfPresent(String.self, forKey: .conversationId)
        state = try c.decode(State.self, forKey: .state)
        preview = try c.decodeIfPresent(String.self, forKey: .preview)
        updatedAt = try c.decodeIfPresent(Date.self, forKey: .updatedAt)
        unread = try c.decodeIfPresent(Bool.self, forKey: .unread) ?? false
    }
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
    case user(id: String, text: String, photos: Int = 0, quote: Quote? = nil, files: [String] = [])
    case reply(id: String, markdown: String)
    case handoff(id: String, fromSessionId: String?, fromTitle: String?, markdown: String, at: Date)
    case sender(id: String, row: SenderRow)
    case sent(id: String, sessionId: String?, title: String)
    case file(id: String, name: String, detail: String)

    var id: String {
        switch self {
        case .user(let id, _, _, _, _): "user:\(id)"
        case .reply(let id, _): "reply:\(id)"
        case .handoff(let id, _, _, _, _): "handoff:\(id)"
        case .sender(let id, _): "sender:\(id)"
        case .sent(let id, _, _): "sent:\(id)"
        case .file(let id, _, _): "file:\(id)"
        }
    }

    var isVisible: Bool {
        switch self {
        case .user(_, let text, let photos, _, let files): photos > 0 || !files.isEmpty || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .reply(_, let markdown): !markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .handoff, .sender, .sent, .file: true
        }
    }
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
