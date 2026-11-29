import AppKit
import CoreGraphics


func emitLine(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
}

func emitJSON(_ value: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: value) else { return }
    FileHandle.standardOutput.write(data + Data([10]))
}

// Device-dependent bits of NSEvent.modifierFlags (IOKit NX_DEVICE*KEYMASK): they tell the two
// Command keys apart, which NSEvent.ModifierFlags.command cannot.
let leftCommand: UInt = 0x08
let rightCommand: UInt = 0x10

func comboIsDown(_ flags: NSEvent.ModifierFlags) -> Bool {
    let raw = flags.rawValue
    let others: NSEvent.ModifierFlags = [.control, .option, .function]
    return flags.contains(.shift) && flags.intersection(others).isEmpty
        && raw & leftCommand != 0 && raw & rightCommand != 0
}

func watch() -> Never {
    DispatchQueue.global(qos: .utility).async {
        while !FileHandle.standardInput.availableData.isEmpty {}
        exit(0)
    }
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    var down = false
    let monitor = NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged) { event in
        let now = comboIsDown(event.modifierFlags)
        if now == down { return }
        down = now
        emitLine(now ? "down" : "up")
    }
    if monitor == nil {
        emitLine("unavailable")
        exit(1)
    }
    emitLine("ready")
    app.run()
    exit(0)
}

func pictureable(_ window: [String: Any]) -> (id: Int, pid: pid_t, frame: CGRect)? {
    guard window[kCGWindowLayer as String] as? Int == 0,
          let id = window[kCGWindowNumber as String] as? Int,
          let pid = window[kCGWindowOwnerPID as String] as? pid_t,
          let bounds = window[kCGWindowBounds as String] as? NSDictionary,
          let frame = CGRect(dictionaryRepresentation: bounds),
          frame.width >= 80, frame.height >= 60 else { return nil }
    return (id, pid, frame)
}

func frontWindow() -> Never {
    let front = NSWorkspace.shared.frontmostApplication
    let windows = CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID
    ) as? [[String: Any]] ?? []
    let candidates = windows.compactMap(pictureable)
    let pick = candidates.first { $0.pid == front?.processIdentifier } ?? candidates.first
    guard let pick else {
        emitJSON(["kind": "none"])
        exit(0)
    }
    let owner = pick.pid == front?.processIdentifier
        ? front : NSRunningApplication(processIdentifier: pick.pid)
    emitJSON([
        "kind": "window", "windowId": pick.id, "pid": Int(pick.pid),
        "appName": owner?.localizedName ?? "", "bundleId": owner?.bundleIdentifier ?? "",
        "x": pick.frame.minX, "y": pick.frame.minY,
        "width": pick.frame.width, "height": pick.frame.height
    ])
    exit(0)
}

// Shows the system prompt only while the answer is undecided; after that it returns at once.
func requestScreenAccess() -> Never {
    emitJSON(["kind": "screen-access", "granted": CGRequestScreenCaptureAccess()])
    exit(0)
}

switch CommandLine.arguments.dropFirst().first {
case "--watch": watch()
case "--front-window": frontWindow()
case "--request-screen-access": requestScreenAccess()
default:
    FileHandle.standardError.write(Data(
        "Usage: hand-capture --watch | --front-window | --request-screen-access\n".utf8))
    exit(64)
}
