import { isRecord } from "@arden-hq/std/json"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import {
  CONTENT_BLOCK_TYPE,
  DELIVERY_MODE,
  REASONING_EFFORT,
  SERVICE_TIER,
  ToolChoice,
  type AssistantTextPhase,
  type ChatMessage,
  type DeliveryMode,
  type ModelCapabilities,
  type ModelProviderRequest,
  type ReasoningEffort,
  type ServiceTier,
  type ToolDeclaration,
  type ToolSearch
} from "../../contracts/index.js"
import { isAssistantTextPhase } from "../../contracts/helpers.js"
import { PROVIDER_ERROR_CODE, type ProviderErrorCode } from "../../errors.js"
import {
  classifyRejection,
  contextBlockText,
  httpRejection,
  isAgentMail,
  isImageMediaType,
  isToolSearchCall,
  MISSING_TOOL_OUTPUT,
  orderToolHistory,
  projectToolHistory,
  ProviderError,
  rendersAsText,
  sameRoute,
  SemanticResponseError,
  type MessageRoute,
  type ToolHistoryBatch,
  type ToolHistoryWire
} from "../kit/index.js"
import { OUTPUT_ID_ORIGIN, outputIdOrigin } from "./output-id.js"

export const WEB_SEARCH_TOOL_NAME = "web_search"
export const PROVIDER_STATE_KEY = "openai-responses"
export const API = "openai-responses"
export const DEFAULT_PROVIDER_ID = "openai"

export class OpenAiResponsesProviderError extends ProviderError {
  override readonly name = "OpenAiResponsesProviderError"
  constructor(message: string, code: ProviderErrorCode = PROVIDER_ERROR_CODE.providerError) {
    super(message, { code, retryable: false })
  }
}

export const INVALID_REQUEST_ERROR_TYPE = "invalid_request_error"
const ENCRYPTED_REASONING_ERROR_CODE = "invalid_encrypted_content"
const ENCRYPTED_REASONING_PROSE =
  /encrypted content\b.{0,120}\b(?:rs_|could not be verified|could not be decrypted|cannot be decrypted|invalid|unverifiable)|\binvalid encrypted content\b/i

export const TERMINAL_RESPONSE_CODES: Readonly<Record<string, ProviderErrorCode>> = {
  bio_policy: "provider_error",
  content_filter: "provider_error",
  context_length_exceeded: "context_length_exceeded",
  cyber_policy: "provider_error",
  insufficient_quota: "rate_limited",
  invalid_encrypted_content: "request_invalid",
  invalid_prompt: "provider_error",
  invalid_request_error: "request_invalid",
  misalignment_policy_violation: "provider_error",
  model_not_found: "model_unavailable",
  unsupported_parameter: "request_invalid",
  usage_not_included: "provider_error"
}

export const isResponseErrorCode = (value: string | null): boolean =>
  value === "native_turn_context_mismatch" || value === "previous_response_not_found"

const isEncryptedReasoningMessage = (message: string | null | undefined): boolean =>
  typeof message === "string" && ENCRYPTED_REASONING_PROSE.test(message)

export const isUnverifiableEncryptedReasoningRejection = (input: {
  readonly code: string | null
  readonly type: string | null
  readonly message: string | null
}): boolean =>
  input.code === ENCRYPTED_REASONING_ERROR_CODE ||
  ((input.code === INVALID_REQUEST_ERROR_TYPE ||
    input.type === INVALID_REQUEST_ERROR_TYPE ||
    input.code === null) &&
    isEncryptedReasoningMessage(input.message))

export const isUnverifiableEncryptedReasoningError = (error: unknown): boolean =>
  error instanceof OpenAiResponsesProviderError &&
  error.code === PROVIDER_ERROR_CODE.requestInvalid &&
  (error.message.includes(ENCRYPTED_REASONING_ERROR_CODE) ||
    isEncryptedReasoningMessage(error.message))

export const statusFailureCode = (status: number, detail: string | null): ProviderErrorCode => {
  const rejection = httpRejection(status, detail ?? undefined)
  const classified = classifyRejection(rejection, TERMINAL_RESPONSE_CODES)
  return classified === PROVIDER_ERROR_CODE.providerError &&
    status === 400 &&
    isEncryptedReasoningMessage(rejection.message)
    ? PROVIDER_ERROR_CODE.requestInvalid
    : classified
}

type ItemStatus = "in_progress" | "completed" | "incomplete"
type MessageContentPart =
  | {
      readonly type: "output_text"
      readonly text: string
      readonly annotations: ReadonlyArray<unknown>
      readonly logprobs: ReadonlyArray<unknown>
    }
  | { readonly type: "refusal"; readonly refusal: string }

