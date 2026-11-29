import Foundation

public struct ComposerDraft<Attachment> {
    public struct Sent {
        public let text: String
        public let attachments: [Attachment]
    }

    public static var limit: Int { 4 }

    public var text = ""
    public private(set) var attachments: [Attachment] = []

    public init() {}

    public var hasContent: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty
    }

    public var canSend: Bool { hasContent && reserved == 0 && attachments.count <= Self.limit }

    public private(set) var reserved = 0

    public var room: Int { max(0, Self.limit - attachments.count - reserved) }

    public var overLimit: Bool { attachments.count + reserved > Self.limit }

    public mutating func take() -> Sent? {
        guard canSend else { return nil }
        let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let sent = Sent(text: message, attachments: attachments)
        text = ""
        attachments = []
        return sent
    }

    public mutating func putBack(_ sent: Sent) {
        text = [sent.text, text].filter { !$0.isEmpty }.joined(separator: "\n\n")
        attachments = sent.attachments + attachments
    }

    public mutating func add(_ new: [Attachment]) {
        attachments += new.prefix(room)
    }

    public mutating func reserve(_ count: Int) {
        reserved += count
    }

    public mutating func fill(_ count: Int, with new: [Attachment]) {
        attachments += new
        reserved -= count
    }

    public mutating func removeAll(where shouldRemove: (Attachment) -> Bool) {
        attachments.removeAll(where: shouldRemove)
    }
}
