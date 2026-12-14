import ArdenKit
import Foundation
import Combine
import SwiftUI
import LocalAuthentication

@MainActor
final class AppModel: ObservableObject {
    @Published private(set) var presence: MacPresence?
    @Published private(set) var home = HomeSnapshot(asks: [])
    @Published private(set) var spaces = SpacesSnapshot(spaces: [], loose: []) {
        didSet { OrbPalette.assign(spaces.spaces.map(\.id)) }
    }
    @Published private(set) var looks = SpaceLookStore.load()
    @Published private(set) var homeLoaded = false
    @Published private(set) var spacesLoaded = false
    @Published var notice: String?
    var onRevoked: (() -> Void)?

    private let backend: Backend
    private var conversations: [String: ConversationModel] = [:]
    private let activity = LiveActivityController()

    private let store: SnapshotStore?

    private lazy var queue = OutboxQueue(
        send: { [unowned self] in try await self.deliver($0) },
        persist: { [unowned self] in try self.saveNow($0) },
        isUnreachable: { if case BackendError.macUnreachable? = $0 as? BackendError { true } else { false } },
        willChange: { [unowned self] in self.objectWillChange.send() },
        failed: { [unowned self] in self.notice = $0.localizedDescription }
    )

    var outbox: [OutboxItem] { queue.queued }

    init(backend: Backend, store: SnapshotStore? = nil) {
        self.backend = backend
        self.store = store
        if let cached = store?.load() {
            if let home = cached.home { self.home = home; homeLoaded = true }
            if let spaces = cached.spaces { self.spaces = spaces; spacesLoaded = true }
            do {
                if try queue.restore(cached.queue) {
                    notice = BackendError.unsentOlderDecision.errorDescription
                }
            } catch {
                notice = error.localizedDescription
            }
        }
    }

    func setLook(_ look: SpaceLook, of space: String) {
        looks[space] = look == .standard ? nil : look
        SpaceLookStore.save(looks)
    }

    private func cache(_ queue: SavedQueue) -> SnapshotStore.Cached {
        .init(home: homeLoaded ? home : nil, spaces: spacesLoaded ? spaces : nil, queue: queue)
    }

    private func persist() {
        store?.save(cache(queue.saved))
    }

    private func saveNow(_ queue: SavedQueue) throws {
        do {
            try store?.saveNow(cache(queue))
        } catch {
            throw BackendError.notSaved
        }
    }

    func cachedConversation(_ id: String) -> Conversation? {
        store?.conversation(id)
    }

    func chats(ofConversation id: String?) -> [ChatRef] {
        guard let id else { return [] }
        return cachedConversation(id)?.chats ?? []
    }

    func fetchChats(ofConversations ids: [String]) async {
        for id in ids where cachedConversation(id) == nil {
            guard let conversation = try? await load(id) else { continue }
            keep(conversation)
            closeConversation(id)
        }
    }

    func keep(_ conversation: Conversation) {
        store?.save(conversation)
    }

    private var started = false
    @Published var opening: Destination?

    func start() {
        guard !started else { return }
        started = true
        backend.start { [weak self] update in self?.apply(update) }
        AppDelegate.onToken = { [weak self] token in self?.pushToken = token; self?.sendPushToken() }
        if let token = AppDelegate.lastToken { pushToken = token }
        HealthSyncController.shared.attach(
            canSend: { [weak self] in self?.presence?.isReachable == true },
            send: { [weak self] payload in
                guard let self else { throw BackendError.macUnreachable }
                try await self.backend.syncHealth(payload)
            }
        )
    }

    static let keepAwakeChoiceKey = "pairing.keepAwake"

    private func sendKeepAwakeChoice() {
        guard let on = UserDefaults.standard.object(forKey: Self.keepAwakeChoiceKey) as? Bool else { return }
        Task {
            do {
                try await backend.setKeepAwake(on)
                UserDefaults.standard.removeObject(forKey: Self.keepAwakeChoiceKey)
            } catch {}
        }
    }

    private var pushToken: String?
    private var sentPushToken: String?
    private var desiredMutedSpaces: Set<String>?
    private var sentMutedSpaces: Set<String>?
    private var muteSyncTask: Task<Void, Never>?

    private func sendPushToken() {
        guard let token = pushToken, token != sentPushToken, presence?.isReachable == true else { return }
        Task {
            do {
                try await backend.registerPush(token: token, environment: PushEnvironment.current)
                sentPushToken = token
            } catch {}
        }
    }

