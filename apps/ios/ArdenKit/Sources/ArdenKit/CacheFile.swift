import Foundation

public struct CacheFile: Sendable {
    public let url: URL

    public init(url: URL) {
        self.url = url
    }

    public func read<T: Decodable>(_ type: T.Type) -> T? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    public func write(_ data: Data) throws {
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}

@MainActor
public final class CacheWriter {
    private let delay: Duration
    private let sleep: @Sendable (Duration) async throws -> Void
    private var pending: [URL: Task<Void, Never>] = [:]

    public init(
        delay: Duration = .milliseconds(500),
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) {
        self.delay = delay
        self.sleep = sleep
    }

    @discardableResult
    public func later<T: Encodable>(_ value: T, to url: URL) -> Task<Void, Never> {
        pending[url]?.cancel()
        let data = try? JSONEncoder().encode(value)
        let task = Task { [delay, sleep] in
            try? await sleep(delay)
            guard !Task.isCancelled, let data else { return }
            try? CacheFile(url: url).write(data)
        }
        pending[url] = task
        return task
    }

    public func now<T: Encodable>(_ value: T, to url: URL) throws {
        pending[url]?.cancel()
        pending[url] = nil
        try CacheFile(url: url).write(JSONEncoder().encode(value))
    }
}
