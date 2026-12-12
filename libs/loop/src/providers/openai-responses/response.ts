import { ROLE } from "@arden-hq/std/message-vocabulary"
import { clipLine, cutText } from "@arden-hq/std/text"
import { PUBLIC_WEB_URL, publicWebUrl } from "@arden-hq/std/url"
import {
  ASSISTANT_TEXT_PHASE,
  FinishReason,
  TOOL_EXECUTION,
  type AssistantOutputPart,
  type CompletionResponse,
  type JsonObject,
  type JsonValue,
  type MessageOrigin,
  type ModelStreamItem,
  type ProviderToolCall,
  type ToolCall,
  type ToolSearch
} from "../../contracts/index.js"
import { toolCallPart } from "../../contracts/helpers.js"
import { PROVIDER_ERROR_CODE } from "../../errors.js"
import {
  answerToolSearch,
  classifyRejection,
  MAX_STATUS_DETAIL_CHARS,
  pendingToolSearch,
  ProviderError,
  reportedCost,
  RetryableProviderError,
  SemanticResponseError
} from "../kit/index.js"
import { syntheticOutputId } from "./output-id.js"
import {
  API,
  asRecord,
  incompleteReason,
  INVALID_REQUEST_ERROR_TYPE,
  messageItemText,
  namespacedTools,
  normalizeOutputItem,
  PROVIDER_STATE_KEY,
  stringValue,
  TERMINAL_RESPONSE_CODES,
  WEB_SEARCH_TOOL_NAME,
  type OutputItem,
  type RawResponseEvent,
  type ReasoningOutputItem,
  type ResponseShape,
  type ResponseUsage,
  type ToolSearchOutputInputItem,
  type WebSearchOutputItem
} from "./request.js"

const CITATION_START = "\uE200"
const CITATION_PREFIX = "\uE200cite\uE202"
const CITATION_STOP = "\uE201"

class OpenAiCitationFilter {
  private mode: "text" | "prefix" | "citation" = "text"
  private prefix = ""

  push(chunk: string): string {
    let visible = ""
    for (const ch of chunk) {
      if (this.mode === "citation") {
        if (ch === CITATION_STOP) this.mode = "text"
      } else if (this.mode === "prefix") {
        const candidate = `${this.prefix}${ch}`
        if (candidate === CITATION_PREFIX) {
          this.mode = "citation"
        } else if (CITATION_PREFIX.startsWith(candidate)) {
          this.prefix = candidate
        } else {
          visible += this.prefix
          this.mode = ch === CITATION_START ? "prefix" : "text"
          this.prefix = ch
          if (ch !== CITATION_START) visible += ch
        }
      } else if (ch === CITATION_START) {
        this.mode = "prefix"
        this.prefix = ch
      } else {
        visible += ch
      }
    }
    return visible
  }

  finish(): void {
    this.mode = "text"
    this.prefix = ""
  }
}

const stripOpenAiCitations = (text: string): string => new OpenAiCitationFilter().push(text)

type WebSourceRef = JsonObject & {
  readonly provider: "web"
  readonly kind: "page"
  readonly ref: string
  readonly title: string
  readonly url: string
}

const boundedLine = (value: unknown, limit: number): string | null =>
  typeof value === "string" ? clipLine(value, limit) || null : null

const sourceRef = (value: unknown): WebSourceRef | null => {
  const source = asRecord(value)
  if ((source?.type !== "url" && source?.type !== "url_citation") || typeof source.url !== "string")
    return null
  const page = publicWebUrl(source.url)
  if (page.kind !== PUBLIC_WEB_URL.ok) return null
  const url = page.url.toString()
  return {
    provider: "web",
    kind: "page",
    ref: url,
    title: boundedLine(source.title, 256) ?? new URL(url).hostname,
    url
  }
}

const searchArguments = (item: WebSearchOutputItem): Readonly<Record<string, JsonValue>> => {
  const action = item.action
  if (action === undefined) return {}
  const values: Record<string, JsonValue> = {}
  for (const [key, limit] of [
    ["type", 64],
    ["query", 1_000],
    ["url", 4_096],
    ["pattern", 1_000]
  ] as const) {
    const value = boundedLine(action[key], limit)
    if (value !== null) values[key] = value
  }
  if (Array.isArray(action.queries)) {
    values.queries = action.queries.slice(0, 20).flatMap((q) => {
      const value = boundedLine(q, 1_000)
      return value === null ? [] : [value]
    })
  }
  return values
}

