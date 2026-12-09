import type OpenAI from "openai"
import { isRecord } from "@arden-hq/std/json"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import {
  CONTENT_BLOCK_TYPE,
  MODEL_PROVIDER_PROTOCOL,
  STRUCTURED_OUTPUT_SUPPORT,
  ToolChoice,
  type AssistantMessage,
  type ChatMessage,
  type JsonObject,
  type JsonValue,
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
  formatConversationDeclarations,
  isImageMediaType,
  isToolSearchCall,
  makeOpenAiClient,
  MISSING_TOOL_OUTPUT,
  orderToolHistory,
  projectToolHistory,
  ProviderError,
  rendersAsText,
  sameRoute,
  streamOpenAi,
  TOOL_SEARCH_TOOL_NAME,
  type MessageRoute,
  type ProviderAuth,
  type ToolHistoryBatch,
  type ToolHistoryWire
} from "../kit/index.js"
import { API, errorFrameFailure, makeChunkMapper, statusFailureCode } from "./stream.js"

export { API, errorFrameFailure, statusFailureCode } from "./stream.js"
export type { ProviderAuth, ProviderAuthHeadersOptions } from "../kit/index.js"

export const REASONING_EFFORT_STYLE = {
  reasoningEffort: "reasoning_effort",
  openrouter: "openrouter",
  none: "none"
} as const
export type ReasoningEffortStyle =
  (typeof REASONING_EFFORT_STYLE)[keyof typeof REASONING_EFFORT_STYLE]

export const COMPAT_STRUCTURED_OUTPUT = { jsonSchema: "json_schema", none: "none" } as const
export type CompatStructuredOutput =
  (typeof COMPAT_STRUCTURED_OUTPUT)[keyof typeof COMPAT_STRUCTURED_OUTPUT]

export const CACHE_CONTROL_STYLE = { anthropic: "anthropic", none: "none" } as const
export type CacheControlStyle = (typeof CACHE_CONTROL_STYLE)[keyof typeof CACHE_CONTROL_STYLE]

export const TOOL_CHOICE_NONE = { enforced: "enforced", unenforced: "unenforced" } as const
export type ToolChoiceNone = (typeof TOOL_CHOICE_NONE)[keyof typeof TOOL_CHOICE_NONE]

export const TOOL_DISCOVERY_MODE = {
  mutateTools: "mutate_tools",
  conversation: "conversation"
} as const
export type ToolDiscoveryMode = (typeof TOOL_DISCOVERY_MODE)[keyof typeof TOOL_DISCOVERY_MODE]

export interface ChatCompletionsCompat {
  readonly maxTokensField: "max_completion_tokens" | "max_tokens"
  readonly systemRole: "system" | "developer"
  readonly reasoningEffort: ReasoningEffortStyle
  readonly usageInStream: boolean
  readonly structuredOutput: CompatStructuredOutput
  readonly imageInput: boolean
  readonly parallelToolCalls: boolean
  readonly cacheControl: CacheControlStyle
  readonly toolChoiceNone: ToolChoiceNone
  readonly toolDiscovery?: ToolDiscoveryMode
  readonly toolDiscoveryRunner?: string
}

export const DEFAULT_COMPAT: ChatCompletionsCompat = Object.freeze({
  maxTokensField: "max_completion_tokens",
  systemRole: "system",
  reasoningEffort: "none",
  usageInStream: true,
  structuredOutput: "none",
  imageInput: false,
  parallelToolCalls: false,
  cacheControl: "none",
  toolChoiceNone: "enforced"
})

export class ChatCompletionsProviderError extends ProviderError {
  override readonly name = "ChatCompletionsProviderError"
  constructor(message: string, code: ProviderErrorCode = "provider_error") {
    super(message, { code, retryable: false })
  }
}

interface CacheControl {
  readonly type: "ephemeral"
}
type ContentPart =
  | { readonly type: "text"; readonly text: string; readonly cache_control?: CacheControl }
  | { readonly type: "image_url"; readonly image_url: { readonly url: string } }
type Content = string | ReadonlyArray<ContentPart>
interface WireToolCall {
  readonly id: string
  readonly type: "function"
  readonly function: { readonly name: string; readonly arguments: string }
}
type WireMessage =
  | {
      readonly role: typeof ROLE.system | typeof ROLE.developer | typeof ROLE.user
      readonly content: Content
    }
  | {
      readonly role: typeof ROLE.assistant
      readonly content: Content
      readonly tool_calls?: ReadonlyArray<WireToolCall>
      readonly reasoning_details?: ReadonlyArray<JsonValue>
    }
  | { readonly role: typeof ROLE.tool; readonly tool_call_id: string; readonly content: Content }
