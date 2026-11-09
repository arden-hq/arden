import Foundation

enum OrbState: String, Equatable, Sendable, CaseIterable {
    case idle, working, blocked, asking, finished, failed, stopped
}

struct OrbFrame: Equatable {
    struct Cues: Equatable {
        var gain, fringe, gather, blur, glint, light, sheen, sheenPos: Double
        var aim, shift, turn: SIMD2<Double>
    }

    var px: Int
    var width: Double
    var density: Double
    var dark: Bool
    var time: Double
    var phase: Double
    var tint, ink: OrbPalette.Rgb
    var lens: SpaceLook.Lens
    var cues: Cues
    var medium: Double

    var params: [Float] {
        let top = max(tint.x, tint.y, tint.z)
        var hue = SIMD3<Double>(repeating: 0)
        var spec = SIMD3<Double>(repeating: 1)
        for index in 0..<3 {
            let h = tint[index] / top
            hue[index] = pow(h, 1.8)
            if dark { spec[index] = 1 + (h - 1) * 0.3 }
        }
        let values: [Double] = [
            Double(px), time, phase, density >= 2 ? 1 : 2, dark ? 0 : 1, width / OrbDrive.canvas,
            (0.62 * OrbDrive.canvas) / 1.1, cues.gain, cues.fringe,
            hue.x, hue.y, hue.z, ink.x, ink.y, ink.z,
            lens.zoom, lens.split, lens.sharp, medium,
            cues.gather, cues.blur, cues.sheen, cues.sheenPos, cues.glint, cues.light,
            cues.aim.x, cues.aim.y, cues.shift.x, cues.shift.y, cues.turn.x, cues.turn.y,
            spec.x, spec.y, spec.z,
        ]
        return values.map(Float.init)
    }
}

@MainActor
final class OrbDrive {
    nonisolated static let canvas = 1.4

    let key: String
    let contrast: Bool
    private(set) var state: OrbState
    private(set) var look: SpaceLook

    private var weights: [Double]
    private var time: Double
    private var phase: Double
    private var since = OrbDrive.settled
    private var resting = false
    private var held = false
    private var tint: OrbPalette.Rgb?
    private var ink: OrbPalette.Rgb?
    private var lens: SpaceLook.Lens
    private var drawn = ""
    var isAtRest: Bool { resting }

    init(key: String, state: OrbState, look: SpaceLook, contrast: Bool) {
        self.key = key
        self.state = state
        self.look = look
        self.contrast = contrast
        weights = Self.slotWeights(state)
        time = Double(OrbPalette.keySeed(key) % 1000) / 7
        phase = time * Self.flowSpeed(weights)
        lens = look.lens
    }

    func set(state new: OrbState) {
        let changed = state != new
        state = new
        if drawn.isEmpty {
            weights = Self.slotWeights(new)
            phase = time * Self.flowSpeed(weights)
        } else if changed {
            since = 0
            held = false
        }
    }

    func set(look new: SpaceLook) {
        look = new
        if drawn.isEmpty { lens = new.lens }
    }


    private static let slot: [OrbState: Int] = [
        .idle: 0, .working: 1, .asking: 2, .stopped: 3, .blocked: 4, .finished: 0, .failed: 0,
    ]
    private static let slots = 5
    private static let flow: [Double] = [0, 0.85, 0.06, 0, 0]
    private static let easeRate = 2.5
    private static let lensEaseRate = 5.0
    private static let restAim = SIMD2<Double>(0.42, -0.19)
    private static let workAim = SIMD2<Double>(-0.34, 0.3)
    private static let settled = 99.0
    private static let askMotion = 4.0
    private static let beat = 2.5
    private static let beatSheen = 1.6
    private static let beatShiver = 1.2
    private static let blockedGrey = 0.3

    private static func slotWeights(_ state: OrbState) -> [Double] {
        (0..<slots).map { $0 == slot[state] ? 1 : 0 }
    }

    private static func flowSpeed(_ weights: [Double]) -> Double {
        zip(flow, weights).reduce(0) { $0 + $1.0 * $1.1 }
    }

    private static func smooth(_ w: Double) -> Double { w * w * (3 - 2 * w) }
    private static func bump(_ since: Double, _ length: Double) -> Double {
        since >= 0 && since < length ? sin(Double.pi * since / length) : 0
    }

    private static func sheenSweep(_ time: Double) -> Double { (time * 0.5).truncatingRemainder(dividingBy: 1) }

    private static func rests(_ state: OrbState, _ since: Double) -> Bool {
        switch state {
        case .idle, .stopped, .blocked: true
        case .finished, .failed: since >= beat
        case .working, .asking: false
        }
    }

    private static func monoLift(_ medium: SpaceLook.Medium, dark: Bool) -> (active: Double, gain: Double) {
        if dark { return (0.5, medium == .pool ? 1 : 0.5) }
        return (0.15, medium == .swell ? 0.2 : 0.45)
    }

    private static func approach(_ value: Double, _ target: Double, _ ease: Double) -> Double {
        let next = value + (target - value) * ease
        return abs(target - next) < 0.002 ? target : next
    }

    private static func blend(_ from: OrbPalette.Rgb, _ to: OrbPalette.Rgb, _ ease: Double) -> OrbPalette.Rgb {
        from + (to - from) * ease
    }