const webSearchCalls = (response: ResponseShape): ReadonlyArray<ProviderToolCall> => {
  const citations = response.output.flatMap((item) =>
    item.type !== "message"
      ? []
      : item.content.flatMap((part) =>
          part.type !== "output_text"
            ? []
            : part.annotations.flatMap((a) => {
                const ref = sourceRef(a)
                return ref === null ? [] : [ref]
              })
        )
  )
  return response.output.flatMap((item): ReadonlyArray<ProviderToolCall> => {
    if (item.type !== "web_search_call") return []
    const actionSources = Array.isArray(item.action?.sources)
      ? item.action.sources.flatMap((s) => {
          const ref = sourceRef(s)
          return ref === null ? [] : [ref]
        })
      : []
    const unique = new Map<string, WebSourceRef>()
    for (const ref of [...citations, ...actionSources]) {
      if (!unique.has(ref.ref)) unique.set(ref.ref, ref)
      if (unique.size >= 20) break
    }
    const sources = [...unique.values()]
    const args = searchArguments(item)
    let action = "Searched the web."
    if (typeof args.query === "string") action = `Searched for: ${args.query}`
    else if (typeof args.url === "string") action = `Opened: ${args.url}`
    const rawResult =
      sources.length === 0
        ? action
        : `${action}\n\nSources:\n${sources.map((s) => `- ${s.title}: ${s.url}`).join("\n")}`
    return [
      {
        id: item.id,
        name: WEB_SEARCH_TOOL_NAME,
        arguments: args,
        result: cutText(rawResult, 20_000, { suffix: "\n[Source summary truncated.]" }),
        done: true,
        loaded_tool_names: [],
        source_refs: sources
      }
    ]
  })
}

const answerToolSearches = (
  output: ReadonlyArray<OutputItem>,
  toolSearch: ToolSearch | undefined
): {
  readonly items: ReadonlyArray<OutputItem | ToolSearchOutputInputItem>
  readonly calls: ReadonlyArray<ProviderToolCall>
} => {
  const calls: ProviderToolCall[] = []
  const items = output.flatMap((item): ReadonlyArray<OutputItem | ToolSearchOutputInputItem> => {
    if (item.type !== "tool_search_call" || item.execution !== "client") return [item]
    const answered = answerToolSearch(item.id, item.arguments, toolSearch)
    calls.push(answered.call)
    return [
      item,
      {
        type: "tool_search_output",
        call_id: item.call_id,
        status: "completed",
        execution: "client",
        tools: namespacedTools(answered.tools)
      }
    ]
  })
  return { items, calls }
}

const isIndex = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
const outputIndex = (value: unknown): number => (isIndex(value) ? value : 0)
const itemKey = (item: OutputItem): string =>
  item.type === "function_call" ? item.call_id : item.id

const reasoningItemText = (item: ReasoningOutputItem): string => {
  const content = item.content?.map((part) => part.text).filter((t) => t.length > 0) ?? []
  return (content.length > 0 ? content : item.summary.map((part) => part.text))
    .filter((t) => t.length > 0)
    .join("\n\n")
}

const rawResponseText = (response: ResponseShape): string | null =>
  response.output
    .flatMap((item) => (item.type === "message" ? [messageItemText(item)] : []))
    .filter((t) => t.length > 0)
    .join("") || null

const reasoningText = (response: ResponseShape): string | null =>
  response.output
    .flatMap((item) => (item.type === "reasoning" ? [reasoningItemText(item)] : []))
    .filter((t) => t.length > 0)
    .join("\n\n") || null

const outputParts = (response: ResponseShape): ReadonlyArray<AssistantOutputPart> => {
  const filter = new OpenAiCitationFilter()
  return response.output.flatMap((item): ReadonlyArray<AssistantOutputPart> => {
    if (item.type === "message") {
      const text = filter.push(messageItemText(item))
      return text.length === 0
        ? []
        : [
            {
              type: "text",
              text,
              ...(item.phase === undefined || item.phase === null ? {} : { phase: item.phase })
            }
          ]
    }
    if (item.type === "reasoning") {
      const text = reasoningItemText(item)
      return text.length === 0 ? [] : [{ type: "reasoning", text }]
    }
    return item.type === "function_call"
      ? [toolCallPart(item.call_id, TOOL_EXECUTION.runtime)]
      : [toolCallPart(item.id, TOOL_EXECUTION.provider)]
  })
}