interface WireTool {
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly description: string
    readonly parameters: Readonly<Record<string, unknown>>
  }
  readonly cache_control?: CacheControl
}

export interface ChatCompletionsPayload {
  readonly [key: string]: unknown
  readonly model: string
  readonly messages: ReadonlyArray<WireMessage>
  readonly stream: true
  readonly tools?: ReadonlyArray<WireTool>
}

export interface PayloadContext {
  readonly providerId: string
  readonly label: string
  readonly compat: ChatCompletionsCompat
  readonly extraBody: JsonObject
}

const EPHEMERAL: CacheControl = { type: "ephemeral" }
const IMAGE_OMITTED = "(image omitted: this model does not take image input)"

const textContent = (message: ChatMessage, label: string): string => {
  if (typeof message.content === "string") return message.content
  if (message.content === null || message.content === undefined) return ""
  throw new ChatCompletionsProviderError(
    `${label} supports text-only ${message.role} message content`
  )
}

const userContent = (
  content: string | null | undefined | ReadonlyArray<unknown>,
  compat: ChatCompletionsCompat,
  label: string
): Content => {
  if (typeof content === "string") return content
  if (content === null || content === undefined) return ""
  return content.map((block): ContentPart => {
    if (isRecord(block) && block.type === CONTENT_BLOCK_TYPE.text && typeof block.text === "string")
      return { type: "text", text: block.text }
    const context = contextBlockText(block)
    if (context !== undefined) return { type: "text", text: context }
    if (isRecord(block) && block.type === CONTENT_BLOCK_TYPE.image) {
      if (!compat.imageInput) return { type: "text", text: IMAGE_OMITTED }
      if (
        isImageMediaType(block.media_type) &&
        typeof block.data === "string" &&
        block.data.length > 0
      ) {
        return {
          type: "image_url",
          image_url: { url: `data:${block.media_type};base64,${block.data}` }
        }
      }
    }
    throw new ChatCompletionsProviderError(`${label} received unsupported user content`)
  })
}

const searchesOf = (message: AssistantMessage): ReadonlyArray<ProviderToolCall> =>
  (message.provider_tool_calls ?? []).filter(isToolSearchCall)

const assistantItem = (
  message: AssistantMessage,
  route: MessageRoute,
  label: string
): WireMessage | undefined => {
  const content = textContent(message, label)
  const written = new Map<string, WireToolCall>([
    ...searchesOf(message).map((call): [string, WireToolCall] => [
      call.id,
      {
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) }
      }
    ]),
    ...(message.tool_calls ?? []).map((call): [string, WireToolCall] => [
      call.id,
      {
        id: call.id,
        type: "function",
        function: { name: call.function.name, arguments: call.function.arguments }
      }
    ])
  ])
  const ordered = (message.output_parts ?? [])
    .filter(isToolCallPart)
    .map((part) => part.tool_call_id)
  const calls = [
    ...new Set([...ordered.filter((id) => written.has(id)), ...written.keys()])
  ].flatMap((id) => {
    const call = written.get(id)
    return call === undefined ? [] : [call]
  })
  const state =
    message.origin !== undefined && sameRoute(message.origin, route)
      ? message.provider_state?.[API]
      : undefined
  const rawDetails = isRecord(state) ? state.reasoning_details : undefined
  const details = Array.isArray(rawDetails) && rawDetails.length > 0 ? rawDetails : undefined
  if (content.length === 0 && calls.length === 0 && details === undefined) return undefined
  return {
    role: ROLE.assistant,
    content,
    ...(calls.length === 0 ? {} : { tool_calls: calls }),
    ...(details === undefined ? {} : { reasoning_details: details })
  }
}

const markedContent = (content: Content): Content | undefined => {
  if (typeof content === "string")
    return content.length === 0
      ? undefined
      : [{ type: "text", text: content, cache_control: EPHEMERAL }]
  const last = content.flatMap((part, index) => (part.type === "text" ? [index] : [])).at(-1)
  if (last === undefined) return undefined
  return content.map((part, index) =>
    index === last && part.type === "text" ? { ...part, cache_control: EPHEMERAL } : part
  )
}

