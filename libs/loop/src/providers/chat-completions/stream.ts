import { isRecord } from "@arden-hq/std/json"
import { parseJsonText } from "@arden-hq/std/json-text"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { retryableStatus } from "@arden-hq/std/retry"
import { clipLine } from "@arden-hq/std/text"
import {
  ASSISTANT_OUTPUT_PART_TYPE,
  FinishReason,
  TOOL_EXECUTION,
  type AssistantOutputPart,
  type CompletionResponse,
  type JsonValue,
  type MessageOrigin,
  type ModelStreamItem,
  type ReadablePartType,
  type ToolCall,
  type ToolSearch,
  type Usage
} from "../../contracts/index.js"
import { toolCallPart } from "../../contracts/helpers.js"
import { PROVIDER_ERROR_CODE, type ProviderErrorCode } from "../../errors.js"
import {
  answerToolSearch,
  classifyRejection,
  httpRejection,
  MAX_STATUS_DETAIL_CHARS,
  pendingToolSearch,
  ProviderError,
  rejectionFields,
  reportedCost,
  RetryableProviderError,
  SemanticResponseError,
  TOOL_SEARCH_TOOL_NAME,
  type OpenAiStreamMapper
} from "../kit/index.js"

export const API = "chat-completions"

const DECLARED_CODES: Readonly<Record<string, ProviderErrorCode>> = {
  context_length_exceeded: "context_length_exceeded",
  insufficient_quota: "rate_limited",
  model_not_found: "model_unavailable"
}

export const statusFailureCode = (status: number, detail: string | undefined): ProviderErrorCode =>
  classifyRejection(httpRejection(status, detail), DECLARED_CODES)

export const errorFrameFailure = (label: string, chunk: unknown): ProviderError => {
  const error = isRecord(chunk) && isRecord(chunk.error) ? chunk.error : {}
  const status = typeof error.code === "number" ? error.code : undefined
  const fields = rejectionFields(chunk)
  const code = classifyRejection({ status, ...fields }, DECLARED_CODES)
  const named = fields.code ?? (status === undefined ? undefined : String(status))
  const head = named === undefined ? `${label} stream failed` : `${label} stream failed (${named})`
  const said = fields.message === undefined ? "" : clipLine(fields.message, MAX_STATUS_DETAIL_CHARS)
  const message = said.length === 0 ? head : `${head}: ${said}`
  const retryable =
    status === undefined
      ? code === PROVIDER_ERROR_CODE.providerUnavailable ||
        code === PROVIDER_ERROR_CODE.rateLimited ||
        code === PROVIDER_ERROR_CODE.providerError
      : retryableStatus(status)
  return retryable
    ? new RetryableProviderError(message, code)
    : new SemanticResponseError(message, code)
}

const REASONING_FIELDS = ["reasoning_content", "reasoning", "reasoning_text"] as const
const ANSWER_TEXT_FIELDS = ["content", "refusal"] as const
const CONCAT_DETAIL = new Set(["text", "summary"])

interface StreamedCall {
  readonly id: string
  readonly serverId: boolean
  name: string | undefined
  arguments: string
  announced: boolean
  search: boolean
}

const tokens = (v: unknown): number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0

const isCompleteJson = (text: string): boolean => {
  try {
    parseJsonText(text)
    return true
  } catch {
    return false
  }
}

const isJsonValue = (v: unknown): v is JsonValue =>
  v === null ||
  typeof v === "string" ||
  typeof v === "number" ||
  typeof v === "boolean" ||
  (Array.isArray(v) && v.every(isJsonValue)) ||
  (isRecord(v) && Object.values(v).every(isJsonValue))

