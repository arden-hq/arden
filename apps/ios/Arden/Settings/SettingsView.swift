import SwiftUI

enum AppearanceChoice: String, CaseIterable, Identifiable {
    case system, light, dark

    static let key = "settings.appearance"

    var id: String { rawValue }

    var title: String {
        switch self {
        case .system: "System"
        case .light: "Light"
        case .dark: "Dark"
        }
    }

    var scheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }
}

struct SettingsView: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var session: AppSession
    @Environment(\.dismiss) private var dismiss
    @AppStorage("settings.keepAwake") private var keepAwake = true
    @AppStorage(AppModel.faceIDKey) private var faceID = true
    @AppStorage(AppearanceChoice.key) private var appearance = AppearanceChoice.system.rawValue
    @AppStorage(NotificationChoice.key) private var silenced = ""
    @ObservedObject private var healthSync = HealthSyncController.shared
    @State private var detent: PresentationDetent = .large

    private var notificationsSummary: String {
        let off = NotificationChoice.silenced(silenced).intersection(model.spaces.spaces.map(\.id)).count
        return off == 0 ? "All Spaces" : "\(model.spaces.spaces.count - off) of \(model.spaces.spaces.count)"
    }

    private var healthStatusText: String {
        switch healthSync.status {
        case .unavailable: "Unavailable"
        case .disabled: "Off"
        case .requesting: "Requesting access"
        case .syncing: "Syncing"
        case .synced(let date): "Synced \(RelativeTime.short(date))"
        case .pendingSync: "Waiting for Mac"
        case .locked: "Unlock iPhone to sync"
        case .permissionRequested: "Permission requested"
        case .failed(let message): message
        }
    }

    private var healthFooterText: String {
        if !healthSync.isAvailable {
            return "Apple Health is not available on this device."
        }
        if healthSync.isEnabled && healthSync.lastSyncedAt == nil {
            return "Permission requested — choose what to share in the Health app. Read-only daily summaries sync end-to-end encrypted to your Mac."
        }
        return "Read-only daily summaries of activity, sleep, heart rate and workouts sync end-to-end encrypted to your Mac."
    }

    var body: some View {
        NavigationStack {
            Form {
                if let presence = model.presence {
                    Section("This Mac") {
                        LabeledContent(presence.name) {
                            Text(presence.state.words)
                        }
                        .hidesRowSeparators()
                        Toggle("Keep awake while Arden works", isOn: $keepAwake)
                        .hidesRowSeparators()
                        .onChange(of: keepAwake) { _, on in Task { await model.setKeepAwake(on) } }
                    }
                }
                Section {
                    NavigationLink {
                        NotificationsSettings()
                    } label: {
                        LabeledContent("Notifications") { Text(notificationsSummary) }
                    }
                } footer: {
                    Text("Asks, finished work and failures.")
                }
                Section("Apple Health") {
                    Toggle("Sync daily summaries", isOn: Binding(
                        get: { healthSync.isEnabled },
                        set: { on in Task { await healthSync.setEnabled(on) } }
                    ))
                    .disabled(!healthSync.isAvailable || healthSync.status == .requesting)
                    .hidesRowSeparators()
                    if healthSync.isEnabled {
                        LabeledContent("Status") {
                            Text(healthStatusText)
                                .foregroundStyle(.secondary)
                        }
                        .hidesRowSeparators()
                        Button(healthSync.isSyncing ? "Syncing…" : "Sync now") {
                            Task { await healthSync.syncNow() }
                        }
                        .disabled(healthSync.isSyncing)
                        .hidesRowSeparators()
                    }
                } footer: {
                    Text(healthFooterText)
                }
                Section {
                    Toggle("Face ID to allow", isOn: $faceID)
                        .hidesRowSeparators()
                    Picker("Appearance", selection: $appearance) {
                        ForEach(AppearanceChoice.allCases) { choice in
                            Text(choice.title).tag(choice.rawValue)
                        }
                    }
                    .hidesRowSeparators()
                }
                Section {
                    if model.presence?.state == .revoked {
                        Button("Pair again") { session.unpair() }
                    } else if session.paired == nil, !session.isDemo {
                        Button("Pair with your Mac") { session.unpair() }
                    } else {
                        Button("Unpair this iPhone", role: .destructive) { session.unpair() }
                    }
                } footer: {
                    Text("Pair again with a code from your Mac.")
                }
                Section {
                } footer: {
                    Text("Arden \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")")
                        .frame(maxWidth: .infinity)
                        .multilineTextAlignment(.center)
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large], selection: $detent)
        .presentationDragIndicator(.visible)
        .sheetGround(grouped: true)
    }
}

enum NotificationChoice {
    static let key = "notify.off"

    static func silenced(_ stored: String) -> Set<String> {
        Set(stored.split(separator: ",").map(String.init))
    }

    static func stored(_ ids: Set<String>) -> String {
        ids.sorted().joined(separator: ",")
    }
}

private struct NotificationsSettings: View {
    @EnvironmentObject private var model: AppModel
    @AppStorage(NotificationChoice.key) private var off = ""

    private var ids: [String] { model.spaces.spaces.map(\.id) }

    var body: some View {
        Form {
            Section {
                Toggle("All Spaces", isOn: Binding(
                    get: { NotificationChoice.silenced(off).isDisjoint(with: ids) },
                    set: { on in off = on ? "" : NotificationChoice.stored(Set(ids)) }
                ))
                .hidesRowSeparators()
            } footer: {
                Text("Asks, finished work and failures.")
            }
            Section("Spaces") {
                ForEach(model.spaces.spaces) { space in
                    Toggle(isOn: Binding(
                        get: { !NotificationChoice.silenced(off).contains(space.id) },
                        set: { on in
                            var silenced = NotificationChoice.silenced(off)
                            if on { silenced.remove(space.id) } else { silenced.insert(space.id) }
                            off = NotificationChoice.stored(silenced)
                        }
                    )) {
                        HStack(spacing: Metrics.markGap) {
                            SpaceOrb(space: space, look: model.looks[space.id], size: Metrics.markSlot)
                            Text(space.name)
                        }
                    }
                    .hidesRowSeparators()
                }
            }
        }
        .navigationTitle("Notifications")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: off) { _, next in
            model.setMutedSpaces(NotificationChoice.silenced(next))
        }
    }
}