export interface MessageOutputItem {
  readonly id: string
  readonly type: "message"
  readonly role: typeof ROLE.assistant
  readonly content: ReadonlyArray<MessageContentPart>
  readonly status: ItemStatus
  readonly phase?: AssistantTextPhase | null
}
export interface ReasoningOutputItem {
  readonly type: "reasoning"
  readonly id: string
  readonly encrypted_content?: string
  readonly summary: ReadonlyArray<{ readonly type: "summary_text"; readonly text: string }>
  readonly content?: ReadonlyArray<{ readonly type: "reasoning_text"; readonly text: string }>
  readonly status: ItemStatus
}
interface FunctionCallOutputItem {
  readonly async?: boolean
  readonly id?: string
  readonly type: "function_call"
  readonly call_id: string
  readonly name: string
  readonly namespace?: string
  readonly arguments: string
  readonly status: ItemStatus
}
interface ToolSearchCallOutputItem {
  readonly id: string
  readonly type: "tool_search_call"
  readonly call_id: string | null
  readonly execution: string
  readonly arguments: unknown
  readonly status: ItemStatus
}
export interface WebSearchOutputItem {
  readonly [key: string]: unknown
  readonly id: string
  readonly type: "web_search_call"
  readonly status: ItemStatus
  readonly action?: Readonly<Record<string, unknown>>
}
export type OutputItem =
  | MessageOutputItem
  | ReasoningOutputItem
  | FunctionCallOutputItem
  | WebSearchOutputItem
  | ToolSearchCallOutputItem
interface ToolSearchCallInputItem {
  readonly [key: string]: unknown
  readonly type: "tool_search_call"
  readonly call_id: string | null
  readonly execution: string
  readonly arguments: unknown
}
export interface ToolSearchOutputInputItem {
  readonly [key: string]: unknown
  readonly type: "tool_search_output"
  readonly call_id: string | null
  readonly status: string
  readonly execution: string
  readonly tools: ReadonlyArray<unknown>
}
type StoredResponseItem = OutputItem | ToolSearchCallInputItem | ToolSearchOutputInputItem
export type InputItem = Readonly<Record<string, unknown>>
export type RawResponseEvent = Readonly<Record<string, unknown>>
export interface ResponseUsage {
  readonly input_tokens: number
  readonly input_tokens_details: {
    readonly cached_tokens: number
    readonly cache_write_tokens: number
  }
  readonly output_tokens: number
  readonly cost: number | undefined
}
export interface ResponseShape {
  readonly output: ReadonlyArray<OutputItem>
  readonly usage: ResponseUsage | null
  readonly serviceTier?: string
}

export const asRecord = (value: unknown): Readonly<Record<string, unknown>> | null =>
  isRecord(value) ? value : null
export const stringValue = (value: unknown): string | null =>
  typeof value === "string" ? value : null
const nonEmptyString = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null

export const incompleteReason = (
  event: RawResponseEvent | undefined
): "max_output_tokens" | "content_filter" | "steered" | null => {
  const reason = asRecord(asRecord(event?.response)?.incomplete_details)?.reason
  return reason === "max_output_tokens" || reason === "content_filter" || reason === "steered"
    ? reason
    : null
}

const itemStatus = (value: unknown): ItemStatus =>
  value === "in_progress" || value === "incomplete" ? value : "completed"

const mapTypedTextParts = <T extends "summary_text" | "reasoning_text">(
  raw: unknown,
  expected: T,
  label: string
): ReadonlyArray<{ readonly type: T; readonly text: string }> =>
  (Array.isArray(raw) ? raw : []).map((partValue) => {
    const part = asRecord(partValue)
    if (part?.type !== expected || typeof part.text !== "string")
      throw new SemanticResponseError(`OpenAI returned invalid ${label}`)
    return { type: expected, text: part.text }
  })

