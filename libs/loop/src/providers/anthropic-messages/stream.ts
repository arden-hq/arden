import { isRecord } from "@arden-hq/std/json"
import { parseJsonText } from "@arden-hq/std/json-text"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { clipLine } from "@arden-hq/std/text"
import {
  ASSISTANT_OUTPUT_PART_TYPE,
  FinishReason,
  TOOL_EXECUTION,
  type AssistantOutputPart,
  type CompletionResponse,
  type JsonObject,
  type MessageOrigin,
  type ModelStreamItem,
  type ReadablePartType,
  type ToolCall,
  type ToolSearch,
  type Usage
} from "../../contracts/index.js"
import { toolCallPart } from "../../contracts/helpers.js"
import type { ProviderErrorCode } from "../../errors.js"
import {
  answerToolSearch,
  classifyRejection,
  httpRejection,
  MAX_STATUS_DETAIL_CHARS,
  pendingToolSearch,
  ProviderError,
  rejectionFields,
  RetryableProviderError,
  SemanticResponseError,
  TOOL_SEARCH_TOOL_NAME,
  type OpenAiStreamMapper,
  type ProviderSseEvent
} from "../kit/index.js"

export const API = "anthropic-messages"

const DECLARED_CODES: Readonly<Record<string, ProviderErrorCode>> = {
  authentication_error: "provider_auth",
  permission_error: "provider_auth",
  not_found_error: "model_unavailable",
  rate_limit_error: "rate_limited",
  overloaded_error: "provider_unavailable"
}

export const statusFailureCode = (
  status: number,
  detail: string | undefined
): ProviderErrorCode => {
  const rejection = httpRejection(status, detail)
  if (rejection.type !== undefined) {
    const mapped = DECLARED_CODES[rejection.type]
    if (mapped !== undefined) return mapped
  }
  return classifyRejection(rejection, DECLARED_CODES)
}

export const errorFrameFailure = (label: string, payload: unknown): ProviderError => {
  const fields = rejectionFields(payload)
  const mappedType = fields.type === undefined ? undefined : DECLARED_CODES[fields.type]
  const code = mappedType ?? classifyRejection({ status: undefined, ...fields }, DECLARED_CODES)
  const named = fields.type ?? fields.code
  const head = named === undefined ? `${label} stream failed` : `${label} stream failed (${named})`
  const said = fields.message === undefined ? "" : clipLine(fields.message, MAX_STATUS_DETAIL_CHARS)
  const message = said.length === 0 ? head : `${head}: ${said}`
  const retryable =
    fields.type === "overloaded_error" ||
    fields.type === "rate_limit_error" ||
    fields.type === "api_error"
  return retryable
    ? new RetryableProviderError(message, code)
    : new SemanticResponseError(message, code)
}

type ActiveBlock =
  | { readonly kind: "text" }
  | { readonly kind: "thinking"; thinking: string; signature: string }
  | { readonly kind: "redacted_thinking"; readonly data: string }
  | {
      readonly kind: "tool_use"
      readonly slot: number
      readonly id: string
      readonly name: string
      arguments: string
      readonly search: boolean
    }

const tokens = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0

const isCompleteJson = (text: string): boolean => {
  try {
    parseJsonText(text)
    return true
  } catch {
    return false
  }
}

const mapStopReason = (raw: string | undefined, label: string): FinishReason => {
  switch (raw) {
    case undefined:
    case "end_turn":
    case "stop_sequence":
    case "pause_turn":
      return FinishReason.STOP
    case "tool_use":
      return FinishReason.TOOL_CALLS
    case "max_tokens":
      return FinishReason.LENGTH
    case "refusal":
      return FinishReason.CONTENT_FILTER
    default:
      throw new SemanticResponseError(
        `${label} finished with an unknown reason: ${raw.slice(0, 128)}`
      )
  }
}

export interface AnthropicThinkingDrop {
  readonly path: string
  readonly reason: string
}

const thinkingDropsOf = (raw: unknown): ReadonlyArray<AnthropicThinkingDrop> => {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry): ReadonlyArray<AnthropicThinkingDrop> => {
    if (
      isRecord(entry) &&
      entry.type === "thinking_dropped" &&
      typeof entry.path === "string" &&
      entry.path.length > 0 &&
      typeof entry.reason === "string" &&
      entry.reason.length > 0
    ) {
      return [{ path: entry.path, reason: entry.reason }]
    }
    return []
  })
}

