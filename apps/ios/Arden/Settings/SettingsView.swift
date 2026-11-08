import SwiftUI

struct SettingsView: View {
    @EnvironmentObject private var model: AppModel
    @EnvironmentObject private var session: AppSession
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if let presence = model.presence {
                    Section {
                        HStack(spacing: 12) {
                            Image(systemName: "laptopcomputer")
                                .foregroundStyle(Palette.inkSoft)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(presence.name)
                                Text(presence.state.words)
                                    .font(.footnote)
                                    .foregroundStyle(Palette.muted)
                            }
                        }
                    }
                }
                Section {
                    if model.presence?.state == .revoked {
                        Button("Pair again") { session.unpair() }
                    } else if session.paired == nil {
                        Button("Pair with your Mac") { session.unpair() }
                    } else {
                        Button("Unpair this iPhone", role: .destructive) { session.unpair() }
                    }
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
    }
}
