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
import { after } from "@arden-hq/std/timer"
import OpenAI, { APIConnectionError, APIError, APIUserAbortError, OpenAIError } from "openai"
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
  /prompt is too long/i,
  /exceeds the maximum number of tokens/i,
  /input token count.{0,40}exceeds/i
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
  const root = Array.isArray(body) ? body[0] : body
  const rec = isRecord(root) ? root : undefined
  const err = isRecord(rec?.error) ? rec.error : undefined
  const meta = isRecord(err?.metadata) ? err.metadata : undefined
  let upstream: UpstreamRejection | undefined
  if (meta !== undefined) {
    const raw = tryJson(str(meta.raw))
    const rawRoot = Array.isArray(raw) ? raw[0] : raw
    const rb = isRecord(rawRoot) ? rawRoot : undefined
    const re = isRecord(rb?.error) ? rb.error : undefined
    const cand: UpstreamRejection = {
      code:
        str(meta.provider_error_code) ??
        str(meta.provider_code) ??
        str(re?.code) ??
        str(re?.status),
      type: str(re?.type) ?? str(rb?.type),
      message: str(re?.message) ?? str(rb?.message)
    }
    if (Object.values(cand).some((v) => v !== undefined)) upstream = cand
  }
  return {
    code: str(err?.code) ?? str(err?.status) ?? str(rec?.code),
    type: str(err?.type) ?? str(rec?.type),
    errorType: str(meta?.error_type),
    message: str(err?.message) ?? str(rec?.error) ?? str(rec?.detail) ?? str(rec?.message),
    upstream
  }
}

export const httpRejection = (status: number, detail: string | undefined): Rejection => ({
  status,
  ...rejectionFields(tryJson(detail))
})

const UNIVERSAL_CODES: Readonly<Record<string, ProviderErrorCode>> = {
  service_unavailable: "provider_unavailable",
  SERVICE_UNAVAILABLE: "provider_unavailable",
  unavailable: "provider_unavailable",
  UNAVAILABLE: "provider_unavailable",
  overloaded: "provider_unavailable",
  OVERLOADED: "provider_unavailable",
  overloaded_error: "provider_unavailable",
  server_error: "provider_unavailable",
  SERVER_ERROR: "provider_unavailable",
  internal: "provider_unavailable",
  INTERNAL: "provider_unavailable",
  internal_error: "provider_unavailable",
  INTERNAL_ERROR: "provider_unavailable",
  api_error: "provider_unavailable",
  deadline_exceeded: "provider_unavailable",
  DEADLINE_EXCEEDED: "provider_unavailable",
  rate_limit_exceeded: "rate_limited",
  RATE_LIMIT_EXCEEDED: "rate_limited",
  rate_limit_error: "rate_limited",
  resource_exhausted: "rate_limited",
  RESOURCE_EXHAUSTED: "rate_limited",
  too_many_requests: "rate_limited",
  TOO_MANY_REQUESTS: "rate_limited",
  insufficient_quota: "rate_limited",
  quota_exceeded: "rate_limited",
  authentication_error: "provider_auth",
  permission_error: "provider_auth",
  invalid_api_key: "provider_auth",
  unauthenticated: "provider_auth",
  UNAUTHENTICATED: "provider_auth",
  permission_denied: "provider_auth",
  PERMISSION_DENIED: "provider_auth",
  model_not_found: "model_unavailable"
}

const universalCode = (r: Rejection): ProviderErrorCode | undefined => {
  for (const candidate of [r.code, r.type, r.upstream?.code, r.upstream?.type]) {
    if (candidate === undefined) continue
    const mapped = UNIVERSAL_CODES[candidate]
    if (mapped !== undefined) return mapped
  }
  return undefined
}

