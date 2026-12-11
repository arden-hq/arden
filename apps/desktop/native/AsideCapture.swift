import AppKit
import AVFoundation
import CoreAudio
import CoreGraphics
import Foundation

private let targetSampleRate = 24_000.0

func emitLine(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
}

func emitJSON(_ value: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: value) else { return }
    FileHandle.standardOutput.write(data + Data([10]))
}

func emitStderr(_ line: String) {
    FileHandle.standardError.write(Data((line + "\n").utf8))
}

func audioAddress(
    _ selector: AudioObjectPropertySelector,
    scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal
) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(
        mSelector: selector,
        mScope: scope,
        mElement: kAudioObjectPropertyElementMain
    )
}

func writeMonoInt16(_ samples: [Float]) {
    guard !samples.isEmpty else { return }
    var out = [Int16](repeating: 0, count: samples.count)
    for i in 0..<samples.count {
        let clamped = max(-1.0, min(1.0, samples[i]))
        out[i] = Int16(clamped * 32767.0)
    }
    out.withUnsafeBytes { raw in
        FileHandle.standardOutput.write(Data(raw))
    }
}

/// Continuous anti-aliased mono resampler with persistent phase across Core Audio callbacks.
/// Avoids AVAudioConverter .noDataNow boundary glitches and stalls on 48k/44.1k -> 24k streams.
final class ContinuousResampler {
    private let inputRate: Double
    private let outputRate: Double
    private let ratio: Double
    private var phase: Double = 0
    private var prevRaw: Float = 0
    private var prevFiltered: Float = 0
    private var hasPrev = false

    init(inputRate: Double, outputRate: Double) {
        self.inputRate = max(1.0, inputRate)
        self.outputRate = max(1.0, outputRate)
        self.ratio = self.inputRate / self.outputRate
    }

    func process(_ input: [Float]) -> [Float] {
        guard !input.isEmpty else { return [] }
        if abs(inputRate - outputRate) < 1.0 {
            return input
        }
        let downsample = inputRate > outputRate * 1.05
        var filtered = [Float](repeating: 0, count: input.count)
        if downsample {
            var p = hasPrev ? prevRaw : input[0]
            for i in 0..<input.count {
                let cur = input[i]
                let nxt = (i + 1 < input.count) ? input[i + 1] : cur
                filtered[i] = 0.25 * p + 0.5 * cur + 0.25 * nxt
                p = cur
            }
            prevRaw = input[input.count - 1]
        } else {
            filtered = input
            prevRaw = input[input.count - 1]
        }

        let count = filtered.count
        var out: [Float] = []
        out.reserveCapacity(Int(Double(count) / ratio) + 2)
        let prevSample = hasPrev ? prevFiltered : filtered[0]

        var pos = phase
        while pos < Double(count) {
            let idx = Int(floor(pos))
            let frac = Float(pos - Double(idx))
            let s0: Float = idx < 0 ? prevSample : filtered[idx]
            let s1: Float = (idx + 1 < count) ? filtered[idx + 1] : filtered[count - 1]
            out.append(s0 + (s1 - s0) * frac)
            pos += ratio
        }
        phase = pos - Double(count)
        prevFiltered = filtered[count - 1]
        hasPrev = true
        return out
    }
}

/// Unified low-latency Core Audio device reader:
/// reads directly from a Core Audio device or process-tap aggregate device and
/// resamples continuously to mono Float32 at 24 kHz with zero callback-boundary clicks.
final class DeviceInput {
    private let queue: DispatchQueue
    private var device = AudioObjectID(kAudioObjectUnknown)
    private var procID: AudioDeviceIOProcID?
    private var format: AVAudioFormat?
    private var resampler: ContinuousResampler?
    var onSamples: (([Float]) -> Void)?

    init(label: String) {
        queue = DispatchQueue(label: label)
    }

    static func inputFormat(of device: AudioObjectID) -> AVAudioFormat? {
        var asbd = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        var addr = audioAddress(kAudioDevicePropertyStreamFormat, scope: kAudioObjectPropertyScopeInput)
        guard AudioObjectGetPropertyData(device, &addr, 0, nil, &size, &asbd) == noErr,
              asbd.mChannelsPerFrame > 0 else { return nil }
        return AVAudioFormat(streamDescription: &asbd)
    }

