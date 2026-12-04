import { isRecord } from "@arden-hq/std/json"
import { parseJsonText } from "@arden-hq/std/json-text"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import {
  CONTENT_BLOCK_TYPE,
  MODEL_PROVIDER_PROTOCOL,
  MODEL_STREAM_ITEM_TAG,
  STRUCTURED_OUTPUT_SUPPORT,
  ToolChoice,
  type AssistantMessage,
  type ChatMessage,
  type JsonObject,
  type ModelCapabilities,
  type ModelProvider,
  type ModelProviderRequest,
  type ModelStreamItem,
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
import {
  ADVANCED_TOOL_USE_BETA,
  isInvalidThinkingSignatureError,
  isUnsupportedBlockBindingError,
  isUnsupportedToolReferenceError,
  supportsThinkingBlockBinding,
  supportsToolReference,
  THINKING_BINDING_BETA,
  withBetaHeaders
} from "./capabilities.js"
import {
  API,
  makeAnthropicStreamMapper,
  statusFailureCode,
  type AnthropicThinkingDrop
} from "./stream.js"

export { supportsThinkingBlockBinding, supportsToolReference } from "./capabilities.js"
export { API, errorFrameFailure, statusFailureCode, type AnthropicThinkingDrop } from "./stream.js"
export type { ProviderAuth, ProviderAuthHeadersOptions } from "../kit/index.js"

export const ANTHROPIC_THINKING_MODE = {
  adaptive: "adaptive",
  budget: "budget",
  none: "none"
} as const
export type AnthropicThinkingMode =
  (typeof ANTHROPIC_THINKING_MODE)[keyof typeof ANTHROPIC_THINKING_MODE]

export class AnthropicMessagesProviderError extends ProviderError {
  override readonly name = "AnthropicMessagesProviderError"
  constructor(message: string, code: ProviderErrorCode = "provider_error") {
    super(message, { code, retryable: false })
  }
}

interface CacheControl {
  readonly type: "ephemeral"
}

type AnthropicToolResultPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "tool_reference"; readonly tool_name: string }

type AnthropicContentBlock =
  | { readonly type: "text"; readonly text: string; readonly cache_control?: CacheControl }
  | {
      readonly type: "image"
      readonly source: {
        readonly type: "base64"
        readonly media_type: string
        readonly data: string
      }
      readonly cache_control?: CacheControl
    }
  | {
      readonly type: "tool_use"
      readonly id: string
      readonly name: string
      readonly input: Readonly<Record<string, unknown>>
      readonly cache_control?: CacheControl
    }
  | {
      readonly type: "tool_result"
      readonly tool_use_id: string
      readonly content: string | ReadonlyArray<AnthropicToolResultPart>
      readonly cache_control?: CacheControl
    }
  | {
      readonly type: "thinking"
      readonly thinking: string
      readonly signature: string
    }
  | {
      readonly type: "redacted_thinking"
      readonly data: string
    }

interface AnthropicMessage {
  readonly role: typeof ROLE.user | typeof ROLE.assistant
  readonly content: ReadonlyArray<AnthropicContentBlock>
}

interface AnthropicTool {
  readonly name: string
  readonly description: string
  readonly input_schema: Readonly<Record<string, unknown>>
  readonly defer_loading?: true
  readonly cache_control?: CacheControl
}

export interface AnthropicMessagesPayload {
  readonly [key: string]: unknown
  readonly model: string
  readonly max_tokens: number
  readonly stream: true
  readonly system?: ReadonlyArray<{
    readonly type: "text"
    readonly text: string
    readonly cache_control?: CacheControl
  }>
  readonly messages: ReadonlyArray<AnthropicMessage>
  readonly tools?: ReadonlyArray<AnthropicTool>
}

interface PayloadContext {
  readonly providerId: string
  readonly label: string
  readonly thinkingMode: AnthropicThinkingMode
  readonly structuredOutput: boolean
  readonly imageInput: boolean
  readonly defaultMaxTokens: number
}

