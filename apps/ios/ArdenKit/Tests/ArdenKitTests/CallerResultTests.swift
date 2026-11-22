import Foundation
import Testing
import ArdenKit

private struct Offline: Error {}
private struct Refused: Error {}
private struct DiskFull: Error {}

@MainActor
private final class Mac {
    var refusing: Set<String> = []
    var holding: Set<String> = []
    private(set) var sent: [String] = []
    private var held: [String: CheckedContinuation<Void, Never>] = [:]

    func send(_ item: OutboxItem) async throws {
        sent.append(item.id)
        if holding.contains(item.id) { await withCheckedContinuation { held[item.id] = $0 } }
        if refusing.contains(item.id) { throw Refused() }
    }

    func release(_ id: String) {
        holding.remove(id)
        held.removeValue(forKey: id)?.resume()
    }
}

@MainActor
private final class Store {
    var full = false
    private(set) var saved = SavedQueue()

    func save(_ queue: SavedQueue) throws {
        guard !full else { throw DiskFull() }
        saved = queue
    }
}

@MainActor
private func queue(_ mac: Mac, _ store: Store) -> OutboxQueue {
    OutboxQueue(send: { try await mac.send($0) }, persist: { try store.save($0) }, isUnreachable: { $0 is Offline })
}

@MainActor
private func settle(_ condition: () -> Bool = { false }) async {
    for _ in 0..<200 where !condition() { await Task.yield() }
}

private let stamp = "2026-11-21T09:00:00.000Z"
private let card = AskKey.approval(runId: "run-1", toolId: "write", askedAt: stamp)

private func decide(_ approve: Bool, run: String = "run-1") -> OutboxItem.Kind {
    .decide(approvalId: "write", runId: run, approve: approve, askedAt: stamp)
}

@Test @MainActor func anAllowTheMacRefusedIsNotShownAsAllowedWhenItsRemovalCannotBeSaved() async {
    let mac = Mac()
    let store = Store()
    let outbox = queue(mac, store)
    #expect(await outbox.submit(decide(true), id: "cid-allow", reachable: false))
    mac.refusing = ["cid-allow"]
    store.full = true
    await outbox.drain()
    #expect(store.saved.outbox.map(\.id) == ["cid-allow"])
    #expect(outbox.queued.isEmpty)
    #expect(!outbox.isPending(card))

    store.full = false
    await outbox.drain()
    #expect(mac.sent == ["cid-allow"])
    #expect(store.saved.outbox.isEmpty)
    #expect(await outbox.submit(decide(false), id: "cid-deny", reachable: false))
}

@MainActor
private final class Caller {
    private(set) var result: Bool?
    private(set) var task: Task<Void, Never>?

    init(_ submit: @escaping @MainActor () async -> Bool) {
        task = Task { self.result = await submit() }
    }
}

@Test @MainActor func anAnswerReturnsWhenTheMacTakesItNotWhenALaterOneDoes() async {
    let mac = Mac()
    let outbox = queue(mac, Store())
    mac.holding = ["cid-a", "cid-b"]
    let a = Caller { await outbox.submit(decide(true), id: "cid-a", reachable: true) }
    await settle { mac.sent == ["cid-a"] }
    let b = Caller { await outbox.submit(decide(true, run: "run-2"), id: "cid-b", reachable: true) }
    await settle()
    mac.release("cid-a")
    await settle { a.result != nil }
    #expect(a.result == true)
    #expect(b.result == nil)
    await settle { mac.sent == ["cid-a", "cid-b"] }
    mac.release("cid-b")
    await settle { b.result != nil }
    #expect(b.result == true)
}

@Test @MainActor func aRefusedAnswerReturnsFalseWhileALaterOneWaits() async {
    let mac = Mac()
    let outbox = queue(mac, Store())
    mac.holding = ["cid-a", "cid-b"]
    mac.refusing = ["cid-a"]
    let a = Caller { await outbox.submit(decide(true), id: "cid-a", reachable: true) }
    await settle { mac.sent == ["cid-a"] }
    let b = Caller { await outbox.submit(decide(true, run: "run-2"), id: "cid-b", reachable: true) }
    await settle()
    mac.release("cid-a")
    await settle { a.result != nil }
    #expect(a.result == false)
    await settle { mac.sent == ["cid-a", "cid-b"] }
    mac.release("cid-b")
    await settle { b.result != nil }
    #expect(b.result == true)
}

@Test @MainActor func aCancelledCallerWhoseAnswerIsOnItsWayGetsTheMacsResult() async {
    let mac = Mac()
    let store = Store()
    let outbox = queue(mac, store)
    mac.holding = ["cid-a"]
    let a = Caller { await outbox.submit(decide(true), id: "cid-a", reachable: true) }
    await settle { mac.sent == ["cid-a"] }
    a.task?.cancel()
    await settle()
    #expect(a.result == nil)
    #expect(store.saved.outbox.map(\.id) == ["cid-a"])
    #expect(outbox.isPending(card))
    mac.release("cid-a")
    await settle { a.result != nil }
    #expect(a.result == true)
    #expect(store.saved == SavedQueue(outbox: [], answered: [card]))
}

