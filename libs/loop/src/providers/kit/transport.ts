import { errorMessage, redactedFailureText } from "@arden-hq/std/errors"
import { isRecord } from "@arden-hq/std/json"
import { parseJsonText } from "@arden-hq/std/json-text"
import {
  backoffDelayMs,
  parseRetryAfter,
  retryableStatus,
  retryAfterHints
} from "@arden-hq/std/retry"
import { sleep } from "@arden-hq/std/sleep"
import { clipLine } from "@arden-hq/std/text"
import { abortAfter, after } from "@arden-hq/std/timer"
import { createParser, type EventSourceParser } from "eventsource-parser"
import { abortError, hasAbortName, isAbortError, raceAbort } from "../../abort.js"
import type { ModelStreamItem } from "../../contracts/index.js"
import { isCompletionResponse } from "../../contracts/helpers.js"
import { PROVIDER_ERROR_CODE, type ProviderErrorCode } from "../../errors.js"

export class ProviderError extends Error {
  readonly code: ProviderErrorCode
  readonly retryable: boolean
  constructor(
    message: string,
    options: { readonly code: ProviderErrorCode; readonly retryable: boolean }
  ) {
    super(message)
    this.code = options.code
    this.retryable = options.retryable
  }
}

export class SemanticResponseError extends ProviderError {
  constructor(message: string, code: ProviderErrorCode = "provider_error") {
    super(message, { code, retryable: false })
  }
}

export class RetryableProviderError extends ProviderError {
  constructor(message: string, code: ProviderErrorCode = "provider_unavailable") {
    super(message, { code, retryable: true })
  }
}

export class HttpStatusError extends ProviderError {
  readonly status: number
  readonly retryAfter: string | null
  readonly retryAfterMs: string | null
  constructor(
    message: string,
    options: {
      readonly status: number
      readonly retryAfter: string | null
      readonly retryAfterMs: string | null
      readonly code: ProviderErrorCode
    }
  ) {
    super(message, { code: options.code, retryable: retryableStatus(options.status) })
    this.status = options.status
    this.retryAfter = options.retryAfter
    this.retryAfterMs = options.retryAfterMs
  }
}

export const MAX_STATUS_DETAIL_CHARS = 600

export interface UpstreamRejection {
  readonly code: string | undefined
  readonly type: string | undefined
  readonly message: string | undefined
}

export interface Rejection {
  readonly status: number | undefined
  readonly code: string | undefined
  readonly type: string | undefined
  readonly errorType: string | undefined
  readonly message: string | undefined
  readonly upstream: UpstreamRejection | undefined
}

const CONTEXT_OVERFLOW_PROSE = [
  /context (?:length|window)/i,
  /context[_ ]length[_ ]exceeded/i,
  /exceeds the available context size/i,
  /prompt is too long/i
]
const THROTTLE_OR_QUOTA_PROSE = [
  /rate limit/i,
  /too many requests/i,
  /quota/i,
  /per (?:minute|min|hour|day)\b/i
]
const MODEL_UNAVAILABLE_PROSE =
  /\bmodel\b.{0,80}?\b(?:is not supported|does not exist|is not available|not found)\b|\bis not a valid model id\b/i

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined)
const tryJson = (text: string | undefined): unknown => {
  if (text === undefined) return undefined
  try {
    return parseJsonText(text)
  } catch {
    return undefined
  }
}

export const isContextOverflow = (r: Rejection): boolean => {
  if (
    r.code === "context_length_exceeded" ||
    r.type === "exceed_context_size_error" ||
    r.errorType === "context_length_exceeded" ||
    r.upstream?.code === "context_length_exceeded" ||
    r.status === 413
  )
    return true
  if (r.status !== 400) return false
  return [r.message, r.upstream?.message].some(
    (m) =>
      m !== undefined &&
      !THROTTLE_OR_QUOTA_PROSE.some((p) => p.test(m)) &&
      CONTEXT_OVERFLOW_PROSE.some((p) => p.test(m))
  )
}

