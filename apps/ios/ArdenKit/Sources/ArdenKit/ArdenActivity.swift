#if canImport(ActivityKit) && os(iOS)
import ActivityKit
import Foundation

public struct ArdenActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable, Sendable {
        public var needsYou: Int
        public var working: Int
        public var line: String

        public init(needsYou: Int, working: Int, line: String) {
            self.needsYou = needsYou
            self.working = working
            self.line = line
        }
    }

    public var macName: String

    public init(macName: String) {
        self.macName = macName
    }
}
#endif