const withCacheBreakpoints = (body: ChatCompletionsPayload): ChatCompletionsPayload => {
  const tools = body.tools?.map((tool, index, all) =>
    index === all.length - 1 ? { ...tool, cache_control: EPHEMERAL } : tool
  )
  const firstInstruction = body.messages
    .flatMap((m, i) => (m.role === ROLE.system || m.role === ROLE.developer ? [i] : []))
    .at(0)
  const lastTurn = body.messages
    .flatMap((m, i) =>
      (m.role === ROLE.user || m.role === ROLE.assistant || m.role === ROLE.tool) &&
      markedContent(m.content) !== undefined
        ? [i]
        : []
    )
    .at(-1)
  const messages = body.messages.map((message, index) => {
    if (index !== firstInstruction && index !== lastTurn) return message
    const content = markedContent(message.content)
    return content === undefined ? message : { ...message, content }
  })
  return { ...body, messages, ...(tools === undefined ? {} : { tools }) }
}

const useConversationDiscovery = (
  compat: ChatCompletionsCompat,
  tools: ReadonlyArray<ToolDeclaration>
): boolean =>
  compat.toolDiscovery === TOOL_DISCOVERY_MODE.conversation &&
  (compat.toolDiscoveryRunner === undefined ||
    tools.some((tool) => tool.name === compat.toolDiscoveryRunner))

