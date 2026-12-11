import type OpenAI from "openai"
import {
  MODEL_PROVIDER_PROTOCOL,
  MODEL_STREAM_ITEM_TAG,
  type ModelCapabilities,
  type ModelProvider,
  type ModelProviderRequest,
  type ModelStreamItem,
  type ServiceTier
} from "../../contracts/index.js"
import {
  checkTransportOptions,
  DEFAULT_MAX_ATTEMPTS,
  makeOpenAiClient,
  providerAuthHeaders,
  SemanticResponseError,
  streamOpenAi,
  type OpenAiStreamMapper,
  type ProviderAuth,
  type ProviderAuthHeadersOptions
} from "../kit/index.js"
import {
  asRecord,
  DEFAULT_PROVIDER_ID,
  hasEncryptedReasoning,
  isUnverifiableEncryptedReasoningError,
  makePayload,
  OpenAiResponsesProviderError,
  responsesRoute,
  statusFailureCode,
  type InstructionsPlacement,
  type ResponsesPayload
} from "./request.js"
import { makeEventMapper, responseStreamError } from "./response.js"
import { makeResponsesWebSocketPool, type WebSocketPoolOptions } from "./websocket-pool.js"
import {
  openResponsesSession,
  type ConnectResponsesWebSocket,
  type FallbackStreamOptions,
  type ResponsesTransport
} from "./websocket.js"

export {
  makePayload,
  OpenAiResponsesProviderError,
  statusFailureCode,
  type InstructionsPlacement,
  type ResponsesPayload
} from "./request.js"
export type { WebSocketPoolOptions } from "./websocket-pool.js"
export type { ConnectResponsesWebSocket, ResponsesWebSocket } from "./websocket.js"
export type OpenAiResponsesAuthHeadersOptions = ProviderAuthHeadersOptions
export type OpenAiResponsesAuth = ProviderAuth

export interface OpenAiResponsesProviderOptions {
  readonly connectWebSocket?: ConnectResponsesWebSocket
  readonly websocketHeaders?: Readonly<Record<string, string>>
  readonly websocketPool?: boolean | WebSocketPoolOptions
  readonly requestHeaders?: (request: ModelProviderRequest) => Readonly<Record<string, string>>
  readonly transport?: (model: string, serviceTier?: ServiceTier) => ResponsesTransport
  readonly capabilities?: ModelProvider["capabilities"]
  readonly auth: OpenAiResponsesAuth
  readonly fetch?: typeof globalThis.fetch
  readonly baseUrl?: string
  readonly providerId?: string
  readonly label?: string
  readonly idleTimeoutMs?: number
  readonly maxAttempts?: number
  readonly modelPrefix?: string
  readonly defaultInstructions?: string
  readonly instructionsPlacement?: InstructionsPlacement
  readonly omitMaxOutputTokens?: boolean
  readonly cacheScopeHeader?: string
  readonly turnStateHeader?: string
}

const LABEL = "OpenAI"
const DEFAULT_CAPABILITIES: ModelCapabilities = Object.freeze({
  hostedTools: Object.freeze(["web_search"]),
  structuredOutput: "native",
  asyncTools: "message",
  steering: "boundary"
})

interface ResolvedOptions {
  readonly auth: OpenAiResponsesAuth
  readonly client: OpenAI
  readonly url: string
  readonly baseUrl: string
  readonly providerId: string
  readonly label: string
  readonly idleTimeoutMs: number
  readonly maxAttempts: number
  readonly cacheScopeHeader: string | undefined
  readonly requestHeaders:
    | ((request: ModelProviderRequest) => Readonly<Record<string, string>>)
    | undefined
}

const streamResponse = (
  request: ModelProviderRequest,
  options: ResolvedOptions,
  payload: ResponsesPayload,
  fallbackOptions?: FallbackStreamOptions
): AsyncGenerator<ModelStreamItem> => {
  const body = payload as unknown as OpenAI.Responses.ResponseCreateParamsStreaming
  return streamOpenAi({
    url: options.url,
    auth: options.auth,
    headers: () => ({
      ...options.requestHeaders?.(request),
      ...(options.cacheScopeHeader === undefined || request.cacheScope === undefined
        ? {}
        : { [options.cacheScopeHeader]: request.cacheScope }),
      ...fallbackOptions?.extraHeaders?.()
    }),
    ...(fallbackOptions?.onAuthRefresh === undefined
      ? {}
      : { onAuthRefresh: fallbackOptions.onAuthRefresh }),
    idleTimeoutMs: options.idleTimeoutMs,
    maxAttempts: options.maxAttempts,
    signal: request.signal,
    label: options.label,
    errorClass: OpenAiResponsesProviderError,
    classifyStatus: (status, detail) => statusFailureCode(status, detail ?? null),
    mapStreamError: (error) => {
      const record = asRecord(error.error)
      if (record === null)
        return responseStreamError({ type: "error", message: error.message }, options.label)
      return responseStreamError(
        "error" in record || "type" in record ? record : { type: "error", error: record },
        options.label
      )
    },
    open: async ({ headers, signal }) => {
      const { data, response } = await options.client.responses
        .create(body, { headers, signal })
        .withResponse()
      fallbackOptions?.onResponseHeaders?.(response.headers)
      return data
    },
    mapper: (): OpenAiStreamMapper<unknown> => {
      const map = makeEventMapper({
        requestedModel: request.model,
        toolSearch: request.toolSearch,
        providerId: options.providerId,
        label: options.label
      })
      return {
        chunk: (event) => {
          const record = asRecord(event)
          if (record === null)
            throw new SemanticResponseError(`${options.label} returned an invalid SSE event`)
          return map(record)
        },
        end: () => []
      }
    }
  })
}