    @discardableResult
    func start(device: AudioObjectID, format: AVAudioFormat) -> Bool {
        stop()
        self.device = device
        self.format = format
        self.resampler = ContinuousResampler(inputRate: format.sampleRate, outputRate: targetSampleRate)

        var frames: UInt32 = 1024
        var addr = audioAddress(kAudioDevicePropertyBufferFrameSize)
        AudioObjectSetPropertyData(device, &addr, 0, nil, UInt32(MemoryLayout<UInt32>.size), &frames)

        let status = AudioDeviceCreateIOProcIDWithBlock(&procID, device, queue) { [weak self] _, input, _, _, _ in
            self?.handle(input)
        }
        guard status == noErr, let procID, AudioDeviceStart(device, procID) == noErr else {
            stop()
            return false
        }
        return true
    }

    func stop() {
        if device != kAudioObjectUnknown, let procID {
            AudioDeviceStop(device, procID)
            AudioDeviceDestroyIOProcID(device, procID)
        }
        procID = nil
        device = AudioObjectID(kAudioObjectUnknown)
        resampler = nil
    }

    private func handle(_ input: UnsafePointer<AudioBufferList>) {
        guard let format, let resampler else { return }
        let list = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input))
        guard !list.isEmpty else { return }

        let asbd = format.streamDescription.pointee
        let isFloat = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
        let isNonInterleaved = (asbd.mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0
        let channels = max(1, Int(asbd.mChannelsPerFrame))
        let bytesPerFrame = max(1, Int(asbd.mBytesPerFrame))

        guard let firstData = list[0].mData else { return }
        let frameCount = Int(list[0].mDataByteSize) / bytesPerFrame
        guard frameCount > 0 else { return }

        var mono = [Float](repeating: 0, count: frameCount)
        let scale = 1.0 / Float(channels)

        if isFloat {
            if isNonInterleaved {
                let bufCount = min(channels, list.count)
                let bufScale = 1.0 / Float(max(1, bufCount))
                for c in 0..<bufCount {
                    guard let ptr = list[c].mData?.assumingMemoryBound(to: Float.self) else { continue }
                    for i in 0..<frameCount { mono[i] += ptr[i] * bufScale }
                }
            } else {
                let ptr = firstData.assumingMemoryBound(to: Float.self)
                for i in 0..<frameCount {
                    var sum: Float = 0
                    let base = i * channels
                    for c in 0..<channels { sum += ptr[base + c] }
                    mono[i] = sum * scale
                }
            }
        } else if asbd.mBitsPerChannel == 16 {
            let norm: Float = 1.0 / 32768.0
            if isNonInterleaved {
                let bufCount = min(channels, list.count)
                let bufScale = norm / Float(max(1, bufCount))
                for c in 0..<bufCount {
                    guard let ptr = list[c].mData?.assumingMemoryBound(to: Int16.self) else { continue }
                    for i in 0..<frameCount { mono[i] += Float(ptr[i]) * bufScale }
                }
            } else {
                let ptr = firstData.assumingMemoryBound(to: Int16.self)
                for i in 0..<frameCount {
                    var sum: Float = 0
                    let base = i * channels
                    for c in 0..<channels { sum += Float(ptr[base + c]) }
                    mono[i] = sum * scale * norm
                }
            }
        } else {
            return
        }

        let resampled = resampler.process(mono)
        if !resampled.isEmpty {
            onSamples?(resampled)
        }
    }
}

// Device-dependent modifier bits (IOKit NX_DEVICE*KEYMASK) for distinguishing Left/Right Command
let leftCommandMask: UInt = 0x08
let rightCommandMask: UInt = 0x10

enum Chord: String {
    case optCmd = "opt-cmd"
    case bothCommand = "both-command"
    case ctrlOpt = "ctrl-opt"

    func isDown(_ flags: NSEvent.ModifierFlags) -> Bool {
        let relevant: NSEvent.ModifierFlags = [.shift, .control, .option, .command, .function]
        let active = flags.intersection(relevant)
        switch self {
        case .optCmd:
            return active == [.option, .command]
        case .bothCommand:
            let raw = flags.rawValue
            return active == [.command] && (raw & leftCommandMask) != 0 && (raw & rightCommandMask) != 0
        case .ctrlOpt:
            return active == [.control, .option]
        }
    }
}

