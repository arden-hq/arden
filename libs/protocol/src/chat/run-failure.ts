import { isRecord } from "@arden-hq/std/json"
import { parseJsonTextOrUndefined } from "../common/json-text.js"
import { CHAT_RUN_ERROR_CODE, type ChatRunErrorCode } from "./events/run.js"

const TRY_AGAIN_SOON = "Try again in a moment."
const TRY_AGAIN_OR_REPORT = "Try again — if it keeps happening, send a report."
const CHECK_CREDENTIALS_NEXT = "Check your API key or account in Settings, then try again."

const REQUEST_INVALID_TEXT = `Arden couldn't send this to the model. ${TRY_AGAIN_OR_REPORT}`
const IMAGE_TOO_LARGE_TEXT = "An image was too large to send. Arden now shrinks it — try again."
const IMAGE_TOO_LARGE = /image you provided requires \d+ patches|resize the image and try again/i

const MODEL_UNAVAILABLE_NEXT = "Pick another model for this chat, then try again."
const MODEL_UNAVAILABLE_FALLBACK = "The model server won't run this model."

const PROVIDER_UNAVAILABLE_FALLBACK = `The model provider is temporarily unavailable. ${TRY_AGAIN_SOON}`
const PROVIDER_OVERLOADED_FALLBACK = `The model provider is temporarily overloaded. ${TRY_AGAIN_SOON}`
const PROVIDER_UNREACHABLE_TEXT =
  "Couldn't reach the model server. Check your connection or model settings, then try again."
const STREAM_DROPPED_TEXT = `The model stopped responding before finishing. ${TRY_AGAIN_SOON}`
const RATE_LIMITED_FALLBACK = `The model provider is rate-limiting requests. ${TRY_AGAIN_SOON}`
const PROVIDER_AUTH_FALLBACK = `The model provider rejected your credentials. ${CHECK_CREDENTIALS_NEXT}`
const CONTEXT_OVERFLOW_TEXT =
  "Your input exceeds this model's context window. Shorten the conversation or use a larger-context model."
const PROVIDER_ERROR_FALLBACK = `The model provider returned an error. ${TRY_AGAIN_OR_REPORT}`
const TOOL_PERSISTENCE_FAILED_TEXT =
  "Arden couldn't confirm whether the action went through. Check before trying again."

const HTTP_STATUS_LINE =
  /(?:request failed with status|WebSocket handshake failed with status)\s+(\d{3})\b/i
const STREAM_FAILURE_LINE = /^.+\s+(?:stream|response) failed(?:\s*\([^)]*\))?:\s*([\s\S]+)$/i
const STREAM_DROPPED_LINE =
  /\b(?:response stream|WebSocket(?: connection| response stream)?)\s+(?:timed out|became idle|ended before a terminal event|aborted|closed during connection|failed)\b|\breturned an empty response body\b|\breturned an? (?:invalid|malformed) (?:SSE event|stream chunk|terminal response)\b|\bcould not complete the response\b/i
const UNREACHABLE_LINE = /\bcannot reach\b/i
const OVERLOADED_HINT = /\b(?:overloaded|high demand|capacity|529)\b/i
const MISSING_KEY_LINE = /^No .+ API key is saved\.?$/i
const MENTIONS_RETRY = /\b(?:try again|retry)\b/i
const GENERIC_PROVIDER_PHRASE =
  /^(?:provider returned error|overloaded|service unavailable|temporarily unavailable|bad gateway|gateway timeout|internal server error|too many requests|rate limit(?:ed| exceeded)?|resource has been exhausted|unauthorized|forbidden|bad request|unknown error|error|upstream error|an error occurred)\.?$/i

const nonEmpty = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

const isGenericPhrase = (text: string): boolean =>
  text.startsWith("<") || GENERIC_PROVIDER_PHRASE.test(text.trim())

const extractJsonSentence = (parsed: unknown): string | undefined => {
  const root = Array.isArray(parsed) ? parsed[0] : parsed
  if (!isRecord(root)) return undefined
  const err = root.error
  if (typeof err === "string") return nonEmpty(err)
  if (isRecord(err)) {
    const outer = nonEmpty(err.message)
    const meta = isRecord(err.metadata) ? err.metadata : undefined
    const rawText = nonEmpty(meta?.raw)
    if (rawText !== undefined && (outer === undefined || isGenericPhrase(outer))) {
      const upstream = extractJsonSentence(parseJsonTextOrUndefined(rawText))
      if (upstream !== undefined) return upstream
    }
    if (outer !== undefined) return outer
  }
  return nonEmpty(root.detail) ?? nonEmpty(root.message)
}

