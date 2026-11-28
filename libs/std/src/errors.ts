import { cutText, foldSpace } from "./text.js"

export const toError = (cause: unknown): Error => {
  if (cause instanceof Error) return cause
  return new Error(String(cause), { cause })
}

export const errorMessage = (cause: unknown, fallback?: string): string => {
  if (cause instanceof Error) return cause.message
  return fallback ?? String(cause)
}

export const errorChain = (cause: unknown): ReadonlyArray<Error> => {
  const chain: Array<Error> = []
  const seen = new Set<unknown>()
  let current = cause
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current)
    chain.push(current)
    current = current.cause
  }
  return chain
}

export const FAILURE_TEXT_LIMIT = 2_000

export const redactedFailureText = (text: string): string =>
  cutText(
    foldSpace(text.replace(/[\u0000-\u001f\u007f]+/gu, " "))
      .replace(/\b(Bearer|Basic)\s+\S+/giu, "$1 [redacted]")
      .replace(
        /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password)\b\s*[:=]\s*["']?[^\s,"'}]+["']?/giu,
        "$1=[redacted]"
      )
      .replace(/:\/\/[^\s/@:]+:[^\s/@]+@/gu, "://[redacted]@"),
    FAILURE_TEXT_LIMIT
  )

export const failureText = (cause: unknown, fallback: string): string =>
  redactedFailureText(errorMessage(cause)) || fallback

const ERROR_CLASS_PREFIX = /^[A-Z][A-Za-z0-9]*(?:Error|Exception): /u

export const withoutErrorClass = (text: string): string => text.replace(ERROR_CLASS_PREFIX, "")

export const ERRNO = {
  EEXIST: "EEXIST",
  ENOENT: "ENOENT",
  ENOTEMPTY: "ENOTEMPTY",
  ENOTDIR: "ENOTDIR",
  EISDIR: "EISDIR",
  ELOOP: "ELOOP",
  EACCES: "EACCES",
  ENOEXEC: "ENOEXEC",
  ESRCH: "ESRCH"
} as const

export type ErrnoCode = (typeof ERRNO)[keyof typeof ERRNO]

export const isErrnoCode = (cause: unknown, code: ErrnoCode): boolean =>
  typeof cause === "object" && cause !== null && "code" in cause && cause.code === code