export const rejectionFields = (body: unknown): Omit<Rejection, "status"> => {
  const rec = isRecord(body) ? body : undefined
  const err = isRecord(rec?.error) ? rec.error : undefined
  const meta = isRecord(err?.metadata) ? err.metadata : undefined
  let upstream: UpstreamRejection | undefined
  if (meta !== undefined) {
    const raw = tryJson(str(meta.raw))
    const rb = isRecord(raw) ? raw : undefined
    const re = isRecord(rb?.error) ? rb.error : undefined
    const cand: UpstreamRejection = {
      code: str(meta.provider_error_code) ?? str(meta.provider_code) ?? str(re?.code),
      type: str(re?.type),
      message: str(re?.message) ?? str(rb?.message)
    }
    if (Object.values(cand).some((v) => v !== undefined)) upstream = cand
  }
  return {
    code: str(err?.code),
    type: str(err?.type),
    errorType: str(meta?.error_type),
    message: str(err?.message) ?? str(rec?.error) ?? str(rec?.detail),
    upstream
  }
}

export const httpRejection = (status: number, detail: string | undefined): Rejection => ({
  status,
  ...rejectionFields(tryJson(detail))
})

export const classifyRejection = (
  r: Rejection,
  declared: Readonly<Record<string, ProviderErrorCode>>
): ProviderErrorCode => {
  const known = r.code === undefined ? undefined : declared[r.code]
  if (known !== undefined) return known
  if (isContextOverflow(r)) return PROVIDER_ERROR_CODE.contextLengthExceeded
  if (
    (r.status === 400 || r.status === 403 || r.status === 404) &&
    r.message !== undefined &&
    MODEL_UNAVAILABLE_PROSE.test(r.message)
  )
    return PROVIDER_ERROR_CODE.modelUnavailable
  if (
    r.status === 400 &&
    (r.type === "invalid_request_error" || r.upstream?.type === "invalid_request_error")
  )
    return PROVIDER_ERROR_CODE.requestInvalid
  if (r.status === 401 || r.status === 403) return PROVIDER_ERROR_CODE.providerAuth
  if (r.status === 429) return PROVIDER_ERROR_CODE.rateLimited
  if (r.status !== undefined && retryableStatus(r.status))
    return PROVIDER_ERROR_CODE.providerUnavailable
  return PROVIDER_ERROR_CODE.providerError
}

export class ProviderStatusError extends HttpStatusError {
  readonly detail: string | undefined
  constructor(options: {
    readonly label: string
    readonly status: number
    readonly retryAfter: string | null
    readonly retryAfterMs: string | null
    readonly detail: string | undefined
    readonly classify: (status: number, detail: string | undefined) => ProviderErrorCode
  }) {
    const clipped =
      options.detail === undefined
        ? undefined
        : clipLine(options.detail, MAX_STATUS_DETAIL_CHARS) || undefined
    const prefix = `${options.label} request failed with status ${options.status}`
    super(clipped === undefined ? prefix : `${prefix}: ${clipped}`, {
      status: options.status,
      retryAfter: options.retryAfter,
      retryAfterMs: options.retryAfterMs,
      code: options.classify(options.status, options.detail)
    })
    this.detail = clipped
  }
}

export const DEFAULT_MAX_ATTEMPTS = 5
const RETRY_MAX_DELAY_MS = 30_000
const BACKOFF = { initialMs: 250, maxMs: RETRY_MAX_DELAY_MS, jitter: 0.25 }
const RETRYABLE_PROSE = [
  /overloaded|service unavailable|too many requests|rate limit/i,
  /terminated|fetch failed|failed to fetch|network[-_\s]error|connection (?:error|refused|reset|lost)|socket connection was closed|socket hang up|reset before headers|getaddrinfo|enotfound|eai_again|econnrefused|econnreset|etimedout/i,
  /^timeout$|\b(?:request|response|connection|network|stream|read) (?:timeout|timed out|time out)\b/i
]

export const isRetryableFailure = (error: unknown): boolean =>
  error instanceof ProviderError
    ? error.retryable
    : error instanceof Error && RETRYABLE_PROSE.some((p) => p.test(error.message))

const capDelay = (ms: number): number => Math.min(RETRY_MAX_DELAY_MS, Math.ceil(ms))