const buildPayload = (
  request: ModelProviderRequest,
  context: PayloadContext
): ChatCompletionsPayload => {
  const { compat, label } = context
  const fail = (message: string) => new ChatCompletionsProviderError(`${label} ${message}`)
  if (request.model.trim().length === 0) throw fail("needs a model ID")
  if (
    request.responseFormat !== undefined &&
    compat.structuredOutput === COMPAT_STRUCTURED_OUTPUT.none
  )
    throw fail("route does not constrain output to a JSON schema")
  const search = request.toolSearch
  const conversationDiscovery = useConversationDiscovery(compat, request.tools)
  let declared: ReadonlyArray<ToolDeclaration> = request.tools
  if (search !== undefined) {
    const searchTool: ToolDeclaration = {
      name: TOOL_SEARCH_TOOL_NAME,
      description: search.description,
      parameters: search.parameters
    }
    const core = new Set(request.tools.map((tool) => tool.name))
    const loaded = [...loadedToolNames(request.messages)].filter((name) => !core.has(name))
    const loadedDeclarations = search.lookup(loaded)
    if (conversationDiscovery) {
      const directOnlyLoaded = loadedDeclarations.filter((tool) => tool.direct_only === true)
      declared = [...request.tools, searchTool, ...directOnlyLoaded]
    } else {
      declared = [...request.tools, searchTool, ...loadedDeclarations]
    }
  }
  const tools: WireTool[] = declared.map((tool) => {
    if (tool.hosted === true) throw fail(`has no hosted tool ${tool.name}`)
    return {
      type: "function",
      function: { name: tool.name, description: tool.description, parameters: tool.parameters }
    }
  })
  const names = tools.map((tool) => tool.function.name)
  const repeated = names.find((name, index) => names.indexOf(name) !== index)
  if (repeated !== undefined) throw fail(`declares the tool ${repeated} twice`)
  if (request.toolChoice === ToolChoice.REQUIRED && tools.length === 0)
    throw fail("needs at least one function tool for a required tool choice")

  const projected = projectToolHistory({ messages: request.messages, nativeAsync: false })
  const leading = projected.findIndex((message) => message.role !== ROLE.system)
  const instructions = (leading < 0 ? projected : projected.slice(0, leading))
    .map((message) => textContent(message, label))
    .filter((text) => text.length > 0)
    .join("\n\n")
  const route: MessageRoute = {
    provider: context.providerId,
    api: API,
    requested_model: request.model
  }
  const batches = (leading < 0 ? [] : projected.slice(leading)).flatMap(
    (message): ReadonlyArray<ToolHistoryBatch<WireMessage>> => {
      switch (message.role) {
        case ROLE.system:
        case ROLE.developer: {
          let content = textContent(message, label)
          if (
            conversationDiscovery &&
            search !== undefined &&
            message.role === ROLE.developer &&
            message.loaded_tools !== undefined &&
            message.loaded_tools.length > 0
          ) {
            const runnerLoaded = search
              .lookup(message.loaded_tools)
              .filter((tool) => tool.direct_only !== true)
            if (runnerLoaded.length > 0) {
              const declarations = formatConversationDeclarations(
                runnerLoaded,
                compat.toolDiscoveryRunner
              )
              content = content.length === 0 ? declarations : `${content}\n\n${declarations}`
            }
          }
          return content.length === 0
            ? []
            : [{ items: [{ role: compat.systemRole, content }], deferWhileCallsPending: true }]
        }
        case ROLE.interaction:
          return [
            {
              items: [
                {
                  role: ROLE.user,
                  content: rendersAsText(message)
                    ? request.renderInteraction(message, "text")
                    : userContent(message.content, compat, label)
                }
              ],
              deferWhileCallsPending: !rendersAsText(message)
            }
          ]
        case ROLE.user:
          return [
            {
              items: [{ role: ROLE.user, content: userContent(message.content, compat, label) }],
              deferWhileCallsPending: true
            }
          ]
        case ROLE.tool:
          return [
            {
              items: [
                {
                  role: ROLE.tool,
                  tool_call_id: message.tool_call_id,
                  content: textContent(message, label)
                }
              ],
              deferWhileCallsPending: false
            }
          ]
        case ROLE.handoff: {
          const content = textContent(message, label)
          return content.length === 0
            ? []
            : [{ items: [{ role: ROLE.assistant, content }], deferWhileCallsPending: false }]
        }
        case ROLE.assistant: {
          const item = assistantItem(message, route, label)
          if (item === undefined) return []
          return [
            {
              items: [
                item,
                ...searchesOf(message).map((call): WireMessage => {
                  let content =
                    call.result === undefined || call.result.length === 0
                      ? MISSING_TOOL_OUTPUT
                      : call.result
                  if (
                    conversationDiscovery &&
                    search !== undefined &&
                    call.loaded_tool_names !== undefined &&
                    call.loaded_tool_names.length > 0
                  ) {
                    const declarations = formatConversationDeclarations(
                      search.lookup(call.loaded_tool_names),
                      compat.toolDiscoveryRunner
                    )
                    if (declarations.length > 0 && !content.includes(declarations)) {
                      content = declarations
                    }
                  }
                  return {
                    role: ROLE.tool,
                    tool_call_id: call.id,
                    content
                  }
                })
              ],
              deferWhileCallsPending: false
            }
          ]
        }
      }
    }
  )
  const wire: ToolHistoryWire<WireMessage> = {
    name: "tool history",
    calls: (item) =>
      item.role === ROLE.assistant
        ? (item.tool_calls ?? []).map((call) => ({ id: call.id, async: false }))
        : [],
    answers: (item) => (item.role === ROLE.tool ? { id: item.tool_call_id } : undefined),
    missingOutput: (callId) => ({
      role: ROLE.tool,
      tool_call_id: callId,
      content: MISSING_TOOL_OUTPUT
    }),
    fail: (message) => new ChatCompletionsProviderError(`${label}: ${message}`)
  }
  const conversation = orderToolHistory(batches, wire)
  const messages =
    instructions.length === 0
      ? conversation
      : [{ role: compat.systemRole, content: instructions } as const, ...conversation]

  let reasoning: Readonly<Record<string, unknown>> = {}
  if (request.reasoningEffort !== undefined) {
    if (compat.reasoningEffort === REASONING_EFFORT_STYLE.reasoningEffort)
      reasoning = { reasoning_effort: request.reasoningEffort }
    else if (compat.reasoningEffort === REASONING_EFFORT_STYLE.openrouter)
      reasoning = { reasoning: { effort: request.reasoningEffort } }
  }
  const body: ChatCompletionsPayload = {
    ...context.extraBody,
    model: request.model,
    messages,
    stream: true,
    ...(compat.usageInStream ? { stream_options: { include_usage: true } } : {}),
    ...(tools.length === 0 ? {} : { tools }),
    ...(tools.length === 0 ||
    request.toolChoice === ToolChoice.AUTO ||
    (request.toolChoice === ToolChoice.NONE &&
      compat.toolChoiceNone === TOOL_CHOICE_NONE.unenforced)
      ? {}
      : { tool_choice: request.toolChoice }),
    ...(tools.length > 0 && compat.parallelToolCalls ? { parallel_tool_calls: true } : {}),
    ...(request.maxOutputTokens === undefined
      ? {}
      : { [compat.maxTokensField]: request.maxOutputTokens }),
    ...reasoning,
    ...(request.responseFormat === undefined
      ? {}
      : {
          response_format: {
            type: "json_schema",
            json_schema: {
              name: request.responseFormat.name,
              schema: request.responseFormat.schema,
              strict: true
            }
          }
        })
  }
  return compat.cacheControl === CACHE_CONTROL_STYLE.anthropic ? withCacheBreakpoints(body) : body
}

export const makePayload = (
  request: ModelProviderRequest,
  context: PayloadContext
): ChatCompletionsPayload => {
  try {
    return buildPayload(request, context)
  } catch (error) {
    if (
      error instanceof ChatCompletionsProviderError &&
      error.code === PROVIDER_ERROR_CODE.providerError
    ) {
      throw new ChatCompletionsProviderError(error.message, PROVIDER_ERROR_CODE.requestInvalid)
    }
    throw error
  }
}

