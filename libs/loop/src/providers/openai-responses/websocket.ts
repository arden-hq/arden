import { errorMessage } from "@arden-hq/std/errors"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { abortAfter, every } from "@arden-hq/std/timer"
import {
  DELIVERY_MODE,
  STEERING_MODE,
  type CompletionResponse,
  type Metadata,
  type ModelProvider,
  type ModelProviderRequest,
  type ModelProviderSession,
  type ModelStreamItem,
  type ServiceTier
} from "../../contracts/index.js"
import { isCompletionResponse } from "../../contracts/helpers.js"
import {
  backoffSleep,
  HttpStatusError,
  isRetryableFailure,
  nextRetry,
  raceAbort,
  RetryableProviderError,
  retryDelayMs
} from "../kit/index.js"
import {
  API,
  asRecord,
  hasEncryptedReasoning,
  incompleteReason,
  isResponseErrorCode,
  isUnverifiableEncryptedReasoningRejection,
  makePayload,
  OpenAiResponsesProviderError,
  responseItems,
  responsesRoute,
  type InputItem,
  type InstructionsPlacement,
  type RawResponseEvent,
  type ResponsesPayload
} from "./request.js"
import {
  makeEventMapper,
  responseCode,
  responseErrorType,
  responseFailureMessage,
  responseMessage
} from "./response.js"
import {
  authFingerprint,
  type ResponseContinuation,
  type ResponsesWebSocketPool
} from "./websocket-pool.js"

export type ResponsesTransport = "sse" | "websocket"
type NextRequest = "create" | "automatic" | "required"
type RecoveredRejection = "context" | "missing" | "encrypted_reasoning" | "limit"

export interface ResponsesWebSocket {
  readonly isClosed: () => boolean
  readonly events: AsyncIterable<unknown>
  readonly send: (event: Metadata) => void
  readonly close: () => void
}

export type ConnectResponsesWebSocket = (options: {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly signal: AbortSignal
  readonly onUpgradeHeaders?: (headers: Readonly<Record<string, string>>) => void
}) => Promise<ResponsesWebSocket>

class ConnectionFailure extends Error {
  constructor(cause: unknown) {
    super("OpenAI WebSocket connection failed", { cause })
  }
}

const headerFromRecord = (
  record: Readonly<Record<string, unknown>> | null,
  target: string
): string | undefined => {
  if (record === null) return undefined
  const lower = target.toLowerCase()
  for (const [name, value] of Object.entries(record)) {
    if (name.toLowerCase() === lower && typeof value === "string") {
      const trimmed = value.trim()
      if (trimmed.length > 0) return trimmed
    }
  }
  return undefined
}

const createResponseEvent = (
  payload: ResponsesPayload,
  continuation?: { readonly previousResponseId: string; readonly input: ResponsesPayload["input"] },
  clientMetadata?: Readonly<Record<string, string>>
): Readonly<Record<string, unknown>> => {
  const { stream: _, ...body } = payload
  return {
    type: "response.create",
    ...body,
    ...(continuation === undefined
      ? {}
      : { previous_response_id: continuation.previousResponseId, input: continuation.input }),
    ...(clientMetadata === undefined ? {} : { client_metadata: clientMetadata })
  }
}

const continuationInput = (
  input: ReadonlyArray<Metadata>,
  previous: ReadonlyArray<Metadata>,
  steered: ReadonlyArray<Metadata>
): ReadonlyArray<Metadata> => {
  const seen = new Map<string, number>()
  for (const item of [...previous, ...steered]) {
    const key = JSON.stringify(item)
    seen.set(key, (seen.get(key) ?? 0) + 1)
  }
  return input.filter((item) => {
    if (item.role !== ROLE.user && item.type !== "function_call_output") return false
    const key = JSON.stringify(item)
    const count = seen.get(key) ?? 0
    if (count === 0) return true
    seen.set(key, count - 1)
    return false
  })
}

const SOCKET_RETRY_COOLDOWN_MS = 60_000

const RECOVERY_REASON: Readonly<Record<RecoveredRejection, string | undefined>> = {
  context: "turn context mismatch",
  missing: undefined,
  encrypted_reasoning: "unverifiable encrypted reasoning",
  limit: "WebSocket connection limit reached"
}