    private func sendMutedSpaces() {
        let silenced = NotificationChoice.silenced(UserDefaults.standard.string(forKey: NotificationChoice.key) ?? "")
        setMutedSpaces(silenced)
    }

    func refresh() async {
        await backend.refresh()
        HealthSyncController.shared.handleForeground()
    }

    func shutdown() {
        muteSyncTask?.cancel()
        muteSyncTask = nil
        HealthSyncController.shared.detach()
        backend.shutdown()
    }

    func leave() {
        muteSyncTask?.cancel()
        muteSyncTask = nil
        HealthSyncController.shared.detach()
        backend.leave()
    }


    func conversation(_ id: String) -> ConversationModel {
        if let model = conversations[id] { return model }
        let model = ConversationModel(id: id, app: self)
        conversations[id] = model
        return model
    }

    func knownTitle(_ sessionId: String) -> String? {
        spaces.spaces.first { $0.conversationId == sessionId }?.name
            ?? spaces.loose.first { $0.id == sessionId }?.title
    }

    var waitingOnMac: Bool {
        switch presence?.state {
        case .none, .connecting, .online: true
        case .asleep, .offline, .unreachable, .revoked: false
        }
    }

    func olderPage(_ sessionId: String, before: String) async throws -> Conversation {
        try await backend.olderPage(sessionId: sessionId, before: before)
    }

    func openSpace(_ id: String) async throws -> String {
        try await backend.openSpace(id: id)
    }

    func load(_ id: String) async throws -> Conversation {
        try await backend.openConversation(id: id)
    }

    func markRead(_ sessionId: String) async -> Bool {
        guard presence?.isReachable == true else { return false }
        do {
            try await backend.markRead(sessionId: sessionId)
            return true
        } catch {
            return false
        }
    }


    @discardableResult
    func answer(_ question: Question, with text: String, options: [Question.Option] = []) async -> Bool {
        if question.multiple == true {
            await perform(.answer(questionId: question.id, text: text, optionId: nil, optionIds: options.isEmpty ? nil : options.map(\.id)))
        } else {
            await perform(.answer(questionId: question.id, text: text, optionId: options.first?.id, optionIds: nil))
        }
    }

    @discardableResult
    func decideWithFeedback(_ approval: Approval, approve: Bool) async -> Bool {
        let decided = await decide(approval, approve: approve)
        if decided { approve ? Haptics.success() : Haptics.denied() }
        return decided
    }

    @discardableResult
    func decide(_ approval: Approval, approve: Bool) async -> Bool {
        if approve {
            guard await Self.confirmOwner(reason: approval.title) else { return false }
        }
        return await decideConfirmed(approval, approve: approve)
    }

    @discardableResult
    func decideConfirmed(_ approval: Approval, approve: Bool) async -> Bool {
        await decide(approvalId: approval.id, runId: approval.runId, askedAt: approval.askedAtStamp, approve: approve)
    }

    @discardableResult
    func decide(approvalId: String, runId: String, askedAt: String, approve: Bool) async -> Bool {
        await perform(.decide(approvalId: approvalId, runId: runId, approve: approve, askedAt: askedAt))
    }

    @discardableResult
    func answer(questionId: String, text: String) async -> Bool {
        await perform(.answer(questionId: questionId, text: text, optionId: nil, optionIds: nil))
    }

    func closeConversation(_ id: String) {
        backend.closeConversation(id: id)
    }

    func send(_ text: String, photos: [Photo] = [], replyTo: ReplyTarget? = nil, in sessionId: String, clientId: String = newId()) async throws {
        if presence?.isReachable == false, !photos.isEmpty { throw BackendError.macUnreachable }
        if presence?.isReachable == false {
            guard await queue.submit(.send(sessionId: sessionId, text: text), id: clientId, reachable: false) else {
                throw BackendError.notSaved
            }
            return
        }
        try await backend.send(sessionId: sessionId, text: text, photos: photos, replyTo: replyTo, clientId: clientId)
    }

    func stop(_ sessionId: String) async throws {
        try await backend.stop(sessionId: sessionId, clientId: Self.newId())
    }

    @discardableResult
    func capture(_ text: String, target: CaptureTarget, photos: [Photo] = []) async -> Bool {
        guard !photos.isEmpty else { return await perform(.capture(text: text, target: target)) }
        do {
            try await backend.capture(text: text, target: target, photos: photos, clientId: Self.newId())
            return true
        } catch {
            notice = error.localizedDescription
            return false
        }
    }