export interface ChatCompletionsProviderOptions {
  readonly providerId: string
  readonly label?: string
  readonly baseUrl: string
  readonly auth?: ProviderAuth
  readonly fetch?: typeof globalThis.fetch
  readonly idleTimeoutMs?: number
  readonly maxAttempts?: number
  readonly headers?: Readonly<Record<string, string>>
  readonly extraBody?: JsonObject
  readonly generateId?: () => string
  readonly compat?: Partial<ChatCompletionsCompat>
  readonly capabilities?: ModelProvider["capabilities"]
}

export const makeChatCompletionsProvider = (
  options: ChatCompletionsProviderOptions
): ModelProvider => {
  if (options.providerId.trim().length === 0)
    throw new ChatCompletionsProviderError("A Chat Completions provider needs a provider id")
  const label = options.label?.trim() ? options.label : options.providerId
  checkTransportOptions({
    label,
    idleTimeoutMs: options.idleTimeoutMs,
    maxAttempts: options.maxAttempts,
    errorClass: ChatCompletionsProviderError
  })
  const compat: ChatCompletionsCompat = Object.freeze({ ...DEFAULT_COMPAT, ...options.compat })
  const extraBody = options.extraBody ?? {}
  const ownedKeys = [
    "model",
    "messages",
    "stream",
    "stream_options",
    "tools",
    "tool_choice",
    "parallel_tool_calls",
    "response_format",
    compat.maxTokensField,
    ...(compat.reasoningEffort === REASONING_EFFORT_STYLE.reasoningEffort
      ? ["reasoning_effort"]
      : []),
    ...(compat.reasoningEffort === REASONING_EFFORT_STYLE.openrouter ? ["reasoning"] : [])
  ]
  const owned = ownedKeys.filter((key) => key in extraBody)
  if (owned.length > 0) {
    throw new ChatCompletionsProviderError(
      `${label} extraBody may not set ${owned.join(", ")}: the adapter writes them`
    )
  }
  const baseUrl = options.baseUrl.endsWith("/") ? options.baseUrl.slice(0, -1) : options.baseUrl
  const context: PayloadContext = Object.freeze({
    providerId: options.providerId,
    label,
    compat,
    extraBody
  })
  const capabilities: ModelCapabilities = Object.freeze({
    hostedTools: Object.freeze([]),
    structuredOutput:
      compat.structuredOutput === COMPAT_STRUCTURED_OUTPUT.jsonSchema
        ? STRUCTURED_OUTPUT_SUPPORT.native
        : STRUCTURED_OUTPUT_SUPPORT.none,
    asyncTools: "message",
    steering: "boundary",
    toolSearch: "client",
    ...(compat.imageInput ? { imageInput: { limits: undefined } } : {})
  })
  const fetch = options.fetch ?? globalThis.fetch
  const client = makeOpenAiClient({
    baseUrl,
    fetch,
    ...(options.headers === undefined ? {} : { headers: options.headers })
  })
  const url = client.buildURL("/chat/completions", null)
  const generateId = options.generateId ?? (() => `call_${globalThis.crypto.randomUUID()}`)
  return Object.freeze({
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities: options.capabilities ?? (() => capabilities),
    stream: (request: ModelProviderRequest) => {
      const conversationDiscovery = useConversationDiscovery(compat, request.tools)
      const payload = makePayload(
        request,
        context
      ) as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming
      return streamOpenAi({
        url,
        auth: options.auth,
        headers: options.headers ?? {},
        idleTimeoutMs: options.idleTimeoutMs ?? 120_000,
        maxAttempts: options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
        signal: request.signal,
        label,
        errorClass: ChatCompletionsProviderError,
        classifyStatus: statusFailureCode,
        mapStreamError: (error) => errorFrameFailure(label, { error: error.error }),
        open: ({ headers, signal }) => client.chat.completions.create(payload, { headers, signal }),
        mapper: () =>
          makeChunkMapper({
            requestedModel: request.model,
            providerId: options.providerId,
            label,
            generateId,
            toolSearch: request.toolSearch,
            callsAllowed: request.toolChoice !== ToolChoice.NONE,
            toolDiscovery: conversationDiscovery
              ? TOOL_DISCOVERY_MODE.conversation
              : TOOL_DISCOVERY_MODE.mutateTools,
            ...(conversationDiscovery && compat.toolDiscoveryRunner !== undefined
              ? { toolDiscoveryRunner: compat.toolDiscoveryRunner }
              : {})
          })
      })
    }
  })
}
