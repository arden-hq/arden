import SwiftUI

struct MarkdownText: View {
    let source: String

    var body: some View {
        MarkdownBlocksView(nodes: MarkdownBlocks.parse(source), depth: 0)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct MarkdownNode: Identifiable {
    let id: Int
    let kind: PresentationIntent.Kind?
    var children: [MarkdownNode] = []
    var text = AttributedString()
}

enum MarkdownBlocks {
    private static let cache = NSCache<NSString, Box>()

    private final class Box {
        let nodes: [MarkdownNode]
        init(_ nodes: [MarkdownNode]) { self.nodes = nodes }
    }

    static func parse(_ source: String) -> [MarkdownNode] {
        if let hit = cache.object(forKey: source as NSString) { return hit.nodes }
        let nodes = build(source)
        cache.setObject(Box(nodes), forKey: source as NSString)
        return nodes
    }

    private static func build(_ source: String) -> [MarkdownNode] {
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .full,
            failurePolicy: .returnPartiallyParsedIfPossible
        )
        guard let parsed = try? AttributedString(markdown: source, options: options) else {
            return [MarkdownNode(id: 0, kind: .paragraph, text: AttributedString(source))]
        }
        var root = MarkdownNode(id: -1, kind: nil)
        for run in parsed.runs {
            let path = (run.presentationIntent?.components ?? []).reversed().map { ($0.identity, $0.kind) }
            insert(styled(AttributedString(parsed[run.range])), along: path[...], into: &root)
        }
        return root.children
    }

    private static func insert(_ text: AttributedString, along path: ArraySlice<(Int, PresentationIntent.Kind)>, into node: inout MarkdownNode) {
        guard let (identity, kind) = path.first else {
            node.text.append(text)
            return
        }
        if node.children.last?.id != identity {
            node.children.append(MarkdownNode(id: identity, kind: kind))
        }
        insert(text, along: path.dropFirst(), into: &node.children[node.children.count - 1])
    }

    private static func styled(_ text: AttributedString) -> AttributedString {
        var text = text
        for run in text.runs {
            if run.inlinePresentationIntent?.contains(.code) == true {
                text[run.range].swiftUI.font = .system(.subheadline, design: .monospaced)
                text[run.range].swiftUI.backgroundColor = Palette.tint8
            }
            if run.link != nil {
                text[run.range].swiftUI.foregroundColor = Palette.accent
            }
        }
        return text
    }

    static func inline(_ text: String) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(text)
    }

    static func isMacOnly(_ language: String?) -> Bool {
        guard let language = language?.lowercased() else { return false }
        return language.hasPrefix("arden:") || language == "mermaid" || language == "math"
    }
}

private struct MarkdownBlocksView: View {
    let nodes: [MarkdownNode]
    let depth: Int

    var body: some View {
        VStack(alignment: .leading, spacing: depth == 0 ? 12 : 6) {
            ForEach(nodes) { node in
                MarkdownBlockView(node: node, depth: depth)
            }
        }
    }
}

private struct MarkdownBlockView: View {
    let node: MarkdownNode
    let depth: Int

    var body: some View {
        switch node.kind {
        case .header(let level):
            Text(linked: trimmed)
                .font(Self.headingFont(level))
                .foregroundStyle(Palette.ink)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, depth == 0 ? 4 : 0)
        case .orderedList, .unorderedList:
            MarkdownList(node: node, depth: depth)
        case .blockQuote:
            MarkdownBlocksView(nodes: node.children, depth: depth + 1)
                .foregroundStyle(Palette.inkSoft)
                .padding(.leading, 12)
                .overlay(alignment: .leading) { Rectangle().fill(Palette.line).frame(width: 2) }
        case .codeBlock(let language):
            if MarkdownBlocks.isMacOnly(language) {
                MacOnlyBlock()
            } else {
                CodeBlock(code: String(trimmed.characters))
            }
        case .thematicBreak:
            Rectangle().fill(Palette.line).frame(height: 1).padding(.vertical, 4)
        case .table(let columns):
            MarkdownTable(node: node, columns: columns)
        case .paragraph, .none:
            if node.children.isEmpty {
                Text(linked: trimmed)
                    .foregroundStyle(Palette.ink)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            } else {
                MarkdownBlocksView(nodes: node.children, depth: depth)
            }
        default:
            MarkdownBlocksView(nodes: node.children, depth: depth)
        }
    }

    private var trimmed: AttributedString { MarkdownList.trimmingTrailingNewlines(node.text) }

    private static func headingFont(_ level: Int) -> Font {
        switch level {
        case 1: .title3.weight(.semibold)
        case 2: .headline
        default: .subheadline.weight(.semibold)
        }
    }
}

