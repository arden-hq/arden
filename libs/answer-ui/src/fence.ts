import type { ComponentName } from "./parts.js"

export const ANSWER_UI_FENCE = "arden:ui"
export const ANSWER_UI_MAX_BYTES = 16 * 1024
export const ANSWER_UI_APP_MAX_BYTES = 150 * 1024

declare const TextEncoder: new () => { encode(input: string): Uint8Array }

const APP_PART = "App" satisfies ComponentName
const ENCODER = new TextEncoder()
const isQuote = (char: string | undefined): boolean => char === '"' || char === "'"
const isNameChar = (char: string | undefined): boolean => char !== undefined && /[\w$]/.test(char)

export function utf8Bytes(body: string, start = 0, end = body.length): number {
  return ENCODER.encode(start === 0 && end === body.length ? body : body.slice(start, end))
    .byteLength
}

export function answerBlockFits(body: string): boolean {
  if (body.length * 3 <= ANSWER_UI_MAX_BYTES) return true
  if (body.length > ANSWER_UI_MAX_BYTES + ANSWER_UI_APP_MAX_BYTES) return false
  let html = 0
  let i = 0
  while (i < body.length) {
    if (isQuote(body[i])) {
      i = stringEnd(body, i)
      continue
    }
    const span =
      body.startsWith(APP_PART, i) && !isNameChar(body[i - 1])
        ? appHtmlAt(body, i + APP_PART.length)
        : undefined
    if (span !== undefined) html += utf8Bytes(body, span[0], span[1])
    i = span === undefined ? i + 1 : span[1] + 1
  }
  return html <= ANSWER_UI_APP_MAX_BYTES && utf8Bytes(body) - html <= ANSWER_UI_MAX_BYTES
}

function appHtmlAt(body: string, from: number): readonly [number, number] | undefined {
  const open = skipSpace(body, from)
  if (body[open] !== "(") return undefined
  const title = skipSpace(body, open + 1)
  if (!isQuote(body[title])) return undefined
  const comma = skipSpace(body, stringEnd(body, title))
  if (body[comma] !== ",") return undefined
  const start = skipSpace(body, comma + 1)
  return isQuote(body[start]) ? [start + 1, stringEnd(body, start) - 1] : undefined
}

function stringEnd(body: string, start: number): number {
  const quote = body[start]
  for (let i = start + 1; i < body.length; i += 1) {
    if (body[i] === "\\") i += 1
    else if (body[i] === quote) return i + 1
  }
  return body.length
}

function skipSpace(body: string, from: number): number {
  let i = from
  while (i < body.length && /\s/.test(body[i] ?? "")) i += 1
  return i
}
