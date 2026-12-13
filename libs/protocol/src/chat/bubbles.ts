const LEGACY_BREAK_LINE = /^ {0,3}<bubble\s*\/?>[ \t]*$/iu
const LEGACY_BREAK_HINT = /<bubble/iu
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})[^\n]*$/u
const DISPLAY_MATH_FENCE = /^ {0,3}\$\$[ \t]*$/u
const ATX_HEADING = /^ {0,3}#{1,6}(?:[ \t]+|$)/u
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+/u
const TABLE_ROW = /^ {0,3}\|/u
const BLOCKQUOTE = /^ {0,3}>/u
const HORIZONTAL_RULE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/u
const SALUTATION = /^ {0,3}(?:hi|hey|hello|dear)\b[^.!?\n]{0,60},[ \t]*$/iu
const SUBJECT_LINE = /^ {0,3}(?:\*\*)?subject(?:\*\*)?:[ \t]/iu
const LEGACY_BREAK_PREFIX = /^ {0,3}<(?:b(?:u(?:b(?:b(?:l(?:e(?:\s*\/?>?)?)?)?)?)?)?)?[ \t]*$/iu
const AMBIGUOUS_START =
  /^ {0,3}(?:#{1,6}|[-*+]|\d{1,9}[.)]?|`{1,2}|~{1,2}|\$\$?[ \t]*|(?:-[ \t]*){1,2}|(?:\*[ \t]*){1,2}|(?:_[ \t]*){1,2})$/u

const MAX_AUTO_BREAKS = 2

export interface BubbleSplitState {
  readonly started: boolean
  readonly locked: boolean
  readonly autoBreaks: number
}

export const INITIAL_BUBBLE_SPLIT_STATE: BubbleSplitState = {
  started: false,
  locked: false,
  autoBreaks: 0
}

interface BreakPoint {
  readonly contentEnd: number
  readonly nextStart: number
  readonly stripLegacy: boolean
  readonly lockedAtBreak: boolean
}

const stripOuterBlankLines = (text: string): string =>
  text.replace(/^(?:[ \t]*\r?\n)+/u, "").replace(/(?:\r?\n[ \t]*)+$/u, "")

const opensFence = (
  line: string
): { readonly marker: "`" | "~"; readonly length: number } | null => {
  const match = FENCE_OPEN.exec(line)
  const token = match?.[1]
  if (match === null || token === undefined) return null
  const marker = token.startsWith("~") ? "~" : "`"
  if (marker === "`" && line.slice(match.index + token.length).includes("`")) return null
  return { marker, length: token.length }
}

const closesFence = (
  line: string,
  fence: { readonly marker: "`" | "~"; readonly length: number }
): boolean => {
  const trimmed = line.replace(/^ {0,3}/u, "").trimEnd()
  return trimmed.length >= fence.length && [...trimmed].every((char) => char === fence.marker)
}

const isAmbiguousPartialLine = (line: string): boolean =>
  LEGACY_BREAK_PREFIX.test(line) || AMBIGUOUS_START.test(line)

const isDocumentOpener = (line: string): boolean =>
  ATX_HEADING.test(line) || SALUTATION.test(line) || SUBJECT_LINE.test(line)

const attachesToPrevious = (line: string): boolean =>
  ATX_HEADING.test(line) ||
  LIST_ITEM.test(line) ||
  TABLE_ROW.test(line) ||
  BLOCKQUOTE.test(line) ||
  HORIZONTAL_RULE.test(line) ||
  DISPLAY_MATH_FENCE.test(line) ||
  opensFence(line) !== null

const scanBreaks = (
  markdown: string,
  options: { readonly streaming: boolean; readonly initialState: BubbleSplitState }
): {
  readonly breaks: ReadonlyArray<BreakPoint>
  readonly state: BubbleSplitState
} => {
  const breaks: Array<BreakPoint> = []
  let fence: { readonly marker: "`" | "~"; readonly length: number } | null = null
  let inMath = false
  let started = options.initialState.started
  let locked = options.initialState.locked
  let autoBreaks = options.initialState.autoBreaks
  let hasContentInCurrent = false
  let lastLineEndsWithColon = false
  let gapStart: number | null = null
  let cursor = 0

  while (cursor < markdown.length) {
    const newlineAt = markdown.indexOf("\n", cursor)
    const hasNewline = newlineAt >= 0
    const lineEnd = hasNewline ? newlineAt : markdown.length
    const rawLine = markdown.slice(cursor, lineEnd)
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine
    const nextCursor = hasNewline ? newlineAt + 1 : markdown.length

    if (fence !== null) {
      if ((hasNewline || !options.streaming) && closesFence(line, fence)) {
        fence = null
        lastLineEndsWithColon = false
      }
      cursor = nextCursor
      continue
    }

    if (inMath) {
      if ((hasNewline || !options.streaming) && DISPLAY_MATH_FENCE.test(line)) {
        inMath = false
        lastLineEndsWithColon = false
      }
      cursor = nextCursor
      continue
    }

    if (line.trim().length === 0) {
      if (hasContentInCurrent && gapStart === null) gapStart = cursor
      cursor = nextCursor
      continue
    }

    if (options.streaming && !hasNewline && isAmbiguousPartialLine(line)) {
      break
    }

    if (LEGACY_BREAK_LINE.test(line)) {
      if (options.streaming && !hasNewline) break
      if (hasContentInCurrent) {
        breaks.push({
          contentEnd: gapStart ?? cursor,
          nextStart: nextCursor,
          stripLegacy: true,
          lockedAtBreak: locked
        })
        hasContentInCurrent = false
        lastLineEndsWithColon = false
      } else {
        breaks.push({
          contentEnd: cursor,
          nextStart: nextCursor,
          stripLegacy: true,
          lockedAtBreak: locked
        })
      }
      gapStart = null
      cursor = nextCursor
      continue
    }

    if (gapStart !== null && hasContentInCurrent) {
      if (ATX_HEADING.test(line)) locked = true
      const shouldSplit =
        !locked &&
        autoBreaks < MAX_AUTO_BREAKS &&
        !lastLineEndsWithColon &&
        !attachesToPrevious(line)
      if (shouldSplit) {
        breaks.push({
          contentEnd: gapStart,
          nextStart: cursor,
          stripLegacy: false,
          lockedAtBreak: locked
        })
        autoBreaks += 1
        hasContentInCurrent = false
        lastLineEndsWithColon = false
      }
      gapStart = null
    }

    if (!started) {
      started = true
      if (isDocumentOpener(line)) locked = true
    } else if (ATX_HEADING.test(line)) {
      locked = true
    }

    hasContentInCurrent = true

    const openedFence = opensFence(line)
    if (openedFence !== null) {
      fence = openedFence
      lastLineEndsWithColon = false
    } else if (DISPLAY_MATH_FENCE.test(line)) {
      inMath = true
      lastLineEndsWithColon = false
    } else {
      lastLineEndsWithColon = line.trimEnd().endsWith(":")
    }

    cursor = nextCursor
  }

  return {
    breaks,
    state: { started, locked, autoBreaks }
  }
}

const findLegacyBreaks = (
  markdown: string
): ReadonlyArray<{ readonly start: number; readonly end: number }> => {
  if (!LEGACY_BREAK_HINT.test(markdown)) return []
  const breaks: Array<{ readonly start: number; readonly end: number }> = []
  let fence: { readonly marker: "`" | "~"; readonly length: number } | null = null
  let inMath = false
  let cursor = 0

  while (cursor < markdown.length) {
    const newlineAt = markdown.indexOf("\n", cursor)
    const lineEnd = newlineAt < 0 ? markdown.length : newlineAt
    const rawLine = markdown.slice(cursor, lineEnd)
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine
    const nextCursor = newlineAt < 0 ? markdown.length : newlineAt + 1

    if (fence !== null) {
      if (closesFence(line, fence)) fence = null
      cursor = nextCursor
      continue
    }
    if (inMath) {
      if (DISPLAY_MATH_FENCE.test(line)) inMath = false
      cursor = nextCursor
      continue
    }
    const openedFence = opensFence(line)
    if (openedFence !== null) {
      fence = openedFence
      cursor = nextCursor
      continue
    }
    if (DISPLAY_MATH_FENCE.test(line)) {
      inMath = true
      cursor = nextCursor
      continue
    }
    if (LEGACY_BREAK_LINE.test(line)) {
      breaks.push({ start: cursor, end: nextCursor })
    }
    cursor = nextCursor
  }

  return breaks
}

export const splitMarkdownBubbles = (markdown: string): ReadonlyArray<string> => {
  if (markdown.trim().length === 0) return []
  const { breaks } = scanBreaks(markdown, {
    streaming: false,
    initialState: INITIAL_BUBBLE_SPLIT_STATE
  })
  if (breaks.length === 0) {
    const cleaned = stripOuterBlankLines(markdown)
    return cleaned.trim().length > 0 ? [cleaned] : []
  }

  const bubbles: Array<string> = []
  let cursor = 0
  for (const point of breaks) {
    const segment = stripOuterBlankLines(markdown.slice(cursor, point.contentEnd))
    if (segment.trim().length > 0) bubbles.push(segment)
    cursor = point.nextStart
  }
  const tail = stripOuterBlankLines(markdown.slice(cursor))
  if (tail.trim().length > 0) bubbles.push(tail)
  return bubbles
}

export const stripBubbleBreaks = (text: string): string => {
  const breaks = findLegacyBreaks(text)
  if (breaks.length === 0) return text
  const segments: Array<string> = []
  let cursor = 0
  for (const span of breaks) {
    const segment = stripOuterBlankLines(text.slice(cursor, span.start))
    if (segment.trim().length > 0) segments.push(segment)
    cursor = span.end
  }
  const tail = stripOuterBlankLines(text.slice(cursor))
  if (tail.trim().length > 0) segments.push(tail)
  return segments.join("\n\n")
}

export const splitReadyMarkdownBubbles = (
  markdown: string,
  initialState: BubbleSplitState = INITIAL_BUBBLE_SPLIT_STATE
): {
  readonly ready: ReadonlyArray<string>
  readonly remainder: string
  readonly state: BubbleSplitState
} => {
  if (!markdown.includes("\n")) {
    return { ready: [], remainder: markdown, state: initialState }
  }
  const { breaks } = scanBreaks(markdown, { streaming: true, initialState })
  if (breaks.length === 0) {
    return { ready: [], remainder: markdown, state: initialState }
  }

  const ready: Array<string> = []
  let chunkStart = 0
  let contentStart = 0
  let emittedAutoBreaks = initialState.autoBreaks
  let emittedStarted = initialState.started
  let emittedLocked = initialState.locked
  for (const point of breaks) {
    if (markdown.slice(contentStart, point.contentEnd).trim().length > 0) {
      ready.push(markdown.slice(chunkStart, point.nextStart))
      chunkStart = point.nextStart
      emittedStarted = true
      emittedLocked = point.lockedAtBreak
      if (!point.stripLegacy) emittedAutoBreaks += 1
    }
    contentStart = point.nextStart
  }
  if (ready.length === 0) {
    return { ready: [], remainder: markdown, state: initialState }
  }
  return {
    ready,
    remainder: markdown.slice(chunkStart),
    state: {
      started: emittedStarted,
      locked: emittedLocked,
      autoBreaks: emittedAutoBreaks
    }
  }
}
