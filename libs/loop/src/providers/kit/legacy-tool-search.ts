import { isRecord } from "@arden-hq/std/json"
import { parseJsonText } from "@arden-hq/std/json-text"
import { ROLE, TOOL_EXECUTION } from "@arden-hq/std/message-vocabulary"
import { isToolCallPart } from "../../contracts/helpers.js"
import type { AssistantMessage, ChatMessage, ProviderToolCall } from "../../contracts/index.js"

const LEGACY_SEARCH_NAME = "tool_search"
const LEGACY_DEVELOPER_FIELDS = [
  "loaded_tools",
  "added_tools",
  "removed_tools",
  "loaded_tool_declarations",
  "deferred_catalog_names"
] as const

export const projectLegacyToolSearch = (
  messages: ReadonlyArray<ChatMessage>
): ReadonlyArray<ChatMessage> => {
  const searches = new Map<string, number>()
  const results: Array<Map<string, string> | undefined> = []
  const kept: ChatMessage[] = []
  for (const message of messages) {
    if (
      message.role === ROLE.developer &&
      (message["deferred_catalog"] === true ||
        LEGACY_DEVELOPER_FIELDS.some((field) => message[field] !== undefined))
    )
      continue
    if (message.role === ROLE.assistant) {
      for (const call of message.tool_calls ?? []) {
        if (call.function.name === LEGACY_SEARCH_NAME) searches.set(call.id, kept.length)
        else searches.delete(call.id)
      }
    }
    if (message.role === ROLE.tool) {
      const owner = searches.get(message.tool_call_id)
      if (owner !== undefined) {
        const replies = (results[owner] ??= new Map<string, string>())
        replies.set(message.tool_call_id, message.content)
        continue
      }
    }
    kept.push(message)
  }
  return kept.map((message, index) =>
    message.role === ROLE.assistant ? projectAssistant(message, results[index]) : message
  )
}

const projectAssistant = (
  message: AssistantMessage,
  toolResults: ReadonlyMap<string, string> | undefined
): AssistantMessage => {
  const calls = Array.isArray(message.provider_tool_calls) ? message.provider_tool_calls : []
  const searches = calls
    .filter((call) => call.name === LEGACY_SEARCH_NAME)
    .map((call) => lookupText(call.arguments, call.result))
  const runtimeSearches = (message.tool_calls ?? []).filter(
    (call) => call.function.name === LEGACY_SEARCH_NAME
  )
  for (const call of runtimeSearches) {
    searches.push(lookupText(parseArguments(call.function.arguments), toolResults?.get(call.id)))
  }
  if (searches.length === 0) {
    const legacy = wireSearches(message)
    if (legacy.length > 0) searches.push(...legacy)
  }
  if (searches.length === 0)
    return calls.some(hasLegacyFields)
      ? { ...message, provider_tool_calls: calls.map(portableCall) }
      : message

  const {
    provider_state: _,
    provider_tool_calls: __,
    openai_response_items: ___,
    output_parts: parts,
    tool_calls: runtime,
    ...rest
  } = message
  const remaining = runtime?.filter((call) => call.function.name !== LEGACY_SEARCH_NAME) ?? []
  const retainedIds = new Set(remaining.map((call) => call.id))
  const otherResults = calls.flatMap((call) =>
    call.name !== LEGACY_SEARCH_NAME && typeof call.result === "string" && call.result.length > 0
      ? [`Recorded ${call.name}:\n${call.result}`]
      : []
  )
  return {
    ...rest,
    content: withLookups(message.content, [...searches, ...otherResults]),
    ...(remaining.length === 0 ? {} : { tool_calls: remaining }),
    ...(parts === undefined
      ? {}
      : {
          output_parts: parts.filter(
            (part) =>
              !isToolCallPart(part) ||
              (part.execution === TOOL_EXECUTION.runtime && retainedIds.has(part.tool_call_id))
          )
        })
  }
}

const parseArguments = (value: unknown): unknown => {
  if (typeof value !== "string") return value
  try {
    return parseJsonText(value)
  } catch {
    return undefined
  }
}

const wireSearches = (message: AssistantMessage): ReadonlyArray<string> => {
  const state = message.provider_state
  const interactions = state?.["google-interactions"]
  const gemini = state?.["google-gemini"]
  const responses = state?.["openai-responses"] ?? message["openai_response_items"]
  return [
    ...searchArguments(responses),
    ...searchArguments(isRecord(interactions) ? interactions.steps : undefined),
    ...searchArguments(isRecord(gemini) ? gemini.parts : undefined)
  ]
}

const searchArguments = (items: unknown): ReadonlyArray<string> => {
  if (!Array.isArray(items)) return []
  const records = items.filter(isRecord)
  const calls = records.flatMap((item) => {
    if (
      item.type === "tool_search_call" ||
      (item.type === "function_call" && item.name === LEGACY_SEARCH_NAME)
    )
      return [lookupText(parseArguments(item.arguments))]
    return isRecord(item.functionCall) && item.functionCall.name === LEGACY_SEARCH_NAME
      ? [lookupText(item.functionCall.args)]
      : []
  })
  return calls.length === 0 && records.some((item) => item.type === "tool_search_output")
    ? [lookupText(undefined)]
    : calls
}

type LegacyFields = Partial<Record<"loaded_tool_names" | "loaded_tool_declarations", unknown>>

const hasLegacyFields = (call: ProviderToolCall): call is ProviderToolCall & LegacyFields =>
  "loaded_tool_names" in call || "loaded_tool_declarations" in call

const portableCall = (call: ProviderToolCall): ProviderToolCall => {
  if (!hasLegacyFields(call)) return call
  const { loaded_tool_names: _, loaded_tool_declarations: __, ...portable } = call
  return portable
}

const lookupText = (args: unknown, result?: string): string => {
  const query = isRecord(args) ? args.query : undefined
  const asked =
    typeof query === "string" && query.trim().length > 0
      ? `Looked up tools: ${JSON.stringify(query.trim())}`
      : "Looked up tools."
  return typeof result === "string" && result.length > 0 ? `${asked}\n${result}` : asked
}

const withLookups = (
  content: AssistantMessage["content"],
  lookups: ReadonlyArray<string>
): string =>
  [
    ...lookups,
    ...(typeof content === "string"
      ? [content]
      : (content ?? []).flatMap((part) =>
          part["type"] === "text" && typeof part["text"] === "string" ? [part["text"]] : []
        ))
  ]
    .filter((text) => text.length > 0)
    .join("\n\n")
