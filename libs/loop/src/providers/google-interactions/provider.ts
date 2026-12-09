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
import {
  bareModelId,
  interactionsCapabilities,
  normalizeThinkingLevel,
  SKIP_THOUGHT_SIGNATURE_VALIDATOR,
  statusFailureCode
} from "./capabilities.js"
import { API, makeGoogleInteractionsStreamMapper } from "./stream.js"

export {
  interactionsCapabilities,
  normalizeThinkingLevel,
  SKIP_THOUGHT_SIGNATURE_VALIDATOR,
  statusFailureCode,
  usesInteractionsApi,
  type GeminiInteractionsCapabilities,
  type GeminiThinkingLevel
} from "./capabilities.js"
export { API, errorFrameFailure } from "./stream.js"
export type { ProviderAuth, ProviderAuthHeadersOptions } from "../kit/index.js"

export class GoogleInteractionsProviderError extends ProviderError {
  override readonly name = "GoogleInteractionsProviderError"
  constructor(message: string, code: ProviderErrorCode = "provider_error") {
    super(message, { code, retryable: false })
  }
}

type InteractionContentPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly data: string; readonly mime_type: string }

interface InteractionFunctionDeclaration {
  readonly type: "function"
  readonly name: string
  readonly description: string
  readonly parameters: Readonly<Record<string, unknown>>
}

type InteractionTool =
  | InteractionFunctionDeclaration
  | {
      readonly type: "tool_search"
      readonly execution: "client"
      readonly name: string
      readonly description: string
      readonly parameters: Readonly<Record<string, unknown>>
    }

type InteractionFunctionResultPart =
  | { readonly type: "text"; readonly text: string }
  | InteractionFunctionDeclaration

type InteractionStep =
  | { readonly type: "user_input"; readonly content: ReadonlyArray<InteractionContentPart> }
  | { readonly type: "system_input"; readonly content: ReadonlyArray<InteractionContentPart> }
  | { readonly type: "model_output"; readonly content: ReadonlyArray<InteractionContentPart> }
  | { readonly type: "thought"; readonly signature: string }
  | {
      readonly type: "function_call"
      readonly id: string
      readonly name: string
      readonly arguments: Readonly<Record<string, unknown>>
      readonly signature?: string
    }
  | {
      readonly type: "function_result"
      readonly call_id: string
      readonly name: string
      readonly result: ReadonlyArray<InteractionFunctionResultPart>
    }
  | JsonObject

interface OrderedItem {
  readonly steps: ReadonlyArray<InteractionStep>
  readonly callIds: ReadonlyArray<string>
  readonly answerId: string | undefined
}

export interface GoogleInteractionsPayload {
  readonly [key: string]: unknown
  readonly model: string
  readonly store: false
  readonly stream: true
  readonly system_instruction?: string
  readonly input: ReadonlyArray<InteractionStep>
  readonly tools?: ReadonlyArray<InteractionTool>
  readonly response_format?: {
    readonly type: "text"
    readonly mime_type: "application/json"
    readonly schema: Readonly<Record<string, unknown>>
  }
  readonly generation_config?: Readonly<Record<string, unknown>>
}

interface PayloadContext {
  readonly providerId: string
  readonly label: string
  readonly structuredOutput: boolean
  readonly imageInput: boolean
}

const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
const IMAGE_OMITTED = "(image omitted: this model does not take image input)"

const textContent = (message: ChatMessage, label: string): string => {
  if (typeof message.content === "string") return message.content
  if (message.content === null || message.content === undefined) return ""
  throw new GoogleInteractionsProviderError(
    `${label} supports text-only ${message.role} message content`
  )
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
): ReadonlyArray<InteractionContentPart> => {
  if (typeof content === "string")
    return content.length === 0 ? [] : [{ type: "text", text: content }]
  if (content === null || content === undefined) return []
  return content.flatMap((block): ReadonlyArray<InteractionContentPart> => {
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
        return [{ type: "image", data: block.data, mime_type: block.media_type }]
      }
    }
    throw new GoogleInteractionsProviderError(`${label} received unsupported user content`)
  })
}

