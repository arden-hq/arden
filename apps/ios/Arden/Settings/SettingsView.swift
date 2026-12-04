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
    @State private var detent: PresentationDetent = .large

    private var notificationsSummary: String {
        let off = NotificationChoice.silenced(silenced).intersection(model.spaces.spaces.map(\.id)).count
        return off == 0 ? "All Spaces" : "\(model.spaces.spaces.count - off) of \(model.spaces.spaces.count)"
    }

    var body: some View {
        NavigationStack {
            Form {
                if let presence = model.presence {
                    Section("This Mac") {
                        LabeledContent(presence.name) {
                            HStack(spacing: Metrics.sm) {
                                if presence.state == .online { StatusDot(color: .green) }
                                Text(presence.state.words)
                            }
                        }
                        .hidesRowSeparators()
                        Toggle(isOn: $keepAwake) {
                            VStack(alignment: .leading, spacing: Metrics.hair) {
                                Text("Keep awake while Arden works")
                                Text("So Arden can finish while you're away")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                            .padding(.bottom, Metrics.toggleOptical)
                        }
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
            Task { await model.setMutedSpaces(NotificationChoice.silenced(next)) }
        }
    }
}
