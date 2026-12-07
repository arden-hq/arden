import ArdenKit
import Foundation

@MainActor
final class AppSession: ObservableObject {
    enum Mode {
        case welcome
        case running(AppModel)
    }

    static let shared = AppSession()

    @Published private(set) var mode: Mode = .welcome
    private(set) var paired: PairedMac?
    private(set) var isDemo = false

    var runningModel: AppModel? {
        guard case .running(let model) = mode else { return nil }
        model.start()
        return model
    }

    private init() {
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("-demo") || arguments.contains("-demo-asleep") || arguments.contains("-demo-empty") {
            startDemo(asleep: arguments.contains("-demo-asleep"), empty: arguments.contains("-demo-empty"))
        } else if let paired = PairingKeychain.load() {
            start(paired)
        }
    }

    func startDemo(asleep: Bool = false, empty: Bool = false) {
        paired = nil
        isDemo = true
        replaceMode(.running(AppModel(backend: DemoBackend(asleep: asleep, empty: empty), store: SnapshotStore(macId: "demo"))))
    }

    func finishPairing(_ paired: PairedMac) throws {
        try PairingKeychain.save(paired)
        start(paired)
    }

    func unpair() {
        if let paired { SnapshotStore.remove(macId: paired.macId) }
        HealthSyncController.shared.clearForUnpair()
        PairingKeychain.clear()
        paired = nil
        isDemo = false
        replaceMode(.welcome, leaving: true)
    }

    private func start(_ paired: PairedMac) {
        self.paired = paired
        isDemo = false
        let model = AppModel(backend: RelayBackend(paired: paired), store: SnapshotStore(macId: paired.macId))
        model.onRevoked = { [weak model] in
            PairingKeychain.clear()
            model?.shutdown()
        }
        replaceMode(.running(model))
    }

    private func replaceMode(_ next: Mode, leaving: Bool = false) {
        if case .running(let old) = mode {
            if leaving { old.leave() } else { old.shutdown() }
        }
        mode = next
    }
}