const completion = (
  response: ResponseShape,
  requestedModel: string,
  finishReason: FinishReason,
  toolSearch: ToolSearch | undefined,
  origin: MessageOrigin
): CompletionResponse => {
  const calls: ToolCall[] = response.output.flatMap((item) =>
    item.type === "function_call"
      ? [
          {
            id: item.call_id,
            ...(item.async === true ? { async: true } : {}),
            type: "function" as const,
            function: { name: item.name, arguments: stripOpenAiCitations(item.arguments) }
          }
        ]
      : []
  )
  const searches = answerToolSearches(response.output, toolSearch)
  const providerCalls = [...webSearchCalls(response), ...searches.calls]
  const rawText = rawResponseText(response)
  const usage = response.usage
  const cacheRead = usage?.input_tokens_details.cached_tokens ?? 0
  const cacheWrite = usage?.input_tokens_details.cache_write_tokens ?? 0
  return {
    _tag: "Completed",
    has_final_answer: response.output.some(
      (item) => item.type === "message" && item.phase === ASSISTANT_TEXT_PHASE.finalAnswer
    ),
    message: {
      role: ROLE.assistant,
      content: rawText === null ? null : stripOpenAiCitations(rawText),
      tool_calls: calls.length === 0 ? null : calls,
      reasoning_content: reasoningText(response),
      ...(providerCalls.length === 0 ? {} : { provider_tool_calls: providerCalls }),
      output_parts: outputParts(response),
      provider_state: { [PROVIDER_STATE_KEY]: searches.items as unknown as JsonValue },
      origin
    },
    finish_reason:
      finishReason === FinishReason.STOP && calls.length > 0
        ? FinishReason.TOOL_CALLS
        : finishReason,
    usage: {
      prompt_tokens: Math.max(0, (usage?.input_tokens ?? 0) - cacheRead - cacheWrite),
      completion_tokens: usage?.output_tokens ?? 0,
      cache_read_tokens: cacheRead,
      cache_write_tokens: cacheWrite,
      cost: usage?.cost
    },
    model: requestedModel,
    ...(response.serviceTier === undefined ? {} : { service_tier: response.serviceTier })
  }
}

const usageFrom = (value: unknown): ResponseUsage | null => {
  const raw = asRecord(value)
  if (raw === null) return null
  const details = asRecord(raw.input_tokens_details)
  const tok = (v: unknown): number => (isIndex(v) ? v : 0)
  return {
    input_tokens: tok(raw.input_tokens),
    input_tokens_details: {
      cached_tokens: tok(details?.cached_tokens),
      cache_write_tokens: tok(details?.cache_write_tokens)
    },
    output_tokens: tok(raw.output_tokens),
    cost: reportedCost(raw)
  }
}

const errorField = (event: RawResponseEvent, field: "code" | "type" | "message"): string | null =>
  stringValue(asRecord(asRecord(event.response)?.error)?.[field]) ??
  stringValue(asRecord(event.error)?.[field]) ??
  (field === "type" ? null : stringValue(event[field]))

export const responseCode = (event: RawResponseEvent): string | null => errorField(event, "code")
export const responseErrorType = (event: RawResponseEvent): string | null =>
  errorField(event, "type")
export const responseMessage = (event: RawResponseEvent): string | null =>
  errorField(event, "message")

export const responseFailureMessage = (event: RawResponseEvent, label = "OpenAI"): string => {
  const code = responseCode(event)
  const raw = responseMessage(event)
  const message = raw === null ? "" : clipLine(raw, MAX_STATUS_DETAIL_CHARS)
  const head =
    code === null
      ? `${label} could not complete the response`
      : `${label} response failed (${code})`
  return message.length === 0 ? head : `${head}: ${message}`
}

