import { isRecord } from "@arden-hq/std/json"
import { parseJsonText } from "@arden-hq/std/json-text"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import {
  CONTENT_BLOCK_TYPE,
  MODEL_PROVIDER_PROTOCOL,
  STRUCTURED_OUTPUT_SUPPORT,
  ToolChoice,
  type AssistantMessage,
  type ChatMessage,
  type JsonObject,
  type ModelCapabilities,
  type ModelProvider,
  type ModelProviderRequest,
  type ProviderToolCall,
  type ToolDeclaration
} from "../../contracts/index.js"
import { isToolCallPart, loadedToolNames } from "../../contracts/helpers.js"
import { PROVIDER_ERROR_CODE, type ProviderErrorCode } from "../../errors.js"
import {
  checkTransportOptions,
  contextBlockText,
  DEFAULT_MAX_ATTEMPTS,
  isImageMediaType,
  isToolSearchCall,
  MISSING_TOOL_OUTPUT,
  orderToolHistory,
  projectToolHistory,
  ProviderError,
  rendersAsText,
  sameRoute,
  streamSse,
  TOOL_SEARCH_TOOL_NAME,
  type MessageRoute,
  type ProviderAuth,
  type ToolHistoryBatch,
  type ToolHistoryWire
} from "../kit/index.js"
import { SKIP_THOUGHT_SIGNATURE_VALIDATOR } from "../google-interactions/capabilities.js"
import { API, makeGeminiStreamMapper, statusFailureCode } from "./stream.js"

export { API, errorFrameFailure, statusFailureCode } from "./stream.js"
export type { ProviderAuth, ProviderAuthHeadersOptions } from "../kit/index.js"

export const GEMINI_THINKING_MODE = {
  level: "level",
  budget: "budget",
  none: "none"
} as const
export type GeminiThinkingMode = (typeof GEMINI_THINKING_MODE)[keyof typeof GEMINI_THINKING_MODE]

export class GoogleGeminiProviderError extends ProviderError {
  override readonly name = "GoogleGeminiProviderError"
  constructor(message: string, code: ProviderErrorCode = "provider_error") {
    super(message, { code, retryable: false })
  }
}

type GeminiPart =
  | { readonly text: string; readonly thought?: boolean; readonly thoughtSignature?: string }
  | { readonly inlineData: { readonly mimeType: string; readonly data: string } }
  | {
      readonly functionCall: {
        readonly id?: string
        readonly name: string
        readonly args: Readonly<Record<string, unknown>>
      }
      readonly thoughtSignature?: string
    }
  | {
      readonly functionResponse: {
        readonly id?: string
        readonly name: string
        readonly response: { readonly output: string }
      }
    }
  | JsonObject

interface GeminiContent {
  readonly role: typeof ROLE.user | "model"
  readonly parts: ReadonlyArray<GeminiPart>
}

interface OrderedItem {
  readonly content: GeminiContent
  readonly callIds: ReadonlyArray<string>
  readonly answerId: string | undefined
}

export interface GoogleGeminiPayload {
  readonly [key: string]: unknown
  readonly systemInstruction?: { readonly parts: ReadonlyArray<{ readonly text: string }> }
  readonly contents: ReadonlyArray<GeminiContent>
  readonly tools?: ReadonlyArray<{
    readonly functionDeclarations: ReadonlyArray<{
      readonly name: string
      readonly description: string
      readonly parametersJsonSchema: Readonly<Record<string, unknown>>
    }>
  }>
  readonly toolConfig?: {
    readonly functionCallingConfig: { readonly mode: "AUTO" | "ANY" | "NONE" }
  }
  readonly generationConfig?: Readonly<Record<string, unknown>>
}

interface PayloadContext {
  readonly providerId: string
  readonly label: string
  readonly thinkingMode: GeminiThinkingMode
  readonly structuredOutput: boolean
  readonly imageInput: boolean
}

const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
const IMAGE_OMITTED = "(image omitted: this model does not take image input)"

const THINKING_BUDGETS: Readonly<Record<string, number>> = {
  minimal: 512,
  low: 2_048,
  medium: 8_192,
  high: 24_576
}

