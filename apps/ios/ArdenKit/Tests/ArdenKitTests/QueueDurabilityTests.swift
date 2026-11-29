import Foundation
import Testing
import ArdenKit

private struct Offline: Error {}
private struct DiskFull: Error {}

@MainActor
private final class Mac {
    var reachable = true
    var holds = false
    private(set) var sent: [OutboxItem] = []
    private(set) var delivered: [String] = []
    private var held: [CheckedContinuation<Void, Error>] = []

    func send(_ item: OutboxItem) async throws {
        sent.append(item)
        if holds { try await withCheckedThrowingContinuation { held.append($0) } }
        guard reachable else { throw Offline() }
        delivered.append(item.id)
    }

    func release(timingOut: Bool = false) {
        holds = false
        let waiting = held
        held = []
        waiting.forEach { timingOut ? $0.resume(throwing: Offline()) : $0.resume() }
    }
}

@MainActor
private final class Store {
    var full = false
    private(set) var writes = 0
    private(set) var file = Data()

    var saved: SavedQueue { (try? JSONDecoder().decode(AppCache<Spaces>.self, from: file))?.queue ?? SavedQueue() }

    func save(_ queue: SavedQueue) throws {
        guard !full else { throw DiskFull() }
        writes += 1
        file = try JSONEncoder().encode(AppCache<Spaces>(spaces: Spaces(spaces: [], loose: []), queue: queue))
    }
}

private struct Spaces: Codable, Equatable {
    let spaces: [String]
    let loose: [String]
}

@MainActor
private func queue(_ mac: Mac, _ store: Store, failures: @escaping (Error) -> Void = { _ in }) -> OutboxQueue {
    OutboxQueue(
        send: { try await mac.send($0) }, persist: { try store.save($0) }, isUnreachable: { $0 is Offline },
        failed: failures
    )
}

@MainActor
private func settle(_ condition: () -> Bool = { false }) async {
    for _ in 0..<200 where !condition() { await Task.yield() }
}

private let stamp = "2026-11-21T09:00:00.000Z"
private let card = AskKey.approval(runId: "run-1", toolId: "write", askedAt: stamp)

private func decide(_ approve: Bool, askedAt: String = stamp) -> OutboxItem.Kind {
    .decide(approvalId: "write", runId: "run-1", approve: approve, askedAt: askedAt)
}

@Test @MainActor func anAnswerTheMacTookStaysTakenAfterARestartWhateverHomeShows() async throws {
    let mac = Mac()
    let store = Store()
    #expect(await queue(mac, store).submit(decide(true), id: "cid-allow", reachable: true))

    let restarted = queue(mac, store)
    _ = try restarted.restore(store.saved)
    #expect(restarted.isPending(card))
    #expect(!(await restarted.submit(decide(false), id: "cid-deny", reachable: false)))
    #expect(await restarted.submit(decide(false, askedAt: "2026-11-21T09:05:00.000Z"), id: "cid-new", reachable: false))
    #expect(mac.delivered == ["cid-allow"])
}

@Test @MainActor func anAnswerTheMacTookWhenTheIPhoneCouldNotSaveIsSentAgainWithItsIdAfterARestart() async throws {
    let mac = Mac()
    let store = Store()
    mac.holds = true
    let allow = Task { await queue(mac, store).submit(decide(true), id: "cid-allow", reachable: true) }
    await settle { mac.sent.count == 1 }
    store.full = true
    mac.release()
    _ = await allow.value
    store.full = false

    let restarted = queue(mac, store)
    _ = try restarted.restore(store.saved)
    #expect(restarted.isPending(card))
    #expect(!(await restarted.submit(decide(false), id: "cid-deny", reachable: false)))
    await restarted.drain()
    #expect(mac.sent.map(\.id) == ["cid-allow", "cid-allow"])
    #expect(mac.sent.map(\.kind) == [decide(true), decide(true)])
    #expect(store.saved == SavedQueue(outbox: [], answered: [card]))
}

