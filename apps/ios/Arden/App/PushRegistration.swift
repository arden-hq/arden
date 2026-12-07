import UIKit

final class AppDelegate: NSObject, UIApplicationDelegate {
    @MainActor static var onToken: ((String) -> Void)?
    @MainActor static var lastToken: String?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        HealthSyncController.shared.registerObserversOnLaunch()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        #if DEBUG
        UserDefaults.standard.set(token, forKey: "debugApnsToken")
        #endif
        Task { @MainActor in
            Self.lastToken = token
            Self.onToken?(token)
        }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        #if DEBUG
        UserDefaults.standard.set(error.localizedDescription, forKey: "debug.apnsError")
        #endif
    }
}

enum PushEnvironment {
    /// Debug builds are signed for the APNs sandbox.
    static var current: String {
        #if DEBUG
        "sandbox"
        #else
        "production"
        #endif
    }
}
