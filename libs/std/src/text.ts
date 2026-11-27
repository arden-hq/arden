declare const TextEncoder: new () => { encode(input: string): Uint8Array }

const HIGH_SURROGATE = /[\uD800-\uDBFF]/u
const LOW_SURROGATE = /[\uDC00-\uDFFF]/u
const ENCODER = new TextEncoder()

export interface CutTextOptions {
  readonly suffix?: string
  readonly atWord?: boolean
}

export const cutText = (text: string, budget: number, options: CutTextOptions = {}): string => {
  const limit = Number.isNaN(budget) ? 0 : Math.max(0, Math.trunc(budget))
  if (text.length <= limit) return text
  const suffix = options.suffix ?? "…"
  const fits = suffix.length <= limit
  const room = fits ? limit - suffix.length : limit
  let end = room
  if (end > 0 && HIGH_SURROGATE.test(text.charAt(end - 1))) end -= 1
  let kept = text.slice(0, end)
  if (options.atWord === true) {
    const space = kept.lastIndexOf(" ")
    if (space > room * 0.6) kept = kept.slice(0, space)
  }
  return `${kept.trimEnd()}${fits ? suffix : ""}`
}

export const upperFirst = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)
export const foldSpace = (text: string): string => text.trim().replace(/\s+/gu, " ")
export const clipLine = (text: string, budget: number): string => cutText(foldSpace(text), budget)
export const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
export const firstLine = (text: string): string => (text.split(/\r?\n/u, 1)[0] ?? "").trim()
export const byteLength = (text: string): number => ENCODER.encode(text).byteLength

const utf8FitLength = (text: string, budget: number, slice: (length: number) => string): number => {
  let low = 0
  let high = text.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (byteLength(slice(middle)) <= budget) low = middle
    else high = middle - 1
  }
  return low
}

export const utf8Prefix = (text: string, budget: number): string => {
  if (byteLength(text) <= budget) return text
  let length = utf8FitLength(text, budget, (n) => text.slice(0, n))
  if (length > 0 && HIGH_SURROGATE.test(text.charAt(length - 1))) length -= 1
  return text.slice(0, length)
}

export const utf8Suffix = (text: string, budget: number): string => {
  if (byteLength(text) <= budget) return text
  let length = utf8FitLength(text, budget, (n) => text.slice(text.length - n))
  if (length > 0 && LOW_SURROGATE.test(text.charAt(text.length - length))) length -= 1
  return text.slice(text.length - length)
}

export const cutBytes = (
  text: string,
  budget: number,
  options: Pick<CutTextOptions, "suffix"> = {}
): string => {
  if (byteLength(text) <= budget) return text
  const suffix = options.suffix ?? "…"
  const fits = byteLength(suffix) <= budget
  const room = fits ? budget - byteLength(suffix) : budget
  return `${utf8Prefix(text, room).trimEnd()}${fits ? suffix : ""}`
}

export const toolDisplayTitle = (value: unknown, maxLength: number): string | undefined => {
  if (typeof value !== "string") return undefined
  const folded = foldSpace(
    Array.from(value, (character) => {
      const code = character.codePointAt(0) ?? 0
      return code <= 31 || (code >= 127 && code <= 159) ? " " : character
    }).join("")
  )
  return folded === "" ? undefined : cutText(folded, maxLength, { suffix: "" })
}
