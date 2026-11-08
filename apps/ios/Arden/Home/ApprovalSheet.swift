import SwiftUI

struct ApprovalSheet: View {
    let approval: Approval
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                AskHeader(place: approval.place, askedAt: approval.askedAt)
                Text(approval.title)
                    .font(.display(.title2))
                    .foregroundStyle(Palette.ink)
                    .fixedSize(horizontal: false, vertical: true)
                ChangeView(change: approval.change)
            }
            .padding(.horizontal, 20)
            .padding(.top, 24)
        }
        .scrollBounceBehavior(.basedOnSize)
        .safeAreaInset(edge: .bottom) {
            HStack(spacing: 10) {
                Button("Deny") { decide(false) }
                    .buttonStyle(PillStyle(prominent: false))
                Button {
                    decide(true)
                } label: {
                    Label("Allow once", systemImage: "faceid")
                }
                .buttonStyle(PillStyle(prominent: true))
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .disabled(model.settling.contains(approval.id))
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private func decide(_ approve: Bool) {
        Task {
            if await model.decideWithFeedback(approval, approve: approve) { dismiss() }
        }
    }
}

struct ChangeView: View {
    let change: ChangePreview

    var body: some View {
        switch change {
        case .diff(let files):
            VStack(spacing: 10) {
                ForEach(files) { file in DiffCard(file: file) }
            }
        case .command(let command):
            Text(command)
                .font(.system(.footnote, design: .monospaced))
                .foregroundStyle(Palette.inkSoft)
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Palette.tint8, in: .rect(cornerRadius: 12))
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
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            Divider().overlay(Palette.line)
            ForEach(file.lines) { line in
                Text(prefix(line.kind) + line.text)
                    .font(.system(.footnote, design: .monospaced))
                    .foregroundStyle(Palette.inkSoft)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 2)
                    .background(tint(line.kind))
            }
        }
        .padding(.bottom, 6)
        .clipShape(.rect(cornerRadius: 16))
        .background(Palette.card, in: .rect(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(Palette.edge, lineWidth: 1) }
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
