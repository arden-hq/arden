import { Effect, Schema } from "effect"
import vm from "node:vm"

import { errorMessage } from "@arden-hq/std/errors"
import type { ScriptFields } from "../workflows/runtime/contract.js"
import { toolRefusal } from "./tool-failure.js"
import { opt, optInt } from "./tool-kit.js"

const MAX_PATTERN_CHARS = 300
const MAX_CONTEXT_LINES = 50
const MATCH_LIMIT = 50
const LINE_CHARS = 600
const MATCH_BUDGET_MS = 1_000
const IGNORE_CASE_PREFIX = "(?i)"

export const textSelectFields = {
  grep: opt(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_PATTERN_CHARS)).annotate({
      description: `Return only the lines matching this JavaScript regular expression (escape literal . ( ) [ ] ? + * | characters; start with ${IGNORE_CASE_PREFIX} to ignore case) as number|line, with grep_context lines around each match, instead of the full text. At most ${MATCH_LIMIT} matching lines; long lines are cut around the match.`
    })
  ),
  grep_offset: optInt(
    "With grep, resume at this 1-based matching line in the same search. Copy grep_offset from the previous result.",
    1
  ),
  grep_context: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_CONTEXT_LINES })).pipe(
    Schema.withDecodingDefault(Effect.succeed(0)),
    Schema.annotateEncoded({
      description: `With grep: lines before and after each match (0-${MAX_CONTEXT_LINES}). Defaults to 0.`
    })
  )
}

export interface TextSelectOptions {
  readonly grep?: string
  readonly grep_offset?: number
  readonly grep_context: number
}

export interface SourcePassage {
  readonly firstLine: number
  readonly lastLine: number
  readonly text: string
}

export interface TextSelection {
  readonly text: string
  readonly next?: { readonly grep_offset: number }
  readonly rows: ReadonlyArray<SelectedRow>
  readonly passages: ReadonlyArray<SourcePassage>
  readonly matches: number
  readonly lines: number
  readonly truncated: boolean
}

type SelectedRow = {
  readonly line: number
  readonly text: string
  readonly match: boolean
  readonly column: number
  readonly truncated: boolean
}

export const selectionData = (selection: TextSelection): ScriptFields => ({
  matches: selection.matches,
  total_lines: selection.lines,
  has_more: selection.next !== undefined,
  ...(selection.next === undefined ? {} : { next: selection.next })
})

export const selectionFields = (
  selection: TextSelection
): Pick<TextSelection, "rows" | "text" | "truncated"> => ({
  text: selection.rows.map((row) => row.text).join("\n"),
  rows: selection.rows,
  truncated: selection.truncated
})

const invalid = (message: string) => toolRefusal(message, "Invalid grep pattern")

const compile = (pattern: string, ignoreCase: boolean): string => {
  const base = ignoreCase ? "i" : ""
  try {
    new RegExp(pattern, `${base}u`)
    return `${base}u`
  } catch {
    try {
      new RegExp(pattern, base)
      return base
    } catch (cause) {
      throw invalid(
        `grep is not a valid JavaScript regular expression (${errorMessage(cause, "invalid")}); escape literal special characters with a backslash.`
      )
    }
  }
}

const timeoutScript = new vm.Script(`(() => {
  const re = new RegExp(pattern, flags)
  const hits = []
  let count = 0
  let previous = -1
  for (let i = 0; i < lines.length; i += 1) {
    const found = re.exec(lines[i])
    if (found === null) continue
    count += 1
    if (count < offset) previous = i
    else if (hits.length < limit) hits.push({ line: i, position: found.index })
  }
  return { count, hits, previous }
})()`)

const decodeMatches = Schema.decodeUnknownSync(
  Schema.Struct({
    count: Schema.Int,
    hits: Schema.Array(Schema.Struct({ line: Schema.Int, position: Schema.Int })),
    previous: Schema.Int
  })
)

const findMatches = (lines: ReadonlyArray<string>, grep: string, offset: number) => {
  const ignoreCase = grep.startsWith(IGNORE_CASE_PREFIX)
  const pattern = ignoreCase ? grep.slice(IGNORE_CASE_PREFIX.length) : grep
  const flags = compile(pattern, ignoreCase)
  try {
    return decodeMatches(
      timeoutScript.runInNewContext(
        { pattern, flags, lines, limit: MATCH_LIMIT + 1, offset },
        { timeout: MATCH_BUDGET_MS }
      )
    )
  } catch (cause) {
    throw invalid(
      `grep took longer than ${MATCH_BUDGET_MS} ms and was stopped (${errorMessage(cause, "timeout")}); use a simpler pattern without nested repeats.`
    )
  }
}