const searchesOf = (message: AssistantMessage): ReadonlyArray<ProviderToolCall> =>
  (message.provider_tool_calls ?? []).filter(isToolSearchCall)

const toFunctionDeclaration = (
  tool: ToolDeclaration,
  fail: (message: string) => Error
): InteractionFunctionDeclaration => {
  if (tool.hosted === true) throw fail(`has no hosted tool ${tool.name}`)
  return {
    type: "function",
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters
  }
}

const isJsonObject = (value: unknown): value is JsonObject => isRecord(value)

const replaySteps = (
  message: AssistantMessage,
  route: MessageRoute
): ReadonlyArray<JsonObject> | undefined => {
  if (message.origin === undefined || !sameRoute(message.origin, route)) return undefined
  const state = message.provider_state?.[API]
  const raw = isRecord(state) ? state.steps : undefined
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const valid = raw.filter(isJsonObject)
  return valid.length > 0 ? valid : undefined
}

const assistantItem = (
  message: AssistantMessage,
  route: MessageRoute,
  label: string,
  callNames: Map<string, string>
): OrderedItem | undefined => {
  const searches = searchesOf(message)
  const runtimeCalls = message.tool_calls ?? []
  for (const call of searches) callNames.set(call.id, call.name)
  for (const call of runtimeCalls) callNames.set(call.id, call.function.name)
  const callIds = [...searches.map((c) => c.id), ...runtimeCalls.map((c) => c.id)]

  const replayed = replaySteps(message, route)
  if (replayed !== undefined) {
    return {
      steps: replayed,
      callIds,
      answerId: undefined
    }
  }

  const text = textContent(message, label)
  const written = new Map<string, InteractionStep>([
    ...searches.map((call): [string, InteractionStep] => [
      call.id,
      {
        type: "function_call",
        id: call.id,
        name: call.name,
        arguments: isRecord(call.arguments) ? call.arguments : {}
      }
    ]),
    ...runtimeCalls.map((call): [string, InteractionStep] => [
      call.id,
      {
        type: "function_call",
        id: call.id,
        name: call.function.name,
        arguments: parseToolArgs(call.function.arguments)
      }
    ])
  ])
  const ordered = (message.output_parts ?? [])
    .filter(isToolCallPart)
    .map((part) => part.tool_call_id)
  const callSteps = [
    ...new Set([...ordered.filter((id) => written.has(id)), ...written.keys()])
  ].flatMap((id) => {
    const step = written.get(id)
    return step === undefined ? [] : [step]
  })
  const steps: InteractionStep[] = [
    ...(callSteps.length === 0
      ? []
      : [{ type: "thought" as const, signature: SKIP_THOUGHT_SIGNATURE_VALIDATOR }]),
    ...(text.length === 0
      ? []
      : [{ type: "model_output" as const, content: [{ type: "text" as const, text }] }]),
    ...callSteps
  ]
  if (steps.length === 0) return undefined
  return { steps, callIds, answerId: undefined }
}

const searchResultParts = (input: {
  readonly text: string | undefined
  readonly declarations: ReadonlyArray<InteractionFunctionDeclaration>
}): ReadonlyArray<InteractionFunctionResultPart> => {
  if (input.declarations.length === 0) {
    return [
      {
        type: "text",
        text: input.text === undefined || input.text.length === 0 ? MISSING_TOOL_OUTPUT : input.text
      }
    ]
  }
  return [
    ...(input.text === undefined || input.text.length === 0
      ? []
      : [{ type: "text" as const, text: input.text }]),
    ...input.declarations
  ]
}

