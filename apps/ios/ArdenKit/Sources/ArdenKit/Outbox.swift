import Foundation

public enum CaptureTarget: Hashable, Sendable, Codable {
    case arden
    case space(id: String, name: String)

    public var label: String {
        switch self {
        case .arden: "Arden picks"
        case .space(_, let name): name
        }
    }
}

public struct OutboxItem: Identifiable, Equatable, Sendable, Codable {
    public enum Kind: Equatable, Sendable, Codable {
        case capture(text: String, target: CaptureTarget)
        case send(sessionId: String, text: String)
        case answer(questionId: String, text: String, optionId: String?, optionIds: [String]?)
        case decide(approvalId: String, runId: String, approve: Bool, askedAt: String?)

        public var askKey: AskKey? {
            switch self {
            case .answer(let questionId, _, _, _): .question(id: questionId)
            case .decide(let approvalId, let runId, _, let askedAt?): .approval(runId: runId, toolId: approvalId, askedAt: askedAt)
            case .decide, .capture, .send: nil
            }
        }
    }

    public let id: String
    public let kind: Kind
    public let createdAt: Date

    public init(id: String, kind: Kind, createdAt: Date) {
        self.id = id
        self.kind = kind
        self.createdAt = createdAt
    }

    public var askKey: AskKey? { kind.askKey }

    public var listedText: String? {
        switch kind {
        case .capture(let text, _), .send(_, let text): text
        case .answer, .decide: nil
        }
    }

    public var canBeSent: Bool {
        if case .decide(_, _, _, nil) = kind { false } else { true }
    }
}

public enum DecideCommand {
    public struct UnknownAsking: Error, Equatable {
        public init() {}
    }

    private struct Args: Encodable {
        let run_id: String
        let tool_id: String
        let approve: Bool
        let asked_at: String
    }

    public static func args(approvalId: String, runId: String, approve: Bool, askedAt: String?) throws -> Data {
        guard let askedAt else { throw UnknownAsking() }
        return try JSONEncoder().encode(Args(run_id: runId, tool_id: approvalId, approve: approve, asked_at: askedAt))
    }
}
