import AppKit
import CoreGraphics

// Window-server tracking reference: PermissionFlow (MIT), notice in
// electron/permission-helper/PermissionFlow-LICENSE.
let deadline = Date().addingTimeInterval(120)
var sawSettings = false
func emit(_ value: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: value) else { return }
    FileHandle.standardOutput.write(data + Data([10]))
}
func sample() {
    guard Date() < deadline else { exit(0) }
    guard let app = NSRunningApplication.runningApplications(
        withBundleIdentifier: "com.apple.systempreferences"
    ).first else {
        emit(["kind": sawSettings ? "closed" : "waiting"])
        if sawSettings { exit(0) }
        return
    }
    sawSettings = true
    guard let windows = CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID
    ) as? [[String: Any]] else { emit(["kind": "unavailable"]); return }
    let frames = windows.compactMap { window -> CGRect? in
        guard window[kCGWindowOwnerPID as String] as? pid_t == app.processIdentifier,
              window[kCGWindowLayer as String] as? Int == 0,
              let bounds = window[kCGWindowBounds as String] as? NSDictionary,
              let frame = CGRect(dictionaryRepresentation: bounds),
              frame.width > 320, frame.height > 240 else { return nil }
        return frame
    }
    guard let frame = frames.max(by: { $0.width * $0.height < $1.width * $1.height }) else {
        emit(["kind": "unavailable"])
        return
    }
    emit(["kind": "frame", "x": frame.minX, "y": frame.minY,
          "width": frame.width, "height": frame.height])
}
sample()
let timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { _ in sample() }
RunLoop.main.run()