export const makeChunkMapper = (options: {
  readonly requestedModel: string
  readonly providerId: string
  readonly label: string
  readonly generateId: () => string
  readonly toolSearch: ToolSearch | undefined
  readonly callsAllowed: boolean
  readonly toolDiscovery?: "mutate_tools" | "conversation"
  readonly toolDiscoveryRunner?: string
}): OpenAiStreamMapper<unknown> => {
  let text = ""
  let reasoning = ""
  let finish: string | undefined
  let usage: Usage | undefined
  let answeredBy: string | undefined
  const parts: Array<ReadablePartType | number> = []
  const calls = new Map<number, StreamedCall>()
  const slotAtIndex = new Map<number, number>()
  const details = new Map<number, Record<string, JsonValue>>()
  let nextDetailIndex = 0

  const see = (part: ReadablePartType | number): void => {
    if (!parts.includes(part)) parts.push(part)
  }

  const callDelta = (value: unknown): ReadonlyArray<ModelStreamItem> => {
    if (!isRecord(value))
      throw new SemanticResponseError(`${options.label} returned an invalid tool call delta`)
    const fn = isRecord(value.function) ? value.function : {}
    const id = typeof value.id === "string" && value.id.length > 0 ? value.id : undefined
    const serverIdx =
      typeof value.index === "number" && Number.isSafeInteger(value.index) && value.index >= 0
        ? value.index
        : undefined
    const byId =
      id === undefined ? undefined : [...calls].find(([, c]) => c.serverId && c.id === id)
    let open: number | undefined
    if (serverIdx !== undefined) open = slotAtIndex.get(serverIdx)
    else if (calls.size > 0) open = calls.size - 1
    const openCall = open === undefined ? undefined : calls.get(open)
    const continues =
      openCall !== undefined && (id === undefined || !openCall.serverId || openCall.id === id)
    const index = byId?.[0] ?? (continues ? open : undefined) ?? calls.size
    if (serverIdx !== undefined) slotAtIndex.set(serverIdx, index)
    const name = typeof fn.name === "string" && fn.name.length > 0 ? fn.name : undefined
    const argsDelta = typeof fn.arguments === "string" ? fn.arguments : ""
    const call: StreamedCall = calls.get(index) ?? {
      id: id ?? options.generateId(),
      serverId: id !== undefined,
      name: undefined,
      arguments: "",
      announced: false,
      search: false
    }
    if (!calls.has(index)) {
      calls.set(index, call)
      see(index)
    }
    call.name ??= name
    call.arguments += argsDelta
    if (call.announced)
      return call.search
        ? []
        : [{ _tag: "ToolCallDelta", index, arguments_delta: argsDelta, done: false }]
    if (call.name === undefined) return []
    call.announced = true
    call.search = options.toolSearch !== undefined && call.name === TOOL_SEARCH_TOOL_NAME
    if (call.search)
      return [{ _tag: "ProviderToolCall", call: pendingToolSearch(call.id, call.arguments) }]
    return [
      {
        _tag: "ToolCallDelta",
        index,
        tool_id: call.id,
        name: call.name,
        arguments_delta: call.arguments,
        done: false
      }
    ]
  }

  const mergeDetail = (value: unknown): void => {
    if (!isRecord(value))
      throw new SemanticResponseError(`${options.label} returned an invalid reasoning detail`)
    const idx =
      typeof value.index === "number" && Number.isSafeInteger(value.index)
        ? value.index
        : nextDetailIndex
    nextDetailIndex = Math.max(nextDetailIndex, idx + 1)
    const merged = details.get(idx) ?? {}
    for (const [k, frag] of Object.entries(value)) {
      if (!isJsonValue(frag)) continue
      const prev = merged[k]
      merged[k] =
        CONCAT_DETAIL.has(k) && typeof prev === "string" && typeof frag === "string"
          ? prev + frag
          : frag
    }
    details.set(idx, merged)
  }

  const terminal = (): ReadonlyArray<ModelStreamItem> => {
    const rawReason = finish ?? FinishReason.STOP
    let reason: FinishReason
    if (
      rawReason === FinishReason.STOP ||
      rawReason === FinishReason.LENGTH ||
      rawReason === FinishReason.TOOL_CALLS ||
      rawReason === FinishReason.CONTENT_FILTER
    ) {
      reason = rawReason
    } else if (rawReason === "function_call") {
      reason = FinishReason.TOOL_CALLS
    } else {
      throw new SemanticResponseError(
        `${options.label} finished with an unknown reason: ${rawReason.slice(0, 128)}`
      )
    }
    const kept = [...calls].flatMap(([index, call]) => {
      if (
        reason === FinishReason.LENGTH &&
        (call.name === undefined || !isCompleteJson(call.arguments))
      )
        return []
      if (call.name === undefined)
        throw new SemanticResponseError(`${options.label} returned a tool call without a name`)
      return [
        { index, id: call.id, name: call.name, arguments: call.arguments, search: call.search }
      ]
    })
    if (!options.callsAllowed && kept[0] !== undefined) {
      throw new SemanticResponseError(
        `${options.label} model called ${kept[0].name} although the request allowed no tool call`
      )
    }
    const runtime = kept.filter((c) => !c.search)
    const toolCalls: ToolCall[] = runtime.map((c) => ({
      id: c.id,
      type: "function",
      function: { name: c.name, arguments: c.arguments }
    }))
    const searchOptions =
      options.toolDiscovery === "conversation"
        ? {
            format: "typescript" as const,
            ...(options.toolDiscoveryRunner === undefined
              ? {}
              : { runner: options.toolDiscoveryRunner })
          }
        : {}
    const searches = kept
      .filter((c) => c.search)
      .map((c) => answerToolSearch(c.id, c.arguments, options.toolSearch, searchOptions).call)
    const keptParts = new Map(
      kept.map((c): [number, AssistantOutputPart] => [
        c.index,
        toolCallPart(c.id, c.search ? TOOL_EXECUTION.provider : TOOL_EXECUTION.runtime)
      ])
    )
    const origin: MessageOrigin = {
      provider: options.providerId,
      api: API,
      model: answeredBy ?? options.requestedModel,
      requested_model: options.requestedModel
    }
    const replay = [...details].sort(([a], [b]) => a - b).map(([, d]) => d)
    let finalReason: FinishReason = reason
    if (reason === FinishReason.STOP && toolCalls.length > 0) finalReason = FinishReason.TOOL_CALLS
    else if (reason === FinishReason.TOOL_CALLS && toolCalls.length === 0)
      finalReason = FinishReason.STOP
    const completed: CompletionResponse = {
      _tag: "Completed",
      message: {
        role: ROLE.assistant,
        content: text.length === 0 ? null : text,
        tool_calls: toolCalls.length === 0 ? null : toolCalls,
        reasoning_content: reasoning.length === 0 ? null : reasoning,
        output_parts: parts.flatMap((part): ReadonlyArray<AssistantOutputPart> => {
          if (part === ASSISTANT_OUTPUT_PART_TYPE.reasoning)
            return [{ type: ASSISTANT_OUTPUT_PART_TYPE.reasoning, text: reasoning }]
          if (part === ASSISTANT_OUTPUT_PART_TYPE.text)
            return [{ type: ASSISTANT_OUTPUT_PART_TYPE.text, text }]
          const k = keptParts.get(part)
          return k === undefined ? [] : [k]
        }),
        ...(searches.length === 0 ? {} : { provider_tool_calls: searches }),
        ...(replay.length === 0
          ? {}
          : { provider_state: { [API]: { reasoning_details: replay } } }),
        origin
      },
      ...(searches.length === 0 ? {} : { continuation: true }),
      finish_reason: finalReason,
      usage: usage ?? {
        prompt_tokens: 0,
        completion_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        cost: undefined
      },
      model: options.requestedModel
    }
    return [
      ...runtime.map((c): ModelStreamItem => ({
        _tag: "ToolCallDelta",
        index: c.index,
        arguments_delta: null,
        done: true
      })),
      completed
    ]
  }

  return {
    chunk: (value: unknown) => {
      if (!isRecord(value))
        throw new SemanticResponseError(`${options.label} returned an invalid stream chunk`)
      if (value.error !== undefined && value.error !== null)
        throw errorFrameFailure(options.label, value)
      if (typeof value.model === "string" && value.model.length > 0) answeredBy = value.model
      const first: unknown = Array.isArray(value.choices) ? value.choices[0] : undefined
      const choice = isRecord(first) ? first : undefined
      const reported = isRecord(value.usage) ? value.usage : choice?.usage
      if (isRecord(reported)) {
        const d = isRecord(reported.prompt_tokens_details) ? reported.prompt_tokens_details : {}
        const cacheRead = tokens(d.cached_tokens)
        const cacheWrite = tokens(d.cache_write_tokens)
        usage = {
          prompt_tokens: Math.max(0, tokens(reported.prompt_tokens) - cacheRead - cacheWrite),
          completion_tokens: tokens(reported.completion_tokens),
          cache_read_tokens: cacheRead,
          cache_write_tokens: cacheWrite,
          cost: reportedCost(reported)
        }
      }
      if (choice === undefined) return []
      if (typeof choice.finish_reason === "string") finish = choice.finish_reason
      const delta = isRecord(choice.delta) ? choice.delta : undefined
      if (delta === undefined) return []
      const items: ModelStreamItem[] = []
      const rDelta = REASONING_FIELDS.map((f) => delta[f]).find(
        (c): c is string => typeof c === "string" && c.length > 0
      )
      if (rDelta !== undefined) {
        reasoning += rDelta
        see(ASSISTANT_OUTPUT_PART_TYPE.reasoning)
        items.push({ _tag: "ReasoningDelta", content: rDelta })
      }
      for (const field of ANSWER_TEXT_FIELDS) {
        const piece = delta[field]
        if (typeof piece !== "string" || piece.length === 0) continue
        text += piece
        see(ASSISTANT_OUTPUT_PART_TYPE.text)
        items.push({ _tag: "TextDelta", content: piece })
      }
      if (Array.isArray(delta.tool_calls)) items.push(...delta.tool_calls.flatMap(callDelta))
      if (Array.isArray(delta.reasoning_details)) delta.reasoning_details.forEach(mergeDetail)
      return items
    },
    end: () => (finish !== undefined || (calls.size === 0 && text.length > 0) ? terminal() : [])
  }
}
