import Foundation

public struct SavedQueue: Codable, Equatable, Sendable {
    public var outbox: [OutboxItem]
    public var answered: [AskKey]

    public init(outbox: [OutboxItem] = [], answered: [AskKey] = []) {
        self.outbox = outbox
        self.answered = answered
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        outbox = Self.each(OutboxItem.self, in: c, at: .outbox)
        answered = Self.each(AskKey.self, in: c, at: .answered)
    }

    private static func each<T: Decodable>(_ type: T.Type, in c: KeyedDecodingContainer<CodingKeys>, at key: CodingKeys) -> [T] {
        guard var list = try? c.nestedUnkeyedContainer(forKey: key) else { return [] }
        var found: [T] = []
        while !list.isAtEnd {
            if let value = try? list.decode(type) {
                found.append(value)
            } else if (try? list.decode(Skip.self)) == nil {
                break
            }
        }
        return found
    }

    private struct Skip: Decodable {}
    private enum CodingKeys: String, CodingKey { case outbox, answered }
}

public struct AppCache<Spaces: Codable>: Codable {
    public var home: HomeSnapshot?
    public var spaces: Spaces?
    public var queue: SavedQueue

    public init(home: HomeSnapshot? = nil, spaces: Spaces? = nil, queue: SavedQueue = SavedQueue()) {
        self.home = home
        self.spaces = spaces
        self.queue = queue
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        home = try? c.decodeIfPresent(HomeSnapshot.self, forKey: .home)
        spaces = try? c.decodeIfPresent(Spaces.self, forKey: .spaces)
        queue = (try? SavedQueue(from: decoder)) ?? SavedQueue()
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(home, forKey: .home)
        try c.encodeIfPresent(spaces, forKey: .spaces)
        try queue.encode(to: encoder)
    }

    private enum CodingKeys: String, CodingKey { case home, spaces }
}

@MainActor
public final class OutboxQueue {
    public struct AlreadyAnswered: LocalizedError, Equatable {
        public var errorDescription: String? { "This card already has an answer." }
    }

    private struct Entry {
        let item: OutboxItem
        var saved: Bool
        var finished = false
    }

    private var entries: [Entry] = []
    private var taken: [AskKey] = []
    private var written = SavedQueue()
    private var sendingId: String?
    private var waiters: [String: CheckedContinuation<Bool, Never>] = [:]
    private var running: Task<Void, Never>?
    private var drainAgain = false

    private let send: (OutboxItem) async throws -> Void
    private let persist: (SavedQueue) throws -> Void
    private let isUnreachable: (Error) -> Bool
    private let willChange: () -> Void
    private let failed: (Error) -> Void

    public init(
        send: @escaping (OutboxItem) async throws -> Void,
        persist: @escaping (SavedQueue) throws -> Void,
        isUnreachable: @escaping (Error) -> Bool,
        willChange: @escaping () -> Void = {},
        failed: @escaping (Error) -> Void = { _ in }
    ) {
        self.send = send
        self.persist = persist
        self.isUnreachable = isUnreachable
        self.willChange = willChange
        self.failed = failed
    }

    public var items: [OutboxItem] { entries.map(\.item) }

    public var queued: [OutboxItem] {
        entries.filter { entry in
            entry.saved && !entry.finished && entry.item.id != sendingId
                && !(entry.item.askKey.map(taken.contains) ?? false)
        }.map(\.item)
    }

    public var saved: SavedQueue { Self.projection(entries, taken) }

    public func isPending(_ key: AskKey) -> Bool {
        taken.contains(key) || entries.contains { !$0.finished && $0.item.askKey == key }
    }

    public func restore(_ saved: SavedQueue) throws -> Bool {
        let sendable = saved.outbox.filter(\.canBeSent)
        willChange()
        entries = sendable.map { Entry(item: $0, saved: true) }
        taken = saved.answered
        written = saved
        guard sendable.count < saved.outbox.count else { return false }
        try persist(self.saved)
        written = self.saved
        return true
    }