const streamWithEncryptedReasoningRecovery = async function* (
  request: ModelProviderRequest,
  options: ResolvedOptions,
  payload: ResponsesPayload,
  strippedPayload: () => ResponsesPayload,
  fallbackOptions?: FallbackStreamOptions
): AsyncGenerator<ModelStreamItem> {
  let emitted = false
  try {
    for await (const item of streamResponse(request, options, payload, fallbackOptions)) {
      if (item._tag !== MODEL_STREAM_ITEM_TAG.providerStreamRetry) emitted = true
      yield item
    }
    return
  } catch (error) {
    if (
      emitted ||
      request.signal?.aborted === true ||
      !hasEncryptedReasoning(payload) ||
      !isUnverifiableEncryptedReasoningError(error)
    )
      throw error
  }
  yield {
    _tag: "ProviderStreamRetry",
    attempt: 1,
    maxAttempts: 2,
    delayMs: 0,
    reason: "unverifiable encrypted reasoning"
  }
  yield* streamResponse(request, options, strippedPayload(), fallbackOptions)
}

export const makeOpenAiResponsesProvider = (
  options: OpenAiResponsesProviderOptions
): ModelProvider => {
  const label = options.label?.trim() ? options.label : LABEL
  checkTransportOptions({
    label,
    idleTimeoutMs: options.idleTimeoutMs,
    maxAttempts: options.maxAttempts,
    errorClass: OpenAiResponsesProviderError
  })
  const rawBaseUrl = options.baseUrl ?? "https://api.openai.com/v1"
  const baseUrl = rawBaseUrl.endsWith("/") ? rawBaseUrl.slice(0, -1) : rawBaseUrl
  const client = makeOpenAiClient({
    baseUrl,
    fetch: options.fetch ?? globalThis.fetch
  })
  const resolved: ResolvedOptions = Object.freeze({
    auth: options.auth,
    client,
    url: client.buildURL("/responses", null),
    baseUrl,
    providerId: options.providerId ?? DEFAULT_PROVIDER_ID,
    label,
    idleTimeoutMs: options.idleTimeoutMs ?? 120_000,
    maxAttempts: options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    cacheScopeHeader: options.cacheScopeHeader,
    requestHeaders: options.requestHeaders
  })
  const modelPrefix = options.modelPrefix ?? ""
  const defaultInstructions = options.defaultInstructions
  const instructionsPlacement = options.instructionsPlacement
  const connectWebSocket = options.connectWebSocket
  const pool =
    options.websocketPool === undefined || options.websocketPool === false
      ? undefined
      : makeResponsesWebSocketPool(options.websocketPool === true ? {} : options.websocketPool)
  const declared: NonNullable<ModelProvider["capabilities"]> =
    options.capabilities ?? (() => DEFAULT_CAPABILITIES)
  const capabilities: NonNullable<ModelProvider["capabilities"]> =
    options.omitMaxOutputTokens === true
      ? async (model) => ({ ...(await declared(model)), outputLimit: "omitted" })
      : declared
  const streamWithOptions = async (
    request: ModelProviderRequest,
    fallbackOptions?: FallbackStreamOptions
  ) => {
    const payloadRequest =
      options.omitMaxOutputTokens === true
        ? (({ maxOutputTokens: _, ...rest }) => rest)(request)
        : request
    const route = responsesRoute(
      await capabilities(request.model),
      resolved.providerId,
      instructionsPlacement
    )
    const payload = makePayload(payloadRequest, modelPrefix, defaultInstructions, route)
    return streamWithEncryptedReasoningRecovery(
      request,
      resolved,
      payload,
      () =>
        makePayload(payloadRequest, modelPrefix, defaultInstructions, {
          ...route,
          stripEncryptedReasoning: true
        }),
      fallbackOptions
    )
  }
  const stream = (request: ModelProviderRequest) => streamWithOptions(request)
  return Object.freeze({
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities,
    stream,
    ...(connectWebSocket === undefined
      ? {}
      : {
          openSession: () =>
            openResponsesSession({
              connect: connectWebSocket,
              headers: (signal, forceRefresh) =>
                providerAuthHeaders({
                  auth: resolved.auth,
                  signal,
                  forceRefresh,
                  errorClass: OpenAiResponsesProviderError
                }),
              ...(options.websocketHeaders === undefined
                ? {}
                : { websocketHeaders: options.websocketHeaders }),
              ...(options.requestHeaders === undefined
                ? {}
                : { requestHeaders: options.requestHeaders }),
              ...(pool === undefined ? {} : { pool }),
              baseUrl: resolved.baseUrl,
              providerId: resolved.providerId,
              modelPrefix,
              ...(defaultInstructions === undefined ? {} : { defaultInstructions }),
              ...(instructionsPlacement === undefined ? {} : { instructionsPlacement }),
              ...(options.omitMaxOutputTokens === undefined
                ? {}
                : { omitMaxOutputTokens: options.omitMaxOutputTokens }),
              maxAttempts: resolved.maxAttempts,
              idleTimeoutMs: resolved.idleTimeoutMs,
              capabilities,
              transport: options.transport ?? (() => "sse"),
              ...(options.cacheScopeHeader === undefined
                ? {}
                : { cacheScopeHeader: options.cacheScopeHeader }),
              ...(options.turnStateHeader === undefined
                ? {}
                : { turnStateHeader: options.turnStateHeader }),
              fallback: streamWithOptions
            })
        })
  })
}