@Test @MainActor func aDecisionTheMacTookButTheIPhoneCouldNotClearIsNotShownAsWaiting() async {
    let mac = Mac()
    let store = Store()
    let outbox = queue(mac, store)
    mac.holds = true
    let allow = Task { await outbox.submit(decide(true), id: "cid-allow", reachable: true) }
    await settle { mac.sent.count == 1 }
    store.full = true
    mac.release()
    #expect(await allow.value)
    #expect(outbox.items.map(\.id) == ["cid-allow"])
    #expect(outbox.queued.isEmpty)
    #expect(outbox.isPending(card))
}

@Test @MainActor func aSubmitAfterTheMacBecameReadySendsItself() async {
    let mac = Mac()
    let outbox = queue(mac, Store())
    await outbox.drain()
    #expect(await outbox.submit(decide(true), id: "cid-allow", reachable: true))
    #expect(mac.delivered == ["cid-allow"])
}

private let fileTheOlderAppWrote = Data("""
    {"home":{"asks":[],"letter":null},"spaces":{"spaces":[],"loose":[]},
     "outbox":[{"createdAt":785000000,"id":"cid-send","kind":{"send":{"sessionId":"chat-1","text":"Hello"}}},
               {"createdAt":785000000,"id":"cid-allow","kind":{"decide":{"approvalId":"write","approve":true,"runId":"run-1"}}}]}
    """.utf8)

@Test func theAppCacheReadsTheFileTheOlderAppWroteAndKeepsItsKeys() throws {
    let older = try JSONDecoder().decode(AppCache<Spaces>.self, from: fileTheOlderAppWrote)
    #expect(older.home?.asks == [])
    #expect(older.spaces == Spaces(spaces: [], loose: []))
    #expect(older.queue.outbox.map(\.id) == ["cid-send", "cid-allow"])
    #expect(older.queue.answered == [])

    var next = older
    next.queue.answered = [card]
    let data = try JSONEncoder().encode(next)
    let written = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    #expect(Set(written.keys) == ["home", "spaces", "outbox", "answered"])
    let again = try JSONDecoder().decode(AppCache<Spaces>.self, from: data)
    #expect(again.queue == next.queue)
    #expect(again.spaces == next.spaces)
    #expect(again.home == next.home)
}

@Test @MainActor func aSendThatTimesOutAfterTheMacBecameReadyIsSentOnce() async {
    let mac = Mac()
    let store = Store()
    let outbox = queue(mac, store)
    mac.holds = true
    let allow = Task { await outbox.submit(decide(true), id: "cid-allow", reachable: true) }
    await settle { mac.sent.count == 1 }
    let ready = Task { await outbox.drain() }
    await settle()
    mac.release(timingOut: true)
    #expect(await allow.value)
    await ready.value
    await settle { mac.delivered.count == 1 }
    #expect(mac.delivered == ["cid-allow"])
    #expect(outbox.items.isEmpty)
}

@Test @MainActor func aSendQueuedBeforeTheMacIsReadyIsSentOnceWhenItIs() async {
    let mac = Mac()
    let store = Store()
    let outbox = queue(mac, store)
    mac.reachable = false
    #expect(await outbox.submit(decide(true), id: "cid-allow", reachable: true))
    mac.reachable = true
    await outbox.drain()
    await outbox.drain()
    #expect(mac.delivered == ["cid-allow"])
}

@Test @MainActor func aQuestionTakesAsManyRepliesAsBefore() async {
    let mac = Mac()
    let outbox = queue(mac, Store())
    func reply(_ text: String) -> OutboxItem.Kind { .answer(questionId: "q-1", text: text, optionId: nil, optionIds: nil) }
    #expect(await outbox.submit(reply("Docs"), id: "cid-1", reachable: false))
    #expect(await outbox.submit(reply("Notes"), id: "cid-2", reachable: true))
    #expect(mac.delivered == ["cid-1", "cid-2"])
}

@Test @MainActor func anOnlineCaptureTheMacTakesWritesNothing() async {
    let mac = Mac()
    let store = Store()
    var failures: [Error] = []
    let outbox = queue(mac, store) { failures.append($0) }
    store.full = true
    #expect(await outbox.submit(.capture(text: "Buy milk", target: .arden), id: "cid-capture", reachable: true))
    #expect(store.writes == 0)
    #expect(failures.isEmpty)
    #expect(mac.delivered == ["cid-capture"])
}