const clippedJsonField = (jsonSlice: string): string | undefined => {
  for (const field of ["message", "detail"]) {
    const match = new RegExp(`"${field}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(jsonSlice)
    if (match?.[1] === undefined) continue
    const decoded = parseJsonTextOrUndefined(`"${match[1]}"`)
    const text = nonEmpty(decoded)
    if (text !== undefined) return text
  }
  return undefined
}

const extractEmbeddedJson = (message: string): string | undefined => {
  const arr = message.search(/\[\s*\{/)
  const obj = message.indexOf("{")
  const candidates = [arr, obj].filter((index) => index >= 0).sort((a, b) => a - b)
  for (const start of candidates) {
    const parsed = parseJsonTextOrUndefined(message.slice(start))
    if (parsed !== undefined) return extractJsonSentence(parsed)
  }
  const first = candidates[0]
  return first === undefined ? undefined : clippedJsonField(message.slice(first))
}

export const providerSentence = (message: string): string | undefined => {
  const embedded = extractEmbeddedJson(message)
  if (embedded !== undefined) return embedded
  const stream = STREAM_FAILURE_LINE.exec(message.trim())
  if (stream?.[1] !== undefined) return nonEmpty(stream[1])
  return undefined
}

const informativeSentence = (message: string): string | undefined => {
  const sentence = providerSentence(message)
  if (sentence === undefined || isGenericPhrase(sentence)) return undefined
  return sentence
}

const ensureSentence = (text: string): string => {
  const trimmed = text.trim()
  if (trimmed.length === 0) return trimmed
  return /[.!?…]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

const withNextStep = (sentence: string, next: string): string => {
  const clean = ensureSentence(sentence)
  return MENTIONS_RETRY.test(clean) ? clean : `${clean} ${next}`
}

const isTechnicalProviderMessage = (message: string): boolean =>
  HTTP_STATUS_LINE.test(message) ||
  STREAM_FAILURE_LINE.test(message.trim()) ||
  STREAM_DROPPED_LINE.test(message) ||
  UNREACHABLE_LINE.test(message) ||
  message.includes("{") ||
  /^model-server-[0-9a-f-]+/i.test(message.trim())

const inferredStatusCode = (message: string): ChatRunErrorCode | undefined => {
  const match = HTTP_STATUS_LINE.exec(message)
  if (match?.[1] !== undefined) {
    const status = Number(match[1])
    if (status === 401 || status === 403) return CHAT_RUN_ERROR_CODE.providerAuth
    if (status === 429) return CHAT_RUN_ERROR_CODE.rateLimited
    if (status === 413) return CHAT_RUN_ERROR_CODE.contextLengthExceeded
    if (status === 408 || status >= 500) return CHAT_RUN_ERROR_CODE.providerUnavailable
  }
  if (UNREACHABLE_LINE.test(message) || STREAM_DROPPED_LINE.test(message))
    return CHAT_RUN_ERROR_CODE.providerUnavailable
  return undefined
}

const explained = (text: string, detail: string): RunFailureText =>
  text === detail
    ? { kind: RUN_FAILURE_TEXT.raw, text: detail }
    : { kind: RUN_FAILURE_TEXT.explained, text, detail }

export const RUN_FAILURE_TEXT = { raw: "raw", explained: "explained" } as const

export type RunFailureText =
  | { readonly kind: typeof RUN_FAILURE_TEXT.raw; readonly text: string }
  | {
      readonly kind: typeof RUN_FAILURE_TEXT.explained
      readonly text: string
      readonly detail: string
    }

const LEGACY_REQUEST_INVALID: ReadonlyArray<RegExp> = [
  /request failed with status 400\b[\s\S]*"type"\s*:\s*"invalid_request_error"/,
  /^Stored (?:OpenAI|provider) (?:tool|response) history /,
  /refused the run \(HTTP 400\): (?:Invalid Value: 'tools'|Async tools are not supported|.*reserved namespace)/
]

export const isRequestInvalid = (code: string | null | undefined, message: string): boolean =>
  code === CHAT_RUN_ERROR_CODE.requestInvalid ||
  ((code === CHAT_RUN_ERROR_CODE.providerError || code === null || code === undefined) &&
    LEGACY_REQUEST_INVALID.some((pattern) => pattern.test(message.trim())))

const effectiveCode = (
  code: string | null | undefined,
  message: string
): ChatRunErrorCode | undefined => {
  if (isRequestInvalid(code, message)) return CHAT_RUN_ERROR_CODE.requestInvalid
  if (
    code === CHAT_RUN_ERROR_CODE.modelUnavailable ||
    code === CHAT_RUN_ERROR_CODE.providerUnavailable ||
    code === CHAT_RUN_ERROR_CODE.rateLimited ||
    code === CHAT_RUN_ERROR_CODE.providerAuth ||
    code === CHAT_RUN_ERROR_CODE.contextLengthExceeded ||
    code === CHAT_RUN_ERROR_CODE.toolPersistenceFailed
  )
    return code
  if (
    code === CHAT_RUN_ERROR_CODE.providerError ||
    code === CHAT_RUN_ERROR_CODE.runnerError ||
    code === null ||
    code === undefined
  ) {
    const inferred = inferredStatusCode(message)
    if (inferred !== undefined) return inferred
    if (code === CHAT_RUN_ERROR_CODE.providerError || isTechnicalProviderMessage(message))
      return CHAT_RUN_ERROR_CODE.providerError
  }
  return undefined
}

const unavailableText = (message: string): string | undefined => {
  if (UNREACHABLE_LINE.test(message)) return PROVIDER_UNREACHABLE_TEXT
  if (STREAM_DROPPED_LINE.test(message)) return STREAM_DROPPED_TEXT
  const sentence = informativeSentence(message)
  if (sentence !== undefined) return withNextStep(sentence, TRY_AGAIN_SOON)
  if (!isTechnicalProviderMessage(message)) return undefined
  return OVERLOADED_HINT.test(message)
    ? PROVIDER_OVERLOADED_FALLBACK
    : PROVIDER_UNAVAILABLE_FALLBACK
}

export const runFailureText = (
  code: string | null | undefined,
  message: string
): RunFailureText => {
  const kind = effectiveCode(code, message)
  if (kind === undefined) return { kind: RUN_FAILURE_TEXT.raw, text: message }
  switch (kind) {
    case CHAT_RUN_ERROR_CODE.modelUnavailable:
      return explained(
        `${ensureSentence(informativeSentence(message) ?? MODEL_UNAVAILABLE_FALLBACK)} ${MODEL_UNAVAILABLE_NEXT}`,
        message
      )
    case CHAT_RUN_ERROR_CODE.requestInvalid:
      return explained(
        IMAGE_TOO_LARGE.test(message) ? IMAGE_TOO_LARGE_TEXT : REQUEST_INVALID_TEXT,
        message
      )
    case CHAT_RUN_ERROR_CODE.providerUnavailable: {
      const text = unavailableText(message)
      return text === undefined
        ? { kind: RUN_FAILURE_TEXT.raw, text: message }
        : explained(text, message)
    }
    case CHAT_RUN_ERROR_CODE.rateLimited: {
      const sentence = informativeSentence(message)
      if (sentence !== undefined) return explained(withNextStep(sentence, TRY_AGAIN_SOON), message)
      return isTechnicalProviderMessage(message)
        ? explained(RATE_LIMITED_FALLBACK, message)
        : { kind: RUN_FAILURE_TEXT.raw, text: message }
    }
    case CHAT_RUN_ERROR_CODE.providerAuth: {
      if (MISSING_KEY_LINE.test(message.trim()))
        return explained(`${ensureSentence(message)} ${CHECK_CREDENTIALS_NEXT}`, message)
      return explained(PROVIDER_AUTH_FALLBACK, message)
    }
    case CHAT_RUN_ERROR_CODE.contextLengthExceeded:
      return isTechnicalProviderMessage(message)
        ? explained(CONTEXT_OVERFLOW_TEXT, message)
        : { kind: RUN_FAILURE_TEXT.raw, text: message }
    case CHAT_RUN_ERROR_CODE.providerError: {
      const sentence = informativeSentence(message)
      if (sentence !== undefined)
        return explained(withNextStep(sentence, TRY_AGAIN_OR_REPORT), message)
      return isTechnicalProviderMessage(message)
        ? explained(PROVIDER_ERROR_FALLBACK, message)
        : { kind: RUN_FAILURE_TEXT.raw, text: message }
    }
    case CHAT_RUN_ERROR_CODE.toolPersistenceFailed:
      return explained(TOOL_PERSISTENCE_FAILED_TEXT, message)
    case CHAT_RUN_ERROR_CODE.runInterrupted:
    case CHAT_RUN_ERROR_CODE.runnerError:
      return { kind: RUN_FAILURE_TEXT.raw, text: message }
  }
}

export const isRetryableRunFailure = (code: string | null | undefined): boolean =>
  code !== CHAT_RUN_ERROR_CODE.toolPersistenceFailed

export const inTaskWords = (reason: string): string =>
  reason
    .replace(
      REQUEST_INVALID_TEXT,
      "Arden couldn't send this to the model. Retry — if it keeps happening, send a report."
    )
    .replace(IMAGE_TOO_LARGE_TEXT, "An image was too large to send. Arden now shrinks it — retry.")
    .replace(MODEL_UNAVAILABLE_NEXT, "Pick another model for this chat, then Retry.")
    .replace(TRY_AGAIN_SOON, "Retry in a moment.")
    .replace(TRY_AGAIN_OR_REPORT, "Retry — if it keeps happening, send a report.")
    .replace("then try again.", "then Retry.")