const THINKING_LEVELS: Readonly<Record<string, string>> = {
  minimal: "MINIMAL",
  low: "LOW",
  medium: "MEDIUM",
  high: "HIGH",
  xhigh: "XHIGH"
}

const textContent = (message: ChatMessage, label: string): string => {
  if (typeof message.content === "string") return message.content
  if (message.content === null || message.content === undefined) return ""
  throw new GoogleGeminiProviderError(`${label} supports text-only ${message.role} message content`)
}

const parseToolArgs = (raw: string): Readonly<Record<string, unknown>> => {
  if (raw.trim().length === 0) return {}
  try {
    const parsed: unknown = parseJsonText(raw)
    return isRecord(parsed) ? parsed : { value: parsed }
  } catch {
    return {}
  }
}

const userParts = (
  content: string | null | undefined | ReadonlyArray<unknown>,
  imageInput: boolean,
  label: string
): ReadonlyArray<GeminiPart> => {
  if (typeof content === "string") return content.length === 0 ? [] : [{ text: content }]
  if (content === null || content === undefined) return []
  return content.flatMap((block): ReadonlyArray<GeminiPart> => {
    if (isRecord(block) && block.type === CONTENT_BLOCK_TYPE.text && typeof block.text === "string")
      return block.text.length === 0 ? [] : [{ text: block.text }]
    const context = contextBlockText(block)
    if (context !== undefined) return [{ text: context }]
    if (isRecord(block) && block.type === CONTENT_BLOCK_TYPE.image) {
      if (!imageInput) return [{ text: IMAGE_OMITTED }]
      if (
        isImageMediaType(block.media_type) &&
        typeof block.data === "string" &&
        block.data.length > 0
      ) {
        return [{ inlineData: { mimeType: block.media_type, data: block.data } }]
      }
    }
    throw new GoogleGeminiProviderError(`${label} received unsupported user content`)
  })
}

const searchesOf = (message: AssistantMessage): ReadonlyArray<ProviderToolCall> =>
  (message.provider_tool_calls ?? []).filter(isToolSearchCall)

const isJsonObject = (value: unknown): value is JsonObject => isRecord(value)

const replayParts = (
  message: AssistantMessage,
  route: MessageRoute
): ReadonlyArray<JsonObject> | undefined => {
  if (message.origin === undefined || !sameRoute(message.origin, route)) return undefined
  const state = message.provider_state?.[API]
  const raw = isRecord(state) ? state.parts : undefined
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const valid = raw.filter(isJsonObject)
  return valid.length > 0 ? valid : undefined
}

const assistantItem = (
  message: AssistantMessage,
  route: MessageRoute,
  label: string,
  callNames: Map<string, string>,
  includeSearchCalls: boolean
): OrderedItem | undefined => {
  const searches = includeSearchCalls ? searchesOf(message) : []
  const runtimeCalls = message.tool_calls ?? []
  for (const call of searches) callNames.set(call.id, call.name)
  for (const call of runtimeCalls) callNames.set(call.id, call.function.name)
  const callIds = [...searches.map((c) => c.id), ...runtimeCalls.map((c) => c.id)]

  const replayed = replayParts(message, route)
  if (replayed !== undefined) {
    const filtered = includeSearchCalls
      ? replayed
      : replayed.filter(
          (part) =>
            !(isRecord(part.functionCall) && part.functionCall.name === TOOL_SEARCH_TOOL_NAME)
        )
    if (filtered.length > 0) {
      return {
        content: { role: "model", parts: filtered },
        callIds,
        answerId: undefined
      }
    }
    return undefined
  }

  const text = textContent(message, label)
  const written = new Map<string, GeminiPart>([
    ...searches.map((call): [string, GeminiPart] => [
      call.id,
      {
        functionCall: {
          id: call.id,
          name: call.name,
          args: isRecord(call.arguments) ? call.arguments : {}
        },
        thoughtSignature: SKIP_THOUGHT_SIGNATURE_VALIDATOR
      }
    ]),
    ...runtimeCalls.map((call): [string, GeminiPart] => [
      call.id,
      {
        functionCall: {
          id: call.id,
          name: call.function.name,
          args: parseToolArgs(call.function.arguments)
        },
        thoughtSignature: SKIP_THOUGHT_SIGNATURE_VALIDATOR
      }
    ])
  ])
  const ordered = (message.output_parts ?? [])
    .filter(isToolCallPart)
    .map((part) => part.tool_call_id)
  const callParts = [
    ...new Set([...ordered.filter((id) => written.has(id)), ...written.keys()])
  ].flatMap((id) => {
    const part = written.get(id)
    return part === undefined ? [] : [part]
  })
  const parts: GeminiPart[] = [...(text.length === 0 ? [] : [{ text }]), ...callParts]
  if (parts.length === 0) return undefined
  return {
    content: { role: "model", parts },
    callIds,
    answerId: undefined
  }
}

