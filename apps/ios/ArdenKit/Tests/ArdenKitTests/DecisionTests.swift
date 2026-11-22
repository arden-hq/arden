import ArdenKit
import Foundation
import Testing

private let encoder: JSONEncoder = {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    return encoder
}()

private func object(_ data: Data) throws -> [String: Any] {
    try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
}

@Test func decideArgsCarryTheAskingExactlyAsSent() throws {
    for stamp in ["2026-11-21T09:00:00.123Z", "2026-11-21T13:00:00.123+04:00", "2026-11-21T09:00:00.1230Z"] {
        for approve in [true, false] {
            let args = try object(DecideCommand.args(approvalId: "write", runId: "run-1", approve: approve, askedAt: stamp))
            #expect(args.count == 4)
            #expect(args["run_id"] as? String == "run-1")
            #expect(args["tool_id"] as? String == "write")
            #expect(args["approve"] as? Bool == approve)
            #expect(args["asked_at"] as? String == stamp)
        }
    }
}

@Test func noDecideArgsWithoutTheAsking() {
    #expect(throws: DecideCommand.UnknownAsking()) {
        try DecideCommand.args(approvalId: "write", runId: "run-1", approve: true, askedAt: nil)
    }
    #expect(throws: DecideCommand.UnknownAsking()) {
        try DecideCommand.args(approvalId: "write", runId: "run-1", approve: false, askedAt: nil)
    }
}

@Test func aQueuedDecisionKeepsItsCommandIdAndAskingAcrossARestart() throws {
    let item = OutboxItem(
        id: "cid-allow",
        kind: .decide(approvalId: "write", runId: "run-1", approve: true, askedAt: "2026-11-21T09:00:00.123Z"),
        createdAt: Date(timeIntervalSinceReferenceDate: 785_000_000)
    )
    let restored = try JSONDecoder().decode(OutboxItem.self, from: JSONEncoder().encode(item))
    #expect(restored == item)
    guard case .decide(let approvalId, let runId, let approve, let askedAt) = restored.kind else {
        Issue.record("not a decision")
        return
    }
    let args = try object(DecideCommand.args(approvalId: approvalId, runId: runId, approve: approve, askedAt: askedAt))
    #expect(restored.id == "cid-allow")
    #expect(args["asked_at"] as? String == "2026-11-21T09:00:00.123Z")
}

@Test func itemsTheOlderAppSavedStillLoadAndItsDecisionsHaveNoAsking() throws {
    let older = OutboxSavedBeforeAskedAt.items
    let loaded = try JSONDecoder().decode([OutboxItem].self, from: JSONEncoder().encode(older))
    #expect(loaded.map(\.id) == older.map(\.id))
    #expect(loaded.map(\.askKey) == [nil, nil, nil, .question(id: "q-1"), .question(id: "q-2"), nil, nil])
    #expect(loaded.map(\.listedText) == older.map(\.listedText))

    let kept = loaded.filter { if case .decide = $0.kind { false } else { true } }
    let keptBase = older.filter { if case .decide = $0.kind { false } else { true } }
    #expect(try encoder.encode(kept) == encoder.encode(keptBase))

    let decisions = loaded.compactMap { item -> (Bool, String?)? in
        guard case .decide(let approvalId, let runId, let approve, let askedAt) = item.kind else { return nil }
        #expect(approvalId == "write")
        #expect(runId == "run-1")
        return (approve, askedAt)
    }
    #expect(decisions.map(\.0) == [true, false])
    #expect(decisions.allSatisfy { $0.1 == nil })
    for item in loaded {
        guard case .decide(let approvalId, let runId, let approve, let askedAt) = item.kind else { continue }
        #expect(throws: DecideCommand.UnknownAsking()) {
            try DecideCommand.args(approvalId: approvalId, runId: runId, approve: approve, askedAt: askedAt)
        }
    }
}

