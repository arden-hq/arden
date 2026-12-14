import { CONTENT_BLOCK_TYPE } from "@arden-hq/loop"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { answerBlockBodies } from "@arden-hq/protocol/chat"
import {
  isPrivateTextEnvelope,
  visibleAssistantText,
  visibleAssistantTextInHistory
} from "../persistence/transcript/delivered-messages.js"

interface HistoryMessage {
  readonly role: string
  readonly content?: unknown
  readonly private_text?: unknown
  readonly tool_calls?: unknown
  readonly delivered_call_ids?: unknown
  readonly tool_call_id?: unknown
  readonly delivered_message?: unknown
  readonly [key: string]: unknown
}

const isTextBlock = (block: unknown): block is { readonly type: "text"; readonly text: string } =>
  typeof block === "object" &&
  block !== null &&
  "type" in block &&
  block.type === CONTENT_BLOCK_TYPE.text &&
  "text" in block &&
  typeof block.text === "string"

const plainMessageText = (message: HistoryMessage): string => {
  if (typeof message.content === "string") return message.content
  if (!Array.isArray(message.content)) return ""
  return message.content
    .filter(isTextBlock)
    .map((block) => block.text)
    .join("\n\n")
}

const messageText = (message: HistoryMessage): string => {
  if (isPrivateTextEnvelope(message)) {
    return visibleAssistantText(message)
  }
  return plainMessageText(message)
}

export const answerMessageTextAt = (
  messages: ReadonlyArray<HistoryMessage>,
  index: number
): string => {
  const message = messages[index]
  if (message === undefined) return ""
  if (isPrivateTextEnvelope(message)) {
    return visibleAssistantTextInHistory(messages, index)
  }
  return plainMessageText(message)
}

const answerIndexesNewestFirst = (messages: ReadonlyArray<HistoryMessage>): ReadonlyArray<number> =>
  messages
    .flatMap((message, index) =>
      message.role === ROLE.assistant &&
      answerBlockBodies(answerMessageTextAt(messages, index)).length > 0
        ? [index]
        : []
    )
    .toReversed()

export const answerMessagesNewestFirst = <Message extends HistoryMessage>(
  messages: ReadonlyArray<Message>
): ReadonlyArray<Message> =>
  answerIndexesNewestFirst(messages).flatMap((index) => messages[index] ?? [])

export const answerMessageText = messageText