const normalizeSystemInputs = (
  steps: ReadonlyArray<InteractionStep>,
  supportsSystemInput: boolean
): ReadonlyArray<InteractionStep> => {
  const out: InteractionStep[] = []
  let turnHasUserOrToolInput = false
  let i = 0
  while (i < steps.length) {
    const step = steps[i]
    if (step === undefined) {
      i += 1
      continue
    }
    if (step.type === "model_output") {
      turnHasUserOrToolInput = false
      out.push(step)
      i += 1
      continue
    }
    if (
      step.type === "function_call" ||
      step.type === "function_result" ||
      step.type === "user_input"
    ) {
      turnHasUserOrToolInput = true
      out.push(step)
      i += 1
      continue
    }
    if (step.type === "system_input" && Array.isArray(step.content)) {
      const mergedContent: Array<InteractionContentPart> = [...step.content]
      let j = i + 1
      while (j < steps.length) {
        const next = steps[j]
        if (next === undefined || next.type !== "system_input" || !Array.isArray(next.content))
          break
        mergedContent.push(...next.content)
        j += 1
      }
      const following = steps[j]
      const validBoundary =
        supportsSystemInput &&
        !turnHasUserOrToolInput &&
        following !== undefined &&
        following.type === "user_input"
      out.push({
        type: validBoundary ? "system_input" : "user_input",
        content: mergedContent
      })
      if (!validBoundary) turnHasUserOrToolInput = true
      i = j
      continue
    }
    out.push(step)
    i += 1
  }
  return out
}

