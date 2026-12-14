import { parseJsonTextOrUndefined } from "@arden-hq/protocol/common"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Predicate } from "effect"
import { contentText } from "../../lib/text.js"

export const SEND_MESSAGE_TOOL_NAME = "send_message"
export const SILENT_COMPLETION_EXTRA = "silent_completion"
export const QUESTION_ASKED_EXTRA = "question_asked"

interface DeliveredMessageCall {
  readonly toolCallId: string
  readonly text: string
}

interface PrivateAssistantCandidate {
  readonly role?: unknown
  readonly private_text?: unknown
  readonly content?: unknown
  readonly tool_calls?: unknown
  readonly delivered_call_ids?: unknown
}

export const isPrivateTextEnvelope = (message: PrivateAssistantCandidate): boolean =>
  message.role === ROLE.assistant && message.private_text === true

export const deliveredCallIdsOf = (message: PrivateAssistantCandidate): ReadonlySet<string> => {
  const raw = message.delivered_call_ids
  if (!Array.isArray(raw)) return new Set()
  return new Set(raw.filter((id): id is string => Predicate.isString(id) && id.length > 0))
}

export const extractDeliveredTextFromArgs = (rawArguments: unknown): string | undefined => {
  const parsed = Predicate.isString(rawArguments)
    ? parseJsonTextOrUndefined(rawArguments)
    : rawArguments
  if (!Predicate.isObject(parsed) || Array.isArray(parsed)) return undefined
  const text = parsed.text
  if (!Predicate.isString(text)) return undefined
  const trimmed = text.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

const storedCallIdentity = (
  call: Readonly<Record<string, unknown>>
): {
  readonly id: string
  readonly name: string
  readonly arguments: unknown
} | null => {
  const fn = Predicate.isObject(call.function) ? call.function : undefined
  const fallbackName = fn !== undefined && Predicate.isString(fn.name) ? fn.name : undefined
  const name = Predicate.isString(call.name) ? call.name : fallbackName
  if (!Predicate.isString(call.id) || name === undefined) return null
  return {
    id: call.id,
    name,
    arguments: call.arguments ?? fn?.arguments
  }
}

export const sendMessageCallIdsIn = (toolCalls: unknown): ReadonlySet<string> => {
  if (!Array.isArray(toolCalls)) return new Set()
  const ids = new Set<string>()
  for (const raw of toolCalls) {
    if (!Predicate.isObject(raw)) continue
    const call = storedCallIdentity(raw)
    if (call !== null && call.name === SEND_MESSAGE_TOOL_NAME) ids.add(call.id)
  }
  return ids
}

export const deliveredSendMessageCalls = (
  toolCalls: unknown,
  deliveredIds: ReadonlySet<string>
): ReadonlyArray<DeliveredMessageCall> => {
  if (!Array.isArray(toolCalls) || deliveredIds.size === 0) return []
  const delivered: Array<DeliveredMessageCall> = []
  for (const raw of toolCalls) {
    if (!Predicate.isObject(raw)) continue
    const call = storedCallIdentity(raw)
    if (call === null || call.name !== SEND_MESSAGE_TOOL_NAME) continue
    if (!deliveredIds.has(call.id)) continue
    const text = extractDeliveredTextFromArgs(call.arguments)
    if (text !== undefined) delivered.push({ toolCallId: call.id, text })
  }
  return delivered
}

export const deliveredCallIdsForAssistantAt = (
  messages: ReadonlyArray<Readonly<Record<string, unknown>>>,
  assistantIndex: number
): ReadonlySet<string> => {
  const assistant = messages[assistantIndex]
  if (assistant === undefined || assistant.role !== ROLE.assistant) return new Set()
  const ids = new Set(deliveredCallIdsOf(assistant))
  const ownCalls = sendMessageCallIdsIn(assistant.tool_calls)
  if (ownCalls.size === 0) return ids
  for (let i = assistantIndex + 1; i < messages.length; i += 1) {
    const next = messages[i]
    if (next === undefined) continue
    if (next.role === ROLE.assistant) break
    if (
      next.role === ROLE.tool &&
      Predicate.isString(next.tool_call_id) &&
      ownCalls.has(next.tool_call_id) &&
      next.delivered_message !== undefined
    ) {
      ids.add(next.tool_call_id)
    }
  }
  return ids
}

const joinDelivered = (toolCalls: unknown, deliveredIds: ReadonlySet<string>): string =>
  deliveredSendMessageCalls(toolCalls, deliveredIds)
    .map((call) => call.text)
    .join("\n\n")

export const visibleAssistantText = (envelope: PrivateAssistantCandidate): string =>
  isPrivateTextEnvelope(envelope)
    ? joinDelivered(envelope.tool_calls, deliveredCallIdsOf(envelope))
    : contentText(envelope.content)

export const visibleAssistantTextInHistory = (
  messages: ReadonlyArray<Readonly<Record<string, unknown>>>,
  assistantIndex: number
): string => {
  const envelope = messages[assistantIndex]
  if (envelope === undefined) return ""
  return isPrivateTextEnvelope(envelope)
    ? joinDelivered(envelope.tool_calls, deliveredCallIdsForAssistantAt(messages, assistantIndex))
    : contentText(envelope.content)
}

export const deliveredRunText = (
  messages: ReadonlyArray<Readonly<Record<string, unknown>>>,
  options?: {
    readonly skipMessageIds?: ReadonlySet<string>
  }
): string => {
  const delivered: Array<string> = []
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]
    if (message === undefined || message.role !== ROLE.assistant || message.superseded === true)
      continue
    if (Predicate.isString(message.message_id) && options?.skipMessageIds?.has(message.message_id))
      continue
    const deliveredIds = deliveredCallIdsForAssistantAt(messages, i)
    for (const call of deliveredSendMessageCalls(message.tool_calls, deliveredIds)) {
      delivered.push(call.text)
    }
  }
  return delivered.join("\n\n")
}

export const messagesSinceLastUserMessage = <Message extends Readonly<Record<string, unknown>>>(
  messages: ReadonlyArray<Message>
): ReadonlyArray<Message> => {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === ROLE.user) return messages.slice(i + 1)
  }
  return messages
}

export const completedQuestionInTurn = (
  messages: ReadonlyArray<Readonly<Record<string, unknown>>>,
  options?: {
    readonly skipMessageIds?: ReadonlySet<string>
  }
): boolean =>
  messages.some(
    (message) =>
      message.role === ROLE.tool &&
      (!Predicate.isString(message.message_id) ||
        !options?.skipMessageIds?.has(message.message_id)) &&
      Predicate.isString(message[QUESTION_ASKED_EXTRA]) &&
      message[QUESTION_ASKED_EXTRA].length > 0
  )

export const completedSilentTurnTool = (
  messages: ReadonlyArray<Readonly<Record<string, unknown>>>,
  options?: {
    readonly skipMessageIds?: ReadonlySet<string>
  }
): boolean =>
  completedQuestionInTurn(messages, options) ||
  messages.some(
    (message) =>
      message.role === ROLE.tool &&
      (!Predicate.isString(message.message_id) ||
        !options?.skipMessageIds?.has(message.message_id)) &&
      Predicate.isString(message[SILENT_COMPLETION_EXTRA]) &&
      message[SILENT_COMPLETION_EXTRA].length > 0
  )
