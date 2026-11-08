import Foundation

@MainActor
final class Refetcher {
    private let interval: Duration
    private let fetch: @MainActor () async -> Void
    private var running = false
    private var dirty = false

    init(interval: Duration = .milliseconds(400), fetch: @escaping @MainActor () async -> Void) {
        self.interval = interval
        self.fetch = fetch
    }

    func poke() {
        dirty = true
        guard !running else { return }
        running = true
        Task { await drain() }
    }

    private func drain() async {
        while dirty {
            dirty = false
            let started = ContinuousClock.now
            await fetch()
            let elapsed = ContinuousClock.now - started
            if dirty, elapsed < interval { try? await Task.sleep(for: interval - elapsed) }
        }
        running = false
    }
}
