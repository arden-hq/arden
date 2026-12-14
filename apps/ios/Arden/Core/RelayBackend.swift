import ArdenKit
import Foundation

@MainActor
final class RelayBackend: Backend {
    private let paired: PairedMac
    private let client: RelayClient
    private var onUpdate: (@MainActor (BackendUpdate) -> Void)?
    private var presence: MacPresence
    private var tasks: [Task<Void, Never>] = []
    private var openConversations: [String: Following] = [:]
    private lazy var views = Refetcher { [weak self] in await self?.refresh() }

    init(paired: PairedMac) {
        self.paired = paired
        client = RelayClient(paired: paired)
        presence = MacPresence(name: paired.macName, link: .connecting, mac: nil)
    }

    func start(onUpdate: @escaping @MainActor (BackendUpdate) -> Void) {
        self.onUpdate = onUpdate
        onUpdate(.presence(presence))
        let client = client
        tasks.append(Task { [weak self] in
            for await event in client.events {
                self?.handle(event)
            }
        })
        tasks.append(Task { [weak self] in
            for await _ in await client.subscribe("/automations/events") {
                self?.scheduleRefresh()
            }
        })
        tasks.append(Task { await client.start() })
    }

    func shutdown() {
        for task in tasks { task.cancel() }
        tasks = []
        for following in openConversations.values { following.task.cancel() }
        openConversations = [:]
        let client = client
        Task { await client.stop() }
    }

    func leave() {
        for task in tasks { task.cancel() }
        tasks = []
        for following in openConversations.values { following.task.cancel() }
        openConversations = [:]
        let client = client
        Task { await client.leave() }
    }

    func refresh() async {
        async let home: Void = fetchHome()
        async let spaces: Void = fetchSpaces()
        _ = await (home, spaces)
    }

    func openConversation(id: String) async throws -> Conversation {
        follow(id)
        return try await fetchConversation(id)
    }

    func markRead(sessionId: String) async throws {
        _ = try await request("POST", "/sessions/\(sessionId)/read")
        scheduleRefresh()
    }

    func olderPage(sessionId: String, before: String) async throws -> Conversation {
        let cursor = before.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? before
        let data = try await request("GET", "/mobile/sessions/\(sessionId)/conversation?before=\(cursor)")
        return Wire.map(try JSONDecoder().decode(Wire.Conversation.self, from: data))
    }

    func openSpace(id: String) async throws -> String {
        struct Opened: Decodable { let session_id: String? ; let conversation_session_id: String? }
        let response = try await request("POST", "/spaces/\(id)/conversation")
        let opened = try JSONDecoder().decode(Opened.self, from: response)
        guard let sessionId = opened.session_id ?? opened.conversation_session_id else { throw BackendError.rejected("Couldn't open this Space. Try again.") }
        return sessionId
    }

    func send(sessionId: String, text: String, photos: [Photo], replyTo: ReplyTarget?, clientId: String) async throws {
        var args: [String: Any] = ["session_id": sessionId, "text": text, "images": photos.map(\.wire)]
        if let replyTo {
            args["reply_to"] = ["message_id": replyTo.messageId, "role": replyTo.fromArden ? "assistant" : "user", "content": replyTo.content]
        }
        try await command("send", clientId, args)
    }

    func answer(questionId: String, text: String, optionId: String?, optionIds: [String]?, clientId: String) async throws {
        var args: [String: Any] = ["question_id": questionId, "text": text]
        if let optionIds { args["option_ids"] = optionIds } else { args["option_id"] = optionId ?? NSNull() }
        try await command("answer", clientId, args)
        scheduleRefresh()
    }

    func decide(approvalId: String, runId: String, approve: Bool, askedAt: String?, clientId: String) async throws {
        let args = try BackendError.decideArgs(approvalId: approvalId, runId: runId, approve: approve, askedAt: askedAt)
        try await command("decide", clientId, args)
        scheduleRefresh()
    }

    func stop(sessionId: String, clientId: String) async throws {
        try await command("stop", clientId, ["session_id": sessionId])
    }

    func setKeepAwake(_ on: Bool) async throws {
        try await command("set_keep_awake", AppModel.newId(), ["on": on])
    }

    func setMutedSpaces(_ spaceIds: [String]) async throws {
        try await command("set_muted_spaces", AppModel.newId(), ["space_ids": spaceIds])
    }

