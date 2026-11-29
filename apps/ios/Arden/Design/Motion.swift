import SwiftUI
import UIKit

enum Motion {
    static let arrive = Animation.timingCurve(0.22, 1, 0.36, 1, duration: 0.15)
    static let land = Animation.timingCurve(0.22, 1, 0.36, 1, duration: 0.26)
    static let textSwap = Animation.timingCurve(0, 0, 0.58, 1, duration: 0.24)
    static let drift = Animation.timingCurve(0.45, 0, 0.55, 1, duration: 0.42)
    static let swap = Animation.timingCurve(0.25, 0.1, 0.25, 1, duration: 0.18)
    static let exit = Animation.timingCurve(0.22, 1, 0.36, 1, duration: 0.12)
    static let layout = Animation.interpolatingSpring(mass: 1, stiffness: 380, damping: 34)
    static let bump = Animation.spring(duration: 0.42, bounce: 0.5)


    static func snapBack(velocity: CGFloat, from: CGFloat, to: CGFloat, reduceMotion: Bool) -> Animation {
        guard !reduceMotion else { return exit }
        return releaseSpring(stiffness: 520, dampingRatio: 1, velocity: velocity, from: from, to: to)
    }

    static func slideLand(velocity: CGFloat, from: CGFloat, to: CGFloat, reduceMotion: Bool) -> Animation {
        guard !reduceMotion else { return exit }
        return releaseSpring(stiffness: 420, dampingRatio: 0.8, velocity: velocity, from: from, to: to)
    }

    static func settle(from: CGFloat, to: CGFloat, reduceMotion: Bool) -> Animation {
        snapBack(velocity: 0, from: from, to: to, reduceMotion: reduceMotion)
    }

    private static let releaseSpeedCap: CGFloat = 300

    private static func releaseSpring(
        stiffness: Double, dampingRatio: Double, velocity: CGFloat, from: CGFloat, to: CGFloat
    ) -> Animation {
        let distance = Double(to - from)
        let toward = velocity * CGFloat(distance) > 0 ? velocity : 0
        let capped = min(max(toward, -releaseSpeedCap), releaseSpeedCap)
        let relative = abs(distance) < 1 ? 0 : Double(capped) / distance
        return .interpolatingSpring(
            mass: 1, stiffness: stiffness, damping: 2 * dampingRatio * stiffness.squareRoot(),
            initialVelocity: relative
        )
    }

    static let pressScale: CGFloat = 0.98
}

extension AnyTransition {
    static var arriving: AnyTransition {
        .asymmetric(insertion: .modifier(active: Lift(y: -4), identity: Lift(y: 0)), removal: .identity)
    }

    static var landing: AnyTransition {
        .asymmetric(insertion: .modifier(active: Lift(y: 8, blur: 2), identity: Lift(y: 0)), removal: .identity)
    }

    static var textSwap: AnyTransition {
        .asymmetric(
            insertion: .modifier(active: Lift(y: 4, blur: 3), identity: Lift(y: 0)),
            removal: .modifier(active: Lift(y: -4, blur: 3), identity: Lift(y: 0))
        )
    }
}

private struct Lift: ViewModifier {
    var y: CGFloat
    var blur: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        let at = y != 0 || blur != 0
        content
            .opacity(at ? 0 : 1)
            .offset(y: reduceMotion ? 0 : y)
            .blur(radius: reduceMotion ? 0 : blur)
    }
}

struct SwappingText<Label: View>: View {
    let key: String
    var animation: Animation = Motion.textSwap
    @ViewBuilder let label: Label

    var body: some View {
        ZStack(alignment: .leading) {
            label
                .id(key)
                .transition(.textSwap)
        }
        .animation(animation, value: key)
    }
}

@MainActor
enum Haptics {
    static func sent() { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
    static func success() { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    static func denied() { UINotificationFeedbackGenerator().notificationOccurred(.warning) }
    static func failed() { UINotificationFeedbackGenerator().notificationOccurred(.error) }
    static func finished() { UIImpactFeedbackGenerator(style: .soft).impactOccurred(intensity: 0.6) }
}