private let savedByTheOlderApp = Data("""
    [{"createdAt":785000000,"id":"cid-capture","kind":{"capture":{"target":{"space":{"id":"space-1","name":"Home"}},"text":"Buy milk"}}},
     {"createdAt":785000000,"id":"cid-capture-arden","kind":{"capture":{"target":{"arden":{}},"text":"Call Ana"}}},
     {"createdAt":785000000,"id":"cid-send","kind":{"send":{"sessionId":"chat-1","text":"Hello"}}},
     {"createdAt":785000000,"id":"cid-answer","kind":{"answer":{"optionId":"yes","questionId":"q-1","text":"Yes"}}},
     {"createdAt":785000000,"id":"cid-answer-many","kind":{"answer":{"optionIds":["a","b"],"questionId":"q-2","text":""}}},
     {"createdAt":785000000,"id":"cid-allow","kind":{"decide":{"approvalId":"write","approve":true,"runId":"run-1"}}},
     {"createdAt":785000000,"id":"cid-deny","kind":{"decide":{"approvalId":"write","approve":false,"runId":"run-1"}}}]
    """.utf8)

@Test func theRecordedQueueIsWhatTheOlderAppWrote() throws {
    let written = try JSONSerialization.jsonObject(with: JSONEncoder().encode(OutboxSavedBeforeAskedAt.items)) as? NSArray
    let recorded = try JSONSerialization.jsonObject(with: savedByTheOlderApp) as? NSArray
    #expect(written == recorded)
}

@Test @MainActor func aLoadedQueueDropsOnlyDecisionsWithoutAnAsking() throws {
    let loaded = try JSONDecoder().decode([OutboxItem].self, from: savedByTheOlderApp)
    var saved: [SavedQueue] = []
    let outbox = OutboxQueue(send: { _ in }, persist: { saved.append($0) }, isUnreachable: { _ in false })
    #expect(try outbox.restore(SavedQueue(outbox: loaded)))
    let kept = ["cid-capture", "cid-capture-arden", "cid-send", "cid-answer", "cid-answer-many"]
    #expect(outbox.items.map(\.id) == kept)
    #expect(saved.map { $0.outbox.map(\.id) } == [kept])
    let stamped = OutboxItem(
        id: "cid-new",
        kind: .decide(approvalId: "write", runId: "run-1", approve: false, askedAt: "2026-11-21T09:00:00.123Z"),
        createdAt: .now
    )
    #expect(stamped.canBeSent)
}

private func approval(_ toolId: String, run: String, askedAt: String) -> Approval {
    Approval(
        id: toolId, runId: run, sessionId: "chat-1", place: "Notes", askedAt: Date(timeIntervalSinceReferenceDate: 785_000_000),
        askedAtStamp: askedAt, title: "Write notes.md", change: .summary("Write notes.md")
    )
}

private func decision(_ toolId: String, run: String, askedAt: String, approve: Bool) -> OutboxItem.Kind {
    .decide(approvalId: toolId, runId: run, approve: approve, askedAt: askedAt)
}

@Test func anAskingIsKnownByItsRunToolAndTimeNotItsToolAlone() {
    let first = approval("write", run: "run-1", askedAt: "2026-11-21T09:00:00.123Z")
    let otherRun = approval("write", run: "run-2", askedAt: "2026-11-21T09:00:00.123Z")
    let askedAgain = approval("write", run: "run-1", askedAt: "2026-11-21T09:05:00.000Z")
    #expect(Set([Ask.approval(first).id, Ask.approval(otherRun).id, Ask.approval(askedAgain).id]).count == 3)
    #expect(Ask.approval(first).id == decision("write", run: "run-1", askedAt: "2026-11-21T09:00:00.123Z", approve: true).askKey)
    #expect(Ask.question(Question(id: "q-1", sessionId: "chat-1", place: "Notes", askedAt: .now, text: "Which?", options: [])).id == .question(id: "q-1"))
}

