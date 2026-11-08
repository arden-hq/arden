import Foundation

enum BackendUpdate: Sendable {
    case presence(MacPresence)
    case home(HomeSnapshot)
    case spaces(SpacesSnapshot)
    case conversation(Conversation)
    case draft(sessionId: String, messageId: String, text: String)
}

@MainActor
protocol Backend: AnyObject {
    func start(onUpdate: @escaping @MainActor (BackendUpdate) -> Void)
    func shutdown()
    func leave()
    func refresh() async
    func openConversation(id: String) async throws -> Conversation
    func olderPage(sessionId: String, before: String) async throws -> Conversation
    func closeConversation(id: String)
    func turnSteps(sessionId: String, turnId: String) async throws -> TurnSteps
    func send(sessionId: String, text: String, photos: [Photo], replyTo: ReplyTarget?, clientId: String) async throws
    func answer(questionId: String, text: String, optionId: String?, optionIds: [String]?, clientId: String) async throws
    func decide(approvalId: String, runId: String, approve: Bool, clientId: String) async throws
    func openSpace(id: String) async throws -> String
    func stop(sessionId: String, clientId: String) async throws
    func capture(text: String, target: CaptureTarget, photos: [Photo], clientId: String) async throws
    func startChat(text: String, spaceId: String?, photos: [Photo], clientId: String) async throws -> String
    func setKeepAwake(_ on: Bool) async throws
    func registerPush(token: String, environment: String) async throws
}

enum BackendError: LocalizedError {
    case macUnreachable
    case rejected(String)

    var errorDescription: String? {
        switch self {
        case .macUnreachable: "Can't reach the Mac. Try again when it's awake."
        case .rejected(let reason): reason
        }
    }
}
