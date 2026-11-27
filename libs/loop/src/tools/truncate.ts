import { utf8Prefix, utf8Suffix } from "@arden-hq/std/text"

export const DEFAULT_TRUNCATE_MAX_BYTES = 50 * 1024
export const DEFAULT_TRUNCATE_MAX_LINES = 2_000

export interface TruncateToolResultOptions {
  readonly maxBytes?: number
  readonly maxLines?: number
}

const encoder = new TextEncoder()
const bytesOf = (text: string): number => encoder.encode(text).length
const posInt = (value: number): boolean => Number.isSafeInteger(value) && value >= 1

const packLines = (
  source: ReadonlyArray<string>,
  lineBudget: number,
  byteBudget: number,
  fromTail: boolean
): { readonly kept: string[]; readonly bytes: number } => {
  const kept: string[] = []
  let bytes = 0
  for (const line of fromTail ? [...source].reverse() : source) {
    if (kept.length >= lineBudget) break
    const size = bytesOf(line) + (kept.length > 0 ? 1 : 0)
    if (bytes + size > byteBudget) break
    if (fromTail) kept.unshift(line)
    else kept.push(line)
    bytes += size
  }
  return { kept, bytes }
}

export const truncateToolResult = (
  text: string,
  options: TruncateToolResultOptions = {}
): string => {
  const maxBytes = options.maxBytes ?? DEFAULT_TRUNCATE_MAX_BYTES
  const maxLines = options.maxLines ?? DEFAULT_TRUNCATE_MAX_LINES
  if (!posInt(maxBytes))
    throw new TypeError("truncateToolResult maxBytes must be a positive integer")
  if (!posInt(maxLines))
    throw new TypeError("truncateToolResult maxLines must be a positive integer")
  const totalBytes = bytesOf(text)
  const lines = text.split("\n")
  if (lines.length <= maxLines && totalBytes <= maxBytes) return text

  const headLines = Math.max(1, Math.floor(maxLines / 2))
  const tailLines = Math.max(0, maxLines - headLines)
  const headBytes = Math.max(1, Math.floor(maxBytes / 2))
  const tailBytes = Math.max(0, maxBytes - headBytes)

  const head = packLines(lines, headLines, headBytes, false)
  let hBytes = head.bytes
  if (head.kept.length === 0 && lines[0] !== undefined) {
    const slice = utf8Prefix(lines[0], headBytes)
    if (slice.length > 0) {
      head.kept.push(slice)
      hBytes = bytesOf(slice)
    }
  }
  const tail = packLines(lines.slice(head.kept.length), tailLines, tailBytes, true)
  let tBytes = tail.bytes
  const lastLine = lines.at(-1)
  if (tail.kept.length === 0 && tailLines > 0 && tailBytes > 0 && lastLine !== undefined) {
    const slice = utf8Suffix(lastLine, tailBytes)
    if (slice.length > 0) {
      tail.kept.unshift(slice)
      tBytes = bytesOf(slice)
    }
  }
  const removedLines = Math.max(0, lines.length - head.kept.length - tail.kept.length)
  const removedBytes = Math.max(0, totalBytes - hBytes - tBytes)
  const notice =
    removedLines > 0
      ? `[... tool output truncated: ${removedLines} of ${lines.length} lines (~${removedBytes} bytes) elided ...]`
      : `[... tool output truncated: ~${removedBytes} bytes elided ...]`
  return [head.kept.join("\n"), notice, tail.kept.join("\n")].filter(Boolean).join("\n\n")
}