export const makeAnthropicStreamMapper = (options: {
  readonly requestedModel: string
  readonly providerId: string
  readonly label: string
  readonly generateId: () => string
  readonly toolSearch: ToolSearch | undefined
  readonly callsAllowed: boolean
  readonly onThinkingDropped?: (drops: ReadonlyArray<AnthropicThinkingDrop>) => void
}): OpenAiStreamMapper<ProviderSseEvent> => {
  let text = ""
  let reasoning = ""
  let stopReason: string | undefined
  let answeredBy: string | undefined
  let inputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let outputTokens = 0
  let completed = false
  const parts: Array<ReadablePartType | number> = []
  const blocks = new Map<number, ActiveBlock>()
  const calls: Array<{
    readonly slot: number
    readonly id: string
    readonly name: string
    arguments: string
    readonly search: boolean
  }> = []
  const thinkingBlocks: Array<JsonObject> = []
  const seenDrops = new Set<string>()

  const reportThinkingDrops = (raw: unknown): void => {
    if (options.onThinkingDropped === undefined) return
    const fresh = thinkingDropsOf(raw).filter((drop) => {
      const key = `${drop.path}\0${drop.reason}`
      if (seenDrops.has(key)) return false
      seenDrops.add(key)
      return true
    })
    if (fresh.length > 0) options.onThinkingDropped(fresh)
  }

  const see = (part: ReadablePartType | number): void => {
    if (!parts.includes(part)) parts.push(part)
  }

  const readUsage = (raw: unknown): void => {
    if (!isRecord(raw)) return
    if (typeof raw.input_tokens === "number") inputTokens = tokens(raw.input_tokens)
    if (typeof raw.cache_read_input_tokens === "number")
      cacheReadTokens = tokens(raw.cache_read_input_tokens)
    if (typeof raw.cache_creation_input_tokens === "number")
      cacheWriteTokens = tokens(raw.cache_creation_input_tokens)
    if (typeof raw.output_tokens === "number") outputTokens = tokens(raw.output_tokens)
  }

  const finalize = (): ReadonlyArray<ModelStreamItem> => {
    completed = true
    const reason = mapStopReason(stopReason, options.label)
    const kept = calls.flatMap((call) => {
      if (reason === FinishReason.LENGTH && !isCompleteJson(call.arguments)) return []
      return [call]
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
    const searches = kept
      .filter((c) => c.search)
      .map((c) => answerToolSearch(c.id, c.arguments, options.toolSearch).call)
    const keptParts = new Map(
      kept.map((c): [number, AssistantOutputPart] => [
        c.slot,
        toolCallPart(c.id, c.search ? TOOL_EXECUTION.provider : TOOL_EXECUTION.runtime)
      ])
    )
    const origin: MessageOrigin = {
      provider: options.providerId,
      api: API,
      model: answeredBy ?? options.requestedModel,
      requested_model: options.requestedModel
    }
    let finalReason: FinishReason = reason
    if (reason === FinishReason.STOP && toolCalls.length > 0) finalReason = FinishReason.TOOL_CALLS
    else if (reason === FinishReason.TOOL_CALLS && toolCalls.length === 0)
      finalReason = FinishReason.STOP
    const usage: Usage = {
      prompt_tokens: inputTokens + cacheReadTokens + cacheWriteTokens,
      completion_tokens: outputTokens,
      cache_read_tokens: cacheReadTokens,
      cache_write_tokens: cacheWriteTokens,
      cost: undefined
    }
    const result: CompletionResponse = {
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
        ...(thinkingBlocks.length === 0
          ? {}
          : { provider_state: { [API]: { thinking_blocks: thinkingBlocks } } }),
        origin
      },
      ...(searches.length === 0 ? {} : { continuation: true }),
      finish_reason: finalReason,
      usage,
      model: options.requestedModel
    }
    return [
      ...runtime.map((c): ModelStreamItem => ({
        _tag: "ToolCallDelta",
        index: c.slot,
        arguments_delta: null,
        done: true
      })),
      result
    ]
  }

  return {
    chunk: (frame: ProviderSseEvent): ReadonlyArray<ModelStreamItem> => {
      const payload: unknown = parseJsonText(frame.data)
      if (!isRecord(payload))
        throw new SemanticResponseError(`${options.label} returned a malformed SSE event`)
      const eventType = typeof payload.type === "string" ? payload.type : (frame.event ?? "")
      if (eventType === "ping") return []
      if (eventType === "error") throw errorFrameFailure(options.label, payload)
      if (eventType === "message_start") {
        const msg = isRecord(payload.message) ? payload.message : undefined
        if (typeof msg?.model === "string" && msg.model.length > 0) answeredBy = msg.model
        readUsage(msg?.usage)
        reportThinkingDrops(msg?.input_transformations)
        return []
      }
      if (eventType === "content_block_start") {
        const index = typeof payload.index === "number" ? payload.index : blocks.size
        const block = isRecord(payload.content_block) ? payload.content_block : undefined
        const blockType = typeof block?.type === "string" ? block.type : ""
        if (blockType === "text") {
          blocks.set(index, { kind: "text" })
          const initial = typeof block?.text === "string" ? block.text : ""
          if (initial.length > 0) {
            text += initial
            see(ASSISTANT_OUTPUT_PART_TYPE.text)
            return [{ _tag: "TextDelta", content: initial }]
          }
          return []
        }
        if (blockType === "thinking") {
          const initial = typeof block?.thinking === "string" ? block.thinking : ""
          const signature = typeof block?.signature === "string" ? block.signature : ""
          blocks.set(index, { kind: "thinking", thinking: initial, signature })
          if (initial.length > 0) {
            reasoning += initial
            see(ASSISTANT_OUTPUT_PART_TYPE.reasoning)
            return [{ _tag: "ReasoningDelta", content: initial }]
          }
          return []
        }
        if (blockType === "redacted_thinking") {
          const data = typeof block?.data === "string" ? block.data : ""
          blocks.set(index, { kind: "redacted_thinking", data })
          if (data.length > 0) thinkingBlocks.push({ type: "redacted_thinking", data })
          return []
        }
        if (blockType === "tool_use") {
          const id =
            typeof block?.id === "string" && block.id.length > 0 ? block.id : options.generateId()
          const name = typeof block?.name === "string" ? block.name : ""
          if (name.length === 0)
            throw new SemanticResponseError(`${options.label} returned a tool call without a name`)
          const slot = calls.length
          const search = options.toolSearch !== undefined && name === TOOL_SEARCH_TOOL_NAME
          const entry = { slot, id, name, arguments: "", search }
          calls.push(entry)
          blocks.set(index, { kind: "tool_use", ...entry })
          see(slot)
          if (search) return [{ _tag: "ProviderToolCall", call: pendingToolSearch(id, "") }]
          return [
            {
              _tag: "ToolCallDelta",
              index: slot,
              tool_id: id,
              name,
              arguments_delta: "",
              done: false
            }
          ]
        }
        return []
      }
      if (eventType === "content_block_delta") {
        const index = typeof payload.index === "number" ? payload.index : -1
        const active = blocks.get(index)
        const delta = isRecord(payload.delta) ? payload.delta : undefined
        const deltaType = typeof delta?.type === "string" ? delta.type : ""
        if (
          deltaType === "text_delta" &&
          typeof delta?.text === "string" &&
          delta.text.length > 0
        ) {
          text += delta.text
          see(ASSISTANT_OUTPUT_PART_TYPE.text)
          return [{ _tag: "TextDelta", content: delta.text }]
        }
        if (
          deltaType === "thinking_delta" &&
          typeof delta?.thinking === "string" &&
          delta.thinking.length > 0
        ) {
          if (active?.kind === "thinking") active.thinking += delta.thinking
          reasoning += delta.thinking
          see(ASSISTANT_OUTPUT_PART_TYPE.reasoning)
          return [{ _tag: "ReasoningDelta", content: delta.thinking }]
        }
        if (deltaType === "signature_delta" && typeof delta?.signature === "string") {
          if (active?.kind === "thinking") active.signature += delta.signature
          return []
        }
        if (deltaType === "input_json_delta" && typeof delta?.partial_json === "string") {
          if (active?.kind !== "tool_use") return []
          const entry = calls[active.slot]
          if (entry !== undefined) entry.arguments += delta.partial_json
          active.arguments += delta.partial_json
          if (active.search) return []
          return [
            {
              _tag: "ToolCallDelta",
              index: active.slot,
              arguments_delta: delta.partial_json,
              done: false
            }
          ]
        }
        return []
      }
      if (eventType === "content_block_stop") {
        const index = typeof payload.index === "number" ? payload.index : -1
        const active = blocks.get(index)
        if (active?.kind === "thinking" && active.signature.length > 0) {
          thinkingBlocks.push({
            type: "thinking",
            thinking: active.thinking,
            signature: active.signature
          })
        }
        if (active?.kind === "tool_use") {
          const entry = calls[active.slot]
          if (entry !== undefined && entry.arguments.trim().length === 0) entry.arguments = "{}"
        }
        return []
      }
      if (eventType === "message_delta") {
        const delta = isRecord(payload.delta) ? payload.delta : undefined
        if (typeof delta?.stop_reason === "string") stopReason = delta.stop_reason
        readUsage(payload.usage)
        reportThinkingDrops(payload.input_transformations)
        return []
      }
      if (eventType === "message_stop") return finalize()
      return []
    },
    end: () => (completed ? [] : [])
  }
}
