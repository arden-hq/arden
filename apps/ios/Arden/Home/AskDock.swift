import SwiftUI

struct AskDock: View {
    let asks: [Ask]
    @EnvironmentObject private var model: AppModel

    var body: some View {
        VStack(spacing: Metrics.gap) {
            ForEach(asks) { ask in
                let settling = model.settling.contains(ask.id) || model.isQueued(ask.id)
                Group {
                    switch ask {
                    case .question(let question):
                        QuestionChoices(question: question, picked: .constant([]), sendsPicked: true)
                    case .approval(let approval):
                        ApprovalActions(approval: approval)
                    }
                }
                .disabled(settling)
                .opacity(settling ? 0.6 : 1)
                .transition(.asymmetric(insertion: .arriving, removal: .opacity))
            }
        }
        .padding(.horizontal, Metrics.inset)
        .padding(.bottom, Metrics.gap)
        .animation(Motion.arrive, value: asks.map(\.id))
    }
}

struct QuestionChoices: View {
    let question: Question
    @Binding var picked: [String]
    var sendsPicked = false
    @State private var ownPicked: [String] = []
    @EnvironmentObject private var model: AppModel

    private var several: Bool { question.multiple == true }
    private var chosen: [String] { sendsPicked ? ownPicked : picked }

    var body: some View {
        VStack(spacing: Metrics.gap) {
            ForEach(question.options) { option in
                Button { tap(option) } label: {
                    VStack(spacing: Metrics.hair) {
                        HStack(spacing: Metrics.sm) {
                            if chosen.contains(option.id) { Image(systemName: "checkmark") }
                            Text(option.label)
                        }
                        if let detail = option.detail {
                            Text(detail).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.control)
            }
            if sendsPicked, several, !ownPicked.isEmpty {
                Button("Send") { send(question.options.filter { ownPicked.contains($0.id) }) }
                    .buttonStyle(.controlProminent)
            }
        }
    }

    private func tap(_ option: Question.Option) {
        if several {
            if sendsPicked {
                if let index = ownPicked.firstIndex(of: option.id) { ownPicked.remove(at: index) } else { ownPicked.append(option.id) }
            } else if let index = picked.firstIndex(of: option.id) {
                picked.remove(at: index)
            } else {
                picked.append(option.id)
            }
        } else {
            send([option])
        }
    }

    private func send(_ options: [Question.Option]) {
        Haptics.success()
        let text = options.map(\.label).joined(separator: ", ")
        Task { await model.answer(question, with: text, options: options) }
    }
}

struct ApprovalActions: View {
    let approval: Approval
    var decided: () -> Void = {}
    @EnvironmentObject private var model: AppModel

    var body: some View {
        HStack(spacing: Metrics.gap) {
            Button {
                Task { if await model.decideWithFeedback(approval, approve: false) { decided() } }
            } label: {
                Image(systemName: "xmark")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(.primary)
                    .frame(width: SlideToConfirm.height, height: SlideToConfirm.height)
                    .background(Circle().fill(Color(.secondarySystemFill)))
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Deny")

            SlideToConfirm(label: approval.actionLabel ?? "Approve") {
                let approved = await model.decide(approval, approve: true)
                if approved { decided() }
                return approved
            }
        }
    }
}

private final class KnobProbe {
    var x: CGFloat = 0
}

private struct KnobOffset: GeometryEffect {
    var x: CGFloat
    let probe: KnobProbe

    var animatableData: CGFloat {
        get { x }
        set { x = newValue }
    }

    func effectValue(size: CGSize) -> ProjectionTransform {
        probe.x = x
        return ProjectionTransform(CGAffineTransform(translationX: x, y: 0))
    }
}

struct SlideToConfirm: View {
    let label: String
    let commit: () async -> Bool

    @State private var offset: CGFloat = 0
    @State private var dragStart: CGFloat?
    @GestureState private var touching = false
    @State private var probe = KnobProbe()
    @State private var committed = 0
    @State private var working = false
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    static let height: CGFloat = Metrics.control
    private static let space = "slideTrack"
    private let inset = Metrics.slideInset
    private var knobHeight: CGFloat { Self.height - inset * 2 }
    private var knobWidth: CGFloat { knobHeight * Metrics.slideKnobRatio }

    var body: some View {
        GeometryReader { geometry in
            let travel = max(1, geometry.size.width - knobWidth - inset * 2)
            ZStack(alignment: .leading) {
                Capsule().fill(Color(.secondarySystemFill))
                Text(label)
                    .font(.body.weight(.medium))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: .infinity)
                    .padding(.leading, knobWidth + inset)
                    .padding(.trailing, Metrics.md)
                    .opacity(1 - Double(min(max(0, offset / travel), 1)))
                Capsule()
                    .fill(Color.primary)
                    .frame(width: knobWidth, height: knobHeight)
                    .overlay {
                        Image(systemName: "arrow.right")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(Color(.systemBackground))
                    }
                    .padding(inset)
                    .contentShape(Rectangle())
                    .modifier(KnobOffset(x: offset, probe: probe))
                    .gesture(drag(travel: travel))
            }
            .coordinateSpace(name: Self.space)
            .onChange(of: touching) { _, down in
                guard !down else { return }
                Task { @MainActor in
                    guard dragStart != nil else { return }
                    goHome(velocity: 0)
                }
            }
            .onChange(of: travel) { _, new in
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { offset = min(offset, new) }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction(named: label) { finish(travel: travel, velocity: nil) }
        }
        .frame(height: Self.height)
        .sensoryFeedback(.success, trigger: committed)
    }

    private func drag(travel: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .named(Self.space))
            .updating($touching) { _, state, _ in state = true }
            .onChanged { value in
                guard isEnabled, !working else { return }
                let start = dragStart ?? probe.x
                dragStart = start
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { offset = banded(start + value.translation.width, travel: travel) }
            }
            .onEnded { value in
                dragStart = nil
                guard isEnabled, !working else {
                    if !working { goHome(velocity: 0) }
                    return
                }
                let velocity = value.velocity.width
                let flicked = velocity >= Metrics.slideFlickVelocity && offset >= travel * Metrics.slideFlickShare
                if offset >= travel * Metrics.slideCommit || flicked {
                    finish(travel: travel, velocity: velocity)
                } else {
                    goHome(velocity: velocity)
                }
            }
    }

    private func goHome(velocity: CGFloat) {
        dragStart = nil
        withAnimation(Motion.snapBack(velocity: velocity, from: offset, to: 0, reduceMotion: reduceMotion)) { offset = 0 }
    }

    private func banded(_ raw: CGFloat, travel: CGFloat) -> CGFloat {
        func stretch(_ over: CGFloat) -> CGFloat {
            Metrics.slideStretch * (1 - 1 / (over * Metrics.slideResistance / Metrics.slideStretch + 1))
        }
        if raw < 0 { return -stretch(-raw) }
        if raw > travel { return travel + stretch(raw - travel) }
        return raw
    }

    private func finish(travel: CGFloat, velocity: CGFloat?) {
        guard isEnabled, !working else { return }
        working = true
        let land = velocity.map { Motion.slideLand(velocity: $0, from: offset, to: travel, reduceMotion: reduceMotion) }
            ?? Motion.settle(from: offset, to: travel, reduceMotion: reduceMotion)
        withAnimation(land) { offset = travel }
        Task {
            let approved = await commit()
            if approved {
                committed += 1
            } else {
                let home = Motion.settle(from: travel, to: 0, reduceMotion: reduceMotion)
                withAnimation(home) { offset = 0 }
            }
            working = false
        }
    }
}
