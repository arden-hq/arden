import ArdenKit
import SwiftUI

enum LinkIcon {
    static func symbol(for url: URL) -> String {
        guard url.scheme == "arden" else { return "globe" }
        switch url.host() {
        case "session": return "bubble.left"
        case "space": return "bubble.left.and.bubble.right"
        default: return "arrow.up.right"
        }
    }
}

extension Text {
    init(linked attributed: AttributedString) {
        var result = Text("")
        var previous: URL?
        for run in attributed.runs {
            let piece = Text(AttributedString(attributed[run.range]))
            if let url = run.link, url != previous {
                let icon = Text(Image(systemName: LinkIcon.symbol(for: url)))
                    .font(.footnote)
                    .foregroundStyle(Palette.accent)
                result = Text("\(result)\(icon)\u{2060}\u{00A0}\(piece)")
            } else {
                result = Text("\(result)\(piece)")
            }
            previous = run.link
        }
        self = result
    }
}

extension View {
    func ardenLinks(_ path: Binding<[Destination]>) -> some View {
        environment(\.openURL, OpenURLAction { url in
            guard let destination = Destination(url: url) else { return .systemAction }
            path.wrappedValue.append(destination)
            return .handled
        })
    }
}