func watchStdinForExit(_ onExit: @escaping () -> Void = {}) {
    DispatchQueue.global(qos: .utility).async {
        while !FileHandle.standardInput.availableData.isEmpty {}
        onExit()
        exit(0)
    }
}

func watch(chord: Chord) -> Never {
    watchStdinForExit()
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)

    let selfPid = ProcessInfo.processInfo.processIdentifier
    let parentPid = getppid()
    let emitFrontApp: (NSRunningApplication?) -> Void = { running in
        guard let pid = running?.processIdentifier, pid > 0, pid != selfPid, pid != parentPid else {
            return
        }
        emitLine("app \(pid)")
    }

    var down = false
    var tainted = false

    let flagsMonitor = NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged) { event in
        let now = chord.isDown(event.modifierFlags)
        if now == down { return }
        if now {
            down = true
            tainted = false
            emitLine("down")
        } else {
            down = false
            if tainted {
                tainted = false
            } else {
                emitLine("up")
            }
        }
    }

    let keyMonitor = NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { _ in
        if down && !tainted {
            tainted = true
            emitLine("cancel")
        }
    }

    let appObserver = NSWorkspace.shared.notificationCenter.addObserver(
        forName: NSWorkspace.didActivateApplicationNotification,
        object: nil,
        queue: nil
    ) { note in
        emitFrontApp(note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)
    }

    if flagsMonitor == nil {
        emitLine("unavailable")
        exit(1)
    }
    _ = keyMonitor
    _ = appObserver
    emitFrontApp(NSWorkspace.shared.frontmostApplication)
    emitLine("ready")
    app.run()
    exit(0)
}

func pictureable(_ window: [String: Any]) -> (id: Int, pid: pid_t, title: String, frame: CGRect)? {
    guard window[kCGWindowLayer as String] as? Int == 0,
          let id = window[kCGWindowNumber as String] as? Int,
          let pid = window[kCGWindowOwnerPID as String] as? pid_t,
          let bounds = window[kCGWindowBounds as String] as? NSDictionary,
          let frame = CGRect(dictionaryRepresentation: bounds),
          frame.width >= 80, frame.height >= 60 else { return nil }
    let title = window[kCGWindowName as String] as? String ?? ""
    return (id, pid, title, frame)
}

func frontWindow(excludeWindowId: Int? = nil, preferPid: pid_t? = nil) -> Never {
    let front = NSWorkspace.shared.frontmostApplication
    let selfPid = ProcessInfo.processInfo.processIdentifier
    let parentPid = getppid()
    let windows = CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID
    ) as? [[String: Any]] ?? []
    let candidates = windows.compactMap(pictureable).filter { win in
        if win.pid == selfPid { return false }
        if let excludeWindowId, win.id == excludeWindowId { return false }
        if win.pid == parentPid && win.title == "Arden Aside" { return false }
        return true
    }
    let frontPid = front?.processIdentifier
    let preferredPid: pid_t? =
        (frontPid != nil && frontPid != parentPid) ? frontPid : preferPid
    let pick = (preferredPid != nil
        ? candidates.first { $0.pid == preferredPid }
        : nil) ?? candidates.first
    guard let pick else {
        emitJSON(["kind": "none"])
        exit(0)
    }
    let owner = pick.pid == front?.processIdentifier
        ? front : NSRunningApplication(processIdentifier: pick.pid)
    emitJSON([
        "kind": "window",
        "windowId": pick.id,
        "pid": Int(pick.pid),
        "appName": owner?.localizedName ?? "",
        "windowTitle": pick.title,
        "bundleId": owner?.bundleIdentifier ?? ""
    ])
    exit(0)
}

func detectMediaActive() -> Never {
    var active = false
    var propAddr = audioAddress(kAudioHardwarePropertyDefaultOutputDevice)
    var deviceId = AudioDeviceID(0)
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    if AudioObjectGetPropertyData(
        AudioObjectID(kAudioObjectSystemObject), &propAddr, 0, nil, &size, &deviceId
    ) == noErr && deviceId != 0 {
        var runningAddr = audioAddress(kAudioDevicePropertyDeviceIsRunningSomewhere)
        var running: UInt32 = 0
        var runSize = UInt32(MemoryLayout<UInt32>.size)
        if AudioObjectGetPropertyData(deviceId, &runningAddr, 0, nil, &runSize, &running) == noErr {
            active = running != 0
        }
    }
    emitJSON(["active": active])
    exit(0)
}

