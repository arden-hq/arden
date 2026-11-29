import ActivityKit
import ArdenKit
import Foundation

@MainActor
final class LiveActivityController {
    private var activity: Activity<ArdenActivityAttributes>?
    private var lastState: ArdenActivityAttributes.ContentState?

    func sync(macName: String, home: HomeSnapshot, spaces: SpacesSnapshot) {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        adoptLeftovers()
        let state = Self.state(home: home, spaces: spaces)
        guard state != lastState else { return }
        lastState = state

        if state.needsYou == 0 && state.working == 0 {
            end(state)
            return
        }
        let content = ActivityContent(state: state, staleDate: .now.addingTimeInterval(30 * 60))
        if let id = activity?.id {
            Task { await Self.update(id, content) }
        } else {
            activity = try? Activity.request(
                attributes: ArdenActivityAttributes(macName: macName),
                content: content,
                pushType: nil
            )
        }
    }

    private var adopted = false
    private func adoptLeftovers() {
        guard !adopted else { return }
        adopted = true
        let leftovers = Activity<ArdenActivityAttributes>.activities
        activity = leftovers.first
        for id in leftovers.dropFirst().map(\.id) {
            Task { await Self.dismiss(id) }
        }
    }

    private func end(_ state: ArdenActivityAttributes.ContentState) {
        guard let id = activity?.id else { return }
        activity = nil
        Task {
            await Self.end(id, ActivityContent(state: state, staleDate: nil))
        }
    }

    private nonisolated static func update(_ id: String, _ content: ActivityContent<ArdenActivityAttributes.ContentState>) async {
        await Activity<ArdenActivityAttributes>.activities.first { $0.id == id }?.update(content)
    }

    private nonisolated static func dismiss(_ id: String) async {
        await Activity<ArdenActivityAttributes>.activities.first { $0.id == id }?.end(nil, dismissalPolicy: .immediate)
    }

    private nonisolated static func end(_ id: String, _ content: ActivityContent<ArdenActivityAttributes.ContentState>) async {
        await Activity<ArdenActivityAttributes>.activities.first { $0.id == id }?
            .end(content, dismissalPolicy: .immediate)
    }

    static func state(home: HomeSnapshot, spaces: SpacesSnapshot) -> ArdenActivityAttributes.ContentState {
        let working = spaces.spaces.compactMap { space -> String? in
            if case .working = space.state { return space.name }
            return nil
        }
        let line: String
        if let first = home.asks.first {
            switch first {
            case .question(let question): line = "\(question.place): \(question.text)"
            case .approval(let approval): line = "\(approval.place): \(approval.title)"
            }
        } else {
            line = working.first ?? ""
        }
        return .init(needsYou: home.asks.count, working: working.count, line: line)
    }
}
