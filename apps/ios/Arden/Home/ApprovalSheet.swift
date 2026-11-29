import ArdenKit
import SwiftUI

struct ApprovalSheet: View {
    let approval: Approval
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.block) {
                AskHeader(place: approval.place, askedAt: approval.askedAt)
                Text(approval.title)
                    .font(.title2.bold())
                    .foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
                ChangeView(change: approval.change)
            }
            .padding(.horizontal, Metrics.inset)
            .padding(.top, Space.turn)
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollFade()
        .safeAreaInset(edge: .bottom) {
            ApprovalActions(approval: approval, decided: { dismiss() })
                .padding(.horizontal, Metrics.inset)
                .padding(.vertical, Metrics.md)
                .disabled(model.isPending(approval.key))
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .sheetGround()
    }
}

struct ChangeView: View {
    let change: ChangePreview

    var body: some View {
        switch change {
        case .diff(let files):
            VStack(spacing: Metrics.gap) {
                ForEach(files) { file in DiffCard(file: file) }
            }
        case .command(let command):
            Text(command)
                .font(.system(.footnote, design: .monospaced))
                .foregroundStyle(Palette.inkSoft)
                .padding(Metrics.md)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Palette.tint8, in: .rect(cornerRadius: Metrics.radiusS))
        case .summary(let summary):
            Text(summary)
                .foregroundStyle(Palette.inkSoft)
        }
    }

}

private struct DiffCard: View {
    let file: ChangePreview.File

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(file.file).lineLimit(1).truncationMode(.head)
                Spacer()
                Text(tally(file.lines)).monospacedDigit()
            }
            .font(.footnote)
            .foregroundStyle(Palette.muted)
            .padding(.horizontal, Metrics.md)
            .padding(.vertical, Metrics.gap)
            ForEach(file.lines) { line in
                Text(prefix(line.kind) + line.text)
                    .font(.system(.footnote, design: .monospaced))
                    .foregroundStyle(Palette.inkSoft)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, Metrics.md)
                    .padding(.vertical, Metrics.hair)
                    .background(tint(line.kind))
            }
        }
        .padding(.bottom, Metrics.sm)
        .clipShape(.rect(cornerRadius: Metrics.radiusM))
        .background(Palette.card, in: .rect(cornerRadius: Metrics.radiusM))
        .overlay { RoundedRectangle(cornerRadius: Metrics.radiusM).strokeBorder(Palette.edge, lineWidth: Metrics.stroke) }
    }

    private func prefix(_ kind: DiffLine.Kind) -> String {
        switch kind {
        case .context: "  "
        case .added: "+ "
        case .removed: "- "
        }
    }

    private func tint(_ kind: DiffLine.Kind) -> Color {
        switch kind {
        case .context: .clear
        case .added: Palette.success.opacity(0.12)
        case .removed: Palette.danger.opacity(0.10)
        }
    }

    private func tally(_ lines: [DiffLine]) -> String {
        let added = lines.filter { $0.kind == .added }.count
        let removed = lines.filter { $0.kind == .removed }.count
        return "+\(added) −\(removed)"
    }
}
