import ArdenKit
import Foundation
import UserNotifications

@MainActor
final class NotificationRouter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationRouter()

    enum Action {
        static let approve = "approve"
        static let deny = "deny"
        static let reply = "reply"
        static let open = "open"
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
        let open = UNNotificationAction(
            identifier: Action.open,
            title: "Open in Arden",
            options: [.foreground],
            icon: UNNotificationActionIcon(systemImageName: "arrow.up.forward.app")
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
            UNNotificationCategory(identifier: PushCategory.approval, actions: [approve, deny], intentIdentifiers: [], hiddenPreviewsBodyPlaceholder: "An approval request"),
            UNNotificationCategory(identifier: PushCategory.olderApproval, actions: [open], intentIdentifiers: [], hiddenPreviewsBodyPlaceholder: "An approval request"),
            UNNotificationCategory(identifier: PushCategory.question, actions: [reply], intentIdentifiers: [], hiddenPreviewsBodyPlaceholder: "A question from Arden"),
        ])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        let content = response.notification.request.content
        let info = content.userInfo
        let action = response.actionIdentifier
        let text = (response as? UNTextInputNotificationResponse)?.userText
        await handle(
            Push(
                kind: info["kind"] as? String,
                sessionId: info["session_id"] as? String,
                askId: info["ask_id"] as? String,
                asking: PushedAsking(userInfo: info),
                title: content.title
            ),
            action: action,
            text: text
        )
    }

    private struct Push: Sendable {
        let kind: String?
        let sessionId: String?
        let askId: String?
        let asking: PushedAsking?
        let title: String
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        [.list]
    }

    private func handle(_ push: Push, action: String, text: String?) async {
        let model = AppSession.shared.runningModel
        let reply = text.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        let decides = action == Action.approve || action == Action.deny
        if (decides && push.asking == nil) || (model == nil && (decides || action == Action.reply)) {
            if await !askToOpen(push, reply: reply) {
                model?.notice = "This notification can't be answered from here. Answer the card in Arden."
            }
            if let sessionId = push.sessionId { model?.opening = .session(id: sessionId) }
            return
        }
        guard let model else { return }
        switch action {
        case UNNotificationDefaultActionIdentifier, Action.open:
            if let sessionId = push.sessionId { model.opening = .session(id: sessionId) }
        case Action.approve, Action.deny:
            guard let asking = push.asking else { return }
            await model.decide(approvalId: asking.toolId, runId: asking.runId, askedAt: asking.askedAt, approve: action == Action.approve)
        case Action.reply:
            guard let reply, push.kind == "question", let askId = push.askId else { return }
            await model.answer(questionId: askId, text: reply)
        default:
            break
        }
    }

    private func askToOpen(_ push: Push, reply: String?) async -> Bool {
        let content = UNMutableNotificationContent()
        content.title = "Open Arden to answer"
        content.body = reply.map { "Not sent: “\($0)”" } ?? push.title
        if let sessionId = push.sessionId {
            content.userInfo = ["session_id": sessionId]
            content.threadIdentifier = sessionId
        }
        do {
            try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
            return true
        } catch {
            return false
        }
    }
}
