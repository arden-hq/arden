import SwiftUI

struct AskCard: View {
    let ask: Ask
    let review: (Approval) -> Void
    var showsPlace = true
    @EnvironmentObject private var model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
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
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardBackground()
        .opacity(settling ? 0.6 : 1)
        .animation(Motion.arrive, value: settling)
    }

    private var settling: Bool { model.settling.contains(ask.id) || model.isQueued(ask.id) }
}

struct AskHeader: View {
    let place: String
    let askedAt: Date

    var body: some View {
        HStack(spacing: 8) {
            StateRing(kind: .yourTurn)
            Text(place).fontWeight(.medium).foregroundStyle(Palette.ink).lineLimit(1)
            Spacer(minLength: 8)
            TimelineView(.periodic(from: .now, by: 30)) { context in
                Text(RelativeTime.short(askedAt, now: context.date))
                    .monospacedDigit()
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
            .frame(maxHeight: 180)
            .fixedSize(horizontal: false, vertical: true)
        }

        if !question.options.isEmpty {
            FlowLayout(spacing: 8) {
                ForEach(question.options) { option in
                    Button { tap(option) } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(option.label)
                            if let detail = option.detail {
                                Text(detail).font(.footnote).foregroundStyle(Palette.muted)
                            }
                        }
                        .multilineTextAlignment(.leading)
                        .padding(.vertical, option.detail == nil ? 0 : 6)
                    }
                    .buttonStyle(ChipStyle(selected: picked.contains(option.id)))
                }
            }
            .disabled(settling)
        }

        HStack(spacing: 8) {
            TextField(question.options.isEmpty ? "Answer" : "Or say something else", text: $reply, axis: .vertical)
                .lineLimit(1...4)
                .focused($replying)
                .submitLabel(.send)
                .onSubmit { sendTyped() }
            if hasWords || !picked.isEmpty {
                Button("Send", systemImage: "arrow.up") { sendTyped() }
                    .labelStyle(.iconOnly)
                    .buttonStyle(SendStyle())
                    .transition(.scale.combined(with: .opacity))
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 5)
        .padding(.vertical, 5)
        .frame(minHeight: 40)
        .background(Palette.tint5, in: .capsule)
        .animation(Motion.arrive, value: hasWords || !picked.isEmpty)
        .disabled(settling)
    }

    private func tap(_ option: Question.Option) {
        if several {
            if let index = picked.firstIndex(of: option.id) { picked.remove(at: index) } else { picked.append(option.id) }
        } else {
            send(option.label, options: [option])
        }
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
    @EnvironmentObject private var model: AppModel

    var body: some View {
        Button(action: review) {
            HStack(alignment: .firstTextBaseline) {
                Text(approval.title)
                    .font(.body)
                    .foregroundStyle(Palette.ink)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Palette.whisper)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)

        HStack(spacing: 8) {
            Button("Deny") { Task { await model.decideWithFeedback(approval, approve: false) } }
                .buttonStyle(PillStyle(prominent: false))
            Button("Allow once") { Task { await model.decideWithFeedback(approval, approve: true) } }
                .buttonStyle(PillStyle(prominent: true))
        }
        .disabled(settling)
    }
}


struct StateRing: View {
    enum Kind { case idle, yourTurn, unread, working }
    let kind: Kind

    var body: some View {
        ZStack {
            switch kind {
            case .idle:
                Circle().strokeBorder(Palette.whisper, lineWidth: 1.5)
            case .yourTurn:
                Circle().fill(Palette.ink)
                Circle().fill(Palette.card).frame(width: 6, height: 6)
            case .unread:
                Circle().fill(Palette.accent).frame(width: 8, height: 8)
            case .working:
                WorkingArc()
            }
        }
        .frame(width: 16, height: 16)
        .accessibilityHidden(true)
    }
}

struct WorkingArc: View {
    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30)) { context in
            let turns = context.date.timeIntervalSinceReferenceDate / 1.1
            ZStack {
                Circle().strokeBorder(Palette.line, lineWidth: 1.5)
                Circle()
                    .trim(from: 0, to: 0.3)
                    .stroke(Palette.inkSoft, style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
                    .padding(0.75)
                    .rotationEffect(.degrees(turns.truncatingRemainder(dividingBy: 1) * 360))
            }
        }
    }
}

struct PillStyle: ButtonStyle {
    let prominent: Bool
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.medium))
            .frame(maxWidth: .infinity, minHeight: 44)
            .foregroundStyle(prominent ? Palette.paper : Palette.inkSoft)
            .background(prominent ? Palette.ink : Palette.tint5, in: .capsule)
            .opacity(configuration.isPressed ? 0.75 : (isEnabled ? 1 : 0.5))
            .scaleEffect(configuration.isPressed ? Motion.pressScale : 1)
            .animation(Motion.exit, value: configuration.isPressed)
    }
}

struct ChipStyle: ButtonStyle {
    var selected = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline)
            .foregroundStyle(Palette.ink)
            .padding(.horizontal, 14)
            .frame(minHeight: 36)
            .background(selected ? Palette.tint5 : Palette.panel, in: .capsule)
            .overlay { Capsule().strokeBorder(selected ? Palette.ink : Palette.edge, lineWidth: 1) }
            .opacity(configuration.isPressed ? 0.7 : 1)
            .scaleEffect(configuration.isPressed ? Motion.pressScale : 1)
            .animation(Motion.exit, value: configuration.isPressed)
    }
}

struct SendStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.footnote.weight(.bold))
            .foregroundStyle(Palette.paper)
            .frame(width: 30, height: 30)
            .background(Palette.ink, in: .circle)
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

struct FlowLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0, widest: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > 0, x + size.width > width {
                y += rowHeight + spacing
                x = 0
                rowHeight = 0
            }
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: min(widest, width), height: y + rowHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, rowHeight: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > bounds.minX, x + size.width > bounds.maxX {
                y += rowHeight + spacing
                x = bounds.minX
                rowHeight = 0
            }
            subview.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}
