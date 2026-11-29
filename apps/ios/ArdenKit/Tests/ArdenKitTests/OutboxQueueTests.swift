import Foundation
import Testing
@testable import ArdenKit

private struct Unreachable: Error {}
private struct DiskFull: Error {}
private struct Refused: Error {}

@MainActor
private final class FakeMac {
    var reachable = true
    var holds = false
    var refuses = false
    private(set) var sent: [OutboxItem] = []
    private var held: [CheckedContinuation<Void, Error>] = []

    func send(_ item: OutboxItem) async throws {
        sent.append(item)
        guard reachable else { throw Unreachable() }
        if holds { try await withCheckedThrowingContinuation { held.append($0) } }
        if refuses { throw Refused() }
    }

    func answerAll() {
        holds = false
        let waiting = held
        held = []
        waiting.forEach { $0.resume() }
    }
}

@MainActor
private final class Disk {
    var full = false
    private(set) var data = Data()

    var saved: SavedQueue { (try? JSONDecoder().decode(SavedQueue.self, from: data)) ?? SavedQueue() }

    func save(_ queue: SavedQueue) throws {
        guard !full else { throw DiskFull() }
        data = try JSONEncoder().encode(queue)
    }
}

@MainActor
private func queue(_ mac: FakeMac, _ disk: Disk = Disk(), failures: @escaping (Error) -> Void = { _ in }) -> OutboxQueue {
    OutboxQueue(
        send: { try await mac.send($0) }, persist: { try disk.save($0) }, isUnreachable: { $0 is Unreachable },
        failed: failures
    )
}

@MainActor
private func settle(_ condition: () -> Bool = { false }) async {
    for _ in 0..<200 where !condition() { await Task.yield() }
}

private let stamp = "2026-11-21T09:00:00.000Z"
private let cardA = AskKey.approval(runId: "run-1", toolId: "write", askedAt: stamp)

private func decide(_ approve: Bool, run: String = "run-1", askedAt: String = stamp) -> OutboxItem.Kind {
    .decide(approvalId: "write", runId: run, approve: approve, askedAt: askedAt)
}

@Test @MainActor func aCardTheMacAcknowledgedRefusesTheOppositeAnswerWhileHomeStillShowsIt() async {
    let mac = FakeMac()
    let outbox = queue(mac)
    #expect(await outbox.submit(decide(true), id: "cid-allow", reachable: false))
    await outbox.drain()
    #expect(outbox.items.isEmpty)
    #expect(!(await outbox.submit(decide(false), id: "cid-deny", reachable: true)))
    #expect(mac.sent.map(\.id) == ["cid-allow"])
}

@Test @MainActor func anAnswerThatIsStillSendingRefusesTheOppositeAnswer() async {
    let mac = FakeMac()
    mac.holds = true
    let outbox = queue(mac)
    let allow = Task { await outbox.submit(decide(true), id: "cid-allow", reachable: true) }
    await settle { mac.sent.count == 1 }
    #expect(outbox.isPending(cardA))
    #expect(outbox.queued.isEmpty)
    #expect(!(await outbox.submit(decide(false), id: "cid-deny", reachable: true)))
    #expect(!(await outbox.submit(decide(false), id: "cid-deny", reachable: false)))
    mac.answerAll()
    #expect(await allow.value)
    #expect(outbox.isPending(cardA))
    #expect(mac.sent.map(\.id) == ["cid-allow"])
    #expect(outbox.items.isEmpty)
}

@Test @MainActor func aRefusedAnswerLeavesTheCardOpen() async {
    let mac = FakeMac()
    mac.refuses = true
    var failures: [Error] = []
    let outbox = queue(mac) { failures.append($0) }
    #expect(!(await outbox.submit(decide(true), id: "cid-allow", reachable: true)))
    #expect(!outbox.isPending(cardA))
    #expect(failures.count == 1 && failures.first is Refused)
}

@Test @MainActor func otherCardsAndOtherKindsAreNotHeldBack() async {
    let mac = FakeMac()
    let outbox = queue(mac)
    #expect(await outbox.submit(decide(true), id: "cid-1", reachable: false))
    #expect(await outbox.submit(decide(true, run: "run-2"), id: "cid-2", reachable: false))
    #expect(await outbox.submit(decide(true, askedAt: "2026-11-21T09:05:00.000Z"), id: "cid-3", reachable: false))
    #expect(await outbox.submit(.send(sessionId: "chat-1", text: "Hi"), id: "cid-4", reachable: false))
    #expect(outbox.items.map(\.id) == ["cid-1", "cid-2", "cid-3", "cid-4"])
}