const buildPayload = (
  request: ModelProviderRequest,
  context: PayloadContext
): GoogleInteractionsPayload => {
  const { label } = context
  const fail = (message: string) => new GoogleInteractionsProviderError(`${label} ${message}`)
  if (request.model.trim().length === 0) throw fail("needs a model ID")
  if (request.responseFormat !== undefined && !context.structuredOutput)
    throw fail("route does not constrain output to a JSON schema")

  const caps = interactionsCapabilities(request.model)
  const search = request.toolSearch
  const tools: InteractionTool[] = []
  const core = new Set(request.tools.map((tool) => tool.name))
  const resolveInline = (
    snapshot: ReadonlyArray<ToolDeclaration> | undefined,
    names: ReadonlyArray<string>
  ): ReadonlyArray<InteractionFunctionDeclaration> => {
    if (!caps.supportsToolSearch) return []
    if (snapshot !== undefined && snapshot.length > 0) {
      return snapshot.map((tool) => toFunctionDeclaration(tool, fail))
    }
    if (search === undefined) return []
    const wanted = [...new Set(names)].filter((name) => !core.has(name))
    return wanted.length === 0
      ? []
      : search.lookup(wanted).map((tool) => toFunctionDeclaration(tool, fail))
  }

  if (search === undefined) {
    for (const tool of request.tools) tools.push(toFunctionDeclaration(tool, fail))
  } else {
    for (const tool of request.tools) tools.push(toFunctionDeclaration(tool, fail))
    if (caps.supportsToolSearch) {
      tools.push({
        type: "tool_search",
        execution: "client",
        name: TOOL_SEARCH_TOOL_NAME,
        description: search.description,
        parameters: search.parameters
      })
    } else {
      tools.push({
        type: "function",
        name: TOOL_SEARCH_TOOL_NAME,
        description: search.description,
        parameters: search.parameters
      })
      const loaded = [...loadedToolNames(request.messages)].filter((name) => !core.has(name))
      for (const tool of search.lookup(loaded)) {
        tools.push(toFunctionDeclaration(tool, fail))
      }
    }
  }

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
  const callNames = new Map<string, string>()

  const batches = (leading < 0 ? [] : projected.slice(leading)).flatMap(
    (message, messageIndex): ReadonlyArray<ToolHistoryBatch<OrderedItem>> => {
      switch (message.role) {
        case ROLE.system:
        case ROLE.developer: {
          const text = textContent(message, label)
          if (
            message.role === ROLE.developer &&
            caps.supportsToolSearch &&
            ((message.loaded_tool_declarations?.length ?? 0) > 0 ||
              (search !== undefined && (message.loaded_tools?.length ?? 0) > 0))
          ) {
            const declarations = resolveInline(
              message.loaded_tool_declarations,
              message.loaded_tools ?? []
            )
            if (declarations.length > 0) {
              const requestedNames = declarations.map((tool) => tool.name)
              const callId = `tool-load-${message.message_id ?? `${messageIndex}-${requestedNames.join(",")}`}`
              return [
                {
                  items: [
                    {
                      steps: [
                        { type: "thought", signature: SKIP_THOUGHT_SIGNATURE_VALIDATOR },
                        {
                          type: "function_call",
                          id: callId,
                          name: TOOL_SEARCH_TOOL_NAME,
                          arguments: { query: `select:${requestedNames.join(",")}` }
                        },
                        {
                          type: "function_result",
                          call_id: callId,
                          name: TOOL_SEARCH_TOOL_NAME,
                          result: searchResultParts({ text, declarations })
                        }
                      ],
                      callIds: [],
                      answerId: undefined
                    }
                  ],
                  deferWhileCallsPending: true
                }
              ]
            }
          }
          return text.length === 0
            ? []
            : [
                {
                  items: [
                    {
                      steps: [{ type: "system_input", content: [{ type: "text", text }] }],
                      callIds: [],
                      answerId: undefined
                    }
                  ],
                  deferWhileCallsPending: true
                }
              ]
        }
        case ROLE.interaction: {
          const content = rendersAsText(message)
            ? [{ type: "text" as const, text: request.renderInteraction(message, "text") }]
            : userParts(message.content, context.imageInput, label)
          return content.length === 0
            ? []
            : [
                {
                  items: [
                    {
                      steps: [{ type: "user_input", content }],
                      callIds: [],
                      answerId: undefined
                    }
                  ],
                  deferWhileCallsPending: !rendersAsText(message)
                }
              ]
        }
        case ROLE.user: {
          const content = userParts(message.content, context.imageInput, label)
          return content.length === 0
            ? []
            : [
                {
                  items: [
                    {
                      steps: [{ type: "user_input", content }],
                      callIds: [],
                      answerId: undefined
                    }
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
                  steps: [
                    {
                      type: "function_result",
                      call_id: message.tool_call_id,
                      name,
                      result: [{ type: "text", text: textContent(message, label) }]
                    }
                  ],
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
                      steps: [{ type: "model_output", content: [{ type: "text", text }] }],
                      callIds: [],
                      answerId: undefined
                    }
                  ],
                  deferWhileCallsPending: false
                }
              ]
        }
        case ROLE.assistant: {
          const item = assistantItem(message, route, label, callNames)
          if (item === undefined) return []
          return [
            {
              items: [
                item,
                ...searchesOf(message).map((call): OrderedItem => ({
                  steps: [
                    {
                      type: "function_result",
                      call_id: call.id,
                      name: call.name,
                      result: searchResultParts({
                        text: call.result,
                        declarations: resolveInline(
                          call.loaded_tool_declarations,
                          call.loaded_tool_names ?? []
                        )
                      })
                    }
                  ],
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
      steps: [
        {
          type: "function_result",
          call_id: callId,
          name: callNames.get(callId) ?? "tool",
          result: [{ type: "text", text: MISSING_TOOL_OUTPUT }]
        }
      ],
      callIds: [],
      answerId: callId
    }),
    fail: (message) => new GoogleInteractionsProviderError(`${label}: ${message}`)
  }

  const input = normalizeSystemInputs(
    orderToolHistory(batches, wire).flatMap((item) => item.steps),
    caps.supportsSystemInput
  )
  if (input.length === 0) throw fail("needs at least one non-system input message")

  const hasPriorAssistant = request.messages.some((message) => message.role === ROLE.assistant)
  const thinkingLevel = normalizeThinkingLevel(request.model, request.reasoningEffort)
  const toolChoice = (() => {
    if (tools.length === 0) return undefined
    if (request.toolChoice === ToolChoice.REQUIRED) return "any" as const
    if (request.toolChoice === ToolChoice.NONE)
      return hasPriorAssistant ? undefined : ("none" as const)
    return undefined
  })()
  const generationConfig: Record<string, unknown> = {
    ...(request.maxOutputTokens === undefined
      ? {}
      : { max_output_tokens: request.maxOutputTokens }),
    ...(thinkingLevel === undefined
      ? {}
      : { thinking_level: thinkingLevel, thinking_summaries: "auto" }),
    ...(toolChoice === undefined ? {} : { tool_choice: toolChoice })
  }

  return {
    model: bareModelId(request.model),
    store: false,
    stream: true,
    ...(systemText.length === 0 ? {} : { system_instruction: systemText }),
    input,
    ...(tools.length === 0 ? {} : { tools }),
    ...(request.responseFormat === undefined
      ? {}
      : {
          response_format: {
            type: "text" as const,
            mime_type: "application/json" as const,
            schema: request.responseFormat.schema
          }
        }),
    ...(Object.keys(generationConfig).length === 0 ? {} : { generation_config: generationConfig })
  }
}

export const makePayload = (
  request: ModelProviderRequest,
  context: PayloadContext
): GoogleInteractionsPayload => {
  try {
    return buildPayload(request, context)
  } catch (error) {
    if (
      error instanceof GoogleInteractionsProviderError &&
      error.code === PROVIDER_ERROR_CODE.providerError
    ) {
      throw new GoogleInteractionsProviderError(error.message, PROVIDER_ERROR_CODE.requestInvalid)
    }
    throw error
  }
}

export interface GoogleInteractionsProviderOptions {
  readonly providerId?: string
  readonly label?: string
  readonly baseUrl?: string
  readonly auth?: ProviderAuth
  readonly fetch?: typeof globalThis.fetch
  readonly idleTimeoutMs?: number
  readonly maxAttempts?: number
  readonly headers?: Readonly<Record<string, string>>
  readonly structuredOutput?: boolean
  readonly imageInput?: boolean
  readonly generateId?: () => string
  readonly capabilities?: ModelProvider["capabilities"]
}

export const makeGoogleInteractionsProvider = (
  options: GoogleInteractionsProviderOptions = {}
): ModelProvider => {
  const providerId = options.providerId ?? "gemini"
  if (providerId.trim().length === 0)
    throw new GoogleInteractionsProviderError("A Google Interactions provider needs a provider id")
  const label = options.label?.trim() ? options.label : providerId
  checkTransportOptions({
    label,
    idleTimeoutMs: options.idleTimeoutMs,
    maxAttempts: options.maxAttempts,
    errorClass: GoogleInteractionsProviderError
  })
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/u, "")
  const url = `${baseUrl}/interactions`
  const structuredOutput = options.structuredOutput ?? true
  const imageInput = options.imageInput ?? true
  const context: PayloadContext = Object.freeze({
    providerId,
    label,
    structuredOutput,
    imageInput
  })
  const capabilitiesFor = (model: string): ModelCapabilities =>
    Object.freeze({
      hostedTools: Object.freeze([]),
      structuredOutput: structuredOutput
        ? STRUCTURED_OUTPUT_SUPPORT.native
        : STRUCTURED_OUTPUT_SUPPORT.none,
      asyncTools: "message",
      steering: "boundary",
      toolSearch: interactionsCapabilities(model).supportsToolSearch ? "client" : "none",
      ...(imageInput ? { imageInput: { limits: undefined } } : {})
    })
  const fetch = options.fetch ?? globalThis.fetch
  const generateId = options.generateId ?? (() => `call_${globalThis.crypto.randomUUID()}`)
  return Object.freeze({
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities: options.capabilities ?? capabilitiesFor,
    stream: (request: ModelProviderRequest) => {
      const payload = makePayload(request, context)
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
        errorClass: GoogleInteractionsProviderError,
        classifyStatus: statusFailureCode,
        mapper: () =>
          makeGoogleInteractionsStreamMapper({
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