export const normalizeOutputItem = (value: unknown, fallbackId: string): OutputItem => {
  const raw = asRecord(value)
  const type = raw === null ? null : stringValue(raw.type)
  if (raw !== null && type === "message" && Array.isArray(raw.content)) {
    const phase = raw.phase
    if (phase !== undefined && phase !== null && !isAssistantTextPhase(phase))
      throw new SemanticResponseError("OpenAI returned an invalid message phase")
    const content = raw.content.map((partValue): MessageContentPart => {
      const part = asRecord(partValue)
      if (part?.type === "output_text" && typeof part.text === "string") {
        return {
          type: "output_text",
          text: part.text,
          annotations: Array.isArray(part.annotations) ? part.annotations : [],
          logprobs: Array.isArray(part.logprobs) ? part.logprobs : []
        }
      }
      if (part?.type === "refusal" && typeof part.refusal === "string")
        return { type: "refusal", refusal: part.refusal }
      throw new SemanticResponseError("OpenAI returned invalid message content")
    })
    return {
      id: nonEmptyString(raw.id) ?? fallbackId,
      type: "message",
      role: ROLE.assistant,
      content,
      status: itemStatus(raw.status),
      ...(phase === undefined ? {} : { phase })
    }
  }
  if (raw !== null && type === "reasoning") {
    return {
      type: "reasoning",
      id: nonEmptyString(raw.id) ?? fallbackId,
      ...(typeof raw.encrypted_content === "string" && raw.encrypted_content.length > 0
        ? { encrypted_content: raw.encrypted_content }
        : {}),
      summary: mapTypedTextParts(raw.summary, "summary_text", "reasoning summary content"),
      ...(Array.isArray(raw.content)
        ? { content: mapTypedTextParts(raw.content, "reasoning_text", "reasoning content") }
        : {}),
      status: itemStatus(raw.status)
    }
  }
  if (
    raw !== null &&
    type === "function_call" &&
    typeof raw.call_id === "string" &&
    raw.call_id.length > 0 &&
    typeof raw.name === "string" &&
    typeof raw.arguments === "string"
  ) {
    return {
      ...(typeof raw.id === "string" ? { id: raw.id } : {}),
      type: "function_call",
      call_id: raw.call_id,
      name: raw.name,
      ...(typeof raw.namespace === "string" ? { namespace: raw.namespace } : {}),
      arguments: raw.arguments,
      ...(raw.async === true ? { async: true } : {}),
      status: itemStatus(raw.status)
    }
  }
  if (
    raw !== null &&
    type === "tool_search_call" &&
    typeof raw.execution === "string" &&
    (typeof raw.call_id === "string" || raw.call_id === null || raw.call_id === undefined)
  ) {
    return {
      id: nonEmptyString(raw.id) ?? fallbackId,
      type: "tool_search_call",
      call_id: stringValue(raw.call_id),
      execution: raw.execution,
      arguments: raw.arguments ?? {},
      status: itemStatus(raw.status)
    }
  }
  if (raw !== null && type === "web_search_call") {
    if (raw.action !== undefined && asRecord(raw.action) === null)
      throw new SemanticResponseError("OpenAI returned an invalid web search action")
    return {
      ...raw,
      id: nonEmptyString(raw.id) ?? fallbackId,
      type: "web_search_call",
      status: itemStatus(raw.status),
      ...(raw.action === undefined ? {} : { action: raw.action as Record<string, unknown> })
    }
  }
  throw new SemanticResponseError(
    type === null
      ? "OpenAI returned an invalid output item"
      : `OpenAI returned unsupported output item: ${type.slice(0, 128)}`
  )
}

export const messageItemText = (item: MessageOutputItem): string =>
  item.content.map((part) => (part.type === "output_text" ? part.text : part.refusal)).join("")

const words = (text: string): ReadonlySet<string> => new Set(text.split(" "))
const SCHEMA_MAPS = words(
  "properties patternProperties $defs definitions dependentSchemas dependencies"
)
const SCHEMA_ARRAYS = words("allOf anyOf oneOf prefixItems")
const SCHEMA_VALUES = words(
  "additionalProperties additionalItems propertyNames contains not if then else unevaluatedProperties unevaluatedItems contentSchema"
)
const WIDENED = words(
  "pattern not if then else contains minContains maxContains unevaluatedProperties unevaluatedItems"
)
const UNSUPPORTED_SCOPES = words(
  "$id id $anchor $dynamicRef $dynamicAnchor $recursiveRef $recursiveAnchor $vocabulary"
)
const DIALECTS = words(
  "http://json-schema.org/draft-04/schema http://json-schema.org/draft-06/schema http://json-schema.org/draft-07/schema https://json-schema.org/draft/2019-09/schema https://json-schema.org/draft/2020-12/schema"
)

type Schema = boolean | Readonly<Record<string, unknown>>
interface SchemaNode {
  readonly path: string
  readonly value: Schema
}

const openParameters = (): Readonly<Record<string, unknown>> => ({ type: "object", properties: {} })
const childPath = (path: string, key: string): string =>
  `${path}/${key.replace(/~/gu, "~0").replace(/\//gu, "~1")}`
const isSchema = (value: unknown): value is Schema =>
  typeof value === "boolean" || asRecord(value) !== null

