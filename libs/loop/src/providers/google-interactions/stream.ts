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
  type JsonObject,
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
import { GOOGLE_DECLARED_CODES } from "./capabilities.js"

export const API = "google-interactions"

const tokens = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0

const isJsonValue = (value: unknown): value is JsonValue =>
  value === null ||
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean" ||
  (Array.isArray(value) && value.every(isJsonValue)) ||
  (isRecord(value) && Object.values(value).every(isJsonValue))

const sanitizeJsonRecord = (value: Record<string, unknown>): JsonObject => {
  const clean: Record<string, JsonValue> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (isJsonValue(entry)) clean[key] = entry
  }
  return clean
}

const sanitizeNonEmptyJsonObject = (value: Record<string, unknown>): JsonObject | undefined => {
  const clean = sanitizeJsonRecord(value)
  return Object.keys(clean).length > 0 ? clean : undefined
}

const isCompleteJson = (text: string): boolean => {
  try {
    parseJsonText(text)
    return true
  } catch {
    return false
  }
}

const parseJsonObject = (text: string): JsonObject => {
  if (text.trim().length === 0) return {}
  try {
    const parsed: unknown = parseJsonText(text)
    if (isRecord(parsed)) return sanitizeJsonRecord(parsed)
    return isJsonValue(parsed) ? { value: parsed } : {}
  } catch {
    return {}
  }
}

const extractTextParts = (raw: unknown): string => {
  if (typeof raw === "string") return raw
  if (Array.isArray(raw)) {
    return raw
      .map((entry) => {
        if (typeof entry === "string") return entry
        if (isRecord(entry) && typeof entry.text === "string") return entry.text
        return ""
      })
      .join("")
  }
  if (isRecord(raw) && typeof raw.text === "string") return raw.text
  return ""
}

export const errorFrameFailure = (label: string, payload: unknown): ProviderError => {
  const err = isRecord(payload) && isRecord(payload.error) ? payload.error : {}
  const status = typeof err.code === "number" ? err.code : undefined
  const fields = rejectionFields(payload)
  const rawCode = classifyRejection({ status, ...fields }, GOOGLE_DECLARED_CODES)
  const code: ProviderErrorCode =
    rawCode === PROVIDER_ERROR_CODE.providerError && fields.code === "invalid_request"
      ? PROVIDER_ERROR_CODE.requestInvalid
      : rawCode
  const named = fields.code ?? (status === undefined ? undefined : String(status))
  const head = named === undefined ? `${label} stream failed` : `${label} stream failed (${named})`
  const said = fields.message === undefined ? "" : clipLine(fields.message, MAX_STATUS_DETAIL_CHARS)
  const message = said.length === 0 ? head : `${head}: ${said}`
  const retryable =
    status === undefined
      ? code === PROVIDER_ERROR_CODE.providerUnavailable || code === PROVIDER_ERROR_CODE.rateLimited
      : retryableStatus(status)
  return retryable
    ? new RetryableProviderError(message, code)
    : new SemanticResponseError(message, code)
}

type ActiveStep =
  | { readonly kind: "thought"; signature: string; summary: string }
  | { readonly kind: "model_output"; text: string }
  | {
      readonly kind: "function_call"
      readonly slot: number
      readonly id: string
      readonly name: string
      arguments: string
      startedWithArgs: boolean
      signature: string
      readonly search: boolean
    }

const mapStatus = (raw: string | undefined, label: string): FinishReason => {
  switch (raw) {
    case undefined:
    case "completed":
      return FinishReason.STOP
    case "requires_action":
      return FinishReason.TOOL_CALLS
    case "incomplete":
      return FinishReason.LENGTH
    case "failed":
    case "cancelled":
      throw new SemanticResponseError(`${label} interaction ended with status ${raw}`)
    default:
      throw new SemanticResponseError(
        `${label} finished with an unknown status: ${raw.slice(0, 128)}`
      )
  }
}

const thoughtSummaryText = (delta: Record<string, unknown>): string => {
  if (isRecord(delta.content) && typeof delta.content.text === "string") return delta.content.text
  if (typeof delta.text === "string") return delta.text
  return ""
}

const isReplayableModelStep = (step: JsonObject): boolean =>
  step.type !== "user_input" && step.type !== "system_input" && step.type !== "function_result"

const alignReplaySteps = (
  steps: ReadonlyArray<JsonObject>,
  calls: ReadonlyArray<{ readonly id: string }>,
  keptIds: ReadonlySet<string>
): ReadonlyArray<JsonObject> => {
  let callIndex = 0
  return steps.flatMap((step): ReadonlyArray<JsonObject> => {
    if (step.type !== "function_call") return [step]
    const tracked = calls[callIndex]
    callIndex += 1
    const alignedId = tracked?.id ?? (typeof step.id === "string" ? step.id : undefined)
    if (alignedId === undefined || !keptIds.has(alignedId)) return []
    return [alignedId === step.id ? step : { ...step, id: alignedId }]
  })
}