const mergeContents = (items: ReadonlyArray<OrderedItem>): ReadonlyArray<GeminiContent> => {
  const merged: GeminiContent[] = []
  for (const { content } of items) {
    const previous = merged.at(-1)
    if (previous !== undefined && previous.role === content.role) {
      merged[merged.length - 1] = {
        role: previous.role,
        parts: [...previous.parts, ...content.parts]
      }
    } else {
      merged.push(content)
    }
  }
  return merged
}

const thinkingConfigOf = (
  effort: string | undefined,
  mode: GeminiThinkingMode
): JsonObject | undefined => {
  if (effort === undefined || mode === GEMINI_THINKING_MODE.none) return undefined
  if (effort === "none") {
    return mode === GEMINI_THINKING_MODE.budget ? { thinkingBudget: 0 } : undefined
  }
  if (mode === GEMINI_THINKING_MODE.level) {
    const level = THINKING_LEVELS[effort]
    return level === undefined ? undefined : { includeThoughts: true, thinkingLevel: level }
  }
  const budget = THINKING_BUDGETS[effort] ?? 8_192
  return { includeThoughts: true, thinkingBudget: budget }
}

const buildPayload = (
  request: ModelProviderRequest,
  context: PayloadContext
): GoogleGeminiPayload => {
  const { label } = context
  const fail = (message: string) => new GoogleGeminiProviderError(`${label} ${message}`)
  if (request.model.trim().length === 0) throw fail("needs a model ID")
  if (request.responseFormat !== undefined && !context.structuredOutput)
    throw fail("route does not constrain output to a JSON schema")

  const search = request.toolSearch
  let declared: ReadonlyArray<ToolDeclaration> = request.tools
  if (search !== undefined) {
    const core = new Set(request.tools.map((tool) => tool.name))
    const loaded = [...loadedToolNames(request.messages)].filter((name) => !core.has(name))
    declared = [
      ...request.tools,
      {
        name: TOOL_SEARCH_TOOL_NAME,
        description: search.description,
        parameters: search.parameters
      },
      ...search.lookup(loaded)
    ]
  }
  const declarations = declared.map((tool) => {
    if (tool.hosted === true) throw fail(`has no hosted tool ${tool.name}`)
    return {
      name: tool.name,
      description: tool.description,
      parametersJsonSchema: tool.parameters
    }
  })
  const names = declarations.map((tool) => tool.name)
  const repeated = names.find((name, index) => names.indexOf(name) !== index)
  if (repeated !== undefined) throw fail(`declares the tool ${repeated} twice`)
  if (request.toolChoice === ToolChoice.REQUIRED && declarations.length === 0)
    throw fail("needs at least one function tool for a required tool choice")

  const projected = projectToolHistory({ messages: request.messages, nativeAsync: false })
  const leading = projected.findIndex((message) => message.role !== ROLE.system)
  const systemText = (leading < 0 ? projected : projected.slice(0, leading))
    .map((message) => textContent(message, label))
    .filter((text) => text.length > 0)
    .join("\n\n")

  const route: MessageRoute = {
    provider: context.providerId,
    api: API,
    requested_model: request.model
  }
  const callNames = new Map<string, string>()
  const batches = (leading < 0 ? [] : projected.slice(leading)).flatMap(
    (message): ReadonlyArray<ToolHistoryBatch<OrderedItem>> => {
      switch (message.role) {
        case ROLE.system:
        case ROLE.developer: {
          const text = textContent(message, label)
          return text.length === 0
            ? []
            : [
                {
                  items: [
                    {
                      content: { role: ROLE.user, parts: [{ text }] },
                      callIds: [],
                      answerId: undefined
                    }
                  ],
                  deferWhileCallsPending: true
                }
              ]
        }
        case ROLE.interaction: {
          const parts = rendersAsText(message)
            ? [{ text: request.renderInteraction(message, "text") }]
            : userParts(message.content, context.imageInput, label)
          return parts.length === 0
            ? []
            : [
                {
                  items: [
                    { content: { role: ROLE.user, parts }, callIds: [], answerId: undefined }
                  ],
                  deferWhileCallsPending: !rendersAsText(message)
                }
              ]
        }
        case ROLE.user: {
          const parts = userParts(message.content, context.imageInput, label)
          return parts.length === 0
            ? []
            : [
                {
                  items: [
                    { content: { role: ROLE.user, parts }, callIds: [], answerId: undefined }
                  ],
                  deferWhileCallsPending: true
                }
              ]
        }
        case ROLE.tool: {
          const name = callNames.get(message.tool_call_id) ?? "tool"
          return [
            {
              items: [
                {
                  content: {
                    role: ROLE.user,
                    parts: [
                      {
                        functionResponse: {
                          id: message.tool_call_id,
                          name,
                          response: { output: textContent(message, label) }
                        }
                      }
                    ]
                  },
                  callIds: [],
                  answerId: message.tool_call_id
                }
              ],
              deferWhileCallsPending: false
            }
          ]
        }
        case ROLE.handoff: {
          const text = textContent(message, label)
          return text.length === 0
            ? []
            : [
                {
                  items: [
                    {
                      content: { role: "model", parts: [{ text }] },
                      callIds: [],
                      answerId: undefined
                    }
                  ],
                  deferWhileCallsPending: false
                }
              ]
        }
        case ROLE.assistant: {
          const includeSearchCalls = search !== undefined
          const item = assistantItem(message, route, label, callNames, includeSearchCalls)
          if (item === undefined) return []
          return [
            {
              items: [
                item,
                ...(includeSearchCalls ? searchesOf(message) : []).map((call): OrderedItem => ({
                  content: {
                    role: ROLE.user,
                    parts: [
                      {
                        functionResponse: {
                          id: call.id,
                          name: call.name,
                          response: {
                            output:
                              call.result === undefined || call.result.length === 0
                                ? MISSING_TOOL_OUTPUT
                                : call.result
                          }
                        }
                      }
                    ]
                  },
                  callIds: [],
                  answerId: call.id
                }))
              ],
              deferWhileCallsPending: false
            }
          ]
        }
      }
    }
  )

  const wire: ToolHistoryWire<OrderedItem> = {
    name: "tool history",
    calls: (item) => item.callIds.map((id) => ({ id, async: false })),
    answers: (item) => (item.answerId === undefined ? undefined : { id: item.answerId }),
    missingOutput: (callId) => ({
      content: {
        role: ROLE.user,
        parts: [
          {
            functionResponse: {
              id: callId,
              name: callNames.get(callId) ?? "tool",
              response: { output: MISSING_TOOL_OUTPUT }
            }
          }
        ]
      },
      callIds: [],
      answerId: callId
    }),
    fail: (message) => new GoogleGeminiProviderError(`${label}: ${message}`)
  }

  const contents = mergeContents(orderToolHistory(batches, wire))
  const thinkingConfig = thinkingConfigOf(request.reasoningEffort, context.thinkingMode)
  const generationConfig: Record<string, unknown> = {
    ...(request.maxOutputTokens === undefined ? {} : { maxOutputTokens: request.maxOutputTokens }),
    ...(thinkingConfig === undefined ? {} : { thinkingConfig }),
    ...(request.responseFormat === undefined
      ? {}
      : {
          responseMimeType: "application/json",
          responseJsonSchema: request.responseFormat.schema
        })
  }
  const mode = (() => {
    if (declarations.length === 0) return undefined
    if (request.toolChoice === ToolChoice.REQUIRED) return "ANY" as const
    if (request.toolChoice === ToolChoice.NONE) return "NONE" as const
    return "AUTO" as const
  })()

  return {
    ...(systemText.length === 0 ? {} : { systemInstruction: { parts: [{ text: systemText }] } }),
    contents,
    ...(declarations.length === 0 ? {} : { tools: [{ functionDeclarations: declarations }] }),
    ...(mode === undefined ? {} : { toolConfig: { functionCallingConfig: { mode } } }),
    ...(Object.keys(generationConfig).length === 0 ? {} : { generationConfig })
  }
}