export const retryDelayMs = (
  attempt: number,
  error: unknown,
  wireHintMs?: number,
  random = Math.random()
): number => {
  const directed = error instanceof HttpStatusError ? parseRetryAfter(error) : undefined
  if (directed !== undefined) return capDelay(directed)
  return wireHintMs !== undefined ? capDelay(wireHintMs) : backoffDelayMs(BACKOFF, attempt, random)
}

export const backoffSleep = (delayMs: number, signal?: AbortSignal): Promise<void> =>
  sleep(delayMs, signal).catch(() => {
    throw abortError()
  })

export const nextRetry = (
  attempt: number,
  error: unknown,
  options: { readonly maxAttempts?: number; readonly wireHintMs?: number | undefined } = {}
): number | undefined =>
  attempt < (options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS) && isRetryableFailure(error)
    ? retryDelayMs(attempt, error, options.wireHintMs)
    : undefined

export const retryingFetch =
  (fetch: typeof globalThis.fetch, maxAttempts = DEFAULT_MAX_ATTEMPTS): typeof globalThis.fetch =>
  async (input, init) => {
    const replayable =
      !(input instanceof Request) &&
      (init?.body === undefined || init.body === null || typeof init.body === "string")
    for (let attempt = 1; ; attempt += 1) {
      let failure: unknown
      try {
        const response = await fetch(input, init)
        if (response.ok || !replayable) return response
        failure = new HttpStatusError(`HTTP ${String(response.status)}`, {
          status: response.status,
          ...retryAfterHints(response.headers),
          code: "provider_unavailable"
        })
        const delayMs = nextRetry(attempt, failure, { maxAttempts })
        if (delayMs === undefined) return response
        await response.body?.cancel().catch(() => undefined)
        await backoffSleep(delayMs, init?.signal ?? undefined)
      } catch (error) {
        if (failure !== undefined || init?.signal?.aborted || !replayable) throw error
        const delayMs = nextRetry(attempt, error, { maxAttempts })
        if (delayMs === undefined) throw error
        await backoffSleep(delayMs, init?.signal ?? undefined)
      }
    }
  }

export const retrying = async <T>(
  run: () => Promise<T>,
  signal: AbortSignal | undefined,
  maxAttempts = DEFAULT_MAX_ATTEMPTS
): Promise<T> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run()
    } catch (error) {
      if (signal?.aborted) throw error
      const delayMs = nextRetry(attempt, error, { maxAttempts })
      if (delayMs === undefined) throw error
      await backoffSleep(delayMs, signal)
    }
  }
}

export interface SseEvent {
  readonly event: string
  readonly data: string
}

export const SSE_DONE = "[DONE]"

export class SseParser {
  #events: SseEvent[] = []
  #parser: EventSourceParser
  retryDelayMs: number | undefined
  constructor() {
    this.#parser = createParser({
      onEvent: (m) => {
        this.#events.push({ event: m.event ?? "message", data: m.data })
      },
      onRetry: (ms) => {
        this.retryDelayMs = ms
      }
    })
  }
  feed(chunk: string): SseEvent[] {
    this.#parser.feed(chunk)
    const events = this.#events
    this.#events = []
    return events
  }
}

export async function* readSseEvents(
  body: ReadableStream<Uint8Array>,
  parser: SseParser,
  options: {
    readonly idleTimeoutMs: number
    readonly streamName: string
    readonly signal?: AbortSignal
  }
): AsyncGenerator<SseEvent> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  try {
    while (true) {
      const read = new Promise<Awaited<ReturnType<typeof reader.read>>>((resolve, reject) => {
        const timer = after(options.idleTimeoutMs, () =>
          reject(new RetryableProviderError(`${options.streamName} became idle`))
        )
        reader.read().then(
          (v) => {
            timer.cancel()
            resolve(v)
          },
          (cause: unknown) => {
            timer.cancel()
            reject(
              isAbortError(cause) || (cause instanceof DOMException && hasAbortName(cause))
                ? cause
                : new RetryableProviderError(errorMessage(cause, `${options.streamName} failed`))
            )
          }
        )
      })
      read.catch(() => undefined)
      const next = await raceAbort(read, options.signal)
      if (next.done) break
      yield* parser.feed(decoder.decode(next.value, { stream: true }))
    }
    yield* parser.feed(decoder.decode())
  } finally {
    void reader.cancel().catch(() => undefined)
  }
}

