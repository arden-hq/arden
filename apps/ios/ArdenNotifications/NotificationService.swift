import ArdenKit
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
    private var handler: ((UNNotificationContent) -> Void)?
    private var fallback: UNMutableNotificationContent?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        handler = contentHandler
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            contentHandler(request.content)
            return
        }
        fallback = content
        guard let sealed = content.userInfo["e"] as? String,
              let paired = PairingKeychain.load(),
              let push = try? PushContent.open(sealed, paired: paired)
        else {
            contentHandler(content)
            return
        }
        content.title = push.title
        content.body = push.body
        content.threadIdentifier = push.session_id
        content.categoryIdentifier = switch push.kind {
        case "approval": "arden.approval"
        case "question": "arden.question"
        default: ""
        }
        var info = content.userInfo
        info["session_id"] = push.session_id
        if let askId = push.ask_id { info["ask_id"] = askId }
        if let runId = push.run_id { info["run_id"] = runId }
        info["kind"] = push.kind
        info.removeValue(forKey: "e")
        content.userInfo = info
        contentHandler(content)
    }

    override func serviceExtensionTimeWillExpire() {
        if let handler, let fallback { handler(fallback) }
    }
}