    public func submit(_ kind: OutboxItem.Kind, id: String, reachable: Bool) async -> Bool {
        if case .decide = kind, let key = kind.askKey, isPending(key) {
            failed(AlreadyAnswered())
            return false
        }
        let entry = Entry(item: OutboxItem(id: id, kind: kind, createdAt: .now), saved: !reachable || kind.isDecision)
        if entry.saved {
            guard write(entries + [entry], taken) else { return false }
        } else {
            willChange()
            entries.append(entry)
        }
        guard reachable else { return true }
        return await withTaskCancellationHandler {
            await withCheckedContinuation { waiter in
                waiters[id] = waiter
                if Task.isCancelled { stopWaiting(id) }
                kick()
            }
        } onCancel: {
            Task { @MainActor in self.stopWaiting(id) }
        }
    }

    private func stopWaiting(_ id: String) {
        guard waiters[id] != nil, sendingId != id else { return }
        guard let index = entries.firstIndex(where: { $0.item.id == id }), !entries[index].saved else {
            return finish(id, true)
        }
        var kept = entries
        kept[index].saved = true
        guard !write(kept, taken) else { return finish(id, true) }
        willChange()
        entries.remove(at: index)
        finish(id, false)
    }

    public func drain() async {
        kick()
        await running?.value
    }

    private func kick() {
        drainAgain = true
        guard running == nil else { return }
        running = Task {
            await sendQueued()
            running = nil
        }
    }

    private func finish(_ id: String, _ result: Bool) {
        waiters.removeValue(forKey: id)?.resume(returning: result)
    }

    private func sendQueued() async {
        while drainAgain {
            drainAgain = false
            if entries.contains(where: \.finished) { write(entries.filter { !$0.finished }, taken) }
            for entry in entries {
                guard entries.contains(where: { $0.item.id == entry.item.id && !$0.finished }) else { continue }
                willChange()
                sendingId = entry.item.id
                do {
                    try await send(entry.item)
                } catch where isUnreachable(error) {
                    sending(nil)
                    keepUnsent()
                    for queued in entries { finish(queued.item.id, true) }
                    break
                } catch {
                    sending(nil)
                    failed(error)
                    settle(entry.item.id, taken)
                    finish(entry.item.id, false)
                    continue
                }
                sending(nil)
                let key = entry.item.kind.isDecision ? entry.item.askKey : nil
                settle(entry.item.id, key.map { taken.contains($0) ? taken : taken + [$0] } ?? taken)
                finish(entry.item.id, true)
            }
        }
    }

    private func settle(_ id: String, _ nextTaken: [AskKey]) {
        guard let index = entries.firstIndex(where: { $0.item.id == id }) else { return }
        if !entries[index].saved, nextTaken == taken {
            willChange()
            entries.remove(at: index)
            return
        }
        guard !write(entries.filter { $0.item.id != id }, nextTaken) else { return }
        willChange()
        entries[index].finished = true
        taken = nextTaken
    }

    private func keepUnsent() {
        let kept = entries.map { Entry(item: $0.item, saved: true, finished: $0.finished) }
        guard !write(kept, taken) else { return }
        let unsaved = entries.filter { !$0.saved }.map(\.item.id)
        willChange()
        entries.removeAll { unsaved.contains($0.item.id) }
        for id in unsaved { finish(id, false) }
    }

    @discardableResult
    private func write(_ next: [Entry], _ nextTaken: [AskKey]) -> Bool {
        let projection = Self.projection(next, nextTaken)
        if projection != written {
            do {
                try persist(projection)
            } catch {
                failed(error)
                return false
            }
            written = projection
        }
        willChange()
        entries = next
        taken = nextTaken
        return true
    }

    private func sending(_ id: String?) {
        willChange()
        sendingId = id
    }

    private static func projection(_ entries: [Entry], _ taken: [AskKey]) -> SavedQueue {
        SavedQueue(outbox: entries.filter { $0.saved && !$0.finished }.map(\.item), answered: taken)
    }
}

extension OutboxItem.Kind {
    var isDecision: Bool {
        if case .decide = self { true } else { false }
    }
}
