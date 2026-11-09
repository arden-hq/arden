import SwiftUI

struct SpaceLookSheet: View {
    let space: SpaceSummary

    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme

    private var look: SpaceLook { model.looks[space.id] ?? .standard }

    private var colours: [SpaceLook.Colour?] { [nil] + SpaceLook.Colour.allCases }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                SpaceOrb(space: space, look: look, size: Metrics.lookOrb)
                    .padding(.vertical, Metrics.lg)
                    .frame(maxWidth: .infinity)
                Form {
                    Section {
                        Picker("Medium", selection: medium) {
                            ForEach(SpaceLook.Medium.allCases, id: \.self) { medium in
                                Text(medium.title).tag(medium)
                            }
                        }
                        .pickerStyle(.segmented)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets())
                    }
                    Section("Colour") {
                        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: Metrics.md), count: Self.columns), spacing: Metrics.md) {
                            ForEach(colours, id: \.self) { colour in
                                swatch(colour)
                            }
                        }
                        .padding(.vertical, Metrics.gap)
                    }
                }
                .contentMargins(.top, 0, for: .scrollContent)
            }
            .navigationTitle(space.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .sheetGround(grouped: true)
    }

    private static let columns = 5

    private var medium: Binding<SpaceLook.Medium> {
        Binding(
            get: { look.medium },
            set: { value in
                var next = look
                next.medium = value
                model.setLook(next, of: space.id)
            }
        )
    }

    private func swatch(_ colour: SpaceLook.Colour?) -> some View {
        let chosen = look.colour == colour
        return Button {
            var next = look
            next.colour = colour
            model.setLook(next, of: space.id)
        } label: {
            fill(colour)
                .frame(width: Metrics.swatch, height: Metrics.swatch)
                .clipShape(.circle)
                .overlay { Circle().strokeBorder(Palette.edge, lineWidth: Metrics.stroke) }
                .padding(Metrics.swatchHalo)
                .overlay {
                    if chosen { Circle().strokeBorder(Palette.accent, lineWidth: Metrics.swatchRing) }
                }
                .frame(maxWidth: .infinity, minHeight: Metrics.hit)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(colour?.title ?? "Automatic")
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }

    private func fill(_ colour: SpaceLook.Colour?) -> some View {
        Group {
            if let colour {
                Color(rgb(scheme == .dark ? OrbPalette.pair(colour).dark : OrbPalette.pair(colour).light))
            } else {
                AngularGradient(
                    colors: SpaceLook.Colour.allCases.filter { $0 != .mono }.map { Color(rgb(scheme == .dark ? OrbPalette.pair($0).dark : OrbPalette.pair($0).light)) },
                    center: .center
                )
            }
        }
    }

    private func rgb(_ value: OrbPalette.Rgb) -> UIColor {
        UIColor(red: value.x, green: value.y, blue: value.z, alpha: 1)
    }
}

extension SpaceLook.Medium {
    var title: String { self == .pool ? "Pool" : "Swell" }
}

extension SpaceLook.Colour {
    var title: String { rawValue.capitalized }
}