@Test @MainActor func aCancelledQueuedReplyIsSavedBeforeItCountsAsSentOrSaysItWasNot() async {
    let mac = Mac()
    let store = Store()
    let outbox = queue(mac, store)
    func reply(_ id: String) -> OutboxItem.Kind { .answer(questionId: id, text: "Docs", optionId: nil, optionIds: nil) }
    mac.holding = ["cid-a"]
    let a = Caller { await outbox.submit(decide(true), id: "cid-a", reachable: true) }
    await settle { mac.sent == ["cid-a"] }
    let first = Caller { await outbox.submit(reply("q-1"), id: "cid-1", reachable: true) }
    await settle()
    first.task?.cancel()
    await settle { first.result != nil }
    #expect(first.result == true)
    #expect(store.saved.outbox.map(\.id) == ["cid-a", "cid-1"])
    mac.release("cid-a")
    await settle { a.result != nil }
    await outbox.drain()
    #expect(mac.sent == ["cid-a", "cid-1"])
}

@Test @MainActor func aCancelledReplyThatCannotBeSavedIsNeverSent() async {
    let mac = Mac()
    let store = Store()
    let outbox = queue(mac, store)
    func reply(_ id: String) -> OutboxItem.Kind { .answer(questionId: id, text: "Docs", optionId: nil, optionIds: nil) }
    mac.holding = ["cid-a"]
    let a = Caller { await outbox.submit(decide(true), id: "cid-a", reachable: true) }
    await settle { mac.sent == ["cid-a"] }
    store.full = true
    let b = Caller { await outbox.submit(reply("q-1"), id: "cid-b", reachable: true) }
    await settle()
    b.task?.cancel()
    await settle { b.result != nil }
    #expect(b.result == false)
    store.full = false
    mac.release("cid-a")
    await settle { a.result != nil }
    await outbox.drain()
    #expect(mac.sent == ["cid-a"])
    #expect(outbox.items.isEmpty)
}

@Test @MainActor func aCancelledReplyAlreadyOnItsWayReturnsWhatTheMacSays() async {
    let mac = Mac()
    let store = Store()
    let outbox = queue(mac, store)
    mac.holding = ["cid-b"]
    store.full = true
    let b = Caller {
        await outbox.submit(.answer(questionId: "q-1", text: "Docs", optionId: nil, optionIds: nil), id: "cid-b", reachable: true)
    }
    await settle { mac.sent == ["cid-b"] }
    b.task?.cancel()
    await settle()
    #expect(b.result == nil)
    mac.release("cid-b")
    await settle { b.result != nil }
    #expect(b.result == true)
}

@Test @MainActor func aCaptureTheMacCanTakeIsNotHeldUpByAnUnsavedCleanup() async {
    let mac = Mac()
    let store = Store()
    let outbox = queue(mac, store)
    #expect(await outbox.submit(decide(true), id: "cid-allow", reachable: false))
    mac.refusing = ["cid-allow"]
    store.full = true
    await outbox.drain()
    #expect(store.saved.outbox.map(\.id) == ["cid-allow"])
    #expect(await outbox.submit(.capture(text: "Buy milk", target: .arden), id: "cid-capture", reachable: true))
    #expect(mac.sent == ["cid-allow", "cid-capture"])
}

@Test @MainActor func aRefusalLostToAFullDiskIsLearnedAgainAfterARestartWithTheSameId() async throws {
    let mac = Mac()
    let store = Store()
    let before = queue(mac, store)
    #expect(await before.submit(decide(true), id: "cid-allow", reachable: false))
    mac.refusing = ["cid-allow"]
    store.full = true
    await before.drain()
    store.full = false

    let after = queue(mac, store)
    _ = try after.restore(store.saved)
    #expect(after.isPending(card))
    #expect(after.queued.map(\.id) == ["cid-allow"])
    await after.drain()
    #expect(mac.sent == ["cid-allow", "cid-allow"])
    #expect(!after.isPending(card))
    #expect(store.saved.outbox.isEmpty)
    #expect(await after.submit(decide(false), id: "cid-deny", reachable: false))
}

@Test @MainActor func aCaptureTheMacTookIsNotSentAgainWhenAnUnrelatedCleanupCannotBeSaved() async {
    let mac = Mac()
    let store = Store()
    let outbox = queue(mac, store)
    #expect(await outbox.submit(decide(true), id: "cid-allow", reachable: false))
    mac.refusing = ["cid-allow"]
    store.full = true
    await outbox.drain()
    #expect(await outbox.submit(.capture(text: "Buy milk", target: .arden), id: "cid-capture", reachable: true))
    await outbox.drain()
    await outbox.drain()
    #expect(mac.sent == ["cid-allow", "cid-capture"])
    #expect(outbox.items.map(\.id) == ["cid-allow"])
    #expect(store.saved.outbox.map(\.id) == ["cid-allow"])
    store.full = false
    await outbox.drain()
    #expect(store.saved.outbox.isEmpty)
    #expect(mac.sent == ["cid-allow", "cid-capture"])
}