export const makePayload = (
  request: ModelProviderRequest,
  context: PayloadContext
): GoogleGeminiPayload => {
  try {
    return buildPayload(request, context)
  } catch (error) {
    if (
      error instanceof GoogleGeminiProviderError &&
      error.code === PROVIDER_ERROR_CODE.providerError
    ) {
      throw new GoogleGeminiProviderError(error.message, PROVIDER_ERROR_CODE.requestInvalid)
    }
    throw error
  }
}

export interface GoogleGeminiProviderOptions {
  readonly providerId?: string
  readonly label?: string
  readonly baseUrl?: string
  readonly auth?: ProviderAuth
  readonly fetch?: typeof globalThis.fetch
  readonly idleTimeoutMs?: number
  readonly maxAttempts?: number
  readonly headers?: Readonly<Record<string, string>>
  readonly thinkingMode?: GeminiThinkingMode
  readonly structuredOutput?: boolean
  readonly imageInput?: boolean
  readonly generateId?: () => string
  readonly capabilities?: ModelProvider["capabilities"]
}

const modelPath = (model: string): string => {
  const bare = model.startsWith("models/") ? model.slice("models/".length) : model
  return encodeURIComponent(bare)
}

export const makeGoogleGeminiProvider = (
  options: GoogleGeminiProviderOptions = {}
): ModelProvider => {
  const providerId = options.providerId ?? "gemini"
  if (providerId.trim().length === 0)
    throw new GoogleGeminiProviderError("A Google Gemini provider needs a provider id")
  const label = options.label?.trim() ? options.label : providerId
  checkTransportOptions({
    label,
    idleTimeoutMs: options.idleTimeoutMs,
    maxAttempts: options.maxAttempts,
    errorClass: GoogleGeminiProviderError
  })
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/u, "")
  const structuredOutput = options.structuredOutput ?? true
  const imageInput = options.imageInput ?? true
  const context: PayloadContext = Object.freeze({
    providerId,
    label,
    thinkingMode: options.thinkingMode ?? GEMINI_THINKING_MODE.budget,
    structuredOutput,
    imageInput
  })
  const capabilities: ModelCapabilities = Object.freeze({
    hostedTools: Object.freeze([]),
    structuredOutput: structuredOutput
      ? STRUCTURED_OUTPUT_SUPPORT.native
      : STRUCTURED_OUTPUT_SUPPORT.none,
    asyncTools: "message",
    steering: "boundary",
    toolSearch: "none",
    ...(imageInput ? { imageInput: { limits: undefined } } : {})
  })
  const fetch = options.fetch ?? globalThis.fetch
  const generateId = options.generateId ?? (() => `call_${globalThis.crypto.randomUUID()}`)
  return Object.freeze({
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities: options.capabilities ?? (() => capabilities),
    stream: (request: ModelProviderRequest) => {
      const payload = makePayload(request, context)
      const url = `${baseUrl}/models/${modelPath(request.model)}:streamGenerateContent?alt=sse`
      return streamSse({
        url,
        body: payload,
        fetch,
        auth: options.auth,
        headers: options.headers ?? {},
        idleTimeoutMs: options.idleTimeoutMs ?? 120_000,
        maxAttempts: options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
        signal: request.signal,
        label,
        errorClass: GoogleGeminiProviderError,
        classifyStatus: statusFailureCode,
        mapper: () =>
          makeGeminiStreamMapper({
            requestedModel: request.model,
            providerId,
            label,
            generateId,
            toolSearch: request.toolSearch,
            callsAllowed: request.toolChoice !== ToolChoice.NONE
          })
      })
    }
  })
}