func transportType(of device: AudioObjectID) -> UInt32 {
    var transport: UInt32 = 0
    var size = UInt32(MemoryLayout<UInt32>.size)
    var addr = audioAddress(kAudioDevicePropertyTransportType)
    guard AudioObjectGetPropertyData(device, &addr, 0, nil, &size, &transport) == noErr else { return 0 }
    return transport
}

func isBluetoothDevice(_ device: AudioObjectID) -> Bool {
    let transport = transportType(of: device)
    return transport == kAudioDeviceTransportTypeBluetooth || transport == kAudioDeviceTransportTypeBluetoothLE
}

/// Prefer the user's non-Bluetooth default input (built-in, USB, Studio Display) and fall back to
/// the built-in Mac mic when the default input is Bluetooth, so AirPods/Bluetooth headphones stay
/// in high-quality stereo A2DP instead of dropping into muffled HFP call mode.
func pickMicDevice() -> AudioObjectID? {
    let system = AudioObjectID(kAudioObjectSystemObject)
    var defaultDev = AudioObjectID(kAudioObjectUnknown)
    var fSize = UInt32(MemoryLayout<AudioObjectID>.size)
    var fAddr = audioAddress(kAudioHardwarePropertyDefaultInputDevice)
    let hasValidDefault =
        AudioObjectGetPropertyData(system, &fAddr, 0, nil, &fSize, &defaultDev) == noErr &&
        defaultDev != kAudioObjectUnknown &&
        DeviceInput.inputFormat(of: defaultDev) != nil

    if hasValidDefault && !isBluetoothDevice(defaultDev) {
        return defaultDev
    }

    var addr = audioAddress(kAudioHardwarePropertyDevices)
    var size: UInt32 = 0
    if AudioObjectGetPropertyDataSize(system, &addr, 0, nil, &size) == noErr {
        var devices = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
        if AudioObjectGetPropertyData(system, &addr, 0, nil, &size, &devices) == noErr,
           let builtIn = devices.first(where: {
               transportType(of: $0) == kAudioDeviceTransportTypeBuiltIn &&
               DeviceInput.inputFormat(of: $0) != nil
           }) {
            return builtIn
        }
    }

    return hasValidDefault ? defaultDev : nil
}

func streamMic() -> Never {
    let input = DeviceInput(label: "arden.aside.mic")
    input.onSamples = { samples in writeMonoInt16(samples) }
    watchStdinForExit { input.stop() }

    guard let device = pickMicDevice(), let format = DeviceInput.inputFormat(of: device) else {
        emitStderr("No microphone input available.")
        exit(2)
    }
    guard input.start(device: device, format: format) else {
        emitStderr("Could not start microphone capture.")
        exit(2)
    }
    RunLoop.current.run()
    exit(0)
}

@available(macOS 14.2, *)
final class SystemAudioTap {
    private var tapID = AudioObjectID(kAudioObjectUnknown)
    private var deviceID = AudioObjectID(kAudioObjectUnknown)
    private let input = DeviceInput(label: "arden.aside.tap")
    private let queue = DispatchQueue(label: "arden.aside.tap.setup")
    private var listening = false

    func start() -> Bool {
        input.onSamples = { samples in writeMonoInt16(samples) }
        let ok = open()
        if ok { listenForOutputChange() }
        return ok
    }

    func close() {
        input.stop()
        if deviceID != kAudioObjectUnknown { AudioHardwareDestroyAggregateDevice(deviceID) }
        if tapID != kAudioObjectUnknown { AudioHardwareDestroyProcessTap(tapID) }
        deviceID = AudioObjectID(kAudioObjectUnknown)
        tapID = AudioObjectID(kAudioObjectUnknown)
    }