@Test func aHomeTheOlderAppCachedKeepsItsQuestionsAndLetterAndDropsItsUnstampedApprovals() throws {
    let question = Question(
        id: "q-1", sessionId: "chat-1", place: "Notes", askedAt: Date(timeIntervalSinceReferenceDate: 785_000_000),
        text: "Which folder?", options: [.init(id: "a", label: "Docs")]
    )
    let letter = Letter(
        paragraphs: [[.init(text: "Morning.", destination: .session(id: "chat-1"))]],
        writtenAt: Date(timeIntervalSinceReferenceDate: 785_000_000)
    )
    let current = HomeSnapshot(
        asks: [.question(question), .approval(approval("write", run: "run-1", askedAt: "2026-11-21T09:00:00.123Z"))],
        letter: letter,
        nextLetterAt: Date(timeIntervalSinceReferenceDate: 785_100_000)
    )
    var cached = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(current)) as? [String: Any])
    var asks = try #require(cached["asks"] as? [[String: Any]])
    var card = try #require(asks[1]["approval"] as? [String: Any])
    var fields = try #require(card["_0"] as? [String: Any])
    fields.removeValue(forKey: "askedAtStamp")
    card["_0"] = fields
    asks[1]["approval"] = card
    cached["asks"] = asks

    let loaded = try JSONDecoder().decode(HomeSnapshot.self, from: JSONSerialization.data(withJSONObject: cached))
    #expect(loaded.asks == [.question(question)])
    #expect(loaded.letter == letter)
    #expect(loaded.nextLetterAt == current.nextLetterAt)

    let fresh = try JSONDecoder().decode(HomeSnapshot.self, from: JSONEncoder().encode(current))
    #expect(fresh == current)
}

@Test func aPushOffersAnswersOnlyWhenItNamesTheWholeAsking() throws {
    func push(_ extra: String) throws -> PushContent {
        try JSONDecoder().decode(PushContent.self, from: Data("""
            {"kind":"approval","title":"Taxes","body":"Edit notes.md","session_id":"chat-1"\(extra)}
            """.utf8))
    }
    #expect(try push(#","ask_id":"write","run_id":"run-1","asked_at":"2026-11-21T09:00:00.123Z""#).category == PushCategory.approval)
    #expect(try push(#","ask_id":"write","run_id":"run-1""#).category == "")
    #expect(try push(#","ask_id":"write","asked_at":"2026-11-21T09:00:00.123Z""#).category == "")
    #expect(PushCategory.approval != PushCategory.olderApproval)
}

@Test func aNotificationTheOlderAppShowedCannotDecide() {
    let older: [AnyHashable: Any] = ["kind": "approval", "session_id": "chat-1", "ask_id": "write", "run_id": "run-1"]
    #expect(PushedAsking(userInfo: older) == nil)
    var current = older
    current["asked_at"] = "2026-11-21T09:00:00.123Z"
    let asking = PushedAsking(userInfo: current)
    #expect(asking?.toolId == "write")
    #expect(asking?.runId == "run-1")
    #expect(asking?.askedAt == "2026-11-21T09:00:00.123Z")
}

@Test func aPushNamesTheAskingWhenTheMacSendsIt() throws {
    let stamped = try JSONDecoder().decode(PushContent.self, from: Data("""
        {"kind":"approval","title":"Taxes","body":"Edit notes.md","session_id":"chat-1","ask_id":"write","run_id":"run-1","asked_at":"2026-11-21T09:00:00.123Z"}
        """.utf8))
    #expect(stamped.asked_at == "2026-11-21T09:00:00.123Z")
    let older = try JSONDecoder().decode(PushContent.self, from: Data("""
        {"kind":"approval","title":"Taxes","body":"Edit notes.md","session_id":"chat-1","ask_id":"write","run_id":"run-1"}
        """.utf8))
    #expect(older.asked_at == nil)
}

private enum OutboxSavedBeforeAskedAt {
    enum CaptureTarget: Hashable, Sendable, Codable {
        case arden
        case space(id: String, name: String)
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

    static let at = Date(timeIntervalSinceReferenceDate: 785_000_000)
    static let items = [
        OutboxItem(id: "cid-capture", kind: .capture(text: "Buy milk", target: .space(id: "space-1", name: "Home")), createdAt: at),
        OutboxItem(id: "cid-capture-arden", kind: .capture(text: "Call Ana", target: .arden), createdAt: at),
        OutboxItem(id: "cid-send", kind: .send(sessionId: "chat-1", text: "Hello"), createdAt: at),
        OutboxItem(id: "cid-answer", kind: .answer(questionId: "q-1", text: "Yes", optionId: "yes", optionIds: nil), createdAt: at),
        OutboxItem(id: "cid-answer-many", kind: .answer(questionId: "q-2", text: "", optionId: nil, optionIds: ["a", "b"]), createdAt: at),
        OutboxItem(id: "cid-allow", kind: .decide(approvalId: "write", runId: "run-1", approve: true), createdAt: at),
        OutboxItem(id: "cid-deny", kind: .decide(approvalId: "write", runId: "run-1", approve: false), createdAt: at),
    ]
}