export interface FallbackStreamOptions {
  readonly extraHeaders?: () => Readonly<Record<string, string>>
  readonly onResponseHeaders?: (headers: Headers) => void
  readonly onAuthRefresh?: () => void
}

export const openResponsesSession = (options: {
  readonly connect: ConnectResponsesWebSocket
  readonly headers: (signal: AbortSignal, forceRefresh: boolean) => Promise<Record<string, string>>
  readonly websocketHeaders?: Readonly<Record<string, string>>
  readonly requestHeaders?: (request: ModelProviderRequest) => Readonly<Record<string, string>>
  readonly pool?: ResponsesWebSocketPool
  readonly baseUrl: string
  readonly providerId: string
  readonly modelPrefix: string
  readonly defaultInstructions?: string
  readonly instructionsPlacement?: InstructionsPlacement
  readonly omitMaxOutputTokens?: boolean
  readonly maxAttempts: number
  readonly idleTimeoutMs: number
  readonly capabilities: NonNullable<ModelProvider["capabilities"]>
  readonly transport: (model: string, serviceTier?: ServiceTier) => ResponsesTransport
  readonly cacheScopeHeader?: string
  readonly turnStateHeader?: string
  readonly fallback: (
    request: ModelProviderRequest,
    fallbackOptions?: FallbackStreamOptions
  ) => Promise<AsyncIterable<ModelStreamItem>>
}): ModelProviderSession => {
  const lifetime = new AbortController()
  let connection:
    | {
        readonly socket: ResponsesWebSocket
        readonly events: AsyncIterator<unknown>
        readonly createdAt: number
        readonly baseRouteKey: string
        readonly routeKey: string
        readonly authKey: string
        readonly portable: boolean
        readonly boundToTurnState: boolean
      }
    | undefined
  let saved: RawResponseEvent | undefined
  let next: NextRequest = "create"
  let responseId: string | undefined
  let priorInput: ReadonlyArray<Metadata> = []
  let steeredInput: ReadonlyArray<Metadata> = []
  let pending:
    | { readonly kind: "submitted"; readonly target: string }
    | { readonly kind: "accepted"; readonly target: string; readonly id: string }
    | undefined
  let previous: ResponseContinuation | undefined
  let socketUnavailableUntil = 0
  let turnState: string | undefined
  let inFlight = false

  const rememberTurnState = (value: string | null | undefined): void => {
    if (turnState !== undefined || options.turnStateHeader === undefined) return
    const trimmed = value?.trim()
    if (trimmed !== undefined && trimmed.length > 0) turnState = trimmed
  }

  const turnClientMetadata = (): Readonly<Record<string, string>> | undefined =>
    options.turnStateHeader !== undefined && turnState !== undefined
      ? { [options.turnStateHeader]: turnState }
      : undefined

  const runFallback = (request: ModelProviderRequest) => {
    const turnStateHeader = options.turnStateHeader
    return options.fallback(
      request,
      turnStateHeader === undefined
        ? undefined
        : {
            extraHeaders: () => (turnState === undefined ? {} : { [turnStateHeader]: turnState }),
            onResponseHeaders: (headers) => rememberTurnState(headers.get(turnStateHeader)),
            onAuthRefresh: () => {
              turnState = undefined
            }
          }
    )
  }

  const resetLocalState = (): void => {
    connection = undefined
    saved = undefined
    pending = undefined
    next = "create"
    responseId = undefined
    priorInput = []
    steeredInput = []
    previous = undefined
  }

  const close = (): void => {
    connection?.socket.close()
    resetLocalState()
  }

  const releaseOrClose = (): void => {
    const active = connection
    if (
      !inFlight &&
      options.pool !== undefined &&
      active !== undefined &&
      active.portable &&
      !active.boundToTurnState &&
      !active.socket.isClosed() &&
      next === "create" &&
      pending === undefined &&
      Date.now() >= socketUnavailableUntil
    ) {
      const retainedPrevious = previous
      resetLocalState()
      options.pool.release({
        routeKey: active.routeKey,
        authKey: active.authKey,
        socket: active.socket,
        events: active.events,
        createdAt: active.createdAt,
        previous: retainedPrevious
      })
      return
    }
    close()
  }

  const streamAttempt = async function* (
    request: ModelProviderRequest,
    recoveredRejections: Set<RecoveredRejection>,
    forceRefresh: boolean
  ): AsyncGenerator<ModelStreamItem> {
    const capabilities = await options.capabilities(request.model)
    const portable =
      capabilities.steering !== STEERING_MODE.native &&
      capabilities.asyncTools !== DELIVERY_MODE.native
    const hasWebSearch = request.tools.some((tool) => tool.hosted === true)
    const baseRouteKey = JSON.stringify([
      request.model,
      request.cacheScope ?? null,
      request.serviceTier ?? null
    ])
    const routeKey = JSON.stringify([
      request.model,
      request.cacheScope ?? null,
      request.serviceTier ?? null,
      hasWebSearch
    ])
    if (
      connection !== undefined &&
      connection.routeKey !== routeKey &&
      ((next === "create" && pending === undefined) || connection.baseRouteKey !== baseRouteKey)
    )
      releaseOrClose()
    if (portable && connection?.socket.isClosed()) close()
    const signal = AbortSignal.any([
      lifetime.signal,
      ...(request.signal === undefined ? [] : [request.signal])
    ])
    const requestPayload =
      options.omitMaxOutputTokens === true
        ? (({ maxOutputTokens: _, ...rest }) => rest)(request)
        : request
    const payloadRoute = responsesRoute(
      capabilities,
      options.providerId,
      options.instructionsPlacement
    )
    let payload = makePayload(requestPayload, options.modelPrefix, options.defaultInstructions, {
      ...payloadRoute,
      ...(recoveredRejections.has("encrypted_reasoning") ? { stripEncryptedReasoning: true } : {})
    })
    let delta: ReadonlyArray<InputItem> | undefined
    const additionalInput = continuationInput(payload.input, priorInput, steeredInput)
    const automatic = next === "automatic"
    const carry = automatic ? additionalInput.filter((item) => item.role === ROLE.user) : []
    const deferredOutputs =
      automatic && additionalInput.some((item) => item.type === "function_call_output")
    const onAbort = () => connection?.socket.close()
    signal.addEventListener("abort", onAbort, { once: true })
    let polling = false
    let pollFailure: { readonly cause: unknown } | undefined
    let generating = false
    let failedSteer = false
    let terminal: CompletionResponse | undefined
    let terminalRaw: RawResponseEvent | undefined
    let progressed = false
    let completed = false
    let refreshHeaders = forceRefresh
    const map = makeEventMapper({
      requestedModel: request.model,
      toolSearch: request.toolSearch,
      providerId: options.providerId
    })
    let pollWork = Promise.resolve()
    const poll = () => {
      if (
        capabilities.steering !== STEERING_MODE.native ||
        !generating ||
        polling ||
        pending !== undefined ||
        responseId === undefined ||
        signal.aborted
      )
        return
      polling = true
      pollWork = (async () => {
        const target = responseId
        const messages = (await request.steering?.take()) ?? []
        if (messages.length === 0 || signal.aborted || target === undefined) return
        pending = { kind: "submitted", target }
        const input = makePayload(
          { ...request, messages, tools: [], deferredTools: [] },
          options.modelPrefix,
          undefined,
          payloadRoute
        ).input
        steeredInput = [...steeredInput, ...input]
        if (connection === undefined)
          throw new Error("Responses socket closed before the steer was sent")
        connection.socket.send({ type: "response.steer", previous_response_id: target, input })
      })()
        .catch((cause: unknown) => {
          pollFailure = { cause }
          connection?.socket.close()
        })
        .finally(() => {
          polling = false
        })
    }
    const timer = every(100, poll)
    const connect = async (allowPooled = true) => {
      const refreshing = refreshHeaders
      if (refreshing) {
        turnState = undefined
        options.pool?.invalidate(routeKey)
      }
      const headers = await options.headers(signal, refreshing)
      refreshHeaders = false
      const authKey = authFingerprint(headers)
      const turnStateHeader = options.turnStateHeader
      const boundToTurnState = turnStateHeader !== undefined && turnState !== undefined
      if (
        allowPooled &&
        !refreshing &&
        !boundToTurnState &&
        portable &&
        options.pool !== undefined
      ) {
        const pooled = options.pool.checkout({ routeKey, authKey })
        if (pooled !== undefined) {
          previous = pooled.previous
          return {
            socket: pooled.socket,
            events: pooled.events,
            createdAt: pooled.createdAt,
            baseRouteKey,
            routeKey,
            authKey,
            portable,
            boundToTurnState: false
          }
        }
      }
      const dynamicHeaders = options.requestHeaders?.(request)
      const connectAbort = new AbortController()
      const forwardConnectAbort = () => connectAbort.abort(signal.reason)
      if (signal.aborted) forwardConnectAbort()
      else signal.addEventListener("abort", forwardConnectAbort, { once: true })
      const socket = await options
        .connect({
          url: `${options.baseUrl.replace(/^http/, "ws")}/responses`,
          headers: {
            ...headers,
            ...options.websocketHeaders,
            ...dynamicHeaders,
            ...(options.cacheScopeHeader === undefined || request.cacheScope === undefined
              ? {}
              : { [options.cacheScopeHeader]: request.cacheScope }),
            ...(turnStateHeader === undefined || turnState === undefined
              ? {}
              : { [turnStateHeader]: turnState })
          },
          ...(turnStateHeader === undefined
            ? {}
            : {
                onUpgradeHeaders: (upgradeHeaders) =>
                  rememberTurnState(headerFromRecord(upgradeHeaders, turnStateHeader))
              }),
          signal: connectAbort.signal
        })
        .catch((cause: unknown) => {
          throw new ConnectionFailure(cause)
        })
        .finally(() => {
          signal.removeEventListener("abort", forwardConnectAbort)
        })
      return {
        socket,
        events: socket.events[Symbol.asyncIterator](),
        createdAt: options.pool?.now() ?? Date.now(),
        baseRouteKey,
        routeKey,
        authKey,
        portable,
        boundToTurnState
      }
    }
    inFlight = true
    try {
      connection ??= await connect()
      if (capabilities.steering !== STEERING_MODE.native && previous !== undefined) {
        const { input, stream: _, ...props } = payload
        if (
          JSON.stringify(props) === previous.properties &&
          input.length >= previous.input.length &&
          previous.input.every((item, i) => item === JSON.stringify(input[i]))
        )
          delta = [...previous.pendingInput, ...input.slice(previous.input.length)]
      }
      if (next !== "automatic") {
        const clientMetadata = turnClientMetadata()
        if (next === "required" && responseId !== undefined) {
          if (!additionalInput.some((item) => item.type === "function_call_output"))
            throw new OpenAiResponsesProviderError("Steering continuation requires tool output")
          connection.socket.send(
            createResponseEvent(
              payload,
              { previousResponseId: responseId, input: additionalInput },
              clientMetadata
            )
          )
        } else {
          connection.socket.send(
            createResponseEvent(
              payload,
              delta === undefined || previous === undefined
                ? undefined
                : { previousResponseId: previous.responseId, input: delta },
              clientMetadata
            )
          )
        }
      }
      next = "create"
      priorInput = payload.input
      while (true) {
        if (pollFailure !== undefined) throw pollFailure.cause
        const deadline = abortAfter(options.idleTimeoutMs)
        let read: IteratorResult<unknown>
        try {
          read =
            saved !== undefined
              ? { done: false, value: saved }
              : await raceAbort(
                  connection.events.next(),
                  AbortSignal.any([signal, deadline.signal])
                )
        } catch (cause) {
          if (deadline.signal.aborted && !signal.aborted)
            throw new RetryableProviderError("OpenAI WebSocket response stream timed out")
          throw cause
        } finally {
          deadline.cancel()
        }
        saved = undefined
        if (read.done)
          throw new RetryableProviderError(
            "OpenAI WebSocket disconnected before response completion"
          )
        const event = asRecord(read.value)
        if (event === null || typeof event.type !== "string")
          throw new OpenAiResponsesProviderError("Invalid OpenAI WebSocket event")
        if (event.type === "response.metadata" || event.type === "codex.response.metadata") {
          if (options.turnStateHeader !== undefined) {
            rememberTurnState(headerFromRecord(asRecord(event.headers), options.turnStateHeader))
          }
          continue
        }
        if (
          event.type.startsWith("response.") &&
          event.type !== "response.created" &&
          event.type !== "response.failed"
        )
          progressed = true
        const code = responseCode(event)
        let recovery: RecoveredRejection | undefined
        if (!progressed) {
          if (
            event.type === "error" &&
            code === "native_turn_context_mismatch" &&
            portable &&
            !automatic &&
            !recoveredRejections.has("context")
          )
            recovery = "context"
          else if (
            event.type === "error" &&
            code === "websocket_connection_limit_reached" &&
            portable &&
            !automatic &&
            !recoveredRejections.has("limit")
          )
            recovery = "limit"
          else if (
            event.type === "error" &&
            code === "previous_response_not_found" &&
            delta !== undefined &&
            !recoveredRejections.has("missing")
          )
            recovery = "missing"
          else if (
            (event.type === "error" || event.type === "response.failed") &&
            isUnverifiableEncryptedReasoningRejection({
              code,
              type: responseErrorType(event),
              message: responseMessage(event)
            }) &&
            !automatic &&
            !recoveredRejections.has("encrypted_reasoning") &&
            hasEncryptedReasoning(payload)
          )
            recovery = "encrypted_reasoning"
        }
        if (recovery !== undefined) {
          recoveredRejections.add(recovery)
          const reason = RECOVERY_REASON[recovery]
          if (reason !== undefined)
            yield { _tag: "ProviderStreamRetry", attempt: 1, maxAttempts: 2, delayMs: 0, reason }
          if (recovery === "context" || recovery === "limit") {
            options.pool?.invalidate(routeKey)
            close()
            delta = undefined
            connection = await connect(false)
          } else if (recovery === "missing") {
            previous = undefined
            delta = undefined
          } else {
            generating = false
            responseId = undefined
            previous = undefined
            delta = undefined
            payload = makePayload(
              requestPayload,
              options.modelPrefix,
              options.defaultInstructions,
              {
                ...payloadRoute,
                stripEncryptedReasoning: true
              }
            )
            if (connection.socket.isClosed()) {
              options.pool?.invalidate(routeKey)
              close()
              connection = await connect(false)
            }
          }
          connection.socket.send(createResponseEvent(payload, undefined, turnClientMetadata()))
          priorInput = payload.input
          continue
        }
        if (event.type === "error" && isResponseErrorCode(code))
          throw new OpenAiResponsesProviderError(responseFailureMessage(event))
        if (event.type === "response.created") {
          if (terminal !== undefined) {
            saved = event
            next = "automatic"
            completed = true
            yield { ...terminal, continuation: true }
            return
          }
          const response = asRecord(event.response)
          if (typeof response?.id !== "string")
            throw new OpenAiResponsesProviderError("Missing OpenAI response identity")
          responseId = response.id
          if (automatic || pending?.kind === "accepted") {
            pending = undefined
            steeredInput = []
          }
          generating = true
          if (carry.length > 0) {
            pending = { kind: "submitted", target: responseId }
            steeredInput = carry
            connection.socket.send({
              type: "response.steer",
              previous_response_id: responseId,
              input: carry
            })
          } else poll()
        }
        if (event.type === "response.steer.accepted") {
          const steer = asRecord(event.steer)
          if (
            pending === undefined ||
            steer?.previous_response_id !== pending.target ||
            typeof steer.id !== "string"
          )
            throw new OpenAiResponsesProviderError("Unexpected steering acknowledgement")
          pending = { kind: "accepted", target: pending.target, id: steer.id }
          continue
        }
        if (event.type === "response.steer.failed") {
          pending = undefined
          failedSteer = true
          if (terminal !== undefined) {
            completed = true
            yield { ...terminal, continuation: true }
            return
          }
          continue
        }
        if (event.type === "response.steer.pending") {
          if (terminal === undefined)
            throw new OpenAiResponsesProviderError("Steering pending without a completed response")
          next = "required"
          completed = true
          yield { ...terminal, continuation: true }
          return
        }
        if (event.type === "response.completed" || event.type === "response.incomplete") {
          generating = false
          await pollWork
          terminalRaw = event
        }
        const steered = incompleteReason(event) === "steered"
        for (const item of map(
          event.type === "response.incomplete" && steered
            ? { ...event, type: "response.completed" }
            : event
        )) {
          if (isCompletionResponse(item)) terminal = item
          else yield item
        }
        if (terminal !== undefined && pending === undefined) {
          if (terminalRaw?.type === "response.incomplete" && steered)
            throw new OpenAiResponsesProviderError("Steered response has no tracked steering input")
          const completedId = asRecord(terminalRaw?.response)?.id
          previous = undefined
          if (
            terminalRaw?.type === "response.completed" &&
            typeof completedId === "string" &&
            capabilities.steering !== STEERING_MODE.native
          ) {
            const out = responseItems(
              {
                role: ROLE.assistant,
                tool_calls: terminal.message.tool_calls ?? [],
                ...(terminal.message.provider_state === undefined
                  ? {}
                  : { provider_state: terminal.message.provider_state }),
                ...(terminal.message.origin === undefined
                  ? {}
                  : { origin: terminal.message.origin })
              },
              new Set(
                [...request.tools, ...request.deferredTools].flatMap((t) =>
                  t.async === true ? [t.name] : []
                )
              ),
              { provider: options.providerId, api: API, requested_model: request.model }
            )
            if (out !== undefined) {
              const { input: _, stream: __, ...props } = payload
              previous = {
                responseId: completedId,
                properties: JSON.stringify(props),
                input: [...payload.input, ...out].map((i) => JSON.stringify(i)),
                pendingInput: out.filter(
                  (i) => i.type === "tool_search_output" && i.execution === "client"
                )
              }
            }
          }
          completed = true
          yield deferredOutputs || failedSteer ? { ...terminal, continuation: true } : terminal
          return
        }
      }
    } catch (cause) {
      close()
      throw cause
    } finally {
      generating = false
      timer.cancel()
      await pollWork
      if (!completed) close()
      inFlight = false
      signal.removeEventListener("abort", onAbort)
    }
  }

  return {
    close: () => {
      releaseOrClose()
      lifetime.abort()
    },
    stream: async function* (request): AsyncGenerator<ModelStreamItem> {
      if (
        options.transport(request.model, request.serviceTier) !== "websocket" ||
        Date.now() < socketUnavailableUntil
      ) {
        close()
        yield* await runFallback(request)
        return
      }
      const signal = AbortSignal.any([
        lifetime.signal,
        ...(request.signal === undefined ? [] : [request.signal])
      ])
      const recoveredRejections = new Set<RecoveredRejection>()
      let authRetried = false
      let forceRefresh = false
      for (let attempt = 1; ; attempt++) {
        signal.throwIfAborted()
        const capabilities = await options.capabilities(request.model)
        const boundary = next === "create" && pending === undefined
        const portable =
          capabilities.steering !== STEERING_MODE.native &&
          capabilities.asyncTools !== DELIVERY_MODE.native
        try {
          const refresh = forceRefresh
          forceRefresh = false
          yield* streamAttempt(request, recoveredRejections, refresh)
          return
        } catch (failure) {
          const cause = failure instanceof ConnectionFailure ? failure.cause : failure
          if (signal.aborted || !boundary || (!portable && !(failure instanceof ConnectionFailure)))
            throw cause
          if (
            !authRetried &&
            failure instanceof ConnectionFailure &&
            cause instanceof HttpStatusError &&
            cause.status === 401
          ) {
            authRetried = true
            forceRefresh = true
            attempt--
            continue
          }
          if (!isRetryableFailure(cause)) throw cause
          const delayMs = nextRetry(attempt, cause, { maxAttempts: options.maxAttempts })
          if (delayMs === undefined) {
            const fallbackDelayMs =
              cause instanceof HttpStatusError &&
              (cause.retryAfter !== null || cause.retryAfterMs !== null)
                ? retryDelayMs(attempt, cause)
                : 0
            socketUnavailableUntil = Date.now() + SOCKET_RETRY_COOLDOWN_MS
            yield {
              _tag: "ProviderStreamRetry",
              attempt,
              maxAttempts: options.maxAttempts + 1,
              delayMs: fallbackDelayMs,
              reason: `${errorMessage(cause, "WebSocket failed")}; falling back to HTTP`
            }
            if (fallbackDelayMs > 0) await backoffSleep(fallbackDelayMs, signal)
            signal.throwIfAborted()
            yield* await runFallback(request)
            return
          }
          yield {
            _tag: "ProviderStreamRetry",
            attempt,
            maxAttempts: options.maxAttempts,
            delayMs,
            reason: errorMessage(cause, "WebSocket failed")
          }
          await backoffSleep(delayMs, signal)
        }
      }
    }
  }
}