    func startChat(_ text: String, spaceId: String?, photos: [Photo] = []) async throws -> String {
        try await backend.startChat(text: text, spaceId: spaceId, photos: photos, clientId: Self.newId())
    }

    func isPending(_ key: AskKey) -> Bool {
        queue.isPending(key)
    }

    func queuedLine(_ key: AskKey) -> String? {
        guard let item = outbox.first(where: { $0.askKey == key }) else { return nil }
        switch item.kind {
        case .decide(_, _, let approve, _): return "You chose \(approve ? "Allow" : "Deny"). Sends when the Mac wakes."
        case .answer(let questionId, let text, let optionId, let optionIds):
            let picked = optionIds ?? optionId.map { [$0] } ?? []
            let labels: [String] = home.asks.compactMap { ask -> [String]? in
                guard case .question(let question) = ask, question.id == questionId else { return nil }
                return question.options.filter { picked.contains($0.id) }.map(\.label)
            }.first ?? []
            return "Sends “\(labels.isEmpty ? text : labels.joined(separator: ", "))” when the Mac wakes."
        case .capture, .send: return nil
        }
    }

    @discardableResult
    private func perform(_ kind: OutboxItem.Kind) async -> Bool {
        await queue.submit(kind, id: Self.newId(), reachable: presence?.isReachable != false)
    }

    private func deliver(_ item: OutboxItem) async throws {
        switch item.kind {
        case .capture(let text, let target):
            try await backend.capture(text: text, target: target, photos: [], clientId: item.id)
        case .send(let sessionId, let text):
            try await backend.send(sessionId: sessionId, text: text, photos: [], replyTo: nil, clientId: item.id)
        case .answer(let questionId, let text, let optionId, let optionIds):
            try await backend.answer(questionId: questionId, text: text, optionId: optionId, optionIds: optionIds, clientId: item.id)
        case .decide(let approvalId, let runId, let approve, let askedAt):
            try await backend.decide(approvalId: approvalId, runId: runId, approve: approve, askedAt: askedAt, clientId: item.id)
        }
    }


    private func apply(_ update: BackendUpdate) {
        switch update {
        case .presence(let presence):
            let revoked = self.presence?.state != .revoked && presence.state == .revoked
            self.presence = presence
            if revoked { onRevoked?() }
            if presence.isReachable {
                sendPushToken()
                sendKeepAwakeChoice()
                sendMutedSpaces()
                HealthSyncController.shared.handleBackendReady()
            }
        case .home(let home):
            self.home = home
            homeLoaded = true
            persist()
            syncActivity()
        case .spaces(let spaces):
            self.spaces = spaces
            spacesLoaded = true
            persist()
            syncActivity()
        case .conversation(let conversation):
            conversations[conversation.id]?.receive(conversation)
        case .draft(let sessionId, let messageId, let text):
            conversations[sessionId]?.draft(messageId, text)
        case .ready:
            Task { await queue.drain() }
            HealthSyncController.shared.handleBackendReady()
        }
    }

    private func syncActivity() {
        guard homeLoaded, spacesLoaded else { return }
        activity.sync(macName: presence?.name ?? "Mac", home: home, spaces: spaces)
    }

    static func newId() -> String { UUID().uuidString.lowercased() }

    static let faceIDKey = "settings.faceIDToAllow"

    func setKeepAwake(_ on: Bool) async {
        do { try await backend.setKeepAwake(on) } catch { notice = "Couldn't reach your Mac." }
    }

    func setMutedSpaces(_ spaceIds: Set<String>) {
        desiredMutedSpaces = spaceIds
        guard presence?.isReachable == true else {
            sentMutedSpaces = nil
            return
        }
        guard desiredMutedSpaces != sentMutedSpaces else { return }
        guard muteSyncTask == nil else { return }
        muteSyncTask = Task { [weak self] in
            await self?.drainMutedSpaces()
        }
    }

    private func drainMutedSpaces() async {
        defer { muteSyncTask = nil }
        while !Task.isCancelled, let target = desiredMutedSpaces, target != sentMutedSpaces, presence?.isReachable == true {
            do {
                try await backend.setMutedSpaces(target.sorted())
                sentMutedSpaces = target
            } catch {
                sentMutedSpaces = nil
                return
            }
        }
    }

    private static func confirmOwner(reason: String) async -> Bool {
        if UserDefaults.standard.object(forKey: faceIDKey) as? Bool == false { return true }
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else { return true }
        return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) ?? false
    }
}