export interface ProviderAuthHeadersOptions {
  readonly signal: AbortSignal
  readonly forceRefresh?: boolean
}
export interface ProviderAuth {
  readonly headers: (options: ProviderAuthHeadersOptions) => Promise<Record<string, string>>
}
export type ProviderErrorClass = new (message: string, code?: ProviderErrorCode) => ProviderError
export interface SseEventMapper {
  readonly event: (event: SseEvent) => ReadonlyArray<ModelStreamItem>
  readonly end: () => ReadonlyArray<ModelStreamItem>
}
export interface SseRequest {
  readonly url: string
  readonly body: string
  readonly fetch: typeof globalThis.fetch
  readonly auth: ProviderAuth | undefined
  readonly headers: Readonly<Record<string, string>>
  readonly idleTimeoutMs: number
  readonly maxAttempts: number
  readonly signal: AbortSignal | undefined
  readonly label: string
  readonly errorClass: ProviderErrorClass
  readonly classifyStatus: (status: number, detail: string | undefined) => ProviderErrorCode
  readonly mapper: () => SseEventMapper
}

export const abortReason = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException("The model request was cancelled", "AbortError")

export const providerAuthHeaders = async (options: {
  readonly auth: ProviderAuth
  readonly signal: AbortSignal | undefined
  readonly forceRefresh: boolean
  readonly errorClass: ProviderErrorClass
}): Promise<Record<string, string>> => {
  const { signal } = options
  try {
    signal?.throwIfAborted()
    const headers = await options.auth.headers({
      signal: signal ?? new AbortController().signal,
      ...(options.forceRefresh ? { forceRefresh: true } : {})
    })
    signal?.throwIfAborted()
    return headers
  } catch (error) {
    if (signal?.aborted) throw abortReason(signal)
    if (error instanceof options.errorClass) throw error
    throw new options.errorClass("The account could not provide credentials", "provider_auth")
  }
}

export const unreachableMessage = (url: string, cause: unknown): string => {
  let address = "the server"
  if (URL.canParse(url)) {
    const parsed = new URL(url)
    address = `${parsed.origin}${parsed.pathname}`
  }
  const messages: string[] = []
  let current: unknown = cause
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth += 1) {
    const message = errorMessage(current).trim()
    if (message.length > 0 && !messages.includes(message)) messages.push(message)
    current = current instanceof Error ? current.cause : undefined
  }
  const [first = "the connection failed", ...rest] = messages.map((m) => m.replaceAll(url, address))
  return redactedFailureText(
    `cannot reach ${address}: ${first}${rest.length === 0 ? "" : ` (${rest.join("; ")})`}`
  )
}

const readErrorDetail = async (
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal,
  idleTimeoutMs: number
): Promise<string | undefined> => {
  if (body === null) return undefined
  const reader = body.getReader()
  const timeout = abortAfter(Math.min(idleTimeoutMs, 5_000))
  const readSignal = AbortSignal.any([signal, timeout.signal])
  const decoder = new TextDecoder()
  let detail = ""
  let bytes = 0
  try {
    while (bytes < 16_384) {
      const chunk = await raceAbort(reader.read(), readSignal)
      if (chunk.done) return detail + decoder.decode()
      const slice = chunk.value.subarray(0, 16_384 - bytes)
      detail += decoder.decode(slice, { stream: true })
      bytes += slice.byteLength
    }
    return detail + decoder.decode()
  } catch {
    if (signal.aborted) throw abortReason(signal)
    return detail || undefined
  } finally {
    timeout.cancel()
    void reader.cancel().catch(() => undefined)
  }
}