export const responseStreamError = (event: RawResponseEvent, label = "OpenAI"): ProviderError => {
  const message = responseFailureMessage(event, label)
  const errCode = responseCode(event)
  const errType = responseErrorType(event)
  const declared = TERMINAL_RESPONSE_CODES[errCode ?? ""]
  if (declared !== undefined) return new SemanticResponseError(message, declared)
  const classified = classifyRejection(
    {
      status: undefined,
      code: errCode ?? undefined,
      type: errType ?? undefined,
      errorType: undefined,
      message: responseMessage(event) ?? undefined,
      upstream: undefined
    },
    TERMINAL_RESPONSE_CODES
  )
  if (errType === INVALID_REQUEST_ERROR_TYPE || classified === PROVIDER_ERROR_CODE.requestInvalid)
    return new SemanticResponseError(message, PROVIDER_ERROR_CODE.requestInvalid)
  if (
    classified === PROVIDER_ERROR_CODE.providerAuth ||
    classified === PROVIDER_ERROR_CODE.modelUnavailable ||
    classified === PROVIDER_ERROR_CODE.contextLengthExceeded
  )
    return new SemanticResponseError(message, classified)
  if (classified === PROVIDER_ERROR_CODE.rateLimited)
    return new RetryableProviderError(message, PROVIDER_ERROR_CODE.rateLimited)
  return new RetryableProviderError(message, PROVIDER_ERROR_CODE.providerUnavailable)
}