private struct Photo: Equatable { let id: Int }

@Test func aDraftWaitsForAChosenPhotoBeforeItSends() {
    var draft = ComposerDraft<Photo>()
    draft.text = "Look at this"
    draft.reserve(1)
    #expect(!draft.canSend)
    #expect(draft.take() == nil)
    draft.fill(1, with: [Photo(id: 1)])
    #expect(draft.canSend)
    let sent = draft.take()
    #expect(sent?.text == "Look at this")
    #expect(sent?.attachments == [Photo(id: 1)])
}

@Test func aCameraOpenedBeforeAFailedSendCameBackKeepsItsPhotoAndACancelledOneFreesItsPlace() {
    var draft = ComposerDraft<Photo>()
    draft.add([Photo(id: 1), Photo(id: 2), Photo(id: 3), Photo(id: 4)])
    let sent = draft.take()!
    draft.reserve(1)
    draft.putBack(sent)
    draft.fill(1, with: [Photo(id: 5)])
    #expect(draft.attachments == [1, 2, 3, 4, 5].map(Photo.init))

    var other = ComposerDraft<Photo>()
    other.reserve(1)
    other.fill(1, with: [])
    #expect(other.room == ComposerDraft<Photo>.limit)
}

@Test func aPhotoChosenBeforeTheDraftCameBackIsKeptWhenItLoadsAfter() {
    var draft = ComposerDraft<Photo>()
    draft.add([Photo(id: 1), Photo(id: 2), Photo(id: 3), Photo(id: 4)])
    let sent = draft.take()!
    draft.reserve(1)
    draft.putBack(sent)
    draft.fill(1, with: [Photo(id: 5)])
    #expect(draft.attachments == [1, 2, 3, 4, 5].map(Photo.init))
    #expect(!draft.canSend)
    #expect(draft.room == 0)
    draft.removeAll { $0.id == 1 }
    #expect(draft.canSend)

    var other = ComposerDraft<Photo>()
    other.add([Photo(id: 1), Photo(id: 2), Photo(id: 3), Photo(id: 4)])
    let back = other.take()!
    other.reserve(2)
    other.fill(2, with: [Photo(id: 5), Photo(id: 6)])
    other.putBack(back)
    #expect(other.attachments == [1, 2, 3, 4, 5, 6].map(Photo.init))
    #expect(!other.canSend)
}

@Test func aLibraryOpenedWithRoomKeepsItsChoiceWhenAFailedSendCameBackBeforeTheChoice() {
    var draft = ComposerDraft<Photo>()
    draft.add([Photo(id: 1), Photo(id: 2), Photo(id: 3), Photo(id: 4)])
    let sent = draft.take()!
    #expect(draft.room == ComposerDraft<Photo>.limit)
    draft.putBack(sent)
    draft.reserve(1)
    #expect(!draft.canSend)
    draft.fill(1, with: [Photo(id: 5)])
    #expect(draft.attachments == [1, 2, 3, 4, 5].map(Photo.init))
    #expect(draft.overLimit)
    draft.removeAll { $0.id == 1 }
    #expect(!draft.overLimit)
    #expect(draft.canSend)
}

@Test func aDraftWaitingForAPhotoAsksToWaitNotToRemoveOne() {
    var draft = ComposerDraft<Photo>()
    draft.add([Photo(id: 1), Photo(id: 2), Photo(id: 3)])
    draft.reserve(1)
    #expect(draft.room == 0)
    #expect(!draft.canSend)
    #expect(!draft.overLimit)
    draft.fill(1, with: [Photo(id: 4)])
    #expect(draft.canSend)
    #expect(!draft.overLimit)
}

@Test func aPutBackDraftKeepsEveryPhotoAndTheNextPickerEditDropsNone() {
    var draft = ComposerDraft<Photo>()
    draft.add([Photo(id: 1), Photo(id: 2), Photo(id: 3), Photo(id: 4)])
    draft.text = "Here they are"
    let sent = draft.take()!
    draft.add([Photo(id: 5)])
    draft.putBack(sent)
    #expect(draft.attachments == [1, 2, 3, 4, 5].map(Photo.init))
    draft.add([Photo(id: 6)])
    #expect(draft.attachments == [1, 2, 3, 4, 5].map(Photo.init))
    #expect(!draft.canSend)
    #expect(draft.take() == nil)
    #expect(draft.room == 0)
    draft.removeAll { $0.id == 5 }
    #expect(draft.canSend)
    #expect(draft.text == "Here they are")
}