export const streamSse = async function* (request: SseRequest): AsyncGenerator<ModelStreamItem> {
  let forceRefresh = false
  let authRetried = false
  for (let attempts = 1; ; attempts += 1) {
    let emitted = false
    const headers = {
      ...(request.auth === undefined
        ? {}
        : await providerAuthHeaders({
            auth: request.auth,
            signal: request.signal,
            forceRefresh,
            errorClass: request.errorClass
          })),
      ...request.headers
    }
    request.signal?.throwIfAborted()
    forceRefresh = false
    const attempt = new AbortController()
    const propagateAbort = (): void => {
      if (request.signal !== undefined) attempt.abort(abortReason(request.signal))
    }
    request.signal?.addEventListener("abort", propagateAbort, { once: true })
    const parser = new SseParser()
    const mapper = request.mapper()
    try {
      let response: Response
      try {
        response = await request.fetch(request.url, {
          method: "POST",
          headers: { ...headers, accept: "text/event-stream", "content-type": "application/json" },
          body: request.body,
          signal: attempt.signal
        })
      } catch (cause) {
        if (attempt.signal.aborted) throw cause
        throw new RetryableProviderError(
          `${request.label}: ${unreachableMessage(request.url, cause)}`
        )
      }
      if (!response.ok) {
        const detail = await readErrorDetail(response.body, attempt.signal, request.idleTimeoutMs)
        throw new ProviderStatusError({
          label: request.label,
          status: response.status,
          ...retryAfterHints(response.headers),
          detail,
          classify: request.classifyStatus
        })
      }
      if (response.body === null)
        throw new RetryableProviderError(`${request.label} returned an empty response body`)
      for await (const event of readSseEvents(response.body, parser, {
        idleTimeoutMs: request.idleTimeoutMs,
        streamName: `${request.label} response stream`,
        ...(request.signal === undefined ? {} : { signal: request.signal })
      })) {
        if (request.signal?.aborted) throw abortReason(request.signal)
        for (const item of mapper.event(event)) {
          emitted = true
          yield item
          if (isCompletionResponse(item)) return
        }
      }
      for (const item of mapper.end()) {
        emitted = true
        yield item
        if (isCompletionResponse(item)) return
      }
      throw new RetryableProviderError(
        `${request.label} response stream ended before a terminal event`
      )
    } catch (error) {
      if (request.signal?.aborted) throw abortReason(request.signal)
      attempt.abort()
      if (
        !emitted &&
        !authRetried &&
        request.auth !== undefined &&
        error instanceof HttpStatusError &&
        error.status === 401
      ) {
        authRetried = true
        forceRefresh = true
        attempts -= 1
        continue
      }
      const delayMs = nextRetry(attempts, error, {
        maxAttempts: request.maxAttempts,
        wireHintMs: parser.retryDelayMs
      })
      if (delayMs !== undefined) {
        yield {
          _tag: "ProviderStreamRetry",
          attempt: attempts,
          maxAttempts: request.maxAttempts,
          delayMs,
          reason: errorMessage(error, "Stream failed")
        }
        try {
          await backoffSleep(delayMs, request.signal)
        } catch {
          if (request.signal?.aborted) throw abortReason(request.signal)
          throw new request.errorClass(`${request.label} response retry was interrupted`)
        }
        continue
      }
      if (error instanceof request.errorClass) throw error
      if (error instanceof ProviderError) throw new request.errorClass(error.message, error.code)
      throw new request.errorClass(`${request.label} response stream failed`)
    } finally {
      request.signal?.removeEventListener("abort", propagateAbort)
      attempt.abort()
    }
  }
}

export const checkTransportOptions = (options: {
  readonly label: string
  readonly idleTimeoutMs: number | undefined
  readonly maxAttempts: number | undefined
  readonly errorClass: ProviderErrorClass
}): void => {
  if (
    options.idleTimeoutMs !== undefined &&
    (!Number.isSafeInteger(options.idleTimeoutMs) || options.idleTimeoutMs <= 0)
  )
    throw new options.errorClass(`${options.label} idle timeout must be a positive integer`)
  if (
    options.maxAttempts !== undefined &&
    (!Number.isSafeInteger(options.maxAttempts) || options.maxAttempts <= 0)
  )
    throw new options.errorClass(`${options.label} max attempts must be a positive integer`)
}