const DEFAULT_BASE_URL = "https://api.anthropic.com/v1"
const DEFAULT_ANTHROPIC_VERSION = "2023-06-01"
const DEFAULT_MAX_TOKENS = 16_384
const EPHEMERAL: CacheControl = { type: "ephemeral" }
const IMAGE_OMITTED = "(image omitted: this model does not take image input)"

const THINKING_BUDGETS: Readonly<Record<string, number>> = {
  low: 2_048,
  medium: 8_192,
  high: 16_384,
  max: 32_768
}

const textContent = (message: ChatMessage, label: string): string => {
  if (typeof message.content === "string") return message.content
  if (message.content === null || message.content === undefined) return ""
  throw new AnthropicMessagesProviderError(
    `${label} supports text-only ${message.role} message content`
  )
}

const parseToolInput = (raw: string): Readonly<Record<string, unknown>> => {
  if (raw.trim().length === 0) return {}
  try {
    const parsed: unknown = parseJsonText(raw)
    return isRecord(parsed) ? parsed : { value: parsed }
  } catch {
    return {}
  }
}

const userBlocks = (
  content: string | null | undefined | ReadonlyArray<unknown>,
  imageInput: boolean,
  label: string
): ReadonlyArray<AnthropicContentBlock> => {
  if (typeof content === "string")
    return content.length === 0 ? [] : [{ type: "text", text: content }]
  if (content === null || content === undefined) return []
  return content.flatMap((block): ReadonlyArray<AnthropicContentBlock> => {
    if (isRecord(block) && block.type === CONTENT_BLOCK_TYPE.text && typeof block.text === "string")
      return block.text.length === 0 ? [] : [{ type: "text", text: block.text }]
    const context = contextBlockText(block)
    if (context !== undefined) return [{ type: "text", text: context }]
    if (isRecord(block) && block.type === CONTENT_BLOCK_TYPE.image) {
      if (!imageInput) return [{ type: "text", text: IMAGE_OMITTED }]
      if (
        isImageMediaType(block.media_type) &&
        typeof block.data === "string" &&
        block.data.length > 0
      ) {
        return [
          {
            type: "image",
            source: { type: "base64", media_type: block.media_type, data: block.data }
          }
        ]
      }
    }
    throw new AnthropicMessagesProviderError(`${label} received unsupported user content`)
  })
}

interface RequestProfile {
  readonly toolLoading: "deferred" | "inline"
  readonly blockBinding: boolean
  readonly stripThinking: boolean
}

const DEFAULT_PROFILE: RequestProfile = {
  toolLoading: "deferred",
  blockBinding: true,
  stripThinking: false
}

const hasThinkingBlocks = (messages: ReadonlyArray<AnthropicMessage>): boolean =>
  messages.some((message) =>
    message.content.some((block) => block.type === "thinking" || block.type === "redacted_thinking")
  )

const usesBlockBinding = (payload: AnthropicMessagesPayload): boolean =>
  isRecord(payload.thinking) && payload.thinking.block_binding !== undefined

const inActiveToolLoop = (messages: ReadonlyArray<AnthropicMessage>): boolean => {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message === undefined) continue
    if (message.role === ROLE.assistant) return true
    if (!message.content.some((block) => block.type === "tool_result")) return false
  }
  return false
}

const searchesOf = (message: AssistantMessage): ReadonlyArray<ProviderToolCall> =>
  (message.provider_tool_calls ?? []).filter(isToolSearchCall)

const preloadedToolNames = (
  messages: ReadonlyArray<ChatMessage>,
  activeLoaded: ReadonlySet<string>,
  core: ReadonlySet<string>
): ReadonlySet<string> => {
  const preloaded = new Set<string>()
  for (const message of messages) {
    if (message.role !== ROLE.developer) continue
    for (const name of message.loaded_tools ?? []) {
      if (activeLoaded.has(name) && !core.has(name)) preloaded.add(name)
    }
  }
  return preloaded
}