    func registerPush(token: String, environment: String) async throws {
        try await command("register_push", "push-\(token.prefix(16))", ["token": token, "environment": environment, "topic": "com.arden.ios"])
    }

    func syncHealth(_ payload: HealthSyncWirePayload) async throws {
        let args = try JSONEncoder().encode(payload)
        try await command("sync_health", "health-\(AppModel.newId())", args)
    }

    func capture(text: String, target: CaptureTarget, photos: [Photo], clientId: String) async throws {
        let spaceId: Any = switch target {
        case .arden: NSNull()
        case .space(let id, _): id
        }
        try await command("capture", clientId, ["text": text, "space_id": spaceId, "images": photos.map(\.wire)])
    }


    private func fetchHome() async {
        guard let data = try? await request("GET", "/mobile/home"), let home = Self.decoded(Wire.Home.self, data) else { return }
        onUpdate?(.home(Wire.map(home)))
    }

    private func fetchSpaces() async {
        guard let data = try? await request("GET", "/mobile/spaces"), let spaces = Self.decoded(Wire.Spaces.self, data) else { return }
        onUpdate?(.spaces(Wire.map(spaces)))
    }

    private static func decoded<Snapshot: Decodable>(_ type: Snapshot.Type, _ data: Data) -> Snapshot? {
        do {
            return try JSONDecoder().decode(type, from: data)
        } catch {
            DecodeLog.dropped(type, error)
            return nil
        }
    }

    private func fetchConversation(_ id: String) async throws -> Conversation {
        let data = try await request("GET", "/mobile/sessions/\(id)/conversation")
        return Wire.map(try JSONDecoder().decode(Wire.Conversation.self, from: data))
    }

    private struct Following {
        let task: Task<Void, Never>
        let page: Refetcher
    }

    private func follow(_ id: String) {
        guard openConversations[id] == nil else { return }
        let client = client
        let page = Refetcher { [weak self] in
            guard let self, self.openConversations[id] != nil,
                  let conversation = try? await self.fetchConversation(id) else { return }
            self.onUpdate?(.conversation(conversation))
        }
        let drafts = DraftReplies { [weak self] messageId, text in
            self?.onUpdate?(.draft(sessionId: id, messageId: messageId, text: text))
        }
        let task = Task {
            for await item in await client.subscribe("/chat/events/\(id)") {
                if case .event(_, let data) = item {
                    let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
                    if let parsed {
                        drafts.read(event: parsed)
                        if Self.shouldRefetchConversation(parsed) { page.poke() }
                    } else {
                        page.poke()
                    }
                } else {
                    page.poke()
                }
            }
        }
        openConversations[id] = Following(task: task, page: page)
    }

    func closeConversation(id: String) {
        openConversations.removeValue(forKey: id)?.task.cancel()
    }

    private func scheduleRefresh() {
        views.poke()
    }


    private func handle(_ event: RelayClient.Event) {
        switch event {
        case .link(let link):
            presence.link = switch link {
            case .connected: .connected
            case .connecting: .connecting
            case .unreachable: .unreachable
            case .revoked: .revoked
            }
            onUpdate?(.presence(presence))
        case .macPresence(let state, let lastSeen):
            let since = lastSeen ?? .now
            presence.mac = switch state {
            case .online: .online
            case .asleep: .asleep(since: since)
            case .offline: .offline(since: since)
            }
            onUpdate?(.presence(presence))
            if state == .online {
                scheduleRefresh()
                for following in openConversations.values { following.page.poke() }
            }
        case .ready:
            onUpdate?(.ready)
        }
    }

    private func request(_ method: String, _ path: String) async throws -> Data {
        do {
            let response = try await client.request(method, path)
            guard (200..<300).contains(response.status) else {
                let message = (try? JSONDecoder().decode(Wire.Rejection.self, from: response.body))?.message
                throw BackendError.rejected(message ?? Self.statusMessage(response.status))
            }
            return response.body
        } catch let failure as RelayClient.Failure {
            throw Self.backendError(failure)
        }
    }

    func startChat(text: String, spaceId: String?, photos: [Photo], clientId: String) async throws -> String {
        let result = try await command("capture", clientId, ["text": text, "space_id": spaceId ?? NSNull(), "images": photos.map(\.wire)])
        guard let result,
              let body = try? JSONSerialization.jsonObject(with: result) as? [String: Any],
              let sessionId = body["session_id"] as? String
        else { throw BackendError.rejected("Couldn't start the chat. Try again.") }
        views.poke()
        return sessionId
    }