    private static func approach(_ from: OrbPalette.Rgb?, _ to: OrbPalette.Rgb, _ ease: Double) -> (OrbPalette.Rgb, landed: Bool) {
        guard let from else { return (to, true) }
        if (0..<3).allSatisfy({ abs(to[$0] - from[$0]) < 0.002 }) { return (to, true) }
        return (blend(from, to, ease), false)
    }


    func frame(elapsed dt: Double, width: Double, density: Double, dark: Bool, still: Bool) -> OrbFrame? {
        guard width >= 2 else { return nil }
        let slot = Self.slot[state] ?? 0
        let ease = still ? 1 : 1 - exp(-dt * Self.easeRate)
        for index in 0..<Self.slots {
            weights[index] = Self.approach(weights[index], index == slot ? 1 : 0, ease)
        }
        let colour = contrast ? SpaceLook.Colour.mono : look.colour
        let own = colour.map { OrbPalette.pair($0) } ?? OrbPalette.hue(key)
        let w = weights.map(Self.smooth)
        let (wi, ww, wa, ws, wb) = (w[0], w[1], w[2], w[3], w[4])
        let wl = ww + wb
        let beatAt = still ? Self.settled : since
        let shiver = state == .failed ? Self.bump(beatAt, Self.beatShiver) : 0
        let pass = state == .finished ? Self.bump(beatAt, Self.beatSheen) : 0
        let grey = 0.85 * ws + Self.blockedGrey * wb + 0.35 * shiver
        let tintTo = dark ? Self.blend(own.dark, OrbPalette.stoppedGrey.dark, grey) : OrbPalette.Rgb(1, 1, 1)
        let inkTo = dark ? OrbPalette.Rgb(0, 0, 0) : Self.blend(own.light, OrbPalette.stoppedGrey.light, grey)
        let tintStep = Self.approach(tint, tintTo, ease)
        let inkStep = Self.approach(ink, inkTo, ease)
        tint = tintStep.0
        ink = inkStep.0
        let target = look.lens
        let lensEase = still ? 1 : 1 - exp(-dt * Self.lensEaseRate)
        lens = SpaceLook.Lens(
            zoom: Self.approach(lens.zoom, target.zoom, lensEase),
            split: Self.approach(lens.split, target.split, lensEase),
            sharp: Self.approach(lens.sharp, target.sharp, lensEase)
        )
        let px = Int((width * density).rounded())
        let signature = "\(state.rawValue)|\(look)|\(dark)|\(px)"
        let landed = weights.enumerated().allSatisfy { $1 == ($0 == slot ? 1 : 0) }
            && tintStep.landed && inkStep.landed && lens == target
        let isSettled = (still || held || Self.rests(state, since)) && landed
        let unchanged = isSettled && resting && drawn == signature
        resting = isSettled
        if unchanged { return nil }
        drawn = signature
        if !still && !held {
            let step = dt * (weights[1] + weights[2])
            let sweep = Self.sheenSweep(time)
            time += step
            phase += step * Self.flowSpeed(weights)
            since += dt
            let crossed = sweep < 0.5 && Self.sheenSweep(time) >= 0.5
            if state == .asking && since >= Self.askMotion && crossed {
                time -= 2 * (Self.sheenSweep(time) - 0.5)
                held = true
            }
        }
        let dense = look.medium != .pool
        let lift = colour == .mono && !contrast ? Self.monoLift(look.medium, dark: dark) : (active: 1.0, gain: 1.0)
        let sharp = lens.sharp * (1 + 0.3 * wa - 0.2 * ws) * (look.medium == .swell ? 0.45 : 1)
        let active = (0.8 * wl + (dark ? 1.3 : 1.1) * wa + 0.3 * ws) * lift.active * (dense ? 0.85 : 1)
        let gain = (dark ? 1.5 + 2.9 * active : 1.15 + 1.75 * active)
            * pow(max(sharp, 6) / 8, 0.9)
            * lift.gain
            * (dense && dark ? 0.55 * (1 - 0.4 * ws) : 1)
            * (1 - Self.blockedGrey * wb)
        let nudge = still || state != .asking ? 0 : Self.bump(since, 1.2)
        let sheenPos = pass > 0
            ? -1.5 + 3 * min(1, beatAt / Self.beatSheen)
            : -1.5 + 3 * (still ? 0.5 : Self.sheenSweep(time))
        let cues = OrbFrame.Cues(
            gain: max(0.15, gain),
            fringe: 0.3 - 0.2 * ws,
            gather: 0.33 * wa,
            blur: 0.02 * wl,
            glint: 0.3 * wi + 0.4 * wl + 1.7 * wa + 0.8 * pass,
            light: 0.6 * wl + 2.2 * wa + 1.2 * pass,
            sheen: wa + pass,
            sheenPos: sheenPos,
            aim: (wi + wa) * Self.restAim + wl * Self.workAim,
            shift: SIMD2(
                0.015 * wa - 0.03 * wl + 0.012 * shiver * sin(beatAt * 30),
                -0.006 * wa + 0.02 * wl
            ),
            turn: SIMD2(-wa * (1.2 + 0.15 * nudge) + wl * 0.7, 0.25 * wl + 0.12 * wa)
        )
        return OrbFrame(
            px: px, width: width, density: density, dark: dark, time: time, phase: phase,
            tint: tint ?? tintTo, ink: ink ?? inkTo,
            lens: SpaceLook.Lens(
                zoom: lens.zoom * (dense ? 0.6 : 1),
                split: lens.split * (1 - 0.35 * wa + 0.5 * wl),
                sharp: sharp
            ),
            cues: cues, medium: look.medium.slot
        )
    }
}
