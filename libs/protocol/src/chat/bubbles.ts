import { fromMarkdown } from "mdast-util-from-markdown"

type Root = ReturnType<typeof fromMarkdown>
type TopLevelNode = Root["children"][number]

const FOOTNOTE_DEF = /^ {0,3}\[\^[^\]]+\]:/mu
const ATX_HEADING = /^ {0,3}#{1,6}(?:\s|$)/u
const BLANK_LINE_AFTER = /^\r?\n[ \t]*\r?\n/u
const DISPLAY_MATH_FENCE = /^ {0,3}\$\$[ \t]*$/u
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})[^\n]*$/u

interface Range {
  readonly start: number
  readonly end: number
}

interface BubbleSpan {
  readonly start: number
  readonly end: number
  readonly lastType: TopLevelNode["type"]
  readonly atxHeadingOnly: boolean
}

const stripOuterBlankLines = (text: string): string =>
  text.replace(/^(?:[ \t]*\r?\n)+/u, "").replace(/(?:\r?\n[ \t]*)+$/u, "")

const displayMathRanges = (markdown: string): ReadonlyArray<Range> => {
  const ranges: Array<Range> = []
  let fence: { readonly marker: "`" | "~"; readonly length: number } | null = null
  let mathStart: number | null = null
  let cursor = 0

  while (cursor <= markdown.length) {
    const newlineAt = markdown.indexOf("\n", cursor)
    const lineEnd = newlineAt < 0 ? markdown.length : newlineAt
    const rawLine = markdown.slice(cursor, lineEnd)
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine
    const nextCursor = newlineAt < 0 ? markdown.length + 1 : newlineAt + 1

    if (fence !== null) {
      const trimmed = line.replace(/^ {0,3}/u, "").trimEnd()
      if (trimmed.length >= fence.length && [...trimmed].every((char) => char === fence?.marker)) {
        fence = null
      }
      cursor = nextCursor
      continue
    }

    if (mathStart === null) {
      const openMatch = FENCE_OPEN.exec(line)
      const token = openMatch?.[1]
      if (openMatch !== null && token !== undefined) {
        const marker = token.startsWith("~") ? "~" : "`"
        if (marker === "~" || !line.slice(openMatch.index + token.length).includes("`")) {
          fence = { marker, length: token.length }
          cursor = nextCursor
          continue
        }
      }
    }

    if (DISPLAY_MATH_FENCE.test(line)) {
      if (mathStart === null) {
        mathStart = cursor
      } else {
        ranges.push({ start: mathStart, end: lineEnd })
        mathStart = null
      }
    }
    cursor = nextCursor
  }

  if (mathStart !== null) {
    ranges.push({ start: mathStart, end: markdown.length })
  }
  return ranges
}

const overlappingMathRange = (
  ranges: ReadonlyArray<Range>,
  start: number,
  end: number
): Range | undefined => ranges.find((range) => start < range.end && end > range.start)

const bubbleSpans = (markdown: string): ReadonlyArray<BubbleSpan> => {
  if (markdown.trim().length === 0) return []
  if (FOOTNOTE_DEF.test(markdown)) {
    return [{ start: 0, end: markdown.length, lastType: "paragraph", atxHeadingOnly: false }]
  }
  const children = fromMarkdown(markdown).children
  if (children.length === 0) return []
  if (children.some((node) => node.type === "definition")) {
    return [{ start: 0, end: markdown.length, lastType: "paragraph", atxHeadingOnly: false }]
  }

  const mathRanges = displayMathRanges(markdown)
  const spans: Array<BubbleSpan> = []
  for (const node of children) {
    const rawStart = node.position?.start.offset
    const rawEnd = node.position?.end.offset
    if (rawStart === undefined || rawEnd === undefined) continue
    const math = overlappingMathRange(mathRanges, rawStart, rawEnd)
    const start = math === undefined ? rawStart : Math.min(rawStart, math.start)
    const end = math === undefined ? rawEnd : Math.max(rawEnd, math.end)
    const isAtx =
      math === undefined &&
      node.type === "heading" &&
      ATX_HEADING.test(markdown.slice(rawStart, rawEnd))
    const previous = spans.at(-1)
    if (previous !== undefined && (previous.atxHeadingOnly || start < previous.end)) {
      spans[spans.length - 1] = {
        start: previous.start,
        end: Math.max(previous.end, end),
        lastType: math === undefined ? node.type : "code",
        atxHeadingOnly: isAtx && previous.atxHeadingOnly
      }
      continue
    }
    spans.push({
      start,
      end,
      lastType: math === undefined ? node.type : "code",
      atxHeadingOnly: isAtx
    })
  }
  return spans
}

export const splitMarkdownBubbles = (markdown: string): ReadonlyArray<string> => {
  const spans = bubbleSpans(markdown)
  if (spans.length === 0) return []
  if (spans.length === 1) {
    const cleaned = stripOuterBlankLines(markdown)
    return cleaned.trim().length > 0 ? [cleaned] : []
  }
  return spans
    .map((span) => stripOuterBlankLines(markdown.slice(span.start, span.end)))
    .filter((block) => block.trim().length > 0)
}

const isSelfTerminating = (type: TopLevelNode["type"]): boolean =>
  type === "paragraph" || type === "code" || type === "thematicBreak"

export const splitReadyMarkdownBubbles = (
  markdown: string
): { readonly ready: ReadonlyArray<string>; readonly remainder: string } => {
  const lastNewline = markdown.lastIndexOf("\n")
  if (lastNewline < 0) return { ready: [], remainder: markdown }
  const committed = markdown.slice(0, lastNewline + 1)
  const trailingPartial = markdown.slice(lastNewline + 1)

  const spans = bubbleSpans(committed)
  if (spans.length === 0) return { ready: [], remainder: markdown }

  if (spans.length >= 2) {
    const ready: Array<string> = []
    let cursor = 0
    for (let index = 0; index < spans.length - 1; index++) {
      const next = spans[index + 1]
      if (next === undefined) break
      ready.push(committed.slice(cursor, next.start))
      cursor = next.start
    }
    const tail = spans[spans.length - 1]
    if (
      tail !== undefined &&
      isSelfTerminating(tail.lastType) &&
      BLANK_LINE_AFTER.test(committed.slice(tail.end))
    ) {
      ready.push(committed.slice(cursor))
      return { ready, remainder: trailingPartial }
    }
    return { ready, remainder: committed.slice(cursor) + trailingPartial }
  }

  const only = spans[0]
  if (
    only !== undefined &&
    isSelfTerminating(only.lastType) &&
    BLANK_LINE_AFTER.test(committed.slice(only.end))
  ) {
    return { ready: [committed], remainder: trailingPartial }
  }
  return { ready: [], remainder: markdown }
}
