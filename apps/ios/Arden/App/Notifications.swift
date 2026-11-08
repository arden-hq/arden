import Foundation
import UserNotifications

@MainActor
final class NotificationRouter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationRouter()

    enum Category {
        static let approval = "arden.approval"
        static let question = "arden.question"
    }

    enum Action {
        static let approve = "approve"
        static let deny = "deny"
        static let reply = "reply"
    }

    func register() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let approve = UNNotificationAction(
            identifier: Action.approve,
            title: "Allow once",
            options: [.authenticationRequired],
            icon: UNNotificationActionIcon(systemImageName: "faceid")
        )
        let deny = UNNotificationAction(
            identifier: Action.deny,
            title: "Deny",
            options: [.destructive],
            icon: UNNotificationActionIcon(systemImageName: "xmark")
        )
        let reply = UNTextInputNotificationAction(
            identifier: Action.reply,
            title: "Reply",
            options: [],
            icon: UNNotificationActionIcon(systemImageName: "arrowshape.turn.up.left"),
            textInputButtonTitle: "Send",
            textInputPlaceholder: "Reply to Arden"
        )
        center.setNotificationCategories([
            UNNotificationCategory(identifier: Category.approval, actions: [approve, deny], intentIdentifiers: [], hiddenPreviewsBodyPlaceholder: "An approval request"),
            UNNotificationCategory(identifier: Category.question, actions: [reply], intentIdentifiers: [], hiddenPreviewsBodyPlaceholder: "A question from Arden"),
        ])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        let info = response.notification.request.content.userInfo
        let action = response.actionIdentifier
        let text = (response as? UNTextInputNotificationResponse)?.userText
        await handle(
            Push(
                kind: info["kind"] as? String,
                sessionId: info["session_id"] as? String,
                askId: info["ask_id"] as? String,
                runId: info["run_id"] as? String
            ),
            action: action,
            text: text
        )
    }

    private struct Push: Sendable {
        let kind: String?
        let sessionId: String?
        let askId: String?
        let runId: String?
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        [.list]
    }

    private func handle(_ push: Push, action: String, text: String?) async {
        guard let model = AppSession.shared.runningModel else { return }
        let reply = text.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        switch action {
        case UNNotificationDefaultActionIdentifier:
            if let sessionId = push.sessionId { model.opening = .session(id: sessionId) }
        case Action.approve, Action.deny:
            guard let askId = push.askId, let runId = await runId(for: push, model: model) else { return }
            await model.decide(approvalId: askId, runId: runId, approve: action == Action.approve)
        case Action.reply:
            guard let reply, push.kind == "question", let askId = push.askId else { return }
            await model.answer(questionId: askId, text: reply)
        default:
            break
        }
    }

    private func runId(for push: Push, model: AppModel) async -> String? {
        if let runId = push.runId { return runId }
        for _ in 0..<40 {
            if case .approval(let approval)? = model.home.asks.first(where: { $0.id == push.askId }) { return approval.runId }
            try? await Task.sleep(for: .milliseconds(250))
        }
        return nil
    }
}
