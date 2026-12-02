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

export const API = "google-gemini"

const DECLARED_CODES: Readonly<Record<string, ProviderErrorCode>> = {
  UNAUTHENTICATED: "provider_auth",
  PERMISSION_DENIED: "provider_auth",
  NOT_FOUND: "model_unavailable",
  RESOURCE_EXHAUSTED: "rate_limited",
  UNAVAILABLE: "provider_unavailable",
  DEADLINE_EXCEEDED: "provider_unavailable",
  INTERNAL: "provider_unavailable"
}

export const statusFailureCode = (status: number, detail: string | undefined): ProviderErrorCode =>
  classifyRejection(httpRejection(status, detail), DECLARED_CODES)

export const errorFrameFailure = (label: string, payload: unknown): ProviderError => {
  const err = isRecord(payload) && isRecord(payload.error) ? payload.error : {}
  const status = typeof err.code === "number" ? err.code : undefined
  const fields = rejectionFields(payload)
  const code = classifyRejection({ status, ...fields }, DECLARED_CODES)
  const named = fields.code ?? (status === undefined ? undefined : String(status))
  const head = named === undefined ? `${label} stream failed` : `${label} stream failed (${named})`
  const said = fields.message === undefined ? "" : clipLine(fields.message, MAX_STATUS_DETAIL_CHARS)
  const message = said.length === 0 ? head : `${head}: ${said}`
  const retryable =
    status === undefined
      ? code === PROVIDER_ERROR_CODE.providerUnavailable
      : retryableStatus(status)
  return retryable
    ? new RetryableProviderError(message, code)
    : new SemanticResponseError(message, code)
}

const tokens = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0

const isJsonValue = (value: unknown): value is JsonValue =>
  value === null ||
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean" ||
  (Array.isArray(value) && value.every(isJsonValue)) ||
  (isRecord(value) && Object.values(value).every(isJsonValue))

const mapFinishReason = (raw: string | undefined, label: string): FinishReason => {
  switch (raw) {
    case undefined:
    case "STOP":
    case "FINISH_REASON_UNSPECIFIED":
      return FinishReason.STOP
    case "MAX_TOKENS":
      return FinishReason.LENGTH
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII":
    case "IMAGE_SAFETY":
      return FinishReason.CONTENT_FILTER
    case "MALFORMED_FUNCTION_CALL":
      throw new SemanticResponseError(`${label} produced a malformed function call`)
    default:
      throw new SemanticResponseError(
        `${label} finished with an unknown reason: ${raw.slice(0, 128)}`
      )
  }
}

