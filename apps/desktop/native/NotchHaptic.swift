import AppKit

// One trackpad tick for each "tick" line on stdin, for the notch opening under the owner's
// pointer (electron/notch-window.cjs). It stays running so a tick costs one pipe write, and
// it ends when stdin closes, which is when Arden quits or the notch is switched off.
while let line = readLine() {
    if line == "tick" {
        NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
    }
}
