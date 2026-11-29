import AppKit

while let line = readLine() {
    if line == "tick" {
        NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
    }
}