@MainActor
final class ConversationModel: ObservableObject {
    enum Phase: Equatable {
        case loading
        case ready
        case failed(String)
    }

    let id: String
    @Published private(set) var conversation: Conversation?
    @Published private(set) var phase: Phase = .loading
    @Published private(set) var stopping = false
    @Published private(set) var pending: [TranscriptItem] = []
    @Published private(set) var finished = 0
    @Published private(set) var older: [TranscriptItem] = []
    @Published private(set) var olderCursor: String?
    private var loadingOlder = false
    private var pagedBack = false
    private var open = false
    private var markedOpen = false
    private var lastMarkedItemId: String?

    var items: [TranscriptItem] {
        guard let conversation else { return [] }
        let newest = Set(conversation.items.map(\.id))
        return older.filter { !newest.contains($0.id) } + conversation.items
    }

    func loadOlder() async {
        guard let cursor = olderCursor, !loadingOlder, let app else { return }
        loadingOlder = true
        defer { loadingOlder = false }
        guard let page = try? await app.olderPage(id, before: cursor) else { return }
        pagedBack = true
        older = page.items + older
        olderCursor = page.before
    }

    @Published private(set) var drafts: [(id: String, text: String)] = []

    private static func opening(_ text: String) -> String {
        String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(40))
    }

    func draft(_ messageId: String, _ text: String) {
        if text.isEmpty {
            drafts.removeAll { $0.id == messageId }
            return
        }
        if conversation?.items.contains(where: { $0.id == "reply:\(messageId)" }) == true { return }
        if let index = drafts.firstIndex(where: { $0.id == messageId }) {
            drafts[index].text = text
        } else {
            drafts.append((messageId, text))
        }
    }

    private weak var app: AppModel?

    init(id: String, app: AppModel) {
        self.id = id
        self.app = app
    }

    func load() async {
        guard let app else { return }
        open = true
        if conversation == nil, let cached = app.cachedConversation(id) {
            conversation = cached
            olderCursor = cached.before
            phase = .ready
        }
        do {
            receive(try await app.load(id))
        } catch {
            if conversation == nil { phase = .failed(error.localizedDescription) }
        }
    }

    func close() {
        open = false
        markedOpen = false
        lastMarkedItemId = nil
        app?.closeConversation(id)
    }

    func receive(_ conversation: Conversation) {
        app?.keep(conversation)
        let ended = self.conversation?.live != nil && conversation.live == nil && !stopping
        withAnimation(self.conversation == nil ? nil : Motion.land) {
            self.conversation = conversation
            if !pagedBack { olderCursor = conversation.before }
            phase = .ready
            if conversation.live == nil { stopping = false }
            let saved = Set(conversation.items.map(\.id))
            pending.removeAll { saved.contains($0.id) }
            let replies = conversation.items.compactMap { item -> String? in
                if case .reply(_, let markdown) = item { return Self.opening(markdown) }
                return nil
            }
            drafts.removeAll {
                saved.contains("reply:\($0.id)") || conversation.live == nil || replies.contains(Self.opening($0.text))
            }
        }
        if ended { finished += 1 }
        if open {
            let latestId = conversation.items.last?.id
            if !markedOpen || latestId != lastMarkedItemId {
                markedOpen = true
                lastMarkedItemId = latestId
                let sessionId = id
                Task { [weak self] in
                    let ok = await self?.app?.markRead(sessionId) ?? false
                    if !ok, let self, self.lastMarkedItemId == latestId {
                        self.markedOpen = false
                    }
                }
            }
        }
    }

    @Published var replyingTo: ReplyTarget?

    func send(_ text: String, photos: [Photo] = []) async throws {
        let clientId = AppModel.newId()
        let target = replyingTo
        let quote = target.map { Quote(fromArden: $0.fromArden, text: String(MessageActions.plain($0.content).prefix(120))) }
        withAnimation(Motion.land) {
            pending.append(.user(id: clientId, text: text, photos: photos.count, quote: quote))
            replyingTo = nil
        }
        do {
            try await app?.send(text, photos: photos, replyTo: target, in: id, clientId: clientId)
        } catch {
            pending.removeAll { $0.id == clientId }
            replyingTo = target
            app?.notice = error.localizedDescription
            throw error
        }
    }

    func stop() async {
        guard !stopping else { return }
        stopping = true
        do {
            try await app?.stop(id)
        } catch {
            stopping = false
            app?.notice = error.localizedDescription
        }
    }
}
