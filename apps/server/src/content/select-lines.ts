import { errorMessage } from "@arden-hq/std/errors"
import vm from "node:vm"
import {
  MATCH_BUDGET_MS,
  MATCH_LIMIT,
  textLines,
  type SelectOutcome,
  type SelectRequest,
  type SelectedRow,
  type SourcePassage,
  type TextSelection
} from "./jobs.js"

const LINE_CHARS = 600
const IGNORE_CASE_PREFIX = "(?i)"

type Failed = Exclude<SelectOutcome, { readonly kind: "selected" }>

interface Matches {
  readonly kind: "found"
  readonly count: number
  readonly hits: ReadonlyArray<{ readonly line: number; readonly position: number }>
  readonly previous: number
}

const matchScript = new vm.Script(`(() => {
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
  report({ count, hits, previous })
})()`)

const matchLines = (
  lines: ReadonlyArray<string>,
  grep: string,
  offset: number
): Matches | Failed => {
  const ignoreCase = grep.startsWith(IGNORE_CASE_PREFIX)
  const pattern = ignoreCase ? grep.slice(IGNORE_CASE_PREFIX.length) : grep
  const base = ignoreCase ? "i" : ""
  const isUnicode = compileError(pattern, `${base}u`) === undefined
  const message = isUnicode ? undefined : compileError(pattern, base)
  if (message !== undefined) return { kind: "invalid", message }
  let matches: Omit<Matches, "kind"> | undefined
  const report = (found: typeof matches): void => {
    matches = found
  }
  const flags = isUnicode ? `${base}u` : base
  try {
    matchScript.runInNewContext(
      { pattern, flags, lines, limit: MATCH_LIMIT + 1, offset, report },
      { timeout: MATCH_BUDGET_MS }
    )
  } catch (cause) {
    return { kind: "stopped", message: errorMessage(cause, "timeout") }
  }
  return matches === undefined
    ? { kind: "stopped", message: "no result" }
    : { kind: "found", ...matches }
}

const compileError = (pattern: string, flags: string): string | undefined => {
  try {
    new RegExp(pattern, flags)
    return undefined
  } catch (cause) {
    return errorMessage(cause, "invalid")
  }
}

const selected = (selection: TextSelection): SelectOutcome => ({ kind: "selected", selection })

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

export const selectLines = ({ text, ...options }: SelectRequest): SelectOutcome => {
  const lines = textLines(text)
  const offset = options.grep_offset ?? 1
  const found = matchLines(lines, options.grep, offset)
  if (found.kind !== "found") return found
  const { count: matches, hits, previous } = found
  if (matches === 0) {
    return selected({
      text: `No lines match ${JSON.stringify(options.grep)} (${lines.length} lines searched).`,
      rows: [],
      passages: [],
      matches,
      lines: lines.length,
      truncated: false
    })
  }
  if (offset > matches)
    return selected({
      text: `[No match at grep_offset=${offset}. ${matches} matches total.]`,
      rows: [],
      passages: [],
      matches,
      lines: lines.length,
      truncated: false
    })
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
  return selected({
    text: out.join("\n"),
    rows,
    passages,
    matches,
    lines: lines.length,
    ...(next === undefined ? {} : { next }),
    truncated: next !== undefined || capped || rows.some((row) => row.truncated)
  })
}