const searchResultContent = (
  call: ProviderToolCall,
  deferredNames: ReadonlySet<string>
): string | ReadonlyArray<AnthropicToolResultPart> => {
  const refs = [
    ...new Set((call.loaded_tool_names ?? []).filter((name) => deferredNames.has(name)))
  ]
  if (refs.length === 0)
    return call.result === undefined || call.result.length === 0 ? MISSING_TOOL_OUTPUT : call.result
  return [
    ...(call.result === undefined || call.result.length === 0
      ? []
      : [{ type: "text" as const, text: call.result }]),
    ...refs.map((tool_name) => ({ type: "tool_reference" as const, tool_name }))
  ]
}

const requestBetas = (
  request: ModelProviderRequest,
  payload: AnthropicMessagesPayload,
  profile: RequestProfile
): ReadonlyArray<string> => [
  ...(profile.toolLoading === "deferred" &&
  request.toolSearch !== undefined &&
  supportsToolReference(request.model)
    ? [ADVANCED_TOOL_USE_BETA]
    : []),
  ...(usesBlockBinding(payload) ? [THINKING_BINDING_BETA] : [])
]

const replayThinkingBlocks = (
  message: AssistantMessage,
  route: MessageRoute
): ReadonlyArray<AnthropicContentBlock> => {
  if (message.origin === undefined || !sameRoute(message.origin, route)) return []
  const state = message.provider_state?.[API]
  const raw = isRecord(state) ? state.thinking_blocks : undefined
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry): ReadonlyArray<AnthropicContentBlock> => {
    if (!isRecord(entry)) return []
    if (
      entry.type === "thinking" &&
      typeof entry.thinking === "string" &&
      typeof entry.signature === "string" &&
      entry.signature.length > 0
    ) {
      return [{ type: "thinking", thinking: entry.thinking, signature: entry.signature }]
    }
    if (
      entry.type === "redacted_thinking" &&
      typeof entry.data === "string" &&
      entry.data.length > 0
    ) {
      return [{ type: "redacted_thinking", data: entry.data }]
    }
    return []
  })
}

