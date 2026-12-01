import AppKit

while let line = readLine() {
    let pattern: NSHapticFeedbackManager.FeedbackPattern?
    switch line {
    case "tick", "alignment":
        pattern = .alignment
    case "levelChange":
        pattern = .levelChange
    case "generic":
        pattern = .generic
    default:
        pattern = nil
    }
    if let pattern {
        NSHapticFeedbackManager.defaultPerformer.perform(pattern, performanceTime: .now)
    }
}