export const classifyRejection = (
  r: Rejection,
  declared: Readonly<Record<string, ProviderErrorCode>>
): ProviderErrorCode => {
  const known = r.code === undefined ? undefined : declared[r.code]
  if (known !== undefined) return known
  if (isContextOverflow(r)) return PROVIDER_ERROR_CODE.contextLengthExceeded
  if (
    (r.status === 400 || r.status === 403 || r.status === 404) &&
    [r.message, r.upstream?.message].some((m) => m !== undefined && MODEL_UNAVAILABLE_PROSE.test(m))
  )
    return PROVIDER_ERROR_CODE.modelUnavailable
  const universal = universalCode(r)
  if (universal !== undefined) return universal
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

export const makeOpenAiClient = (options: {
  readonly baseUrl: string
  readonly fetch: typeof globalThis.fetch
  readonly headers?: Readonly<Record<string, string>>
}): OpenAI =>
  new OpenAI({
    apiKey: "unused",
    baseURL: options.baseUrl,
    fetch: options.fetch,
    maxRetries: 0,
    dangerouslyAllowBrowser: true,
    defaultHeaders: { authorization: null, ...options.headers }
  })

export interface ProviderAuthHeadersOptions {
  readonly signal: AbortSignal
  readonly forceRefresh?: boolean
}
export interface ProviderAuth {
  readonly headers: (options: ProviderAuthHeadersOptions) => Promise<Record<string, string>>
}
export type ProviderErrorClass = new (message: string, code?: ProviderErrorCode) => ProviderError
export interface OpenAiStreamMapper<Chunk> {
  readonly chunk: (chunk: Chunk) => ReadonlyArray<ModelStreamItem>
  readonly end: () => ReadonlyArray<ModelStreamItem>
}
export interface OpenAiStreamRequest<Chunk> {
  readonly url: string
  readonly auth: ProviderAuth | undefined
  readonly headers: Readonly<Record<string, string>> | (() => Readonly<Record<string, string>>)
  readonly onAuthRefresh?: () => void
  readonly idleTimeoutMs: number
  readonly maxAttempts: number
  readonly signal: AbortSignal | undefined
  readonly label: string
  readonly errorClass: ProviderErrorClass
  readonly classifyStatus: (status: number, detail: string | undefined) => ProviderErrorCode
  readonly mapStreamError?: (error: APIError) => ProviderError
  readonly open: (options: {
    readonly headers: Readonly<Record<string, string>>
    readonly signal: AbortSignal
  }) => Promise<AsyncIterable<Chunk>>
  readonly mapper: () => OpenAiStreamMapper<Chunk>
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

const apiErrorDetail = (error: APIError): string | undefined => {
  if (error.error !== undefined) {
    if (isRecord(error.error) && ("detail" in error.error || "error" in error.error))
      return JSON.stringify(error.error)
    return JSON.stringify({ error: error.error })
  }
  if (error.status === undefined) return error.message || undefined
  if (error.message === `${error.status} status code (no body)`) return undefined
  const prefix = `${error.status} `
  return error.message.startsWith(prefix) ? error.message.slice(prefix.length) : error.message
}

const openStream = async <Chunk>(
  open: OpenAiStreamRequest<Chunk>["open"],
  options: {
    readonly headers: Readonly<Record<string, string>>
    readonly attempt: AbortController
    readonly idleTimeoutMs: number
    readonly streamName: string
    readonly signal?: AbortSignal
  }
): Promise<AsyncIterable<Chunk>> => {
  let timedOut = false
  let cancelTimer = () => {}
  const pending = new Promise<AsyncIterable<Chunk>>((resolve, reject) => {
    const timer = after(options.idleTimeoutMs, () => {
      timedOut = true
      options.attempt.abort()
      reject(new RetryableProviderError(`${options.streamName} timed out waiting for a response`))
    })
    cancelTimer = timer.cancel
    Promise.resolve()
      .then(() => open({ headers: options.headers, signal: options.attempt.signal }))
      .then(
        (stream) => {
          timer.cancel()
          resolve(stream)
        },
        (cause: unknown) => {
          timer.cancel()
          if (options.signal?.aborted) {
            reject(abortReason(options.signal))
            return
          }
          if (timedOut) {
            reject(
              new RetryableProviderError(`${options.streamName} timed out waiting for a response`)
            )
            return
          }
          reject(cause)
        }
      )
  })
  pending.catch(() => undefined)
  try {
    return await raceAbort(pending, options.signal)
  } finally {
    cancelTimer()
  }
}

const readNextChunk = async <Chunk>(
  iterator: AsyncIterator<Chunk>,
  options: {
    readonly idleTimeoutMs: number
    readonly streamName: string
    readonly label: string
    readonly signal?: AbortSignal
  }
): Promise<IteratorResult<Chunk>> => {
  let cancelTimer = () => {}
  const next = new Promise<IteratorResult<Chunk>>((resolve, reject) => {
    const timer = after(options.idleTimeoutMs, () =>
      reject(new RetryableProviderError(`${options.streamName} became idle`))
    )
    cancelTimer = timer.cancel
    iterator.next().then(
      (result) => {
        timer.cancel()
        resolve(result)
      },
      (cause: unknown) => {
        timer.cancel()
        if (isAbortError(cause) || (cause instanceof DOMException && hasAbortName(cause))) {
          reject(cause)
          return
        }
        if (cause instanceof APIError) {
          reject(cause)
          return
        }
        if (cause instanceof SyntaxError) {
          reject(new SemanticResponseError(`${options.label} returned an invalid SSE event`))
          return
        }
        if (cause instanceof OpenAIError) {
          reject(new RetryableProviderError(`${options.label} returned an empty response body`))
          return
        }
        reject(new RetryableProviderError(errorMessage(cause, `${options.streamName} failed`)))
      }
    )
  })
  next.catch(() => undefined)
  try {
    return await raceAbort(next, options.signal)
  } finally {
    cancelTimer()
  }
}

const normalizeStreamFailure = <Chunk>(
  error: unknown,
  request: OpenAiStreamRequest<Chunk>
): unknown => {
  if (error instanceof APIUserAbortError)
    return new RetryableProviderError(`${request.label} response stream aborted`)
  if (error instanceof APIConnectionError)
    return new RetryableProviderError(
      `${request.label}: ${unreachableMessage(request.url, error.cause ?? error)}`
    )
  if (error instanceof APIError) {
    if (error.status !== undefined) {
      const hints =
        error.headers === undefined
          ? { retryAfter: null, retryAfterMs: null }
          : retryAfterHints(error.headers)
      return new ProviderStatusError({
        label: request.label,
        status: error.status,
        ...hints,
        detail: apiErrorDetail(error),
        classify: request.classifyStatus
      })
    }
    if (request.mapStreamError !== undefined) return request.mapStreamError(error)
  }
  return error
}

export const streamOpenAi = async function* <Chunk>(
  request: OpenAiStreamRequest<Chunk>
): AsyncGenerator<ModelStreamItem> {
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
      ...(typeof request.headers === "function" ? request.headers() : request.headers)
    }
    request.signal?.throwIfAborted()
    forceRefresh = false
    const attempt = new AbortController()
    const propagateAbort = (): void => {
      if (request.signal !== undefined) attempt.abort(abortReason(request.signal))
    }
    request.signal?.addEventListener("abort", propagateAbort, { once: true })
    const mapper = request.mapper()
    const streamName = `${request.label} response stream`
    let iterator: AsyncIterator<Chunk> | undefined
    try {
      const stream = await openStream(request.open, {
        headers,
        attempt,
        idleTimeoutMs: request.idleTimeoutMs,
        streamName,
        ...(request.signal === undefined ? {} : { signal: request.signal })
      })
      iterator = stream[Symbol.asyncIterator]()
      while (true) {
        const next = await readNextChunk(iterator, {
          idleTimeoutMs: request.idleTimeoutMs,
          streamName,
          label: request.label,
          ...(request.signal === undefined ? {} : { signal: request.signal })
        })
        if (next.done) break
        if (request.signal?.aborted) throw abortReason(request.signal)
        for (const item of mapper.chunk(next.value)) {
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
      const failure = normalizeStreamFailure(error, request)
      if (
        !emitted &&
        !authRetried &&
        request.auth !== undefined &&
        failure instanceof HttpStatusError &&
        failure.status === 401
      ) {
        authRetried = true
        forceRefresh = true
        request.onAuthRefresh?.()
        attempts -= 1
        continue
      }
      const delayMs = nextRetry(attempts, failure, { maxAttempts: request.maxAttempts })
      if (delayMs !== undefined) {
        yield {
          _tag: "ProviderStreamRetry",
          attempt: attempts,
          maxAttempts: request.maxAttempts,
          delayMs,
          reason: errorMessage(failure, "Stream failed")
        }
        try {
          await backoffSleep(delayMs, request.signal)
        } catch {
          if (request.signal?.aborted) throw abortReason(request.signal)
          throw new request.errorClass(`${request.label} response retry was interrupted`)
        }
        continue
      }
      if (failure instanceof request.errorClass) throw failure
      if (failure instanceof ProviderError)
        throw new request.errorClass(failure.message, failure.code)
      throw new request.errorClass(`${request.label} response stream failed`)
    } finally {
      request.signal?.removeEventListener("abort", propagateAbort)
      attempt.abort()
      await iterator?.return?.().catch(() => undefined)
    }
  }
}

export interface ProviderSseEvent {
  readonly event: string | undefined
  readonly data: string
}

export interface SseStreamRequest {
  readonly url: string
  readonly body: unknown
  readonly fetch: typeof globalThis.fetch
  readonly auth: ProviderAuth | undefined
  readonly headers: Readonly<Record<string, string>>
  readonly idleTimeoutMs: number
  readonly maxAttempts: number
  readonly signal: AbortSignal | undefined
  readonly label: string
  readonly errorClass: ProviderErrorClass
  readonly classifyStatus: (status: number, detail: string | undefined) => ProviderErrorCode
  readonly mapper: () => OpenAiStreamMapper<ProviderSseEvent>
}

const parseSseBlock = (block: string): ProviderSseEvent | undefined => {
  let event: string | undefined
  const dataLines: string[] = []
  for (const rawLine of block.split(/\r?\n/u)) {
    if (rawLine.startsWith(":") || rawLine.length === 0) continue
    const colon = rawLine.indexOf(":")
    const field = colon < 0 ? rawLine : rawLine.slice(0, colon)
    const rawValue = colon < 0 ? "" : rawLine.slice(colon + 1)
    const value = rawValue.startsWith(" ") ? rawValue.slice(1) : rawValue
    if (field === "event") event = value
    else if (field === "data") dataLines.push(value)
  }
  if (dataLines.length === 0) return undefined
  const data = dataLines.join("\n")
  if (data === "[DONE]") return undefined
  return { event, data }
}

const readSseFrames = async function* (
  body: ReadableStream<Uint8Array>
): AsyncGenerator<ProviderSseEvent> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const parts = buffer.split(/\r?\n\r?\n/u)
      buffer = parts.pop() ?? ""
      for (const part of parts) {
        const frame = parseSseBlock(part)
        if (frame !== undefined) yield frame
      }
    }
    buffer += decoder.decode()
    if (buffer.trim().length > 0) {
      const frame = parseSseBlock(buffer)
      if (frame !== undefined) yield frame
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export const streamSse = (request: SseStreamRequest): AsyncGenerator<ModelStreamItem> =>
  streamOpenAi<ProviderSseEvent>({
    url: request.url,
    auth: request.auth,
    headers: request.headers,
    idleTimeoutMs: request.idleTimeoutMs,
    maxAttempts: request.maxAttempts,
    signal: request.signal,
    label: request.label,
    errorClass: request.errorClass,
    classifyStatus: request.classifyStatus,
    open: async ({ headers, signal }) => {
      let response: Response
      try {
        response = await request.fetch(request.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "text/event-stream",
            ...headers
          },
          body: JSON.stringify(request.body),
          signal
        })
      } catch (error) {
        if (signal.aborted || isAbortError(error)) throw error
        throw new RetryableProviderError(
          `${request.label}: ${unreachableMessage(request.url, error)}`
        )
      }
      if (!response.ok) {
        const detail = await response.text().catch(() => undefined)
        throw new ProviderStatusError({
          label: request.label,
          status: response.status,
          ...retryAfterHints(response.headers),
          detail: detail !== undefined && detail.length > 0 ? detail : undefined,
          classify: request.classifyStatus
        })
      }
      if (response.body === null)
        throw new RetryableProviderError(`${request.label} returned an empty response body`)
      return readSseFrames(response.body)
    },
    mapper: request.mapper
  })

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