export const makeEventMapper = ({
  requestedModel,
  toolSearch,
  providerId,
  label = "OpenAI"
}: {
  readonly requestedModel: string
  readonly toolSearch: ToolSearch | undefined
  readonly providerId: string
  readonly label?: string
}): ((event: RawResponseEvent) => ReadonlyArray<ModelStreamItem>) => {
  let answeredBy = requestedModel
  const origin = (): MessageOrigin => ({
    provider: providerId,
    api: API,
    model: answeredBy,
    requested_model: requestedModel
  })
  const items: OutputItem[] = []
  const functionCallsByIndex = new Map<number, string>()
  const citationFilter = new OpenAiCitationFilter()
  const emittedItems = new Set<string>()
  let outputText = ""
  let reasoning = ""
  let fallbackSeq = 0

  const fallbackId = (value: unknown): string =>
    isIndex(value) ? syntheticOutputId(value) : syntheticOutputId(`event-${fallbackSeq++}`)

  const fnCallIdx = (idx: unknown): number => {
    const callId = functionCallsByIndex.get(outputIndex(idx))
    return items.findIndex((item) => item.type === "function_call" && item.call_id === callId)
  }

  const upsert = (item: OutputItem): void => {
    const key = itemKey(item)
    const index = items.findIndex((c) => c.type === item.type && itemKey(c) === key)
    if (index < 0) items.push(item)
    else items[index] = item
  }

  const terminal = (value: unknown, requireCompletedCalls = false): ResponseShape => {
    const raw = asRecord(value)
    if (raw === null)
      throw new SemanticResponseError("OpenAI returned an invalid terminal response")
    if (
      requireCompletedCalls &&
      (!Array.isArray(raw.output) || raw.output.length === 0) &&
      items.some((item) => item.type === "function_call" && item.status !== "completed")
    )
      throw new SemanticResponseError("OpenAI completed with an unfinished function call")
    const responseItems =
      Array.isArray(raw.output) && raw.output.length > 0
        ? raw.output.map((item, i) => normalizeOutputItem(item, syntheticOutputId(i)))
        : [...items]
    const reportedTier = stringValue(raw.service_tier)
    const snapshot: ResponseShape = {
      output: responseItems,
      usage: usageFrom(raw.usage),
      ...(reportedTier === null || reportedTier.length === 0 ? {} : { serviceTier: reportedTier })
    }
    if (rawResponseText(snapshot) === null && outputText.length > 0) {
      responseItems.push(
        normalizeOutputItem(
          {
            type: "message",
            role: ROLE.assistant,
            content: [{ type: "output_text", text: outputText }]
          },
          syntheticOutputId(`text-${fallbackSeq++}`)
        )
      )
    }
    if (reasoningText(snapshot) === null && reasoning.length > 0) {
      responseItems.push(
        normalizeOutputItem(
          { type: "reasoning", summary: [{ type: "summary_text", text: reasoning }] },
          syntheticOutputId(`reasoning-${fallbackSeq++}`)
        )
      )
    }
    return snapshot
  }

  const readyItems = (output: ReadonlyArray<OutputItem>): ReadonlyArray<ModelStreamItem> =>
    output.flatMap((item) => {
      const key = itemKey(item)
      if (emittedItems.has(key)) return []
      emittedItems.add(key)
      return [
        {
          _tag: "OutputItemReady",
          message: completion(
            { output: [item], usage: null },
            requestedModel,
            "stop",
            toolSearch,
            origin()
          ).message
        }
      ]
    })

  return (event: RawResponseEvent): ReadonlyArray<ModelStreamItem> => {
    const reported = stringValue(asRecord(event.response)?.model)
    if (reported !== null && reported.length > 0) answeredBy = reported
    switch (stringValue(event.type) ?? "") {
      case "response.output_text.delta":
      case "response.refusal.delta": {
        const delta = stringValue(event.delta)
        if (delta === null) throw new SemanticResponseError("OpenAI returned an invalid text delta")
        outputText += delta
        const visible = citationFilter.push(delta)
        return visible.length === 0 ? [] : [{ _tag: "TextDelta", content: visible }]
      }
      case "response.reasoning_summary_text.delta":
      case "response.reasoning_text.delta": {
        const delta = stringValue(event.delta)
        if (delta === null)
          throw new SemanticResponseError("OpenAI returned an invalid reasoning delta")
        reasoning += delta
        return [{ _tag: "ReasoningDelta", content: delta }]
      }
      case "response.output_item.added": {
        const item = normalizeOutputItem(event.item, fallbackId(event.output_index))
        upsert(item.type === "function_call" ? { ...item, status: "in_progress" } : item)
        if (item.type === "function_call") {
          functionCallsByIndex.set(outputIndex(event.output_index), item.call_id)
          return [
            {
              _tag: "ToolCallDelta",
              index: outputIndex(event.output_index),
              tool_id: item.call_id,
              name: item.name,
              arguments_delta: item.arguments,
              done: false
            }
          ]
        }
        if (item.type === "tool_search_call")
          return [{ _tag: "ProviderToolCall", call: pendingToolSearch(item.id, item.arguments) }]
        if (item.type === "web_search_call") {
          return [
            {
              _tag: "ProviderToolCall",
              call: {
                id: item.id,
                name: WEB_SEARCH_TOOL_NAME,
                arguments: searchArguments(item),
                result: "",
                done: false,
                loaded_tool_names: [],
                source_refs: []
              }
            }
          ]
        }
        return []
      }
      case "response.output_item.done": {
        const item = normalizeOutputItem(event.item, fallbackId(event.output_index))
        upsert(item)
        if (item.type === "function_call")
          functionCallsByIndex.set(outputIndex(event.output_index), item.call_id)
        return readyItems([item])
      }
      case "response.function_call_arguments.delta": {
        const delta = stringValue(event.delta)
        if (delta === null)
          throw new SemanticResponseError("OpenAI returned invalid function arguments")
        const idx = fnCallIdx(event.output_index)
        const item = items[idx]
        if (item?.type === "function_call")
          items[idx] = { ...item, arguments: item.arguments + delta }
        return [
          {
            _tag: "ToolCallDelta",
            index: outputIndex(event.output_index),
            arguments_delta: delta,
            done: false
          }
        ]
      }
      case "response.function_call_arguments.done": {
        const idx = fnCallIdx(event.output_index)
        const item = items[idx]
        if (item?.type === "function_call") {
          items[idx] = {
            ...item,
            arguments: stringValue(event.arguments) ?? item.arguments,
            status: "completed"
          }
        }
        return [
          {
            _tag: "ToolCallDelta",
            index: outputIndex(event.output_index),
            ...(typeof event.name === "string" ? { name: event.name } : {}),
            arguments_delta: null,
            done: true
          }
        ]
      }
      case "response.completed": {
        citationFilter.finish()
        const response = terminal(event.response, true)
        return [
          ...readyItems(response.output),
          {
            ...completion(response, requestedModel, "stop", toolSearch, origin()),
            ...(asRecord(event.response)?.end_turn === false ? { continuation: true } : {})
          }
        ]
      }
      case "response.incomplete": {
        const reason = incompleteReason(event)
        if (reason === "max_output_tokens") {
          citationFilter.finish()
          const snapshot = terminal(event.response)
          const completed = {
            ...snapshot,
            output: snapshot.output.filter(
              (i) => i.type !== "function_call" || emittedItems.has(i.call_id)
            )
          }
          return [
            ...readyItems(completed.output),
            completion(completed, requestedModel, "length", toolSearch, origin())
          ]
        }
        if (reason === "content_filter") {
          citationFilter.finish()
          return [
            completion(
              terminal(event.response),
              requestedModel,
              "content_filter",
              toolSearch,
              origin()
            )
          ]
        }
        throw new SemanticResponseError(`${label} returned an incomplete response`)
      }
      case "response.failed":
      case "error":
        throw responseStreamError(event, label)
      default:
        return []
    }
  }
}
