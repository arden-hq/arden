import { isImageMediaType } from "@arden-hq/std/message-vocabulary"
import { CONTENT_BLOCK_TYPE } from "@arden-hq/loop"
import {
  FORWARDED_FROM,
  SENT_FROM,
  type ChatImageInput,
  type ForwardedFrom,
  type QuotedMessage,
  type SentFrom
} from "@arden-hq/protocol/chat"
import {
  ChatForwardedSourceSchema,
  ChatSentFromSchema,
  ReplyContextSchema
} from "@arden-hq/protocol/effect/chat"
import { Option, Schema } from "effect"
import { contentParts } from "./content.js"

export interface UserContent {
  readonly text: string
  readonly images: ReadonlyArray<ChatImageInput>
}

const StoredReplyQuoteSchema = Schema.Struct({
  messageId: Schema.NonEmptyString,
  role: Schema.Literals(["user", "assistant"] as const),
  content: Schema.String
})

const StoredReplySchema = Schema.Union([
  StoredReplyQuoteSchema,
  Schema.NonEmptyArray(StoredReplyQuoteSchema)
])

const decodeReply = Schema.decodeUnknownOption(StoredReplySchema)
const decodeWireReply = Schema.decodeUnknownOption(ReplyContextSchema)
const decodeSentFrom = Schema.decodeUnknownOption(ChatSentFromSchema)
const decodeForwardedFrom = Schema.decodeUnknownOption(ChatForwardedSourceSchema)

const isMediaType = (value: unknown): value is ChatImageInput["mediaType"] =>
  isImageMediaType(value)

export const storedReplyQuotes = (value: unknown): ReadonlyArray<QuotedMessage> => {
  const stored = Option.getOrUndefined(decodeReply(value))
  if (stored === undefined) return []
  const items = "messageId" in stored ? [stored] : stored
  return items.flatMap((quoted) => {
    const wire = Option.getOrUndefined(
      decodeWireReply({
        message_id: quoted.messageId,
        role: quoted.role,
        content: quoted.content
      })
    )
    return wire === undefined ? [] : [wire]
  })
}

export const storedSentFrom = (value: unknown): SentFrom => {
  const surface = Option.getOrUndefined(decodeSentFrom(value))
  return surface === undefined ? { kind: SENT_FROM.typed } : { kind: SENT_FROM.surface, surface }
}

export const storedForwardedFrom = (value: unknown): ForwardedFrom => {
  const forwarded = Option.getOrUndefined(decodeForwardedFrom(value))
  return forwarded === undefined
    ? { kind: FORWARDED_FROM.original }
    : { kind: FORWARDED_FROM.forwarded, ...forwarded }
}

export const userContent = (content: unknown): UserContent => {
  if (typeof content === "string") return { text: content.trim(), images: [] }
  if (!Array.isArray(content)) return { text: "", images: [] }
  const text: Array<string> = []
  const images: Array<ChatImageInput> = []
  for (const part of contentParts(content)) {
    if (part["type"] === CONTENT_BLOCK_TYPE.text && typeof part["text"] === "string")
      text.push(part["text"])
    if (
      part["type"] === CONTENT_BLOCK_TYPE.image &&
      isMediaType(part["media_type"]) &&
      typeof part["data"] === "string"
    )
      images.push({ mediaType: part["media_type"], data: part["data"] })
  }
  return { text: text.join("\n").trim(), images }
}
