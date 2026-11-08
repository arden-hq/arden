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
        VStack(spacing: 0) {
            ArdenMark(size: 56)
                .padding(.top, 36)
            SwappingText(key: title, animation: Motion.swap) {
                Text(title)
                    .font(.display(.title))
                    .multilineTextAlignment(.center)
            }
            .padding(.top, 20)

            if phase == .compare {
                Text(code)
                    .font(.system(size: 34, weight: .medium, design: .monospaced))
                    .tracking(2)
                    .padding(.vertical, 12)
                    .padding(.horizontal, 22)
                    .background(Palette.card, in: .rect(cornerRadius: 16))
                    .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(Palette.edge, lineWidth: 1) }
                    .padding(.top, 24)
                    .accessibilityLabel("Code \(code.map(String.init).joined(separator: " "))")
                    .transition(.arriving)
                Text("Allow it on your Mac if the codes match.")
                    .font(.subheadline)
                    .foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.center)
                    .padding(.top, 14)
            } else {
                VStack(spacing: 0) {
                    SettingToggle(
                        icon: "laptopcomputer",
                        title: "Keep awake while Arden works",
                        isOn: $keepAwake
                    )
                    RowDivider(inset: 52)
                    SettingToggle(
                        icon: "bell",
                        title: "Notifications",
                        isOn: $notify
                    )
                }
                .cardBackground()
                .padding(.top, 28)
                .disabled(phase == .connecting)
            }

            Spacer(minLength: 16)

            if case .failed(let failure) = phase {
                Text(Self.message(failure))
                    .font(.footnote)
                    .foregroundStyle(Palette.danger)
                    .multilineTextAlignment(.center)
                    .padding(.bottom, 12)
            }

            primary

            Button("Cancel", action: cancel)
                .font(.body)
                .foregroundStyle(Palette.muted)
                .frame(minHeight: 44)
                .padding(.top, 4)
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 12)
        .background(Palette.paper)
        .animation(Motion.swap, value: phase)
        .interactiveDismissDisabled(phase == .connecting || phase == .compare)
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
            Button("Connect", action: connect).buttonStyle(PillStyle(prominent: true))
        case .connecting:
            Button("Connecting…") {}.buttonStyle(PillStyle(prominent: true)).disabled(true)
        case .compare:
            EmptyView()
        case .failed(let failure):
            if Self.canRetry(failure) {
                Button("Try again", action: connect).buttonStyle(PillStyle(prominent: true))
            } else {
                Button("Scan again") { dismiss() }.buttonStyle(PillStyle(prominent: true))
            }
        }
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

struct SettingToggle: View {
    let icon: String
    let title: String
    @Binding var isOn: Bool

    var body: some View {
        Toggle(isOn: $isOn) {
            HStack(spacing: 14) {
                Image(systemName: icon)
                    .font(.body)
                    .foregroundStyle(Palette.inkSoft)
                    .frame(width: 22)
                Text(title).foregroundStyle(Palette.ink)
            }
        }
        .tint(Palette.success)
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
    }
}