export const makeGoogleInteractionsStreamMapper = (options: {
  readonly requestedModel: string
  readonly providerId: string
  readonly label: string
  readonly generateId: () => string
  readonly toolSearch: ToolSearch | undefined
  readonly callsAllowed: boolean
}): OpenAiStreamMapper<ProviderSseEvent> => {
  let text = ""
  let reasoning = ""
  let status: string | undefined
  let answeredBy: string | undefined
  let inputTokens = 0
  let initialInputTokens: number | undefined
  let cachedTokens = 0
  let outputTokens = 0
  let thoughtTokens = 0
  let lastStartedIndex = -1
  const parts: Array<ReadablePartType | number> = []
  const activeSteps = new Map<number, ActiveStep>()
  const recordedSteps: Array<JsonObject> = []
  let completedSteps: ReadonlyArray<JsonObject> | undefined
  const calls: Array<{
    readonly slot: number
    readonly id: string
    readonly name: string
    arguments: string
    readonly search: boolean
  }> = []

  const see = (part: ReadablePartType | number): void => {
    if (!parts.includes(part)) parts.push(part)
  }

  const readUsage = (raw: unknown): void => {
    if (!isRecord(raw)) return
    if (typeof raw.total_input_tokens === "number") inputTokens = tokens(raw.total_input_tokens)
    if (typeof raw.initial_input_tokens === "number")
      initialInputTokens = tokens(raw.initial_input_tokens)
    if (typeof raw.total_cached_tokens === "number") cachedTokens = tokens(raw.total_cached_tokens)
    if (typeof raw.total_output_tokens === "number") outputTokens = tokens(raw.total_output_tokens)
    if (typeof raw.total_thought_tokens === "number")
      thoughtTokens = tokens(raw.total_thought_tokens)
  }

  const finalize = (): ReadonlyArray<ModelStreamItem> => {
    const reason = mapStatus(status, options.label)
    const kept = calls.flatMap((call) => {
      if (reason === FinishReason.LENGTH && !isCompleteJson(call.arguments)) return []
      return [call]
    })
    if (!options.callsAllowed && kept[0] !== undefined) {
      throw new SemanticResponseError(
        `${options.label} model called ${kept[0].name} although the request allowed no tool call`
      )
    }
    const keptIds = new Set(kept.map((c) => c.id))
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
      prompt_tokens: Math.max(0, inputTokens - cachedTokens),
      completion_tokens: outputTokens + thoughtTokens,
      cache_read_tokens: cachedTokens,
      cache_write_tokens: 0,
      cost: undefined,
      ...(initialInputTokens !== undefined &&
      initialInputTokens > 0 &&
      initialInputTokens !== inputTokens
        ? { initial_input_tokens: initialInputTokens }
        : {})
    }
    const rawReplaySteps =
      completedSteps !== undefined && completedSteps.length > 0 ? completedSteps : recordedSteps
    const replaySteps = alignReplaySteps(rawReplaySteps, calls, keptIds)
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
        ...(replaySteps.length > 0 ? { provider_state: { [API]: { steps: replaySteps } } } : {}),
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
      if (isRecord(payload.error)) throw errorFrameFailure(options.label, payload)
      const eventType =
        typeof payload.event_type === "string" ? payload.event_type : (frame.event ?? "")
      if (eventType === "error") throw errorFrameFailure(options.label, payload)
      if (eventType === "interaction.created") {
        const interaction = isRecord(payload.interaction) ? payload.interaction : undefined
        if (typeof interaction?.model === "string" && interaction.model.length > 0) {
          answeredBy = interaction.model
        }
        return []
      }
      if (eventType === "interaction.status_update") {
        if (typeof payload.status === "string" && payload.status.length > 0) {
          status = payload.status
        }
        readUsage(payload.usage)
        return []
      }
      if (eventType === "step.start") {
        const index = typeof payload.index === "number" ? payload.index : activeSteps.size
        lastStartedIndex = index
        const step = isRecord(payload.step) ? payload.step : undefined
        const stepType = typeof step?.type === "string" ? step.type : ""
        if (stepType === "thought") {
          const signature = typeof step?.signature === "string" ? step.signature : ""
          const initialSummary = extractTextParts(step?.summary ?? step?.content)
          activeSteps.set(index, { kind: "thought", signature, summary: initialSummary })
          if (initialSummary.length > 0) {
            reasoning += initialSummary
            see(ASSISTANT_OUTPUT_PART_TYPE.reasoning)
            return [{ _tag: "ReasoningDelta", content: initialSummary }]
          }
          return []
        }
        if (stepType === "model_output") {
          const initialText = extractTextParts(step?.content ?? step?.text)
          activeSteps.set(index, { kind: "model_output", text: initialText })
          if (initialText.length > 0) {
            text += initialText
            see(ASSISTANT_OUTPUT_PART_TYPE.text)
            return [{ _tag: "TextDelta", content: initialText }]
          }
          return []
        }
        if (stepType === "function_call") {
          const id =
            typeof step?.id === "string" && step.id.length > 0 ? step.id : options.generateId()
          const name = typeof step?.name === "string" ? step.name : ""
          if (name.length === 0)
            throw new SemanticResponseError(`${options.label} returned a tool call without a name`)
          const initialArgs =
            isRecord(step?.arguments) && Object.keys(step.arguments).length > 0
              ? JSON.stringify(step.arguments)
              : ""
          const signature = typeof step?.signature === "string" ? step.signature : ""
          const slot = calls.length
          const search = options.toolSearch !== undefined && name === TOOL_SEARCH_TOOL_NAME
          const entry = { slot, id, name, arguments: initialArgs, search }
          calls.push(entry)
          activeSteps.set(index, {
            kind: "function_call",
            ...entry,
            startedWithArgs: initialArgs.length > 0,
            signature
          })
          see(slot)
          if (search)
            return [{ _tag: "ProviderToolCall", call: pendingToolSearch(id, initialArgs) }]
          return [
            {
              _tag: "ToolCallDelta",
              index: slot,
              tool_id: id,
              name,
              arguments_delta: initialArgs,
              done: false
            }
          ]
        }
        return []
      }
      if (eventType === "step.delta") {
        const index = typeof payload.index === "number" ? payload.index : lastStartedIndex
        const active = activeSteps.get(index)
        const delta = isRecord(payload.delta) ? payload.delta : undefined
        if (delta === undefined || active === undefined) return []
        const deltaType = typeof delta.type === "string" ? delta.type : ""
        if (active.kind === "thought") {
          if (typeof delta.signature === "string" && delta.signature.length > 0) {
            active.signature += delta.signature
            return []
          }
          const summary = thoughtSummaryText(delta)
          if (summary.length > 0) {
            active.summary += summary
            reasoning += summary
            see(ASSISTANT_OUTPUT_PART_TYPE.reasoning)
            return [{ _tag: "ReasoningDelta", content: summary }]
          }
          return []
        }
        if (active.kind === "model_output") {
          if (typeof delta.text === "string" && delta.text.length > 0) {
            active.text += delta.text
            text += delta.text
            see(ASSISTANT_OUTPUT_PART_TYPE.text)
            return [{ _tag: "TextDelta", content: delta.text }]
          }
          return []
        }
        if (active.kind === "function_call") {
          if (typeof delta.signature === "string" && delta.signature.length > 0) {
            active.signature += delta.signature
            return []
          }
          if (
            (deltaType === "arguments_delta" || typeof delta.arguments === "string") &&
            typeof delta.arguments === "string"
          ) {
            const entry = calls[active.slot]
            if (active.startedWithArgs && delta.arguments.trimStart().startsWith("{")) {
              active.startedWithArgs = false
              if (entry !== undefined) entry.arguments = delta.arguments
              active.arguments = delta.arguments
              return []
            }
            active.startedWithArgs = false
            if (entry !== undefined) entry.arguments += delta.arguments
            active.arguments += delta.arguments
            if (active.search) return []
            return [
              {
                _tag: "ToolCallDelta",
                index: active.slot,
                arguments_delta: delta.arguments,
                done: false
              }
            ]
          }
        }
        return []
      }
      if (eventType === "step.stop") {
        readUsage(payload.usage)
        const index = typeof payload.index === "number" ? payload.index : lastStartedIndex
        const active = activeSteps.get(index)
        if (active === undefined) return []
        if (active.kind === "thought" && active.signature.length > 0) {
          recordedSteps.push({
            type: "thought",
            signature: active.signature,
            ...(active.summary.length === 0
              ? {}
              : { summary: [{ type: "text", text: active.summary }] })
          })
        }
        if (active.kind === "model_output" && active.text.length > 0) {
          recordedSteps.push({
            type: "model_output",
            content: [{ type: "text", text: active.text }]
          })
        }
        if (active.kind === "function_call") {
          const entry = calls[active.slot]
          if (entry !== undefined && entry.arguments.trim().length === 0) entry.arguments = "{}"
          const rawArgs = entry?.arguments ?? active.arguments
          recordedSteps.push({
            type: "function_call",
            id: active.id,
            name: active.name,
            arguments: parseJsonObject(rawArgs),
            ...(active.signature.length === 0 ? {} : { signature: active.signature })
          })
        }
        return []
      }
      if (eventType === "interaction.completed" || eventType === "interaction.complete") {
        const interaction = isRecord(payload.interaction) ? payload.interaction : undefined
        if (typeof interaction?.model === "string" && interaction.model.length > 0) {
          answeredBy = interaction.model
        }
        if (typeof interaction?.status === "string" && interaction.status.length > 0) {
          status = interaction.status
        }
        readUsage(interaction?.usage)
        if (Array.isArray(interaction?.steps)) {
          const sanitized = interaction.steps.flatMap((entry): ReadonlyArray<JsonObject> => {
            if (!isRecord(entry)) return []
            const clean = sanitizeNonEmptyJsonObject(entry)
            return clean === undefined || !isReplayableModelStep(clean) ? [] : [clean]
          })
          if (sanitized.length > 0) completedSteps = sanitized
        }
        return finalize()
      }
      return []
    },
    end: () => []
  }
}