const schemaChildren = (value: Readonly<Record<string, unknown>>, path: string): SchemaNode[] =>
  Object.entries(value).flatMap(([key, child]): SchemaNode[] => {
    const loc = childPath(path, key)
    if (SCHEMA_MAPS.has(key)) {
      const map = asRecord(child)
      return map === null
        ? []
        : Object.entries(map).flatMap(([name, s]) =>
            isSchema(s) ? [{ path: childPath(loc, name), value: s }] : []
          )
    }
    if ((SCHEMA_ARRAYS.has(key) || key === "items") && Array.isArray(child))
      return child.flatMap((s, i) =>
        isSchema(s) ? [{ path: childPath(loc, String(i)), value: s }] : []
      )
    if (SCHEMA_VALUES.has(key) || key === "items")
      return isSchema(child) ? [{ path: loc, value: child }] : []
    return []
  })

const visitSchema = (value: Schema, path: string, nodes: SchemaNode[]): void => {
  nodes.push({ path, value })
  if (typeof value !== "boolean")
    for (const child of schemaChildren(value, path)) visitSchema(child.value, child.path, nodes)
}

const localPointer = (reference: unknown): string | undefined => {
  if (typeof reference !== "string" || !reference.startsWith("#")) return undefined
  try {
    const pointer = decodeURIComponent(reference.slice(1))
    if (pointer === "") return "#"
    return pointer.startsWith("/") && !/~(?:[^01]|$)/u.test(pointer) ? `#${pointer}` : undefined
  } catch {
    return undefined
  }
}

const projectSchema = (
  value: Readonly<Record<string, unknown>>,
  path: string,
  replaced: ReadonlySet<string>
): Readonly<Record<string, unknown>> => {
  if (replaced.has(path)) return {}
  const kids = new Map(
    schemaChildren(value, path).map((c) => [
      c.path,
      typeof c.value === "boolean" ? c.value : projectSchema(c.value, c.path, replaced)
    ])
  )
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, child]): [string, unknown][] => {
      if (WIDENED.has(key) || (key === "oneOf" && "anyOf" in value)) return []
      const loc = childPath(path, key)
      const out = key === "oneOf" ? "anyOf" : key
      if (SCHEMA_MAPS.has(key)) {
        const map = asRecord(child)
        return [
          [
            out,
            map === null
              ? child
              : Object.fromEntries(
                  Object.entries(map).map(([k, s]) => [k, kids.get(childPath(loc, k)) ?? s])
                )
          ]
        ]
      }
      if (Array.isArray(child) && (SCHEMA_ARRAYS.has(key) || key === "items"))
        return [[out, child.map((s, i) => kids.get(childPath(loc, String(i))) ?? s)]]
      return [[out, kids.get(loc) ?? child]]
    })
  )
}