@Test @MainActor func aDecisionTakesOneAnswerWhetherQueuedSendingOrTakenWithAReason() async {
    let mac = FakeMac()
    var failures: [Error] = []
    let outbox = queue(mac) { failures.append($0) }
    #expect(await outbox.submit(decide(true), id: "cid-1", reachable: false))
    #expect(!(await outbox.submit(decide(false), id: "cid-2", reachable: true)))
    mac.holds = true
    let drain = Task { await outbox.drain() }
    await settle { mac.sent.count == 1 }
    #expect(!(await outbox.submit(decide(false), id: "cid-3", reachable: true)))
    mac.answerAll()
    await drain.value
    #expect(!(await outbox.submit(decide(false), id: "cid-4", reachable: true)))
    #expect(mac.sent.map(\.id) == ["cid-1"])
    #expect(failures.count == 3 && failures.allSatisfy { $0 as? OutboxQueue.AlreadyAnswered == OutboxQueue.AlreadyAnswered() })
}

@Test @MainActor func anAnswerTheIPhoneCannotSaveIsNotQueued() async {
    let mac = FakeMac()
    mac.reachable = false
    let disk = Disk()
    disk.full = true
    var failures: [Error] = []
    let outbox = queue(mac, disk) { failures.append($0) }
    #expect(!(await outbox.submit(decide(true), id: "cid-offline", reachable: false)))
    #expect(!(await outbox.submit(decide(true), id: "cid-online", reachable: true)))
    #expect(!(await outbox.submit(.capture(text: "Buy milk", target: .arden), id: "cid-capture", reachable: true)))
    #expect(outbox.items.isEmpty)
    #expect(!outbox.isPending(cardA))
    #expect(mac.sent.map(\.id) == ["cid-capture"])
    #expect(failures.count == 3 && failures.allSatisfy { $0 is DiskFull })
}

@Test @MainActor func olderDecisionsAreRetiredOnceAndAFailedRetirementSaysSo() throws {
    let older = OutboxItem(id: "cid-old", kind: .decide(approvalId: "write", runId: "run-1", approve: true, askedAt: nil), createdAt: .now)
    let kept = OutboxItem(id: "cid-send", kind: .send(sessionId: "chat-1", text: "Hi"), createdAt: .now)
    var saved: [SavedQueue] = []
    let outbox = OutboxQueue(send: { _ in }, persist: { saved.append($0) }, isUnreachable: { _ in false })
    #expect(try outbox.restore(SavedQueue(outbox: [older, kept], answered: [cardA])))
    #expect(saved == [SavedQueue(outbox: [kept], answered: [cardA])])
    #expect(try !outbox.restore(SavedQueue(outbox: [kept])))
    #expect(saved.count == 1)

    let full = OutboxQueue(send: { _ in }, persist: { _ in throw DiskFull() }, isUnreachable: { _ in false })
    #expect(throws: DiskFull.self) { try full.restore(SavedQueue(outbox: [older, kept])) }
    #expect(full.items == [kept])
}

@Test @MainActor func aSecondReconnectWhileTheFirstAwaitsTheMacSendsNothingTwice() async {
    let mac = FakeMac()
    let outbox = queue(mac)
    #expect(await outbox.submit(decide(true), id: "cid-allow", reachable: false))
    mac.holds = true
    let first = Task { await outbox.drain() }
    await settle { mac.sent.count == 1 }
    let second = Task { await outbox.drain() }
    await settle()
    #expect(mac.sent.map(\.id) == ["cid-allow"])
    mac.answerAll()
    _ = await (first.value, second.value)
    #expect(mac.sent.map(\.id) == ["cid-allow"])
    #expect(outbox.items.isEmpty)
}

@Test @MainActor func aQueuedAnswerKeepsItsCommandIdUntilTheMacTakesIt() async {
    let mac = FakeMac()
    let outbox = queue(mac)
    #expect(await outbox.submit(decide(true), id: "cid-allow", reachable: false))
    mac.reachable = false
    await outbox.drain()
    #expect(outbox.items.map(\.id) == ["cid-allow"])
    mac.reachable = true
    await outbox.drain()
    #expect(mac.sent.map(\.id) == ["cid-allow", "cid-allow"])
    #expect(mac.sent.last?.kind == decide(true))
    #expect(outbox.items.isEmpty)
}

private func card(_ askedAt: String) -> Ask {
    .approval(Approval(
        id: "write", runId: "run-1", sessionId: "chat-1", place: "Chat", askedAt: .now, askedAtStamp: askedAt,
        title: "Write a file", change: .summary("notes.md")
    ))
}

@Test func aNewCardForTheSameToolIsADifferentRow() {
    #expect(card(stamp).id != card("2026-11-21T09:05:00.000Z").id)
    #expect(card(stamp).id == card(stamp).id)
}

