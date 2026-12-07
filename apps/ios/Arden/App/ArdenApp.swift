import SwiftUI
import UserNotifications

@main
struct ArdenApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var session = AppSession.shared

    init() {
        NotificationRouter.shared.register()
        HealthSyncController.shared.registerObserversOnLaunch()
    }

    var body: some Scene {
        WindowGroup {
            Group {
                switch session.mode {
                case .welcome:
                    WelcomeView()
                case .running(let model):
                    RootView()
                        .environmentObject(model)
                        .task {
                            model.start()
                            #if DEBUG
                            if ProcessInfo.processInfo.arguments.contains("-ask-notifications") {
                                _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
                            }
                            #endif
                            let settings = await UNUserNotificationCenter.current().notificationSettings()
                            #if DEBUG
                            UserDefaults.standard.set(settings.authorizationStatus.rawValue, forKey: "debug.notificationStatus")
                            #endif
                            if settings.authorizationStatus == .authorized {
                                UIApplication.shared.registerForRemoteNotifications()
                            }
                        }
                }
            }
            .environmentObject(session)
        }
    }
}

struct RootView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage(AppearanceChoice.key) private var appearance = AppearanceChoice.system.rawValue

    var body: some View {
        SpacesView()
            .overlay(alignment: .top) { NoticeBanner() }
            .preferredColorScheme(AppearanceChoice(rawValue: appearance)?.scheme)
            .onChange(of: scenePhase) { _, phase in
                guard phase == .active else { return }
                Task {
                    await model.refresh()
                    if await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .authorized {
                        UIApplication.shared.registerForRemoteNotifications()
                    }
                }
            }
    }
}

struct MacLine: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var session: AppSession

    var body: some View {
        if let presence = model.presence, !presence.isReachable {
            HStack(spacing: Metrics.gap) {
                Label(presence.name, systemImage: Self.symbol(presence.state))
                    .fontWeight(.medium)
                SwappingText(key: presence.state.words) {
                    Text(presence.state.words)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                if presence.state == .revoked {
                    Button("Pair again") { session.unpair() }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                }
            }
            .font(.footnote)
            .padding(.horizontal, Metrics.bubbleX)
            .padding(.vertical, Metrics.gap)
            .glassEffect(.regular, in: .capsule)
            .padding(.bottom, Metrics.gap)
            .accessibilityElement(children: .combine)
        }
    }

    private static func symbol(_ state: MacPresence.State) -> String {
        switch state {
        case .online: "laptopcomputer"
        case .connecting: "arrow.triangle.2.circlepath"
        case .asleep: "moon.zzz"
        case .offline, .unreachable: "wifi.slash"
        case .revoked: "laptopcomputer.slash"
        }
    }
}

struct NoticeBanner: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        if let notice = model.notice {
            Text(notice)
                .font(.subheadline)
                .padding(.horizontal, Metrics.lg)
                .padding(.vertical, Metrics.bubbleY)
                .glassEffect(.regular, in: .capsule)
                .padding(.top, Metrics.gap)
                .transition(.move(edge: .top).combined(with: .opacity))
                .task(id: notice) {
                    try? await Task.sleep(for: .seconds(3))
                    withAnimation(Motion.exit) { model.notice = nil }
                }
        }
    }
}
