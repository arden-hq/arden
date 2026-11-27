import { IMAGE_MEDIA_TYPE } from "@arden-hq/std/message-vocabulary"
import { Schema } from "effect"
import { nonRelativePathSegment } from "../common/routes.js"

export const CHAT_REPLY_QUOTES_MAX = 10
export const CHAT_MESSAGE_MAX_LENGTH = 100_000
export const CHAT_QUEUE_LIMIT = 10
export const HISTORY_PAGE_LIMIT = 100

export const ImageMediaTypeSchema = Schema.Literals(Object.values(IMAGE_MEDIA_TYPE))
export const ImageDataSchema = Schema.String.check(Schema.isMinLength(1), Schema.isBase64())
export const ServedImageDataSchema = Schema.String.check(Schema.isMinLength(1))
export const chatIdentifier = Schema.String.check(
  nonRelativePathSegment,
  Schema.isMinLength(1),
  Schema.isMaxLength(1024),
  Schema.makeFilter((value) =>
    value.trim() === value ? undefined : "must not have surrounding whitespace"
  )
)
export const chatMessage = Schema.String.check(Schema.isMaxLength(CHAT_MESSAGE_MAX_LENGTH))

export const QuestionAnswerSchema = Schema.Struct({ question_id: Schema.NonEmptyString })