    @discardableResult
    private func command(_ kind: String, _ id: String, _ args: [String: Any]) async throws -> Data? {
        try await command(kind, id, try JSONSerialization.data(withJSONObject: args))
    }

    @discardableResult
    private func command(_ kind: String, _ id: String, _ args: Data) async throws -> Data? {
        let ack: RelayClient.CommandAck
        do {
            ack = try await client.command(kind, id: id, args: args)
        } catch let failure as RelayClient.Failure {
            throw Self.backendError(failure)
        }
        if ack.state == "rejected" {
            let message = ack.result.flatMap { try? JSONDecoder().decode(Wire.Rejection.self, from: $0) }?.message
            throw BackendError.rejected(message ?? "The Mac couldn't do that. Try again.")
        }
        return ack.result
    }

    private static let nonRefetchEventTypes: Set<String> = [
        "stream_keepalive",
        "TEXT_MESSAGE_CONTENT",
        "REASONING_MESSAGE_CONTENT",
        "TOOL_CALL_ARGS",
        "TOOL_CALL_OUTPUT_DELTA"
    ]

    private static func shouldRefetchConversation(_ event: [String: Any]) -> Bool {
        guard let type = event["type"] as? String else { return true }
        return !nonRefetchEventTypes.contains(type)
    }

    private static func statusMessage(_ status: Int) -> String {
        switch status {
        case 404: "That's no longer there."
        case 409: "That was already handled."
        case 503: "Arden on your Mac isn't ready right now. Try again."
        default: "Your Mac couldn't do that. Try again."
        }
    }

    private static func backendError(_ failure: RelayClient.Failure) -> BackendError {
        switch failure {
        case .macUnreachable, .connectionLost: .macUnreachable
        case .revoked: .rejected("This iPhone was removed on the Mac. Pair again to reconnect.")
        case .relay(let code):
            switch code {
            case "mac_offline": .macUnreachable
            case "bad_signature", "auth_failed":
                .rejected("Couldn't verify this iPhone with your Mac. Pair again to reconnect.")
            case "rate_limited":
                .rejected("Too many requests right now. Try again in a moment.")
            default:
                .rejected("Couldn't reach your Mac. Try again.")
            }
        case .badMessage: .rejected("Couldn't read the Mac's answer. Try again.")
        }
    }
}

@MainActor
final class DraftReplies {
    private let emit: (String, String) -> Void
    private var texts: [String: String] = [:]
    private var commentary: Set<String> = []
    private var dirty: Set<String> = []
    private var scheduled = false

    init(emit: @escaping (String, String) -> Void) {
        self.emit = emit
    }

    func read(_ data: Data) {
        guard let event = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        read(event: event)
    }

    func read(event: [String: Any]) {
        guard let type = event["type"] as? String else { return }
        if type == "model_response_reset" {
            let ids = (event["message_ids"] as? [String]) ?? (event["message_id"] as? String).map { [$0] } ?? []
            for id in ids {
                texts.removeValue(forKey: id)
                commentary.remove(id)
                dirty.remove(id)
                emit(id, "")
            }
            return
        }
        guard let id = event["message_id"] as? String else { return }
        switch type {
        case "TEXT_MESSAGE_START":
            if let role = event["role"] as? String, role != "assistant" { return }
            texts[id] = ""
        case "TEXT_MESSAGE_CONTENT":
            guard let delta = event["delta"] as? String else { return }
            texts[id, default: ""] += delta
            mark(id)
        case "TEXT_MESSAGE_END":
            if let closure = event["closure"] as? [String: Any],
               closure["kind"] as? String == "complete",
               let content = closure["content"] as? String {
                texts[id] = content
            }
            mark(id)
        case "TEXT_MESSAGE_PHASE":
            if event["phase"] as? String == "commentary" { commentary.insert(id) } else { commentary.remove(id) }
        default:
            return
        }
    }

    private func mark(_ id: String) {
        dirty.insert(id)
        guard !scheduled else { return }
        scheduled = true
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(100))
            scheduled = false
            for id in dirty where !commentary.contains(id) {
                if let text = texts[id], !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { emit(id, text) }
            }
            dirty.removeAll()
        }
    }
}
