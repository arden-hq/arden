import SwiftUI

enum Space {
    static let line: CGFloat = 4
    static let block: CGFloat = 16
    static let turn: CGFloat = 24
    static let replyToTurn: CGFloat = 36
}

enum TurnRole {
    case opener
    case continuation

    static func gap(before role: TurnRole, after previous: TurnRole?) -> CGFloat {
        guard previous != nil else { return 0 }
        return role == .opener ? Space.replyToTurn : Space.turn
    }
}

extension View {
    func hidesRowSeparators() -> some View { listRowSeparator(.hidden) }

    func scrollFade() -> some View { modifier(ScrollFade()) }
}

private struct ScrollFade: ViewModifier {
    private static let top: CGFloat = 28
    private static let bottom: CGFloat = 48
    fileprivate static var barHeight: CGFloat {
        let window = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first?.keyWindow
        return (window?.safeAreaInsets.top ?? 0) + 44
    }

    private struct Edges: Equatable {
        var insetTop: CGFloat = 0
        var insetBottom: CGFloat = 0
        var above: CGFloat = 0
        var below: CGFloat = 0

        var hasLargeTitle: Bool { insetTop > ScrollFade.barHeight + 30 }
    }

    @State private var edges = Edges()

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: Edges.self) { geometry in
                let inset = geometry.contentInsets
                let scrolled = geometry.contentOffset.y + inset.top
                let rest = geometry.contentSize.height - (geometry.visibleRect.maxY - inset.bottom)
                return Edges(insetTop: inset.top, insetBottom: inset.bottom, above: max(0, scrolled), below: max(0, rest))
            } action: { _, new in edges = new }
            .scrollEdgeEffectHidden(true, for: .all)
            .mask {
                VStack(spacing: 0) {
                    Color.clear.frame(height: edges.hasLargeTitle ? Self.barHeight : edges.insetTop)
                    LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom)
                        .frame(height: min(Self.top, edges.above))
                    Color.black
                    LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
                        .frame(height: min(Self.bottom, edges.below))
                    Color.clear.frame(height: edges.insetBottom)
                }
                .ignoresSafeArea()
            }
    }
}
