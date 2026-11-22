import ArdenKit
import Foundation

@MainActor
final class SnapshotStore {
    typealias Cached = AppCache<SpacesSnapshot>

    private static let chatLimit = 20

    private let folder: URL
    private let writer = CacheWriter()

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
        writer.later(cached, to: folder.appending(path: "app.json"))
    }

    func saveNow(_ cached: Cached) throws {
        try writer.now(cached, to: folder.appending(path: "app.json"))
    }

    func conversation(_ id: String) -> Conversation? {
        read(Conversation.self, at: chatURL(id))
    }

    func save(_ conversation: Conversation) {
        writer.later(conversation, to: chatURL(conversation.id))
        prune()
    }


    private func chatURL(_ id: String) -> URL {
        folder.appending(path: "chats/\(id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? id).json")
    }

    private func read<T: Decodable>(_ type: T.Type, at url: URL) -> T? {
        CacheFile(url: url).read(type)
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
