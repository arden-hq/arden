import Foundation

public enum AskKey: Hashable, Sendable, Codable {
    case question(id: String)
    case approval(runId: String, toolId: String, askedAt: String)
}

public enum Ask: Identifiable, Equatable, Sendable, Codable {
    case question(Question)
    case approval(Approval)

    public var id: AskKey {
        switch self {
        case .question(let question): .question(id: question.id)
        case .approval(let approval): approval.key
        }
    }

    public var place: String {
        switch self {
        case .question(let question): question.place
        case .approval(let approval): approval.place
        }
    }

    public var askedAt: Date {
        switch self {
        case .question(let question): question.askedAt
        case .approval(let approval): approval.askedAt
        }
    }

    public var sessionId: String {
        switch self {
        case .question(let question): question.sessionId
        case .approval(let approval): approval.sessionId
        }
    }
}

public struct Question: Identifiable, Equatable, Sendable, Codable {
    public struct Option: Identifiable, Equatable, Sendable, Codable {
        public let id: String
        public let label: String
        public var detail: String? = nil

        public init(id: String, label: String, detail: String? = nil) {
            self.id = id
            self.label = label
            self.detail = detail
        }
    }

    public let id: String
    public let sessionId: String
    public let place: String
    public let askedAt: Date
    public let text: String
    public let options: [Option]
    public var detail: String? = nil
    public var multiple: Bool? = nil

    public init(
        id: String, sessionId: String, place: String, askedAt: Date, text: String, options: [Option],
        detail: String? = nil, multiple: Bool? = nil
    ) {
        self.id = id
        self.sessionId = sessionId
        self.place = place
        self.askedAt = askedAt
        self.text = text
        self.options = options
        self.detail = detail
        self.multiple = multiple
    }
}

public struct Approval: Identifiable, Equatable, Sendable, Codable {
    public let id: String
    public let runId: String
    public let sessionId: String
    public let place: String
    public let askedAt: Date
    public let askedAtStamp: String
    public let title: String
    public let change: ChangePreview
    public var actionLabel: String? = nil

    public init(
        id: String, runId: String, sessionId: String, place: String, askedAt: Date, askedAtStamp: String,
        title: String, change: ChangePreview, actionLabel: String? = nil
    ) {
        self.id = id
        self.runId = runId
        self.sessionId = sessionId
        self.place = place
        self.askedAt = askedAt
        self.askedAtStamp = askedAtStamp
        self.title = title
        self.change = change
        self.actionLabel = actionLabel
    }

    public var key: AskKey { .approval(runId: runId, toolId: id, askedAt: askedAtStamp) }
}

public enum ChangePreview: Equatable, Sendable, Codable {
    public struct File: Equatable, Sendable, Codable, Identifiable {
        public let file: String
        public let lines: [DiffLine]
        public var id: String { file }

        public init(file: String, lines: [DiffLine]) {
            self.file = file
            self.lines = lines
        }
    }

    case diff([File])
    case command(String)
    case summary(String)
}

public struct DiffLine: Equatable, Sendable, Codable, Identifiable {
    public enum Kind: Equatable, Sendable, Codable { case context, added, removed }
    public let id: Int
    public let kind: Kind
    public let text: String

    public init(id: Int, kind: Kind, text: String) {
        self.id = id
        self.kind = kind
        self.text = text
    }
}

public enum Destination: Hashable, Sendable, Codable {
    case home
    case space(id: String)
    case session(id: String)
    case web(URL)
}

public struct Letter: Equatable, Sendable, Codable {
    public struct Segment: Equatable, Sendable, Codable {
        public let text: String
        public let destination: Destination?

        public init(text: String, destination: Destination?) {
            self.text = text
            self.destination = destination
        }
    }

    public let paragraphs: [[Segment]]
    public let writtenAt: Date

    public init(paragraphs: [[Segment]], writtenAt: Date) {
        self.paragraphs = paragraphs
        self.writtenAt = writtenAt
    }
}

public struct HomeSnapshot: Equatable, Sendable, Codable {
    public var asks: [Ask]
    public var letter: Letter?
    public var nextLetterAt: Date?

    public init(asks: [Ask], letter: Letter?, nextLetterAt: Date?) {
        self.asks = asks
        self.letter = letter
        self.nextLetterAt = nextLetterAt
    }

    private enum CodingKeys: String, CodingKey { case asks, letter, nextLetterAt }
    private struct Skipped: Decodable {}

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        var list = try c.nestedUnkeyedContainer(forKey: .asks)
        var asks: [Ask] = []
        while !list.isAtEnd {
            if let ask = try? list.decode(Ask.self) { asks.append(ask) } else { _ = try list.decode(Skipped.self) }
        }
        self.asks = asks
        letter = try c.decodeIfPresent(Letter.self, forKey: .letter)
        nextLetterAt = try c.decodeIfPresent(Date.self, forKey: .nextLetterAt)
    }
}