    private func ownProcessObject() -> AudioObjectID? {
        var pid = getpid()
        var object = AudioObjectID(kAudioObjectUnknown)
        var size = UInt32(MemoryLayout<AudioObjectID>.size)
        var addr = audioAddress(kAudioHardwarePropertyTranslatePIDToProcessObject)
        let status = AudioObjectGetPropertyData(
            AudioObjectID(kAudioObjectSystemObject), &addr,
            UInt32(MemoryLayout<pid_t>.size), &pid, &size, &object
        )
        return status == noErr && object != kAudioObjectUnknown ? object : nil
    }

    private func open() -> Bool {
        let excluded = ownProcessObject().map { [$0] } ?? []
        let description = CATapDescription(stereoGlobalTapButExcludeProcesses: excluded)
        description.uuid = UUID()
        description.name = "Arden Aside"
        description.isPrivate = true
        description.muteBehavior = .unmuted

        var tap = AudioObjectID(kAudioObjectUnknown)
        let tapStatus = AudioHardwareCreateProcessTap(description, &tap)
        guard tapStatus == noErr else {
            emitStderr("System audio tap failed (\(tapStatus)). Check System Audio Recording permission.")
            return false
        }
        tapID = tap

        var asbd = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        var addr = audioAddress(kAudioTapPropertyFormat)
        guard AudioObjectGetPropertyData(tap, &addr, 0, nil, &size, &asbd) == noErr,
              let format = AVAudioFormat(streamDescription: &asbd) else {
            emitStderr("Could not read system audio tap format.")
            close()
            return false
        }

        let aggregate: [String: Any] = [
            kAudioAggregateDeviceNameKey: "Arden Aside Tap",
            kAudioAggregateDeviceUIDKey: UUID().uuidString,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceIsStackedKey: false,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceTapListKey: [
                [
                    kAudioSubTapUIDKey: description.uuid.uuidString,
                    kAudioSubTapDriftCompensationKey: true
                ]
            ]
        ]

        var device = AudioObjectID(kAudioObjectUnknown)
        let deviceStatus = AudioHardwareCreateAggregateDevice(aggregate as CFDictionary, &device)
        guard deviceStatus == noErr else {
            emitStderr("Could not create system audio aggregate device (\(deviceStatus)).")
            close()
            return false
        }
        deviceID = device

        let ok = input.start(device: device, format: format)
        if !ok {
            emitStderr("Could not start system audio tap reader.")
            close()
        }
        return ok
    }

    private func listenForOutputChange() {
        guard !listening else { return }
        listening = true
        var addr = audioAddress(kAudioHardwarePropertyDefaultOutputDevice)
        AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &addr, queue) { [weak self] _, _ in
            guard let self else { return }
            self.close()
            _ = self.open()
        }
    }
}

func streamSystem() -> Never {
    if #available(macOS 14.2, *) {
        let tap = SystemAudioTap()
        watchStdinForExit { tap.close() }
        guard tap.start() else { exit(3) }
        RunLoop.current.run()
        exit(0)
    } else {
        emitStderr("System audio capture requires macOS 14.2 or newer.")
        exit(3)
    }
}

func requestScreenAccess() -> Never {
    emitJSON(["kind": "screen-access", "granted": CGRequestScreenCaptureAccess()])
    exit(0)
}

let args = Array(CommandLine.arguments.dropFirst())
switch args.first {
case "--watch":
    let chordArg = args.dropFirst().first == "--chord" ? args.dropFirst(2).first : nil
    let chord = chordArg.flatMap(Chord.init(rawValue:)) ?? .optCmd
    watch(chord: chord)
case "--front-window":
    var excludeWindowId: Int? = nil
    var preferPid: pid_t? = nil
    var idx = 1
    while idx < args.count {
        if args[idx] == "--exclude-window-id", idx + 1 < args.count {
            excludeWindowId = Int(args[idx + 1])
            idx += 2
        } else if args[idx] == "--prefer-pid", idx + 1 < args.count {
            preferPid = Int32(args[idx + 1])
            idx += 2
        } else {
            idx += 1
        }
    }
    frontWindow(excludeWindowId: excludeWindowId, preferPid: preferPid)
case "--request-screen-access":
    requestScreenAccess()
case "--detect-media":
    detectMediaActive()
case "--mic":
    streamMic()
case "--system":
    streamSystem()
default:
    emitStderr("Usage: aside-capture --watch [--chord opt-cmd|both-command|ctrl-opt] | --front-window | --request-screen-access | --detect-media | --mic | --system")
    exit(64)
}
