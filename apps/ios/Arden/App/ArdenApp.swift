import SwiftUI
import UserNotifications

@main
struct ArdenApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var session = AppSession.shared

    init() {
        Appearance.apply()
        NotificationRouter.shared.register()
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
    enum Place: Hashable { case home, spaces, capture }

    @EnvironmentObject private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase
    @State private var place: Place = Self.launchPlace
    @State private var capturing = false

    var body: some View {
        TabView(selection: selection) {
            Tab("Home", systemImage: "house", value: Place.home) {
                HomeView()
            }
            .badge(model.home.asks.count)

            Tab("Spaces", systemImage: "square.grid.2x2", value: Place.spaces) {
                SpacesView()
            }

            Tab("Capture", systemImage: "plus", value: Place.capture, role: .prominent) {
                Color.clear
            }
        }
        .tabViewBottomAccessory(isEnabled: model.presence.map { !$0.isReachable } ?? false) {
            MacLine()
        }
        .tint(Palette.ink)
        .sheet(isPresented: $capturing) {
            CaptureSheet()
        }
        .overlay(alignment: .top) { NoticeBanner() }
        .onChange(of: model.opening) { _, next in
            if next != nil { place = .home }
        }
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

    private var selection: Binding<Place> {
        Binding(
            get: { place },
            set: { next in
                if next == .capture { capturing = true } else { place = next }
            }
        )
    }

    private static var launchPlace: Place {
        ProcessInfo.processInfo.arguments.contains("-demo-spaces") ? .spaces : .home
    }
}

struct MacLine: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var session: AppSession

    var body: some View {
        if let presence = model.presence {
            HStack(spacing: 8) {
                Image(systemName: "laptopcomputer")
                    .foregroundStyle(Palette.inkSoft)
                Circle()
                    .strokeBorder(Palette.whisper, lineWidth: 1.5)
                    .frame(width: 7, height: 7)
                Text(presence.name).fontWeight(.medium)
                SwappingText(key: Self.detail(presence.state)) {
                    Text(Self.detail(presence.state))
                        .foregroundStyle(Palette.muted)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                if presence.state == .revoked {
                    Button("Pair again") { session.unpair() }
                        .fontWeight(.medium)
                }
            }
            .font(.subheadline)
            .padding(.horizontal, 16)
            .accessibilityElement(children: .combine)
        }
    }

    static func detail(_ state: MacPresence.State) -> String {
        state == .online ? "" : state.words
    }
}

struct NoticeBanner: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        if let notice = model.notice {
            Text(notice)
                .font(.subheadline)
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .glassEffect(.regular, in: .capsule)
                .padding(.top, 8)
                .transition(.move(edge: .top).combined(with: .opacity))
                .task(id: notice) {
                    try? await Task.sleep(for: .seconds(3))
                    withAnimation(Motion.exit) { model.notice = nil }
                }
        }
    }
}
