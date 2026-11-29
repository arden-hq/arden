import QuartzCore
import SwiftUI

struct SpaceOrb: View {
    let key: String
    var look: SpaceLook?
    var state: OrbState = .idle
    var size: CGFloat = Metrics.orb
    var contrast = false

    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.displayScale) private var scale

    var body: some View {
        let canvas = size * Metrics.orbCanvas
        OrbCanvas(
            key: key, look: look ?? .standard, state: state, contrast: contrast,
            width: canvas, dark: scheme == .dark, still: reduceMotion, scale: scale
        )
        .frame(width: canvas, height: canvas)
        .frame(width: size, height: size)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

extension SpaceOrb {
    init(space: SpaceSummary, look: SpaceLook?, size: CGFloat = Metrics.orb) {
        let state: OrbState = switch space.state {
        case .working: .working
        case .asks: .asking
        case .quiet: .idle
        }
        self.init(key: space.id, look: look, state: state, size: size)
    }

    static func arden(size: CGFloat = Metrics.orb) -> SpaceOrb {
        SpaceOrb(key: "__arden", size: size, contrast: true)
    }
}

private final class OrbView: UIView {
    override class var layerClass: AnyClass { CAMetalLayer.self }
    var metal: CAMetalLayer { layer as! CAMetalLayer }
    weak var player: OrbPlayer?

    override func didMoveToWindow() {
        super.didMoveToWindow()
        player?.visible = window != nil
    }
}

private struct OrbCanvas: UIViewRepresentable {
    let key: String
    let look: SpaceLook
    let state: OrbState
    let contrast: Bool
    let width: CGFloat
    let dark: Bool
    let still: Bool
    let scale: CGFloat

    func makeCoordinator() -> OrbPlayer { OrbPlayer(key: key, state: state, look: look, contrast: contrast) }

    func makeUIView(context: Context) -> OrbView {
        let view = OrbView()
        view.backgroundColor = .clear
        view.isOpaque = false
        view.metal.contentsScale = scale
        view.player = context.coordinator
        context.coordinator.view = view
        return view
    }

    func updateUIView(_ view: OrbView, context: Context) {
        view.metal.contentsScale = scale
        context.coordinator.update(state: state, look: look, width: Double(width), dark: dark, still: still, density: Double(scale))
    }
}

@MainActor
private final class OrbPlayer {
    weak var view: OrbView?
    private let drive: OrbDrive
    private var width = Double.zero
    private var ratio = Double.zero
    private var dark = false
    private var still = false
    var visible = false {
        didSet { if visible { OrbClock.shared.wake(); step(0) } }
    }

    init(key: String, state: OrbState, look: SpaceLook, contrast: Bool) {
        drive = OrbDrive(key: key, state: state, look: look, contrast: contrast)
    }

    func update(state: OrbState, look: SpaceLook, width: Double, dark: Bool, still: Bool, density: Double) {
        drive.set(state: state)
        drive.set(look: look)
        self.width = width
        self.dark = dark
        self.still = still
        self.ratio = density
        OrbClock.shared.add(self)
        step(0)
        if !drive.isAtRest { OrbClock.shared.wake() }
    }

    @discardableResult
    func step(_ elapsed: Double) -> Bool {
        guard visible, let view, let frame = drive.frame(elapsed: elapsed, width: width, density: ratio, dark: dark, still: still) else { return false }
        OrbRenderer.shared.draw(frame, into: view.metal)
        return true
    }
}

@MainActor
private final class OrbClock {
    static let shared = OrbClock()
    private final class Ref { weak var player: OrbPlayer?; init(_ p: OrbPlayer) { player = p } }
    private var players: [ObjectIdentifier: Ref] = [:]
    private var link: CADisplayLink?
    private var last = 0.0

    func add(_ player: OrbPlayer) {
        players[ObjectIdentifier(player)] = Ref(player)
    }

    func wake() {
        guard link == nil else { return }
        let made = CADisplayLink(target: ClockTarget(self), selector: #selector(ClockTarget.tick(_:)))
        made.preferredFrameRateRange = CAFrameRateRange(minimum: Self.fps, maximum: Self.fps, preferred: Self.fps)
        last = CACurrentMediaTime()
        made.add(to: .main, forMode: .common)
        link = made
    }

    private static let fps: Float = 30

    fileprivate func tick(_ link: CADisplayLink) {
        let now = link.timestamp
        let dt = min(0.1, max(0, now - last))
        last = now
        var drew = false
        for (id, ref) in players {
            guard let player = ref.player, player.view != nil else { players[id] = nil; continue }
            if player.step(dt) { drew = true }
        }
        if !drew {
            link.invalidate()
            self.link = nil
        }
    }

    private final class ClockTarget: NSObject {
        unowned let clock: OrbClock
        init(_ clock: OrbClock) { self.clock = clock }
        @objc func tick(_ link: CADisplayLink) { MainActor.assumeIsolated { clock.tick(link) } }
    }
}
