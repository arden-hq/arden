import SwiftUI
import PhotosUI

struct CaptureSheet: View {
    enum Mode {
        case capture
        case chat(started: (String) -> Void)
    }

    var mode: Mode = .capture
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var target: CaptureTarget = .arden
    @State private var starting = false
    @State private var photo: PhotosPickerItem?
    @State private var photoImage: Image?
    @State private var attached: Photo?
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    TextField("", text: $text, axis: .vertical)
                        .font(.title3)
                        .lineLimit(3...12)
                        .textContentType(nil)
                        .focused($focused)

                    if let photoImage {
                        photoImage
                            .resizable()
                            .scaledToFill()
                            .frame(width: 96, height: 96)
                            .clipShape(.rect(cornerRadius: 16))
                            .overlay(alignment: .topTrailing) {
                                Button("Remove photo", systemImage: "xmark.circle.fill") {
                                    photo = nil
                                    self.photoImage = nil
                                    attached = nil
                                }
                                .labelStyle(.iconOnly)
                                .foregroundStyle(.white, .black.opacity(0.5))
                                .padding(4)
                            }
                    }

                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(targets, id: \.self) { option in
                                Button(label(option)) { target = option }
                                    .buttonStyle(TargetChipStyle(selected: option == target))
                            }
                        }
                    }
                    .scrollClipDisabled()
                }
                .padding(.horizontal, 20)
                .padding(.top, 8)
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(starting ? "Starting…" : "Send") { send() }
                        .buttonStyle(.glassProminent)
                        .disabled((text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && attached == nil) || starting)
                }
            }
            .safeAreaInset(edge: .bottom) {
                HStack {
                    PhotosPicker(selection: $photo, matching: .images) {
                        Image(systemName: "photo")
                            .font(.title3)
                            .foregroundStyle(Palette.inkSoft)
                            .frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("Add a photo")
                    Spacer()
                }
                .padding(.horizontal, 12)
            }
            .onChange(of: photo) { _, item in
                Task {
                    guard let item, let data = try? await item.loadTransferable(type: Data.self),
                          let image = UIImage(data: data) else { return }
                    photoImage = Image(uiImage: image)
                    attached = Photo(from: data)
                }
            }
        }
        .onAppear { focused = true }
        .presentationDetents([.large])
    }

    private var targets: [CaptureTarget] {
        [.arden] + model.spaces.spaces.map { .space(id: $0.id, name: $0.name) }
    }

    private func label(_ target: CaptureTarget) -> String {
        if case .chat = mode, target == .arden { return "No Space" }
        return target.label
    }

    private func send() {
        let note = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let photos = attached.map { [$0] } ?? []
        guard !note.isEmpty || !photos.isEmpty else { return }
        guard case .chat(let started) = mode else {
            Haptics.sent()
            Task { await model.capture(note, target: target, photos: photos) }
            dismiss()
            return
        }
        starting = true
        Haptics.sent()
        Task {
            do {
                let spaceId: String? = if case .space(let id, _) = target { id } else { nil }
                let sessionId = try await model.startChat(note, spaceId: spaceId, photos: photos)
                dismiss()
                started(sessionId)
            } catch {
                Haptics.failed()
                starting = false
                model.notice = error.localizedDescription
            }
        }
    }
}

private struct TargetChipStyle: ButtonStyle {
    let selected: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline)
            .foregroundStyle(selected ? Palette.paper : Palette.ink)
            .padding(.horizontal, 14)
            .frame(minHeight: 36)
            .background(selected ? Palette.ink : Palette.panel, in: .capsule)
            .overlay { Capsule().strokeBorder(selected ? .clear : Palette.edge, lineWidth: 1) }
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}