const projectFunctionParameters = (
  parameters: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> => {
  const nodes: SchemaNode[] = []
  visitSchema(parameters, "#", nodes)
  if (!nodes.some(({ value }) => typeof value !== "boolean" && "pattern" in value))
    return parameters
  const paths = new Set(nodes.map(({ path }) => path))
  const references: { readonly path: string; readonly target: string }[] = []
  for (const { path, value } of nodes) {
    if (typeof value === "boolean") continue
    if (
      Object.keys(value).some((key) => UNSUPPORTED_SCOPES.has(key)) ||
      (value.$schema !== undefined &&
        (typeof value.$schema !== "string" || !DIALECTS.has(value.$schema.replace(/#$/u, ""))))
    )
      return openParameters()
    if (value.$ref === undefined) continue
    const target = localPointer(value.$ref)
    if (target === undefined || !paths.has(target)) return openParameters()
    references.push({ path, target })
  }
  const removed = nodes.flatMap(({ path, value }) =>
    typeof value === "boolean"
      ? []
      : Object.keys(value).flatMap((key) =>
          WIDENED.has(key) || key === "oneOf" ? [childPath(path, key)] : []
        )
  )
  const replaced = new Set<string>()
  for (let changed = true; changed;) {
    changed = false
    for (const { path, target } of references) {
      if (replaced.has(path)) continue
      if (
        removed.some((prefix) => target === prefix || target.startsWith(`${prefix}/`)) ||
        [...replaced].some((prefix) => target.startsWith(`${prefix}/`))
      ) {
        replaced.add(path)
        changed = true
      }
    }
  }
  return replaced.has("#") ? openParameters() : projectSchema(parameters, "#", replaced)
}

interface FunctionTool {
  readonly async?: boolean
  readonly type: "function"
  readonly name: string
  readonly description: string
  readonly parameters: Readonly<Record<string, unknown>>
  readonly strict: false
  readonly defer_loading?: true
}
interface NamespaceTool {
  readonly type: "namespace"
  readonly name: string
  readonly description: string
  readonly tools: ReadonlyArray<FunctionTool>
}
type ResponsesTool =
  | FunctionTool
  | { readonly type: "web_search"; readonly external_web_access: true }
  | {
      readonly type: "tool_search"
      readonly execution: "client"
      readonly description: string
      readonly parameters: Readonly<Record<string, unknown>>
    }

const NAMESPACE_PREFIX = "arden_"

export const providerNamespace = (group: string): string =>
  group.startsWith(NAMESPACE_PREFIX) ? group : `${NAMESPACE_PREFIX}${group}`

const functionTool = (tool: ToolDeclaration): FunctionTool => {
  if (tool.name.trim().length === 0 || asRecord(tool.parameters) === null)
    throw new OpenAiResponsesProviderError(
      "The tool catalog contains an unsupported function schema"
    )
  return {
    type: "function",
    name: tool.name,
    description: tool.description,
    parameters: projectFunctionParameters(tool.parameters),
    strict: false,
    ...(tool.async === true ? { async: true } : {})
  }
}

export const namespacedTools = (
  declarations: ReadonlyArray<ToolDeclaration>
): ReadonlyArray<NamespaceTool> => {
  const groups = new Map<string, FunctionTool[]>()
  for (const declaration of declarations) {
    const name = providerNamespace(declaration.group ?? "tools")
    const list = groups.get(name) ?? []
    list.push({ ...functionTool(declaration), defer_loading: true })
    groups.set(name, list)
  }
  return [...groups.entries()].map(([name, tools]) => ({
    type: "namespace",
    name,
    description: `Tools in the ${name} namespace.`,
    tools
  }))
}

const decodeStoredItem = (value: unknown): StoredResponseItem => {
  const raw = asRecord(value)
  const type = raw === null ? null : stringValue(raw.type)
  const validCallId = typeof raw?.call_id === "string" || raw?.call_id === null
  if (type === "tool_search_call") {
    if (
      !validCallId ||
      typeof raw?.execution !== "string" ||
      !("arguments" in raw) ||
      (raw.id !== undefined && typeof raw.id !== "string") ||
      (raw.status !== undefined && typeof raw.status !== "string")
    )
      throw new SemanticResponseError("Stored tool search call is invalid")
    return raw as ToolSearchCallInputItem
  }
  if (type === "tool_search_output") {
    if (
      !validCallId ||
      typeof raw?.status !== "string" ||
      typeof raw.execution !== "string" ||
      !Array.isArray(raw.tools) ||
      (raw.id !== undefined && typeof raw.id !== "string")
    )
      throw new SemanticResponseError("Stored tool search output is invalid")
    return raw as ToolSearchOutputInputItem
  }
  if (
    (type === "message" || type === "reasoning" || type === "web_search_call") &&
    typeof raw?.id !== "string"
  )
    throw new SemanticResponseError("Stored output item is missing an id")
  return normalizeOutputItem(value, "")
}

const replayedFoundTool = (tool: unknown, asyncTools: ReadonlySet<string>): unknown => {
  const raw = asRecord(tool)
  if (raw === null) return tool
  if (raw.type === "namespace" && typeof raw.name === "string" && Array.isArray(raw.tools)) {
    return {
      ...raw,
      name: providerNamespace(raw.name),
      tools: raw.tools.map((inner) => replayedFoundTool(inner, asyncTools))
    }
  }
  const params = asRecord(raw.parameters)
  const projected =
    raw.type === "function" && params !== null
      ? { ...raw, parameters: projectFunctionParameters(params) }
      : raw
  if (raw.async !== true || (typeof raw.name === "string" && asyncTools.has(raw.name)))
    return projected
  const { async: _, ...portable } = projected
  return portable
}

export const responseItems = (
  message: ChatMessage,
  asyncTools: ReadonlySet<string>,
  route: MessageRoute,
  stripEncryptedReasoning = false
): ReadonlyArray<InputItem> | undefined => {
  if (message.role !== ROLE.assistant) return undefined
  const state = message.provider_state
  const hasState = state !== undefined && PROVIDER_STATE_KEY in state
  if (!hasState && !("openai_response_items" in message)) return undefined
  const storedItems = hasState ? state[PROVIDER_STATE_KEY] : message.openai_response_items
  const replayReasoning =
    !stripEncryptedReasoning && message.origin !== undefined && sameRoute(message.origin, route)
  const nativeAsync = new Set(
    (message.tool_calls ?? []).flatMap((call) => (call.async === true ? [call.id] : []))
  )
  try {
    if (!Array.isArray(storedItems))
      throw new SemanticResponseError("Stored output items must be an array")
    return storedItems.map(decodeStoredItem).flatMap((item): ReadonlyArray<InputItem> => {
      if (item.type === "tool_search_call") return [{ ...item }]
      if (item.type === "tool_search_output")
        return [{ ...item, tools: item.tools.map((tool) => replayedFoundTool(tool, asyncTools)) }]
      if (item.type === "function_call") {
        const { async: _, ...portable } = item
        const kept: InputItem = nativeAsync.has(item.call_id) ? { ...item } : portable
        return [
          item.namespace === undefined
            ? kept
            : { ...kept, namespace: providerNamespace(item.namespace) }
        ]
      }
      if (item.type === "reasoning") {
        if (
          outputIdOrigin(item.id) === OUTPUT_ID_ORIGIN.arden ||
          !replayReasoning ||
          typeof item.encrypted_content !== "string" ||
          item.encrypted_content.length === 0
        )
          return []
        return [
          {
            type: "reasoning",
            id: item.id,
            encrypted_content: item.encrypted_content,
            summary: item.summary,
            ...(item.content === undefined ? {} : { content: item.content })
          }
        ]
      }
      if (item.type !== "message" || outputIdOrigin(item.id) !== OUTPUT_ID_ORIGIN.arden)
        return [item as unknown as InputItem]
      return [
        {
          role: ROLE.assistant,
          content: messageItemText(item),
          ...(item.phase === undefined ? {} : { phase: item.phase })
        }
      ]
    })
  } catch {
    throw new OpenAiResponsesProviderError("Stored OpenAI response history is invalid")
  }
}

export interface ResponsesPayload {
  readonly model: string
  readonly input: ReadonlyArray<InputItem>
  readonly include: ReadonlyArray<string>
  readonly stream: true
  readonly store: false
  readonly parallel_tool_calls: true
  readonly instructions?: string
  readonly tools?: ReadonlyArray<ResponsesTool>
  readonly tool_choice?: string
  readonly max_output_tokens?: number
  readonly reasoning?: { readonly effort: string; readonly summary: "detailed" }
  readonly service_tier?: "priority" | "ultrafast"
  readonly prompt_cache_key?: string
  readonly text?: {
    readonly format: {
      readonly type: "json_schema"
      readonly name: string
      readonly schema: Readonly<Record<string, unknown>>
      readonly strict: true
    }
  }
}

export type InstructionsPlacement = "top_level" | "input_developer"

export interface ResponsesRoute {
  readonly agentMessages: DeliveryMode
  readonly asyncTools: DeliveryMode
  readonly providerId?: string
  readonly stripEncryptedReasoning?: boolean
  readonly instructionsPlacement?: InstructionsPlacement
}

export const responsesRoute = (
  capabilities: ModelCapabilities,
  providerId: string = DEFAULT_PROVIDER_ID,
  instructionsPlacement: InstructionsPlacement = "top_level"
): ResponsesRoute => ({
  agentMessages: capabilities.agentMessages ?? DELIVERY_MODE.message,
  asyncTools: capabilities.asyncTools ?? DELIVERY_MODE.message,
  providerId,
  instructionsPlacement
})

export const hasEncryptedReasoning = (payload: ResponsesPayload): boolean =>
  payload.input.some(
    (item) =>
      item.type === "reasoning" &&
      typeof item.encrypted_content === "string" &&
      item.encrypted_content.length > 0
  )

const REASONING_EFFORTS: ReadonlySet<string> = new Set<ReasoningEffort>(
  Object.values(REASONING_EFFORT)
)
const SERVICE_TIERS: ReadonlySet<string> = new Set<ServiceTier>(Object.values(SERVICE_TIER))

const wireServiceTier = (tier: ServiceTier): "priority" | "ultrafast" => {
  switch (tier) {
    case SERVICE_TIER.fast:
      return "priority"
    case SERVICE_TIER.ultrafast:
      return "ultrafast"
  }
}

const textContent = (message: ChatMessage): string => {
  if (
    typeof message.content === "string" ||
    message.content === null ||
    message.content === undefined
  )
    return message.content ?? ""
  throw new OpenAiResponsesProviderError(
    "OpenAI Responses currently supports text message content only"
  )
}

const userContent = (message: ChatMessage): string | ReadonlyArray<InputItem> => {
  if (
    typeof message.content === "string" ||
    message.content === null ||
    message.content === undefined
  )
    return message.content ?? ""
  return message.content.map((value) => {
    const block = asRecord(value)
    if (block?.type === CONTENT_BLOCK_TYPE.text && typeof block.text === "string")
      return { type: "input_text", text: block.text }
    const context = contextBlockText(block)
    if (context !== undefined) return { type: "input_text", text: context }
    if (
      block?.type === CONTENT_BLOCK_TYPE.image &&
      isImageMediaType(block.media_type) &&
      typeof block.data === "string" &&
      block.data.length > 0
    )
      return { type: "input_image", image_url: `data:${block.media_type};base64,${block.data}` }
    throw new OpenAiResponsesProviderError("OpenAI Responses received unsupported user content")
  })
}

const clientSearchExchange = (
  callId: string,
  args: unknown,
  names: ReadonlyArray<string>,
  toolSearch: ToolSearch
): ReadonlyArray<InputItem> => [
  {
    type: "tool_search_call",
    call_id: callId,
    execution: "client",
    status: "completed",
    arguments: args
  },
  {
    type: "tool_search_output",
    call_id: callId,
    execution: "client",
    status: "completed",
    tools: namespacedTools(toolSearch.lookup(names))
  }
]

const FUNCTION_CALL_HISTORY: ToolHistoryWire<InputItem> = {
  name: "OpenAI tool history",
  calls: (item) =>
    item.type === "function_call" ? [{ id: item.call_id, async: item.async === true }] : [],
  answers: (item) => (item.type === "function_call_output" ? { id: item.call_id } : undefined),
  missingOutput: (callId) => ({
    type: "function_call_output",
    call_id: callId,
    output: MISSING_TOOL_OUTPUT,
    status: "completed"
  }),
  fail: (message) => new OpenAiResponsesProviderError(message)
}

const developerItem = (text: string): InputItem => ({
  type: "message",
  role: ROLE.developer,
  content: [{ type: "input_text", text }]
})

const buildPayload = (
  request: ModelProviderRequest,
  modelPrefix: string,
  defaultInstructions: string | undefined,
  route: ResponsesRoute
): ResponsesPayload => {
  const asyncTools = new Set(
    [...request.tools, ...request.deferredTools].flatMap((t) => (t.async === true ? [t.name] : []))
  )
  const messageRoute: MessageRoute = {
    provider: route.providerId ?? DEFAULT_PROVIDER_ID,
    api: API,
    requested_model: request.model
  }
  const instructionsInInput = route.instructionsPlacement === "input_developer"
  const instructions: string[] = []
  let sawSystemInstruction = false
  const batches: ToolHistoryBatch<InputItem>[] = []
  const push = (items: ReadonlyArray<InputItem>, deferWhileCallsPending: boolean) =>
    batches.push({ items, deferWhileCallsPending })
  for (const message of projectToolHistory({
    messages: request.messages,
    nativeAgentMessages: route.agentMessages === DELIVERY_MODE.native,
    nativeAsync: route.asyncTools === DELIVERY_MODE.native
  })) {
    if (message.role === ROLE.system) {
      const content = textContent(message)
      if (content.length > 0) {
        sawSystemInstruction = true
        if (instructionsInInput) push([developerItem(content)], true)
        else instructions.push(content)
      }
    } else if (
      message.role === ROLE.developer &&
      request.toolSearch !== undefined &&
      message.loaded_tools?.length
    ) {
      push(
        clientSearchExchange(
          `tool-load-${message.message_id ?? message.loaded_tools.join(",")}`,
          { query: `select:${message.loaded_tools.join(",")}` },
          message.loaded_tools,
          request.toolSearch
        ),
        true
      )
    } else if (message.role === ROLE.developer) {
      const content = textContent(message)
      if (content.length > 0) push([developerItem(content)], true)
    } else if (message.role === ROLE.interaction) {
      if (
        route.agentMessages === DELIVERY_MODE.native &&
        isAgentMail(message) &&
        message.to !== undefined
      ) {
        push(
          [
            {
              type: "agent_message",
              author: message.from.id,
              recipient: message.to.id,
              content: [{ type: "input_text", text: request.renderInteraction(message, "native") }]
            }
          ],
          false
        )
      } else {
        const asText = rendersAsText(message)
        push(
          [
            {
              role: ROLE.user,
              content: asText ? request.renderInteraction(message, "text") : userContent(message)
            }
          ],
          !asText
        )
      }
    } else if (message.role === ROLE.user) {
      push([{ role: ROLE.user, content: userContent(message) }], true)
    } else if (message.role === ROLE.tool) {
      push(
        [
          {
            type: "function_call_output",
            call_id: message.tool_call_id,
            output: textContent(message),
            status: "completed"
          }
        ],
        false
      )
    } else if (message.role === ROLE.handoff) {
      const content = textContent(message)
      if (content.length > 0) push([{ role: ROLE.assistant, content }], false)
    } else {
      const replay = responseItems(
        message,
        asyncTools,
        messageRoute,
        route.stripEncryptedReasoning === true
      )
      const providerCalls = message.provider_tool_calls ?? []
      if (!Array.isArray(providerCalls))
        throw new OpenAiResponsesProviderError("Stored provider tool history is invalid")
      if (
        replay === undefined &&
        providerCalls.length > 0 &&
        (message.origin === undefined || message.origin.api === API)
      )
        throw new OpenAiResponsesProviderError(
          "Stored provider tool history requires matching OpenAI response items"
        )
      if (replay !== undefined) {
        push(replay, false)
      } else {
        const content = textContent(message)
        const search = request.toolSearch
        push(
          [
            ...(content.length > 0 ? [{ role: ROLE.assistant, content }] : []),
            ...(search === undefined
              ? []
              : providerCalls
                  .filter(isToolSearchCall)
                  .flatMap((c) =>
                    clientSearchExchange(c.id, c.arguments ?? {}, c.loaded_tool_names ?? [], search)
                  )),
            ...(message.tool_calls ?? []).map((call) => ({
              type: "function_call",
              call_id: call.id,
              name: call.function.name,
              arguments: call.function.arguments,
              ...(call.async === true ? { async: true } : {}),
              status: "completed"
            }))
          ],
          false
        )
      }
    }
  }
  const tools: ResponsesTool[] = []
  let hasWebSearch = false
  for (const tool of request.tools) {
    if (tool.hosted !== true) {
      tools.push(functionTool(tool))
      continue
    }
    if (tool.name !== WEB_SEARCH_TOOL_NAME)
      throw new OpenAiResponsesProviderError("The tool catalog contains an unsupported hosted tool")
    if (hasWebSearch)
      throw new OpenAiResponsesProviderError(
        "The tool catalog contains duplicate hosted web search tools"
      )
    hasWebSearch = true
    tools.push({ type: "web_search", external_web_access: true })
  }
  if (request.toolSearch !== undefined) {
    tools.push({
      type: "tool_search",
      execution: "client",
      description: request.toolSearch.description,
      parameters: request.toolSearch.parameters
    })
  }
  if (request.toolChoice === ToolChoice.REQUIRED && tools.length === 0)
    throw new OpenAiResponsesProviderError(
      "A required tool choice needs at least one function tool"
    )
  const model =
    modelPrefix.length > 0 && request.model.startsWith(modelPrefix)
      ? request.model.slice(modelPrefix.length)
      : request.model
  if (model.trim().length === 0)
    throw new OpenAiResponsesProviderError("The OpenAI model ID must not be empty")
  if (request.reasoningEffort !== undefined && !REASONING_EFFORTS.has(request.reasoningEffort))
    throw new OpenAiResponsesProviderError("The OpenAI reasoning effort is not supported")
  if (request.serviceTier !== undefined && !SERVICE_TIERS.has(request.serviceTier))
    throw new OpenAiResponsesProviderError("The OpenAI service tier is not supported")
  if (instructionsInInput && !sawSystemInstruction && defaultInstructions) {
    batches.unshift({ items: [developerItem(defaultInstructions)], deferWhileCallsPending: true })
  }
  const finalInstructions = instructionsInInput
    ? undefined
    : instructions.join("\n\n") || defaultInstructions
  return {
    model,
    input: orderToolHistory(batches, FUNCTION_CALL_HISTORY),
    include: [
      "reasoning.encrypted_content",
      ...(hasWebSearch ? ["web_search_call.action.sources"] : [])
    ],
    stream: true,
    store: false,
    parallel_tool_calls: true,
    ...(finalInstructions === undefined ? {} : { instructions: finalInstructions }),
    ...(tools.length === 0 ? {} : { tools, tool_choice: request.toolChoice }),
    ...(request.maxOutputTokens === undefined
      ? {}
      : { max_output_tokens: request.maxOutputTokens }),
    ...(request.reasoningEffort === undefined
      ? {}
      : { reasoning: { effort: request.reasoningEffort, summary: "detailed" } }),
    ...(request.serviceTier === undefined
      ? {}
      : { service_tier: wireServiceTier(request.serviceTier) }),
    ...(request.cacheScope === undefined ? {} : { prompt_cache_key: request.cacheScope }),
    ...(request.responseFormat === undefined
      ? {}
      : {
          text: {
            format: {
              type: "json_schema" as const,
              name: request.responseFormat.name,
              schema: request.responseFormat.schema,
              strict: true as const
            }
          }
        })
  }
}

export const makePayload = (
  request: ModelProviderRequest,
  modelPrefix: string,
  defaultInstructions: string | undefined,
  route: ResponsesRoute
): ResponsesPayload => {
  try {
    return buildPayload(request, modelPrefix, defaultInstructions, route)
  } catch (error) {
    if (
      error instanceof OpenAiResponsesProviderError &&
      error.code === PROVIDER_ERROR_CODE.providerError
    )
      throw new OpenAiResponsesProviderError(error.message, PROVIDER_ERROR_CODE.requestInvalid)
    throw error
  }
}
