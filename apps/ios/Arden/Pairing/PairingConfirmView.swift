import ArdenKit
import SwiftUI
import UserNotifications

struct PairingConfirmView: View {
    let offer: PairingOffer
    @EnvironmentObject private var session: AppSession
    @Environment(\.dismiss) private var dismiss
    @State private var identity = DeviceIdentity.generate()
    @State private var keepAwake = true
    @State private var notify = true
    @State private var phase: Phase = .ready
    @State private var attempt: Task<Void, Never>?

    enum Phase: Equatable {
        case ready
        case connecting
        case compare
        case failed(RelayClient.PairingFailure)
    }

    var body: some View {
        Form {
            Section {
                VStack(spacing: Metrics.lg) {
                    ArdenMark(size: Metrics.mark)
                    SwappingText(key: title, animation: Motion.swap) {
                        Text(title)
                            .font(.title.bold())
                            .multilineTextAlignment(.center)
                    }
                    if phase == .compare {
                        Text(code)
                            .font(.system(.largeTitle, design: .monospaced, weight: .medium))
                            .tracking(2)
                            .accessibilityLabel("Code \(code.map(String.init).joined(separator: " "))")
                            .transition(.arriving)
                        Text("Allow it on your Mac if the codes match.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, Metrics.gap)
                .listRowBackground(Color.clear)
                .hidesRowSeparators()
            }
            if phase != .compare {
                Section {
                    Toggle(isOn: $keepAwake) { Label { Text("Keep awake while Arden works") } icon: { Image(systemName: "laptopcomputer") } }
                        .hidesRowSeparators()
                    Toggle(isOn: $notify) { Label("Notifications", systemImage: "bell") }
                        .hidesRowSeparators()
                }
                .disabled(phase == .connecting)
            }
            if case .failed(let failure) = phase {
                Section {
                    Text(Self.message(failure))
                        .font(.footnote)
                        .foregroundStyle(Palette.danger)
                        .frame(maxWidth: .infinity)
                        .multilineTextAlignment(.center)
                        .listRowBackground(Color.clear)
                        .hidesRowSeparators()
                }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: Metrics.xs) {
                primary
                Button("Cancel", role: .cancel, action: cancel)
                    .frame(minHeight: Metrics.hit)
            }
            .padding(.horizontal, Metrics.inset)
            .padding(.bottom, Metrics.md)
        }
        .animation(Motion.swap, value: phase)
        .interactiveDismissDisabled(phase == .connecting || phase == .compare)
        .presentationDetents([.height(Metrics.pairingSheet), .large])
        .presentationDragIndicator(.visible)
        .sheetGround(grouped: true)
        .onDisappear { attempt?.cancel() }
    }

    private var title: String {
        switch phase {
        case .ready, .connecting: "Connect to \(offer.macName)?"
        case .compare: "Same code on your Mac?"
        case .failed(let failure): Self.canRetry(failure) ? "Connect to \(offer.macName)?" : "Couldn't pair"
        }
    }

    @ViewBuilder private var primary: some View {
        switch phase {
        case .ready:
            wide("Connect", action: connect)
        case .connecting:
            wide("Connecting…", action: {}).disabled(true)
        case .compare:
            EmptyView()
        case .failed(let failure):
            if Self.canRetry(failure) {
                wide("Try again", action: connect)
            } else {
                wide("Scan again") { dismiss() }
            }
        }
    }

    private func wide(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).frame(maxWidth: .infinity)
        }
        .buttonStyle(.controlProminent)
    }

    private static func canRetry(_ failure: RelayClient.PairingFailure) -> Bool {
        failure == .macOffline || failure == .unreachable
    }

    private static func message(_ failure: RelayClient.PairingFailure) -> String {
        switch failure {
        case .denied: "Your Mac denied this iPhone. Show a new code on your Mac to try again."
        case .expired: "This code was already used or ran out. Show a new one on your Mac."
        case .macOffline: "Open Arden on your Mac, then try again."
        case .timedOut: "Nobody allowed it on the Mac in time. Show a new code on your Mac to try again."
        case .unreachable: "Couldn't reach your Mac. Check your connection."
        case .notSaved: "This iPhone couldn't keep the pairing. Show a new code on your Mac."
        }
    }

    private var code: String {
        PairingCode.digits(
            token: offer.token,
            phoneSigningKey: identity.signing.publicKey.rawRepresentation,
            phoneAgreementKey: identity.agreement.publicKey.rawRepresentation
        )
    }

    private func connect() {
        phase = .connecting
        attempt = Task {
            if notify, (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) == true {
                UIApplication.shared.registerForRemoteNotifications()
            }
            do {
                try await RelayClient.pair(offer: offer, identity: identity, name: UIDevice.current.name) {
                    await MainActor.run {
                        Haptics.sent()
                        phase = .compare
                    }
                }
                do {
                    try session.finishPairing(PairedMac(offer: offer, device: identity))
                } catch {
                    Haptics.failed()
                    phase = .failed(.notSaved)
                    return
                }
                UserDefaults.standard.set(keepAwake, forKey: AppModel.keepAwakeChoiceKey)
                Haptics.success()
                dismiss()
            } catch let failure as RelayClient.PairingFailure {
                Haptics.failed()
                phase = .failed(failure)
            } catch {
            }
        }
    }

    private func cancel() {
        attempt?.cancel()
        dismiss()
    }
}