export const makeGeminiStreamMapper = (options: {
  readonly requestedModel: string
  readonly providerId: string
  readonly label: string
  readonly generateId: () => string
  readonly toolSearch: ToolSearch | undefined
  readonly callsAllowed: boolean
}): OpenAiStreamMapper<ProviderSseEvent> => {
  let text = ""
  let reasoning = ""
  let finishReason: string | undefined
  let answeredBy: string | undefined
  let sawAnyChunk = false
  let promptTokens = 0
  let candidateTokens = 0
  let thoughtTokens = 0
  let cachedTokens = 0
  let hasReplayMetadata = false
  const parts: Array<ReadablePartType | number> = []
  const calls: Array<{
    readonly slot: number
    readonly id: string
    readonly name: string
    readonly arguments: string
    readonly search: boolean
  }> = []
  const rawParts: Array<JsonObject> = []

  const see = (part: ReadablePartType | number): void => {
    if (!parts.includes(part)) parts.push(part)
  }

  const recordRawPart = (part: Record<string, unknown>): void => {
    const clean: Record<string, JsonValue> = {}
    for (const [k, v] of Object.entries(part)) {
      if (isJsonValue(v)) clean[k] = v
    }
    if (clean.thought === true || typeof clean.thoughtSignature === "string")
      hasReplayMetadata = true
    if (Object.keys(clean).length > 0) rawParts.push(clean)
  }

  const finalize = (): ReadonlyArray<ModelStreamItem> => {
    if (!sawAnyChunk) return []
    const reason = mapFinishReason(finishReason, options.label)
    if (!options.callsAllowed && calls[0] !== undefined) {
      throw new SemanticResponseError(
        `${options.label} model called ${calls[0].name} although the request allowed no tool call`
      )
    }
    const runtime = calls.filter((c) => !c.search)
    const toolCalls: ToolCall[] = runtime.map((c) => ({
      id: c.id,
      type: "function",
      function: { name: c.name, arguments: c.arguments }
    }))
    const searches = calls
      .filter((c) => c.search)
      .map((c) => answerToolSearch(c.id, c.arguments, options.toolSearch).call)
    const keptParts = new Map(
      calls.map((c): [number, AssistantOutputPart] => [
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
    const finalReason =
      reason === FinishReason.STOP && toolCalls.length > 0 ? FinishReason.TOOL_CALLS : reason
    const usage: Usage = {
      prompt_tokens: promptTokens,
      completion_tokens: candidateTokens + thoughtTokens,
      cache_read_tokens: cachedTokens,
      cache_write_tokens: 0,
      cost: undefined
    }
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
        ...(hasReplayMetadata && rawParts.length > 0
          ? { provider_state: { [API]: { parts: rawParts } } }
          : {}),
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
      completed
    ]
  }

  return {
    chunk: (frame: ProviderSseEvent): ReadonlyArray<ModelStreamItem> => {
      const payload: unknown = parseJsonText(frame.data)
      if (!isRecord(payload))
        throw new SemanticResponseError(`${options.label} returned a malformed SSE event`)
      if (isRecord(payload.error)) throw errorFrameFailure(options.label, payload)
      sawAnyChunk = true
      if (typeof payload.modelVersion === "string" && payload.modelVersion.length > 0)
        answeredBy = payload.modelVersion
      const usageMeta = isRecord(payload.usageMetadata) ? payload.usageMetadata : undefined
      if (usageMeta !== undefined) {
        if (typeof usageMeta.promptTokenCount === "number")
          promptTokens = tokens(usageMeta.promptTokenCount)
        if (typeof usageMeta.candidatesTokenCount === "number")
          candidateTokens = tokens(usageMeta.candidatesTokenCount)
        if (typeof usageMeta.thoughtsTokenCount === "number")
          thoughtTokens = tokens(usageMeta.thoughtsTokenCount)
        if (typeof usageMeta.cachedContentTokenCount === "number")
          cachedTokens = tokens(usageMeta.cachedContentTokenCount)
      }
      const candidates = Array.isArray(payload.candidates) ? payload.candidates : []
      const candidate = isRecord(candidates[0]) ? candidates[0] : undefined
      if (typeof candidate?.finishReason === "string" && candidate.finishReason.length > 0)
        finishReason = candidate.finishReason
      const content = isRecord(candidate?.content) ? candidate.content : undefined
      const contentParts = Array.isArray(content?.parts) ? content.parts : []
      const emitted: ModelStreamItem[] = []
      for (const rawPart of contentParts) {
        if (!isRecord(rawPart)) continue
        recordRawPart(rawPart)
        if (typeof rawPart.text === "string" && rawPart.text.length > 0) {
          if (rawPart.thought === true) {
            reasoning += rawPart.text
            see(ASSISTANT_OUTPUT_PART_TYPE.reasoning)
            emitted.push({ _tag: "ReasoningDelta", content: rawPart.text })
          } else {
            text += rawPart.text
            see(ASSISTANT_OUTPUT_PART_TYPE.text)
            emitted.push({ _tag: "TextDelta", content: rawPart.text })
          }
        }
        if (isRecord(rawPart.functionCall)) {
          const fn = rawPart.functionCall
          const name = typeof fn.name === "string" ? fn.name : ""
          if (name.length === 0)
            throw new SemanticResponseError(`${options.label} returned a tool call without a name`)
          const id = typeof fn.id === "string" && fn.id.length > 0 ? fn.id : options.generateId()
          const args = JSON.stringify(isRecord(fn.args) ? fn.args : {})
          const slot = calls.length
          const search = options.toolSearch !== undefined && name === TOOL_SEARCH_TOOL_NAME
          calls.push({ slot, id, name, arguments: args, search })
          see(slot)
          if (search) {
            emitted.push({ _tag: "ProviderToolCall", call: pendingToolSearch(id, args) })
          } else {
            emitted.push({
              _tag: "ToolCallDelta",
              index: slot,
              tool_id: id,
              name,
              arguments_delta: args,
              done: false
            })
          }
        }
      }
      return emitted
    },
    end: () => finalize()
  }
}
