import Foundation

@MainActor
final class SnapshotStore {
    struct Cached: Codable {
        var home: HomeSnapshot?
        var spaces: SpacesSnapshot?
        var outbox: [OutboxItem] = []

        init(home: HomeSnapshot? = nil, spaces: SpacesSnapshot? = nil, outbox: [OutboxItem] = []) {
            self.home = home
            self.spaces = spaces
            self.outbox = outbox
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            home = try? c.decodeIfPresent(HomeSnapshot.self, forKey: .home)
            spaces = try? c.decodeIfPresent(SpacesSnapshot.self, forKey: .spaces)
            if var list = try? c.nestedUnkeyedContainer(forKey: .outbox) {
                while !list.isAtEnd {
                    if let item = try? list.decode(OutboxItem.self) { outbox.append(item) } else { _ = try? list.decode(Skip.self) }
                }
            }
        }

        private struct Skip: Decodable {}
        private enum CodingKeys: String, CodingKey { case home, spaces, outbox }
    }

    private static let chatLimit = 20

    private let folder: URL
    private var pendingWrites: [String: Task<Void, Never>] = [:]

    init(macId: String) {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        folder = base.appending(path: "snapshots/\(macId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? macId)")
        try? FileManager.default.createDirectory(at: folder.appending(path: "chats"), withIntermediateDirectories: true)
    }

    static func remove(macId: String) {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.removeItem(at: base.appending(path: "snapshots/\(macId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? macId)"))
    }

    func load() -> Cached {
        read(Cached.self, at: folder.appending(path: "app.json")) ?? Cached()
    }

    func save(_ cached: Cached) {
        write(cached, at: folder.appending(path: "app.json"), key: "app")
    }

    func conversation(_ id: String) -> Conversation? {
        read(Conversation.self, at: chatURL(id))
    }

    func save(_ conversation: Conversation) {
        write(conversation, at: chatURL(conversation.id), key: conversation.id)
        prune()
    }


    private func chatURL(_ id: String) -> URL {
        folder.appending(path: "chats/\(id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? id).json")
    }

    private func read<T: Decodable>(_ type: T.Type, at url: URL) -> T? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    private func write<T: Encodable>(_ value: T, at url: URL, key: String) {
        guard let data = try? JSONEncoder().encode(value) else { return }
        pendingWrites[key]?.cancel()
        pendingWrites[key] = Task.detached {
            try? await Task.sleep(for: .milliseconds(500))
            guard !Task.isCancelled else { return }
            try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }

    private func prune() {
        let chats = folder.appending(path: "chats")
        guard let files = try? FileManager.default.contentsOfDirectory(at: chats, includingPropertiesForKeys: [.contentModificationDateKey]),
              files.count > Self.chatLimit else { return }
        let dated = files.map { ($0, (try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast) }
        for (url, _) in dated.sorted(by: { $0.1 > $1.1 }).dropFirst(Self.chatLimit) {
            try? FileManager.default.removeItem(at: url)
        }
    }
}