const snippet = (line: string, position: number): { column: number; text: string } => {
  const center = position - Math.floor(LINE_CHARS / 3)
  let from = Math.max(0, Math.min(center, line.length - LINE_CHARS))
  let to = Math.min(line.length, from + LINE_CHARS)
  if (from > 0 && line.charCodeAt(from) >= 0xdc00 && line.charCodeAt(from) <= 0xdfff) from--
  if (to < line.length && line.charCodeAt(to) >= 0xdc00 && line.charCodeAt(to) <= 0xdfff) to++
  return { column: from + 1, text: line.slice(from, to) }
}

const selectedLine = (line: string, index: number, position?: number) => {
  const part = snippet(line, position ?? 0)
  const before = part.column - 1
  const after = line.length - part.text.length - before
  const prefix = before > 0 ? `[${before} chars cut]…` : ""
  const suffix = after > 0 ? `…[${after} chars cut]` : ""
  const display = `${index + 1}|${prefix}${part.text}${suffix}`
  return {
    display,
    bytes: Buffer.byteLength(display) + 4,
    endsLine: after === 0,
    row: { line: index + 1, ...part, match: position !== undefined, truncated: before + after > 0 }
  }
}

export const selectText = (text: string, options: TextSelectOptions): TextSelection => {
  const lines = text.split(/\r?\n/u)
  if (lines.at(-1) === "") lines.pop()
  if (options.grep === undefined)
    return {
      text,
      rows: [],
      passages: text.length === 0 ? [] : [{ firstLine: 1, lastLine: lines.length, text }],
      matches: 0,
      lines: lines.length,
      truncated: false
    }
  const offset = options.grep_offset ?? 1
  const { count: matches, hits, previous } = findMatches(lines, options.grep, offset)
  if (matches === 0) {
    return {
      text: `No lines match ${JSON.stringify(options.grep)} (${lines.length} lines searched).`,
      rows: [],
      passages: [],
      matches,
      lines: lines.length,
      truncated: false
    }
  }
  if (offset > matches)
    return {
      text: `[No match at grep_offset=${offset}. ${matches} matches total.]`,
      rows: [],
      passages: [],
      matches,
      lines: lines.length,
      truncated: false
    }
  const context = options.grep_context
  const rows: SelectedRow[] = []
  const passages: SourcePassage[] = []
  let previousEndsLine = false
  const out: string[] = []
  let start = previous < 0 ? 0 : previous + context + 1
  let remaining = 32 * 1024
  let shown = 0
  let capped = false
  for (const [index, hit] of hits.entries()) {
    if (shown === MATCH_LIMIT) break
    const from = Math.min(hit.line, Math.max(start, hit.line - context))
    const to = Math.min(hits[index + 1]?.line ?? lines.length, hit.line + context + 1)
    const group = lines.slice(from, to).map((line, offset) => {
      const number = from + offset
      return selectedLine(line, number, number === hit.line ? hit.position : undefined)
    })
    let bytes = group.reduce((sum, entry) => sum + entry.bytes, 0)
    if (shown > 0 && (bytes > remaining || rows.length + group.length > 500)) break
    while (bytes > remaining) {
      const first = group.at(0)
      const last = group.at(-1)
      if (first === undefined || last === undefined) break
      const matchLine = hit.line + 1
      if (matchLine - first.row.line > last.row.line - matchLine) {
        bytes -= first.bytes
        group.shift()
      } else {
        bytes -= last.bytes
        group.pop()
      }
      capped = true
    }
    for (const { row, display, endsLine } of group) {
      const prev = passages.at(-1)
      if (prev !== undefined && row.line > prev.lastLine + 1) out.push("--")
      if (
        prev !== undefined &&
        row.line === prev.lastLine + 1 &&
        previousEndsLine &&
        row.column === 1
      ) {
        passages[passages.length - 1] = {
          firstLine: prev.firstLine,
          lastLine: row.line,
          text: `${prev.text}\n${row.text}`
        }
      } else {
        passages.push({ firstLine: row.line, lastLine: row.line, text: row.text })
      }
      previousEndsLine = endsLine
      rows.push(row)
      out.push(display)
    }
    remaining -= bytes
    start = to
    shown++
    if (capped) break
  }
  const next = offset + shown <= matches ? { grep_offset: offset + shown } : undefined
  if (capped) out.push("[Context was limited. Reduce grep_context or read the original lines.]")
  if (next !== undefined)
    out.push(
      `[Showing ${shown} of ${matches} matches. Use grep_offset=${next.grep_offset} with the same grep to continue.]`
    )
  return {
    text: out.join("\n"),
    rows,
    passages,
    matches,
    lines: lines.length,
    ...(next === undefined ? {} : { next }),
    truncated: next !== undefined || capped || rows.some((row) => row.truncated)
  }
}
