import ArdenKit
import SwiftUI
import VisionKit

struct WelcomeView: View {
    @EnvironmentObject private var session: AppSession
    @State private var offer: PairingOffer?
    @State private var pasting = false
    @State private var pasted = ""
    @State private var problem: String?

    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 24)
            ArdenMark(size: 64)
            Text("Scan the code on your Mac")
                .font(.display(.title))
                .multilineTextAlignment(.center)
                .padding(.top, 22)
            Text("Arden → Settings → iPhone → Pair an iPhone")
                .font(.subheadline)
                .foregroundStyle(Palette.muted)
                .padding(.top, 6)

            ScannerCard(onCode: accept)
                .padding(.top, 28)
                .padding(.horizontal, 24)

            if let problem {
                Text(problem)
                    .font(.footnote)
                    .foregroundStyle(Palette.danger)
                    .padding(.top, 10)
            }

            Spacer(minLength: 24)

            VStack(spacing: 4) {
                Button("Paste the link instead") { pasting = true }
                Button("Look around without a Mac") { session.startDemo() }
            }
            .font(.subheadline)
            .foregroundStyle(Palette.muted)
            .padding(.bottom, 16)
        }
        .frame(maxWidth: .infinity)
        .background(Palette.paper)
        .alert("Pairing link", isPresented: $pasting) {
            TextField("arden://pair…", text: $pasted)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Cancel", role: .cancel) { pasted = "" }
            Button("Continue") { accept(pasted) }
        }
        .sheet(item: $offer) { offer in
            PairingConfirmView(offer: offer)
        }
    }

    private func accept(_ link: String) {
        guard let parsed = PairingOffer(link: link) else {
            problem = "That isn't an Arden pairing code. Show a new one on your Mac."
            return
        }
        problem = nil
        offer = parsed
    }
}

extension PairingOffer: @retroactive Identifiable {
    public var id: String { Base64URL.encode(token) }
}

private struct ScannerCard: View {
    let onCode: (String) -> Void

    var body: some View {
        ZStack {
            if DataScannerViewController.isSupported && DataScannerViewController.isAvailable {
                QRScanner(onCode: onCode)
            } else {
                Palette.sunken
                Image(systemName: "qrcode.viewfinder")
                    .font(.system(size: 44, weight: .light))
                    .foregroundStyle(Palette.whisper)
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .frame(maxWidth: 300)
        .clipShape(.rect(cornerRadius: 28))
        .overlay { RoundedRectangle(cornerRadius: 28).strokeBorder(Palette.edge, lineWidth: 1) }
    }
}

private struct QRScanner: UIViewControllerRepresentable {
    let onCode: (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .balanced,
            isHighlightingEnabled: false
        )
        scanner.delegate = context.coordinator
        try? scanner.startScanning()
        return scanner
    }

    func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(onCode: onCode) }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let onCode: (String) -> Void
        private var handled = false

        init(onCode: @escaping (String) -> Void) { self.onCode = onCode }

        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in items {
                if case .barcode(let code) = item, let value = code.payloadStringValue, value.hasPrefix("arden://pair"), !handled {
                    handled = true
                    onCode(value)
                    Task { @MainActor in
                        try? await Task.sleep(for: .seconds(2))
                        self.handled = false
                    }
                }
            }
        }
    }
}

struct ArdenMark: View {
    let size: CGFloat

    var body: some View {
        Image("ArdenMark")
            .resizable()
            .scaledToFit()
            .foregroundStyle(Palette.ink)
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}
