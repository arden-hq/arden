const BUBBLE_BREAK_LINE = /^ {0,3}<bubble\s*\/?>[ \t]*$/iu
const BUBBLE_BREAK_HINT = /<bubble/iu
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})[^\n]*$/u

interface BreakSpan {
  readonly start: number
  readonly end: number
}

const stripOuterBlankLines = (text: string): string =>
  text.replace(/^(?:[ \t]*\r?\n)+/u, "").replace(/(?:\r?\n[ \t]*)+$/u, "")

const findBubbleBreaks = (markdown: string): ReadonlyArray<BreakSpan> => {
  if (!BUBBLE_BREAK_HINT.test(markdown)) return []
  const breaks: Array<BreakSpan> = []
  let fence: { readonly marker: "`" | "~"; readonly length: number } | null = null
  let cursor = 0

  while (cursor < markdown.length) {
    const newlineAt = markdown.indexOf("\n", cursor)
    const lineEnd = newlineAt < 0 ? markdown.length : newlineAt
    const rawLine = markdown.slice(cursor, lineEnd)
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine
    const nextCursor = newlineAt < 0 ? markdown.length : newlineAt + 1

    if (fence !== null) {
      const trimmed = line.replace(/^ {0,3}/u, "").trimEnd()
      if (trimmed.length >= fence.length && [...trimmed].every((char) => char === fence?.marker)) {
        fence = null
      }
      cursor = nextCursor
      continue
    }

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

    if (BUBBLE_BREAK_LINE.test(line)) {
      breaks.push({ start: cursor, end: nextCursor })
    }
    cursor = nextCursor
  }

  return breaks
}

export const splitMarkdownBubbles = (markdown: string): ReadonlyArray<string> => {
  if (markdown.trim().length === 0) return []
  const breaks = findBubbleBreaks(markdown)
  if (breaks.length === 0) {
    const cleaned = stripOuterBlankLines(markdown)
    return cleaned.trim().length > 0 ? [cleaned] : []
  }

  const bubbles: Array<string> = []
  let cursor = 0
  for (const span of breaks) {
    const segment = stripOuterBlankLines(markdown.slice(cursor, span.start))
    if (segment.trim().length > 0) bubbles.push(segment)
    cursor = span.end
  }
  const tail = stripOuterBlankLines(markdown.slice(cursor))
  if (tail.trim().length > 0) bubbles.push(tail)
  return bubbles
}

export const stripBubbleBreaks = (text: string): string => {
  const breaks = findBubbleBreaks(text)
  if (breaks.length === 0) return text
  return splitMarkdownBubbles(text).join("\n\n")
}

export const splitReadyMarkdownBubbles = (
  markdown: string
): { readonly ready: ReadonlyArray<string>; readonly remainder: string } => {
  const lastNewline = markdown.lastIndexOf("\n")
  if (lastNewline < 0) return { ready: [], remainder: markdown }
  const committed = markdown.slice(0, lastNewline + 1)
  const trailingPartial = markdown.slice(lastNewline + 1)

  const breaks = findBubbleBreaks(committed)
  if (breaks.length === 0) return { ready: [], remainder: markdown }

  const ready: Array<string> = []
  let chunkStart = 0
  let contentStart = 0
  for (const span of breaks) {
    if (committed.slice(contentStart, span.start).trim().length > 0) {
      ready.push(committed.slice(chunkStart, span.end))
      chunkStart = span.end
    }
    contentStart = span.end
  }

  if (ready.length === 0) return { ready: [], remainder: markdown }
  return { ready, remainder: committed.slice(chunkStart) + trailingPartial }
}
