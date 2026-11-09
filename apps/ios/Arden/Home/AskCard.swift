import SwiftUI

struct AskCard: View {
    let ask: Ask
    let review: (Approval) -> Void
    var showsPlace = true
    @EnvironmentObject private var model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.gap) {
            if showsPlace {
                AskHeader(place: ask.place, askedAt: ask.askedAt)
            }
            switch ask {
            case .question(let question):
                QuestionBody(question: question, settling: settling)
            case .approval(let approval):
                ApprovalBody(approval: approval, settling: settling, review: { review(approval) })
            }
            if let line = model.queuedLine(ask.id) {
                Label(line, systemImage: "clock")
                    .lineLimit(1)
                    .font(.footnote)
                    .foregroundStyle(Palette.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .opacity(settling ? 0.6 : 1)
        .animation(Motion.arrive, value: settling)
    }

    private var settling: Bool { model.settling.contains(ask.id) || model.isQueued(ask.id) }
}

struct AskHeader: View {
    let place: String
    let askedAt: Date

    var body: some View {
        HStack(alignment: .capCentre, spacing: Metrics.gap) {
            StatusDot()
            Text(place).fontWeight(.medium).foregroundStyle(Palette.ink).lineLimit(1).capCentred(.footnote)
            Spacer(minLength: Metrics.gap)
            TimelineView(.periodic(from: .now, by: 30)) { context in
                Text(RelativeTime.short(askedAt, now: context.date))
                    .monospacedDigit()
                    .capCentred(.footnote)
            }
        }
        .font(.footnote)
        .foregroundStyle(Palette.muted)
    }
}

private struct QuestionBody: View {
    let question: Question
    let settling: Bool
    @EnvironmentObject private var model: AppModel
    @State private var reply = ""
    @State private var picked: [String] = []
    @FocusState private var replying: Bool

    private var several: Bool { question.multiple == true }
    private var hasWords: Bool { !reply.trimmingCharacters(in: .whitespaces).isEmpty }

    var body: some View {
        Text(question.text)
            .font(.body)
            .foregroundStyle(Palette.ink)
            .fixedSize(horizontal: false, vertical: true)

        if let detail = question.detail {
            ScrollView {
                Text(detail)
                    .font(.subheadline)
                    .foregroundStyle(Palette.inkSoft)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(maxHeight: Metrics.detailMax)
            .fixedSize(horizontal: false, vertical: true)
        }

        if !question.options.isEmpty {
            QuestionChoices(question: question, picked: $picked)
                .disabled(settling)
        }

        HStack(spacing: Metrics.gap) {
            TextField(question.options.isEmpty ? "Answer" : "Or say something else", text: $reply, axis: .vertical)
                .lineLimit(1...4)
                .focused($replying)
                .submitLabel(.send)
                .onSubmit { sendTyped() }
            if hasWords || !picked.isEmpty {
                RoundAction(title: "Send", symbol: "arrow.up") { sendTyped() }
                    .transition(.scale.combined(with: .opacity))
            }
        }
        .padding(.leading, Metrics.lg)
        .padding(.trailing, Metrics.roundActionInset)
        .frame(minHeight: Metrics.control)
        .background(Color(.tertiarySystemFill), in: .capsule)
        .animation(Motion.arrive, value: hasWords || !picked.isEmpty)
        .disabled(settling)
    }

    private func sendTyped() {
        let options = question.options.filter { picked.contains($0.id) }
        send(reply, options: options)
    }

    private func send(_ text: String, options: [Question.Option]) {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || !options.isEmpty else { return }
        replying = false
        Haptics.success()
        Task { await model.answer(question, with: text, options: options) }
    }
}

private struct ApprovalBody: View {
    let approval: Approval
    let settling: Bool
    let review: () -> Void

    var body: some View {
        Button(action: review) {
            HStack(alignment: .capCentre) {
                Text(approval.title)
                    .font(.body)
                    .foregroundStyle(Palette.ink)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .capCentred(.body)
                Spacer(minLength: Metrics.gap)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Palette.whisper)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)

        ApprovalActions(approval: approval)
            .disabled(settling)
    }
}
