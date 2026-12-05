import CryptoKit
import Foundation

public actor RelayClient {
    public enum Event: Sendable {
        case macPresence(state: MacState, lastSeen: Date?)
        case link(Link)
        case ready
    }

    public enum Link: Sendable {
        case connected
        case connecting
        case unreachable
        case revoked
    }

    private static let attemptsBeforeUnreachable = 3

    public enum MacState: String, Sendable { case online, asleep, offline }

    public struct Response: Sendable {
        public let status: Int
        public let body: Data
    }

    public enum StreamItem: Sendable {
        case event(seq: Int, data: Data)
        case reset(reason: String)
    }

    public struct CommandAck: Sendable {
        public let state: String
        public let result: Data?
    }

    public enum Failure: Error, Equatable {
        case macUnreachable
        case connectionLost
        case revoked
        case relay(String)
        case badMessage
    }

    private let paired: PairedMac
    private let session: URLSession
    private enum Phase {
        case idle
        case disconnected
        case connecting(URLSessionWebSocketTask)
        case linked(URLSessionWebSocketTask)
        case handshaking(URLSessionWebSocketTask, Curve25519.KeyAgreement.PrivateKey)
        case ready(URLSessionWebSocketTask, E2EChannel, UUID)
        case stopped
    }

    private var phase: Phase = .idle
    private var macState: MacState = .offline
    private var generation = 0
    private var leaveRequested = false
    private var leaveAcknowledged = false

    private struct PendingCommand {
        let seq: Int
        let message: [String: Any]
        var continuations: [CheckedContinuation<CommandAck, Error>]
    }

    private var requests: [String: CheckedContinuation<Response, Error>] = [:]
    private var commands: [String: PendingCommand] = [:]
    private var nextCommandSeq = 0
    private var subscriptions: [String: Subscription] = [:]
    private var parts: [String: [Int: Data]] = [:]
    private var readyWaiters: [UUID: CheckedContinuation<Void, Error>] = [:]

    private static let readyTimeout: Duration = .seconds(20)
    private static let requestTimeout: Duration = .seconds(30)

    private var socket: URLSessionWebSocketTask? {
        switch phase {
        case .connecting(let socket), .linked(let socket), .handshaking(let socket, _), .ready(let socket, _, _): socket
        case .idle, .disconnected, .stopped: nil
        }
    }

    private var isReady: Bool {
        if case .ready = phase { true } else { false }
    }

    private var eventContinuation: AsyncStream<Event>.Continuation?
    public nonisolated let events: AsyncStream<Event>

    private struct Subscription {
        let path: String
        var lastSeq: Int
        var unacked: Int
        var unackedBytes: Int
        let continuation: AsyncStream<StreamItem>.Continuation
    }

    public init(paired: PairedMac, session: URLSession = .shared) {
        self.paired = paired
        self.session = session
        var continuation: AsyncStream<Event>.Continuation!
        events = AsyncStream { continuation = $0 }
        eventContinuation = continuation
    }


    public func start() {
        guard case .idle = phase else { return }
        phase = .disconnected
        generation += 1
        let current = generation
        Task { await self.loop(generation: current) }
    }

    public func stop() {
        shutDown(with: .connectionLost)
    }

    public func leave(timeout: Duration = .seconds(5)) async {
        switch phase {
        case .idle, .stopped: return shutDown(with: .connectionLost)
        case .disconnected, .connecting, .linked, .handshaking, .ready: break
        }
        leaveRequested = true
        switch phase {
        case .linked(let socket), .handshaking(let socket, _), .ready(let socket, _, _):
            try? await sendLeave(on: socket)
        default: break
        }
        let deadline = ContinuousClock.now + timeout
        while !leaveAcknowledged, !isStopped, ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(100))
        }
        shutDown(with: .connectionLost)
    }

    private func sendLeave(on socket: URLSessionWebSocketTask) async throws {
        let signature = try paired.device.signing.signature(
            for: E2E.leaveDeviceMessage(mac: paired.macId, device: paired.device.deviceId)
        )
        try await send(header: ["t": "leave", "sig": Base64URL.encode(signature)], on: socket)
    }

    private var isStopped: Bool {
        if case .stopped = phase { true } else { false }
    }

    private func shutDown(with failure: Failure) {
        socket?.cancel(with: .goingAway, reason: nil)
        phase = .stopped
        generation += 1
        failRequests(failure)
        failCommands(failure)
        failWaiters(failure)
        for subscription in subscriptions.values { subscription.continuation.finish() }
        subscriptions = [:]
        eventContinuation?.finish()
    }

    private func loop(generation current: Int) async {
        var backoff: Duration = .seconds(1)
        var failures = 0
        while generation == current {
            do {
                try await connectOnce(generation: current) {
                    failures = 0
                    backoff = .seconds(1)
                }
            } catch Failure.revoked {
                eventContinuation?.yield(.link(.revoked))
                shutDown(with: .revoked)
                return
            } catch {
            }
            guard generation == current else { return }
            failures += 1
            socket?.cancel(with: .goingAway, reason: nil)
            phase = .disconnected
            failRequests(.connectionLost)
            eventContinuation?.yield(.link(failures >= Self.attemptsBeforeUnreachable ? .unreachable : .connecting))
            try? await Task.sleep(for: backoff)
            backoff = min(backoff * 2, .seconds(30))
            guard generation == current else { return }
        }
    }

    private func connectOnce(generation current: Int, ready onReady: () -> Void) async throws {
        let socket = session.webSocketTask(with: Self.connectURL(relay: paired.relay, mac: paired.macId))
        phase = .connecting(socket)
        macState = .offline
        socket.resume()

        let challenge = try await receiveHeader(socket)
        guard challenge["t"] as? String == "challenge",
              let nonceString = challenge["nonce"] as? String, let nonce = Base64URL.decode(nonceString)
        else { throw Failure.badMessage }
        try await send(header: authHeader(nonce: nonce, pairToken: nil), on: socket)

        let ready = try await receiveHeader(socket)
        try handleRelayError(ready)
        guard ready["t"] as? String == "ready" else { throw Failure.badMessage }
        guard generation == current else { throw CancellationError() }
        phase = .linked(socket)
        if leaveRequested { try await sendLeave(on: socket) }
        onReady()
        eventContinuation?.yield(.link(.connected))
        try await applyPeers(ready["peers"])

        let heartbeat = Task { [weak socket] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(20))
                try? await socket?.send(.string("ping"))
            }
        }
        defer { heartbeat.cancel() }

        while generation == current {
            let message = try await socket.receive()
            try await handle(message)
        }
    }


    public func request(_ method: String, _ path: String, body: Data? = nil) async throws -> Response {
        try await waitUntilReady()
        let rid = Self.newId()
        var message: [String: Any] = ["t": "req", "rid": rid, "method": method, "path": path]
        if let body { message["body"] = try JSONSerialization.jsonObject(with: body, options: .fragmentsAllowed) }
        return try await withCheckedThrowingContinuation { continuation in
            requests[rid] = continuation
            Task {
                do {
                    try await self.sendApp(message)
                } catch {
                    self.failRequest(rid, with: (error as? Failure) ?? .connectionLost)
                }
            }
            Task {
                try? await Task.sleep(for: Self.requestTimeout)
                self.failRequest(rid, with: Failure.connectionLost)
            }
        }
    }

    public func subscribe(_ path: String) -> AsyncStream<StreamItem> {
        let sid = Self.newId()
        var continuation: AsyncStream<StreamItem>.Continuation!
        let stream = AsyncStream<StreamItem> { continuation = $0 }
        subscriptions[sid] = Subscription(path: path, lastSeq: 0, unacked: 0, unackedBytes: 0, continuation: continuation)
        continuation.onTermination = { _ in Task { await self.unsubscribe(sid) } }
        if isReady { Task { try? await self.sendApp(["t": "sub", "sid": sid, "path": path]) } }
        return stream
    }

    public func command(_ kind: String, id cid: String, args: Data) async throws -> CommandAck {
        try await waitUntilReady()
        let message: [String: Any] = [
            "t": "cmd", "cid": cid, "ts": Int(Date.now.timeIntervalSince1970 * 1000), "kind": kind,
            "args": try JSONSerialization.jsonObject(with: args),
        ]
        return try await withCheckedThrowingContinuation { continuation in
            if commands[cid] == nil {
                nextCommandSeq += 1
                commands[cid] = PendingCommand(seq: nextCommandSeq, message: message, continuations: [])
            }
            commands[cid]?.continuations.append(continuation)
            Task {
                do {
                    try await self.sendApp(message)
                } catch {
                    if case .stopped = self.phase {
                        self.failCommand(cid, with: (error as? Failure) ?? .connectionLost)
                    }
                }
            }
        }
    }


    public enum PairingFailure: Error, Equatable, Sendable {
        case denied
        case expired
        case macOffline
        case timedOut
        case unreachable
        case notSaved
    }

    public static func pair(
        offer: PairingOffer,
        identity: DeviceIdentity,
        name: String,
        session: URLSession = .shared,
        pending: @escaping @Sendable () async -> Void
    ) async throws {
        let socket = session.webSocketTask(with: connectURL(relay: offer.relay, mac: offer.macId))
        socket.resume()
        defer { socket.cancel(with: .normalClosure, reason: nil) }
        try await withTaskCancellationHandler {
            do {
                try await pairExchange(socket, offer: offer, identity: identity, name: name, pending: pending)
            } catch let failure as PairingFailure {
                throw failure
            } catch where Task.isCancelled {
                throw CancellationError()
            } catch {
                switch socket.closeCode.rawValue {
                case 4005: throw PairingFailure.denied
                case 4008: throw PairingFailure.timedOut
                default: throw PairingFailure.unreachable
                }
            }
        } onCancel: {
            socket.cancel(with: .goingAway, reason: nil)
        }
    }

    private static func pairExchange(
        _ socket: URLSessionWebSocketTask,
        offer: PairingOffer,
        identity: DeviceIdentity,
        name: String,
        pending: @Sendable () async -> Void
    ) async throws {
        let challenge = try await receiveHeader(socket)
        guard let nonce = (challenge["nonce"] as? String).flatMap(Base64URL.decode) else { throw PairingFailure.unreachable }
        let signature = try identity.signing.signature(for: E2E.authMessage(mac: offer.macId, device: identity.deviceId, nonce: nonce))
        let header: [String: Any] = [
            "t": "auth", "mac": offer.macId, "dev": identity.deviceId, "role": "phone",
            "sig": Base64URL.encode(signature),
            "ed_pub": Base64URL.encode(identity.signing.publicKey.rawRepresentation),
            "x_pub": Base64URL.encode(identity.agreement.publicKey.rawRepresentation),
            "name": name,
            "pair_token": Base64URL.encode(offer.token),
        ]
        try await sendHeader(header, on: socket)

        while true {
            let next = try await receiveHeader(socket)
            switch next["t"] as? String {
            case "pair_pending": await pending()
            case "ready": return
            case "error":
                switch next["code"] as? String {
                case "forbidden": throw PairingFailure.denied
                case "mac_offline": throw PairingFailure.macOffline
                case "auth_failed", "unknown_device": throw PairingFailure.expired
                default: throw PairingFailure.unreachable
                }
            default: continue
            }
        }
    }


    private func handle(_ message: URLSessionWebSocketTask.Message) async throws {
        guard case .data(let data) = message else { return }
        let frame = try RelayFrame.decode(data)
        guard let header = try JSONSerialization.jsonObject(with: frame.header) as? [String: Any] else { return }
        try handleRelayError(header)
        switch header["t"] as? String {
        case "presence":
            if header["dev"] as? String == paired.macId {
                try await updateMac(header["state"] as? String, lastSeen: header["last_seen"])
            }
        case "msg":
            guard header["from"] as? String == paired.macId else { return }
            try await handleMacBody(frame.body)
        case "left":
            leaveAcknowledged = true
        case "undeliverable":
            lostMac()
        case "device_removed":
            if header["dev"] as? String == paired.device.deviceId { throw Failure.revoked }
        default:
            break
        }
    }

    private func handleMacBody(_ body: Data) async throws {
        guard let first = body.first else { return }
        if first == UInt8(ascii: "{") {
            guard let json = try JSONSerialization.jsonObject(with: body) as? [String: Any],
                  let kind = json["t"] as? String
            else { return }
            if kind == "rehandshake" {
                if case .handshaking = phase { return }
                parts = [:]
                failRequests(.connectionLost)
                if socket != nil { try await beginHandshake() }
                return
            }
            guard kind == "hs2",
                  let e = (json["e"] as? String).flatMap(Base64URL.decode),
                  let macEphemeral = try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: e),
                  case .handshaking(let socket, let phoneEphemeral) = phase
            else { return }
            let keys = try E2E.phoneKeys(
                phoneStatic: paired.device.agreement,
                phoneEphemeral: phoneEphemeral,
                macStatic: try Curve25519.KeyAgreement.PublicKey(rawRepresentation: paired.macAgreementKey),
                macEphemeral: macEphemeral
            )
            phase = .ready(socket, E2EChannel(keys: keys, isPhone: true), UUID())
            try await resume()
            return
        }
        guard case .ready(let socket, var channel, let channelId) = phase else { return }
        let plaintext = try channel.open(body, aad: E2E.aad(from: paired.macId, to: paired.device.deviceId))
        phase = .ready(socket, channel, channelId)
        guard let message = try JSONSerialization.jsonObject(with: plaintext) as? [String: Any] else { return }
        try await handleApp(message)
    }

    private func handleApp(_ message: [String: Any]) async throws {
        switch message["t"] as? String {
        case "part":
            guard let mid = message["mid"] as? String, let i = message["i"] as? Int, let n = message["n"] as? Int,
                  let data = (message["data"] as? String).flatMap(Base64URL.decode) else { return }
            parts[mid, default: [:]][i] = data
            if parts[mid]?.count == n {
                let whole = (0..<n).reduce(into: Data()) { $0.append(parts[mid]?[$1] ?? Data()) }
                parts[mid] = nil
                if let joined = try JSONSerialization.jsonObject(with: whole) as? [String: Any] {
                    try await handleApp(joined)
                }
            }
        case "res":
            guard let rid = message["rid"] as? String, let continuation = requests.removeValue(forKey: rid) else { return }
            let body = try JSONSerialization.data(withJSONObject: message["body"] ?? NSNull(), options: .fragmentsAllowed)
            continuation.resume(returning: Response(status: message["status"] as? Int ?? 0, body: body))
        case "ev":
            guard let sid = message["sid"] as? String, let seq = message["seq"] as? Int, var sub = subscriptions[sid] else { return }
            guard seq > sub.lastSeq else { return }
            let data = try JSONSerialization.data(withJSONObject: message["data"] ?? NSNull(), options: .fragmentsAllowed)
            sub.lastSeq = seq
            sub.unacked += 1
            sub.unackedBytes += data.count
            let shouldAck = sub.unacked >= 32 || sub.unackedBytes >= 128 * 1024
            if shouldAck {
                sub.unacked = 0
                sub.unackedBytes = 0
            }
            subscriptions[sid] = sub
            sub.continuation.yield(.event(seq: seq, data: data))
            if shouldAck {
                try? await sendApp(["t": "ack", "sid": sid, "seq": seq])
            }
        case "reset":
            guard let sid = message["sid"] as? String, var sub = subscriptions[sid] else { return }
            sub.lastSeq = 0
            subscriptions[sid] = sub
            sub.continuation.yield(.reset(reason: message["reason"] as? String ?? "reset"))
        case "cmd_ack":
            guard let cid = message["cid"] as? String, let pending = commands.removeValue(forKey: cid) else { return }
            let result = try message["result"].map { try JSONSerialization.data(withJSONObject: $0, options: .fragmentsAllowed) }
            let ack = CommandAck(state: message["state"] as? String ?? "done", result: result)
            for continuation in pending.continuations { continuation.resume(returning: ack) }
        default:
            break
        }
    }


    private func beginHandshake() async throws {
        guard let socket else { throw Failure.connectionLost }
        let ephemeral = Curve25519.KeyAgreement.PrivateKey()
        phase = .handshaking(socket, ephemeral)
        do {
            let body = try JSONSerialization.data(withJSONObject: ["t": "hs1", "e": Base64URL.encode(ephemeral.publicKey.rawRepresentation)])
            try await sendMsg(body: body)
        } catch {
            if case .handshaking = phase { phase = .linked(socket) }
            failRequests(.connectionLost)
            failWaiters(.connectionLost)
            throw error
        }
    }

    private func resume() async throws {
        do {
            let streams = subscriptions.mapValues { $0.lastSeq }
            try await sendApp(["t": "resume", "streams": streams, "pending": Array(commands.keys)])
            for (sid, sub) in subscriptions {
                guard subscriptions[sid] != nil else { continue }
                var message: [String: Any] = ["t": "sub", "sid": sid, "path": sub.path]
                if sub.lastSeq > 0 { message["from_seq"] = sub.lastSeq }
                try await sendApp(message)
            }
            let orderedCommands = commands.values.sorted { $0.seq < $1.seq }
            for pending in orderedCommands { try await sendApp(pending.message) }
        } catch {
            failWaiters(.connectionLost)
            throw error
        }
        let waiters = readyWaiters
        readyWaiters = [:]
        for waiter in waiters.values { waiter.resume() }
        eventContinuation?.yield(.ready)
    }

    private func waitUntilReady() async throws {
        switch phase {
        case .stopped: throw Failure.connectionLost
        case .ready: return
        case .linked where macState != .online: throw Failure.macUnreachable
        case .idle, .disconnected, .connecting, .linked, .handshaking: break
        }
        let id = UUID()
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            readyWaiters[id] = continuation
            Task {
                try? await Task.sleep(for: Self.readyTimeout)
                self.failWaiter(id, with: .macUnreachable)
            }
        }
        guard isReady else { throw Failure.connectionLost }
    }

    private func updateMac(_ raw: String?, lastSeen: Any?) async throws {
        let state = raw.flatMap(MacState.init(rawValue:)) ?? .offline
        let previous = macState
        macState = state
        eventContinuation?.yield(.macPresence(state: state, lastSeen: Self.date(lastSeen)))
        if state != .online {
            lostMac()
        } else if previous != .online, socket != nil {
            try await beginHandshake()
        }
    }

    private func applyPeers(_ peers: Any?) async throws {
        let mac = (peers as? [[String: Any]])?.first { $0["dev"] as? String == paired.macId }
        try await updateMac(mac?["state"] as? String, lastSeen: mac?["last_seen"])
    }

    private func lostMac() {
        if let socket { phase = .linked(socket) }
        parts = [:]
        failRequests(.macUnreachable)
        failCommands(.macUnreachable)
        failWaiters(.macUnreachable)
    }

    private func failRequest(_ rid: String, with error: Error) {
        requests.removeValue(forKey: rid)?.resume(throwing: error)
    }

    private func failCommand(_ cid: String, with error: Error) {
        guard let pending = commands.removeValue(forKey: cid) else { return }
        for continuation in pending.continuations { continuation.resume(throwing: error) }
    }

    private func failRequests(_ failure: Failure) {
        let pending = requests
        requests = [:]
        for continuation in pending.values { continuation.resume(throwing: failure) }
    }

    private func failCommands(_ failure: Failure) {
        let open = commands
        commands = [:]
        for pending in open.values {
            for continuation in pending.continuations { continuation.resume(throwing: failure) }
        }
    }

    private func failWaiters(_ failure: Failure) {
        let waiters = readyWaiters
        readyWaiters = [:]
        for waiter in waiters.values { waiter.resume(throwing: failure) }
    }

    private func failWaiter(_ id: UUID, with failure: Failure) {
        readyWaiters.removeValue(forKey: id)?.resume(throwing: failure)
    }

    private func unsubscribe(_ sid: String) async {
        guard subscriptions.removeValue(forKey: sid) != nil, isReady else { return }
        try? await sendApp(["t": "unsub", "sid": sid])
    }


    private static let partLimit = 64 * 1024
    private static let partSlice = 48 * 1024

    private func sendApp(_ message: [String: Any]) async throws {
        let data = try JSONSerialization.data(withJSONObject: message)
        if data.count <= Self.partLimit {
            try await sendSealed(data)
            return
        }
        let mid = Self.newId()
        let slices = stride(from: 0, to: data.count, by: Self.partSlice).map { data[$0..<min($0 + Self.partSlice, data.count)] }
        for (i, slice) in slices.enumerated() {
            let part = try JSONSerialization.data(withJSONObject: [
                "t": "part", "mid": mid, "i": i, "n": slices.count, "data": Base64URL.encode(Data(slice)),
            ])
            try await sendSealed(part)
        }
    }

    private func sendSealed(_ plaintext: Data) async throws {
        guard case .ready(let socket, var channel, let channelId) = phase else { throw Failure.macUnreachable }
        let body = try channel.seal(plaintext, aad: E2E.aad(from: paired.device.deviceId, to: paired.macId))
        phase = .ready(socket, channel, channelId)
        do {
            try await sendMsg(body: body)
        } catch {
            if case .ready(let currentSocket, _, let currentChannelId) = phase,
               currentSocket === socket, currentChannelId == channelId {
                parts = [:]
                phase = .linked(socket)
                failRequests(.connectionLost)
                Task {
                    do {
                        try await self.beginHandshake()
                    } catch {
                        socket.cancel(with: .goingAway, reason: nil)
                    }
                }
            }
            throw error
        }
    }

    private func sendMsg(body: Data) async throws {
        guard let socket else { throw Failure.connectionLost }
        let header: [String: Any] = ["t": "msg", "to": paired.macId, "id": Self.newId()]
        try await send(header: header, body: body, on: socket)
    }

    private func send(header: [String: Any], body: Data = Data(), on socket: URLSessionWebSocketTask) async throws {
        let frame = RelayFrame(header: try JSONSerialization.data(withJSONObject: header), body: body)
        try await socket.send(.data(try frame.encoded()))
    }

    private func authHeader(nonce: Data, pairToken: Data?) throws -> [String: Any] {
        let signature = try paired.device.signing.signature(
            for: E2E.authMessage(mac: paired.macId, device: paired.device.deviceId, nonce: nonce)
        )
        return ["t": "auth", "mac": paired.macId, "dev": paired.device.deviceId, "role": "phone", "sig": Base64URL.encode(signature)]
    }

    private func handleRelayError(_ header: [String: Any]) throws {
        guard header["t"] as? String == "error" else { return }
        if header["code"] as? String == "forbidden" || header["code"] as? String == "unknown_device" { throw Failure.revoked }
        // TODO(relay-compat): remove after the relay sending unknown_device is deployed
        if header["code"] as? String == "auth_failed", header["message"] as? String == "unknown device" {
            throw Failure.revoked
        }
        throw Failure.relay(header["message"] as? String ?? "Relay error")
    }


    static func connectURL(relay: URL, mac: String) -> URL {
        var components = URLComponents(url: relay, resolvingAgainstBaseURL: false)!
        components.path = (components.path.hasSuffix("/") ? String(components.path.dropLast()) : components.path) + "/v1/connect"
        components.queryItems = [URLQueryItem(name: "mac", value: mac)]
        return components.url!
    }

    private static func receiveHeader(_ socket: URLSessionWebSocketTask) async throws -> [String: Any] {
        while true {
            let message = try await socket.receive()
            guard case .data(let data) = message else { continue }
            let frame = try RelayFrame.decode(data)
            if let header = try JSONSerialization.jsonObject(with: frame.header) as? [String: Any] { return header }
        }
    }

    private func receiveHeader(_ socket: URLSessionWebSocketTask) async throws -> [String: Any] {
        try await Self.receiveHeader(socket)
    }

    private static func sendHeader(_ header: [String: Any], on socket: URLSessionWebSocketTask) async throws {
        let frame = RelayFrame(header: try JSONSerialization.data(withJSONObject: header), body: Data())
        try await socket.send(.data(try frame.encoded()))
    }

    private static func date(_ raw: Any?) -> Date? {
        guard let ms = raw as? Double ?? (raw as? Int).map(Double.init), ms > 0 else { return nil }
        return Date(timeIntervalSince1970: ms / 1000)
    }

    static func newId() -> String { UUID().uuidString.lowercased() }
}