private actor Gate {
    private var open = false
    private var waiting: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        guard !open else { return }
        await withCheckedContinuation { waiting.append($0) }
    }

    func release() {
        open = true
        waiting.forEach { $0.resume() }
        waiting = []
    }
}

private func folder() throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "ardenkit-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

@Test @MainActor func aHomeWriteStillWaitingDoesNotPutBackAnOlderQueue() async throws {
    let dir = try folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let url = dir.appending(path: "app.json")
    let gate = Gate()
    let writer = CacheWriter(sleep: { _ in await gate.wait() })
    let older = writer.later(["cid-allow"], to: url)
    try writer.now([String](), to: url)
    await gate.release()
    await older.value
    #expect(CacheFile(url: url).read([String].self) == [])

    let newer = writer.later(["cid-deny"], to: url)
    await newer.value
    #expect(CacheFile(url: url).read([String].self) == ["cid-deny"])
}

@Test @MainActor func aWriteThatFailsSaysSo() throws {
    struct Unencodable: Encodable {
        struct Refused: Error {}
        func encode(to encoder: Encoder) throws { throw Refused() }
    }
    let dir = try folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let blocker = dir.appending(path: "blocker")
    try Data().write(to: blocker)
    let writer = CacheWriter()
    #expect(throws: (any Error).self) { try writer.now(["cid-allow"], to: blocker.appending(path: "app.json")) }
    #expect(throws: Unencodable.Refused.self) { try writer.now(Unencodable(), to: dir.appending(path: "app.json")) }
    #expect(CacheFile(url: dir.appending(path: "app.json")).read([String].self) == nil)
}

@Test @MainActor func aQueuedAnswerIsOnDiskBeforeItIsAcceptedAndIsSentWithItsIdAfterARestart() async throws {
    let dir = try folder()
    defer { try? FileManager.default.removeItem(at: dir) }
    let url = dir.appending(path: "app.json")
    let writer = CacheWriter()
    let mac = FakeMac()
    let persist: (SavedQueue) throws -> Void = { try writer.now($0, to: url) }
    let before = OutboxQueue(send: { try await mac.send($0) }, persist: persist, isUnreachable: { $0 is Unreachable })
    #expect(await before.submit(decide(true), id: "cid-allow", reachable: false))
    #expect(CacheFile(url: url).read(SavedQueue.self)?.outbox.map(\.id) == ["cid-allow"])

    let after = OutboxQueue(send: { try await mac.send($0) }, persist: persist, isUnreachable: { $0 is Unreachable })
    #expect(try !after.restore(CacheFile(url: url).read(SavedQueue.self) ?? SavedQueue()))
    #expect(after.isPending(cardA))
    await after.drain()
    #expect(mac.sent.map(\.id) == ["cid-allow"])
    #expect(CacheFile(url: url).read(SavedQueue.self) == SavedQueue(outbox: [], answered: [cardA]))
}

@Test @MainActor func aSentAnswerTheIPhoneCannotRemoveStaysOnDiskWithItsIdAndIsNotSentAgain() async {
    let mac = FakeMac()
    let disk = Disk()
    var failures: [Error] = []
    let outbox = queue(mac, disk) { failures.append($0) }
    #expect(await outbox.submit(decide(true), id: "cid-allow", reachable: false))
    disk.full = true
    await outbox.drain()
    #expect(outbox.items.map(\.id) == ["cid-allow"])
    #expect(disk.saved.outbox.map(\.id) == ["cid-allow"])
    #expect(outbox.isPending(cardA))
    #expect(failures.count == 1 && failures.last is DiskFull)

    disk.full = false
    await outbox.drain()
    #expect(mac.sent.map(\.id) == ["cid-allow"])
    #expect(outbox.items.isEmpty)
    #expect(disk.saved == SavedQueue(outbox: [], answered: [cardA]))
    #expect(outbox.isPending(cardA))
}

@Test @MainActor func aRefusedAnswerTheIPhoneCannotRemoveStaysQueuedAndTheStorageMessageWins() async {
    let mac = FakeMac()
    let disk = Disk()
    var failures: [Error] = []
    let outbox = queue(mac, disk) { failures.append($0) }
    #expect(await outbox.submit(decide(true), id: "cid-allow", reachable: false))
    mac.refuses = true
    disk.full = true
    await outbox.drain()
    #expect(outbox.items.map(\.id) == ["cid-allow"])
    #expect(disk.saved.outbox.map(\.id) == ["cid-allow"])
    #expect(failures.count == 2 && failures.first is Refused && failures.last is DiskFull)

    disk.full = false
    await outbox.drain()
    #expect(outbox.items.isEmpty)
    #expect(disk.saved == SavedQueue())
    #expect(!outbox.isPending(cardA))
}