const assistantMessage = (
  message: AssistantMessage,
  route: MessageRoute,
  label: string,
  options: { readonly stripThinking?: boolean } = {}
): AnthropicMessage | undefined => {
  const thinking = options.stripThinking === true ? [] : replayThinkingBlocks(message, route)
  const text = textContent(message, label)
  const written = new Map<string, AnthropicContentBlock>([
    ...searchesOf(message).map((call): [string, AnthropicContentBlock] => [
      call.id,
      {
        type: "tool_use",
        id: call.id,
        name: call.name,
        input: isRecord(call.arguments) ? call.arguments : {}
      }
    ]),
    ...(message.tool_calls ?? []).map((call): [string, AnthropicContentBlock] => [
      call.id,
      {
        type: "tool_use",
        id: call.id,
        name: call.function.name,
        input: parseToolInput(call.function.arguments)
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
  const content: AnthropicContentBlock[] = [
    ...thinking,
    ...(text.length === 0 ? [] : [{ type: "text" as const, text }]),
    ...calls
  ]
  return content.length === 0 ? undefined : { role: ROLE.assistant, content }
}

const mergeAdjacent = (items: ReadonlyArray<AnthropicMessage>): ReadonlyArray<AnthropicMessage> => {
  const merged: AnthropicMessage[] = []
  for (const item of items) {
    const previous = merged.at(-1)
    if (previous !== undefined && previous.role === item.role) {
      merged[merged.length - 1] = {
        role: previous.role,
        content: [...previous.content, ...item.content]
      }
    } else {
      merged.push(item)
    }
  }
  return merged
}

const markCacheBlock = (
  blocks: ReadonlyArray<AnthropicContentBlock>
): ReadonlyArray<AnthropicContentBlock> => {
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i]
    if (block === undefined || block.type === "thinking" || block.type === "redacted_thinking")
      continue
    return blocks.map((entry, idx) => (idx === i ? { ...entry, cache_control: EPHEMERAL } : entry))
  }
  return blocks
}

const reasoningConfig = (input: {
  readonly effort: string | undefined
  readonly mode: AnthropicThinkingMode
  readonly maxTokens: number
  readonly forcedTool: boolean
}): { readonly thinking?: JsonObject; readonly effort?: string } => {
  if (input.effort === undefined || input.effort === "none" || input.forcedTool) return {}
  if (input.mode === ANTHROPIC_THINKING_MODE.none) return {}
  if (input.mode === ANTHROPIC_THINKING_MODE.adaptive) {
    const allowed = ["low", "medium", "high", "max"]
    return {
      thinking: { type: "adaptive" },
      ...(allowed.includes(input.effort) ? { effort: input.effort } : {})
    }
  }
  const desired = THINKING_BUDGETS[input.effort] ?? 8_192
  const budget = Math.min(desired, Math.max(1_024, input.maxTokens - 1_024))
  return input.maxTokens > 1_024 ? { thinking: { type: "enabled", budget_tokens: budget } } : {}
}

const buildPayload = (
  request: ModelProviderRequest,
  context: PayloadContext,
  profile: RequestProfile = DEFAULT_PROFILE
): AnthropicMessagesPayload => {
  const { label } = context
  const fail = (message: string) => new AnthropicMessagesProviderError(`${label} ${message}`)
  if (request.model.trim().length === 0) throw fail("needs a model ID")
  if (request.responseFormat !== undefined && !context.structuredOutput)
    throw fail("route does not constrain output to a JSON schema")

  const search = request.toolSearch
  const useDeferredToolSearch =
    search !== undefined &&
    profile.toolLoading === "deferred" &&
    supportsToolReference(request.model)
  let nonDeferred: ReadonlyArray<ToolDeclaration> = request.tools
  let deferred: ReadonlyArray<ToolDeclaration> = []
  if (search !== undefined) {
    const core = new Set(request.tools.map((tool) => tool.name))
    const activeLoaded = loadedToolNames(request.messages)
    const searchTool: ToolDeclaration = {
      name: TOOL_SEARCH_TOOL_NAME,
      description: search.description,
      parameters: search.parameters
    }
    if (useDeferredToolSearch) {
      const preloaded = preloadedToolNames(request.messages, activeLoaded, core)
      const deferredNames = [...activeLoaded].filter(
        (name) => !core.has(name) && !preloaded.has(name)
      )
      nonDeferred = [...request.tools, searchTool, ...search.lookup([...preloaded])]
      deferred = search.lookup(deferredNames)
    } else {
      const loaded = [...activeLoaded].filter((name) => !core.has(name))
      nonDeferred = [...request.tools, searchTool, ...search.lookup(loaded)]
    }
  }
  const toTool = (
    tool: ToolDeclaration,
    options: { readonly cache: boolean; readonly defer: boolean }
  ): AnthropicTool => {
    if (tool.hosted === true) throw fail(`has no hosted tool ${tool.name}`)
    return {
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
      ...(options.defer ? { defer_loading: true } : {}),
      ...(options.cache ? { cache_control: EPHEMERAL } : {})
    }
  }
  const tools: AnthropicTool[] = [
    ...nonDeferred.map((tool, index, all) =>
      toTool(tool, { cache: index === all.length - 1, defer: false })
    ),
    ...deferred.map((tool) => toTool(tool, { cache: false, defer: true }))
  ]
  const deferredDeclaredNames = new Set(deferred.map((tool) => tool.name))
  const names = tools.map((tool) => tool.name)
  const repeated = names.find((name, index) => names.indexOf(name) !== index)
  if (repeated !== undefined) throw fail(`declares the tool ${repeated} twice`)
  if (request.toolChoice === ToolChoice.REQUIRED && tools.length === 0)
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
  const batches = (leading < 0 ? [] : projected.slice(leading)).flatMap(
    (message): ReadonlyArray<ToolHistoryBatch<AnthropicMessage>> => {
      switch (message.role) {
        case ROLE.system:
        case ROLE.developer: {
          const text = textContent(message, label)
          return text.length === 0
            ? []
            : [
                {
                  items: [{ role: ROLE.user, content: [{ type: "text", text }] }],
                  deferWhileCallsPending: true
                }
              ]
        }
        case ROLE.interaction: {
          const content = rendersAsText(message)
            ? [{ type: "text" as const, text: request.renderInteraction(message, "text") }]
            : userBlocks(message.content, context.imageInput, label)
          return content.length === 0
            ? []
            : [
                {
                  items: [{ role: ROLE.user, content }],
                  deferWhileCallsPending: !rendersAsText(message)
                }
              ]
        }
        case ROLE.user: {
          const content = userBlocks(message.content, context.imageInput, label)
          return content.length === 0
            ? []
            : [{ items: [{ role: ROLE.user, content }], deferWhileCallsPending: true }]
        }
        case ROLE.tool:
          return [
            {
              items: [
                {
                  role: ROLE.user,
                  content: [
                    {
                      type: "tool_result",
                      tool_use_id: message.tool_call_id,
                      content: textContent(message, label)
                    }
                  ]
                }
              ],
              deferWhileCallsPending: false
            }
          ]
        case ROLE.handoff: {
          const text = textContent(message, label)
          return text.length === 0
            ? []
            : [
                {
                  items: [{ role: ROLE.assistant, content: [{ type: "text", text }] }],
                  deferWhileCallsPending: false
                }
              ]
        }
        case ROLE.assistant: {
          const item = assistantMessage(message, route, label, {
            stripThinking: profile.stripThinking
          })
          if (item === undefined) return []
          return [
            {
              items: [
                item,
                ...searchesOf(message).map((call): AnthropicMessage => ({
                  role: ROLE.user,
                  content: [
                    {
                      type: "tool_result",
                      tool_use_id: call.id,
                      content: searchResultContent(call, deferredDeclaredNames)
                    }
                  ]
                }))
              ],
              deferWhileCallsPending: false
            }
          ]
        }
      }
    }
  )

  const wire: ToolHistoryWire<AnthropicMessage> = {
    name: "tool history",
    calls: (item) =>
      item.role === ROLE.assistant
        ? item.content.flatMap((block) =>
            block.type === "tool_use" ? [{ id: block.id, async: false }] : []
          )
        : [],
    answers: (item) => {
      if (item.role !== ROLE.user || item.content.length !== 1) return undefined
      const first = item.content[0]
      return first?.type === "tool_result" ? { id: first.tool_use_id } : undefined
    },
    missingOutput: (callId) => ({
      role: ROLE.user,
      content: [{ type: "tool_result", tool_use_id: callId, content: MISSING_TOOL_OUTPUT }]
    }),
    fail: (message) => new AnthropicMessagesProviderError(`${label}: ${message}`)
  }

  const ordered = mergeAdjacent(orderToolHistory(batches, wire))
  const messages = ordered.map((msg, idx) =>
    idx === ordered.length - 1 ? { ...msg, content: markCacheBlock(msg.content) } : msg
  )
  const maxTokens = request.maxOutputTokens ?? context.defaultMaxTokens
  const reasoning =
    profile.stripThinking && inActiveToolLoop(ordered)
      ? {}
      : reasoningConfig({
          effort: request.reasoningEffort,
          mode: context.thinkingMode,
          maxTokens,
          forcedTool: request.toolChoice === ToolChoice.REQUIRED
        })
  const thinking =
    reasoning.thinking !== undefined &&
    reasoning.thinking.type === "adaptive" &&
    profile.blockBinding &&
    supportsThinkingBlockBinding(request.model)
      ? {
          ...reasoning.thinking,
          block_binding: { prefix_mismatch_behavior: "drop_block" }
        }
      : reasoning.thinking
  const outputConfig: Record<string, unknown> = {
    ...(reasoning.effort === undefined ? {} : { effort: reasoning.effort }),
    ...(request.responseFormat === undefined
      ? {}
      : { format: { type: "json_schema", schema: request.responseFormat.schema } })
  }
  const toolChoice = (() => {
    if (tools.length === 0) return undefined
    if (request.toolChoice === ToolChoice.REQUIRED) return { type: "any" }
    if (request.toolChoice === ToolChoice.NONE) return { type: "none" }
    return undefined
  })()

  return {
    model: request.model,
    max_tokens: maxTokens,
    stream: true,
    ...(systemText.length === 0
      ? {}
      : { system: [{ type: "text", text: systemText, cache_control: EPHEMERAL }] }),
    messages,
    ...(tools.length === 0 ? {} : { tools }),
    ...(toolChoice === undefined ? {} : { tool_choice: toolChoice }),
    ...(thinking === undefined ? {} : { thinking }),
    ...(Object.keys(outputConfig).length === 0 ? {} : { output_config: outputConfig })
  }
}

export const makePayload = (
  request: ModelProviderRequest,
  context: PayloadContext,
  options: Partial<RequestProfile> = {}
): AnthropicMessagesPayload => {
  try {
    return buildPayload(request, context, { ...DEFAULT_PROFILE, ...options })
  } catch (error) {
    if (
      error instanceof AnthropicMessagesProviderError &&
      error.code === PROVIDER_ERROR_CODE.providerError
    ) {
      throw new AnthropicMessagesProviderError(error.message, PROVIDER_ERROR_CODE.requestInvalid)
    }
    throw error
  }
}

const nextRecovery = (input: {
  readonly error: unknown
  readonly profile: RequestProfile
  readonly payload: AnthropicMessagesPayload
  readonly betas: ReadonlyArray<string>
}): { readonly profile: RequestProfile; readonly reason: string } | undefined => {
  if (
    input.profile.toolLoading === "deferred" &&
    input.betas.includes(ADVANCED_TOOL_USE_BETA) &&
    isUnsupportedToolReferenceError(input.error)
  ) {
    return {
      profile: { ...input.profile, toolLoading: "inline" },
      reason: "unsupported tool reference"
    }
  }
  if (
    input.profile.blockBinding &&
    usesBlockBinding(input.payload) &&
    isUnsupportedBlockBindingError(input.error)
  ) {
    return {
      profile: { ...input.profile, blockBinding: false },
      reason: "unsupported thinking block binding"
    }
  }
  if (
    !input.profile.stripThinking &&
    hasThinkingBlocks(input.payload.messages) &&
    isInvalidThinkingSignatureError(input.error)
  ) {
    return {
      profile: { ...input.profile, stripThinking: true },
      reason: "invalid thinking signature"
    }
  }
  return undefined
}

const streamWithRecovery = async function* (input: {
  readonly request: ModelProviderRequest
  readonly context: PayloadContext
  readonly initialPayload: AnthropicMessagesPayload
  readonly baseHeaders: Readonly<Record<string, string>>
  readonly open: (
    payload: AnthropicMessagesPayload,
    headers: Readonly<Record<string, string>>
  ) => AsyncGenerator<ModelStreamItem>
}): AsyncGenerator<ModelStreamItem> {
  let emitted = false
  let profile: RequestProfile = DEFAULT_PROFILE
  let payload = input.initialPayload
  while (true) {
    const betas = requestBetas(input.request, payload, profile)
    try {
      const headers = withBetaHeaders(input.baseHeaders, betas)
      for await (const item of input.open(payload, headers)) {
        if (item._tag !== MODEL_STREAM_ITEM_TAG.providerStreamRetry) emitted = true
        yield item
      }
      return
    } catch (error) {
      if (emitted || input.request.signal?.aborted === true) throw error
      const recovery = nextRecovery({ error, profile, payload, betas })
      if (recovery === undefined) throw error
      profile = recovery.profile
      yield {
        _tag: "ProviderStreamRetry",
        attempt: 1,
        maxAttempts: 2,
        delayMs: 0,
        reason: recovery.reason
      }
      payload = makePayload(input.request, input.context, profile)
    }
  }
}

export interface AnthropicMessagesProviderOptions {
  readonly providerId?: string
  readonly baseUrl?: string
  readonly auth?: ProviderAuth
  readonly fetch?: typeof globalThis.fetch
  readonly idleTimeoutMs?: number
  readonly maxAttempts?: number
  readonly headers?: Readonly<Record<string, string>>
  readonly anthropicVersion?: string
  readonly thinkingMode?: AnthropicThinkingMode
  readonly structuredOutput?: boolean
  readonly imageInput?: boolean
  readonly defaultMaxTokens?: number
  readonly generateId?: () => string
  readonly capabilities?: ModelProvider["capabilities"]
  readonly onThinkingDropped?: (drops: ReadonlyArray<AnthropicThinkingDrop>) => void
}

export const makeAnthropicMessagesProvider = (
  options: AnthropicMessagesProviderOptions = {}
): ModelProvider => {
  const providerId = options.providerId ?? "anthropic"
  if (providerId.trim().length === 0)
    throw new AnthropicMessagesProviderError("An Anthropic Messages provider needs a provider id")
  checkTransportOptions({
    label: providerId,
    idleTimeoutMs: options.idleTimeoutMs,
    maxAttempts: options.maxAttempts,
    errorClass: AnthropicMessagesProviderError
  })
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/u, "")
  const url = `${baseUrl}/messages`
  const structuredOutput = options.structuredOutput ?? true
  const imageInput = options.imageInput ?? true
  const context: PayloadContext = Object.freeze({
    providerId,
    label: providerId,
    thinkingMode: options.thinkingMode ?? ANTHROPIC_THINKING_MODE.adaptive,
    structuredOutput,
    imageInput,
    defaultMaxTokens: options.defaultMaxTokens ?? DEFAULT_MAX_TOKENS
  })
  const capabilitiesFor = (model: string): ModelCapabilities =>
    Object.freeze({
      hostedTools: Object.freeze([]),
      structuredOutput: structuredOutput
        ? STRUCTURED_OUTPUT_SUPPORT.native
        : STRUCTURED_OUTPUT_SUPPORT.none,
      asyncTools: "message",
      steering: "boundary",
      toolSearch: supportsToolReference(model) ? "client" : "none",
      ...(imageInput ? { imageInput: { limits: undefined } } : {})
    })
  const fetch = options.fetch ?? globalThis.fetch
  const generateId = options.generateId ?? (() => `toolu_${globalThis.crypto.randomUUID()}`)
  const baseHeaders: Record<string, string> = {
    "anthropic-version": options.anthropicVersion ?? DEFAULT_ANTHROPIC_VERSION,
    ...options.headers
  }
  return Object.freeze({
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities: options.capabilities ?? capabilitiesFor,
    stream: (request: ModelProviderRequest) => {
      const initialPayload = makePayload(request, context)
      return streamWithRecovery({
        request,
        context,
        initialPayload,
        baseHeaders,
        open: (payload, headers) =>
          streamSse({
            url,
            body: payload,
            fetch,
            auth: options.auth,
            headers,
            idleTimeoutMs: options.idleTimeoutMs ?? 120_000,
            maxAttempts: options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
            signal: request.signal,
            label: providerId,
            errorClass: AnthropicMessagesProviderError,
            classifyStatus: statusFailureCode,
            mapper: () =>
              makeAnthropicStreamMapper({
                requestedModel: request.model,
                providerId,
                label: providerId,
                generateId,
                toolSearch: request.toolSearch,
                callsAllowed: request.toolChoice !== ToolChoice.NONE,
                ...(options.onThinkingDropped === undefined
                  ? {}
                  : { onThinkingDropped: options.onThinkingDropped })
              })
          })
      })
    }
  })
}