private struct MarkdownList: View {
    let node: MarkdownNode
    let depth: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(node.children) { item in
                let task = Self.task(item)
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    marker(item, task: task)
                        .frame(minWidth: 14, alignment: .trailing)
                    MarkdownBlocksView(nodes: task?.item.children ?? item.children, depth: depth + 1)
                }
            }
        }
        .foregroundStyle(Palette.ink)
    }

    @ViewBuilder private func marker(_ item: MarkdownNode, task: (done: Bool, item: MarkdownNode)?) -> some View {
        if let task {
            Image(systemName: task.done ? "checkmark.square.fill" : "square")
                .font(.footnote)
                .foregroundStyle(task.done ? Palette.inkSoft : Palette.muted)
        } else if case .orderedList = node.kind, case .listItem(let ordinal) = item.kind {
            Text("\(ordinal).").monospacedDigit().foregroundStyle(Palette.muted)
        } else {
            Text(depth == 0 ? "•" : "◦").foregroundStyle(Palette.muted)
        }
    }

    private static func task(_ item: MarkdownNode) -> (done: Bool, item: MarkdownNode)? {
        guard var first = item.children.first, first.children.isEmpty else { return nil }
        let text = String(first.text.characters)
        let done: Bool
        if text.hasPrefix("[ ] ") { done = false } else if text.hasPrefix("[x] ") || text.hasPrefix("[X] ") { done = true } else { return nil }
        first.text.removeSubrange(first.text.startIndex..<first.text.index(first.text.startIndex, offsetByCharacters: 4))
        var item = item
        item.children[0] = first
        return (done, item)
    }

    static func trimmingTrailingNewlines(_ text: AttributedString) -> AttributedString {
        var text = text
        while let last = text.characters.last, last.isNewline {
            text.removeSubrange(text.index(beforeCharacter: text.endIndex)..<text.endIndex)
        }
        return text
    }
}

private struct MarkdownTable: View {
    let node: MarkdownNode
    let columns: [PresentationIntent.TableColumn]

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            TableLayout(maxColumnWidth: 240) {
                ForEach(Array(node.children.enumerated()), id: \.element.id) { rowIndex, row in
                    let header = { if case .tableHeaderRow = row.kind { true } else { false } }()
                    ForEach(Array(row.children.enumerated()), id: \.element.id) { columnIndex, cell in
                        Text(linked: MarkdownList.trimmingTrailingNewlines(cell.text))
                            .font(.subheadline.weight(header ? .semibold : .regular))
                            .foregroundStyle(header ? Palette.ink : Palette.inkSoft)
                            .multilineTextAlignment(textAlignment(columnIndex))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 7)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: alignment(columnIndex))
                            .background(header ? Palette.tint5 : .clear)
                            .overlay(alignment: .bottom) {
                                if rowIndex < node.children.count - 1 {
                                    Rectangle().fill(Palette.line).frame(height: 1)
                                }
                            }
                            .layoutValue(key: TableCell.self, value: TableCell.Position(row: rowIndex, column: columnIndex))
                    }
                }
            }
            .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(Palette.line, lineWidth: 1) }
            .clipShape(.rect(cornerRadius: 10))
        }
    }

    private func alignment(_ column: Int) -> Alignment {
        switch columnAlignment(column) {
        case .center: .top
        case .right: .topTrailing
        default: .topLeading
        }
    }

    private func textAlignment(_ column: Int) -> TextAlignment {
        switch columnAlignment(column) {
        case .center: .center
        case .right: .trailing
        default: .leading
        }
    }

    private func columnAlignment(_ column: Int) -> PresentationIntent.TableColumn.Alignment? {
        column < columns.count ? columns[column].alignment : nil
    }
}

private nonisolated struct TableCell: LayoutValueKey {
    struct Position: Equatable { let row: Int; let column: Int }
    static let defaultValue = Position(row: 0, column: 0)
}

private struct TableLayout: Layout {
    let maxColumnWidth: CGFloat

    struct Measure {
        var widths: [CGFloat]
        var heights: [CGFloat]
    }

    func makeCache(subviews: Subviews) -> Measure? { nil }

    private func measure(_ subviews: Subviews, cache: inout Measure?) -> Measure {
        if let cache { return cache }
        let positions = subviews.map { $0[TableCell.self] }
        let columns = (positions.map(\.column).max() ?? -1) + 1
        let rows = (positions.map(\.row).max() ?? -1) + 1
        var widths = Array(repeating: CGFloat(0), count: columns)
        for (subview, position) in zip(subviews, positions) {
            let ideal = subview.sizeThatFits(.unspecified).width
            widths[position.column] = max(widths[position.column], min(ideal, maxColumnWidth))
        }
        var heights = Array(repeating: CGFloat(0), count: rows)
        for (subview, position) in zip(subviews, positions) {
            let height = subview.sizeThatFits(ProposedViewSize(width: widths[position.column], height: nil)).height
            heights[position.row] = max(heights[position.row], height)
        }
        let measured = Measure(widths: widths, heights: heights)
        cache = measured
        return measured
    }

    func updateCache(_ cache: inout Measure?, subviews: Subviews) { cache = nil }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Measure?) -> CGSize {
        let measure = measure(subviews, cache: &cache)
        return CGSize(width: measure.widths.reduce(0, +), height: measure.heights.reduce(0, +))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Measure?) {
        let measure = measure(subviews, cache: &cache)
        for subview in subviews {
            let position = subview[TableCell.self]
            let x = bounds.minX + measure.widths[..<position.column].reduce(0, +)
            let y = bounds.minY + measure.heights[..<position.row].reduce(0, +)
            subview.place(
                at: CGPoint(x: x, y: y),
                proposal: ProposedViewSize(width: measure.widths[position.column], height: measure.heights[position.row])
            )
        }
    }
}

private struct CodeBlock: View {
    let code: String

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            Text(code)
                .font(.system(.footnote, design: .monospaced))
                .foregroundStyle(Palette.inkSoft)
                .textSelection(.enabled)
                .padding(12)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.tint8, in: .rect(cornerRadius: 12))
    }
}

private struct MacOnlyBlock: View {
    var body: some View {
        Label("Open on your Mac to see this", systemImage: "laptopcomputer")
            .font(.subheadline)
            .foregroundStyle(Palette.muted)
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.tint8, in: .rect(cornerRadius: 12))
    }
}
