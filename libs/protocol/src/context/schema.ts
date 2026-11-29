import { Schema } from "effect"

const NonEmptyTextSchema = Schema.Trim.check(Schema.isMinLength(1))

export const CONTEXT_COMPACTION_STATUS = {
  noSession: "no_session",
  nothingToCompact: "nothing_to_compact",
  compacted: "compacted"
} as const

export const ContextCompactionRequestSchema = Schema.Struct({
  session_id: NonEmptyTextSchema
})

export const ContextCompactionResponseSchema = Schema.Union([
  Schema.Struct({
    status: Schema.Literal(CONTEXT_COMPACTION_STATUS.noSession),
    message: Schema.String
  }),
  Schema.Struct({
    status: Schema.Literal(CONTEXT_COMPACTION_STATUS.nothingToCompact),
    message: Schema.String,
    message_count: Schema.Number
  }),
  Schema.Struct({
    status: Schema.Literal(CONTEXT_COMPACTION_STATUS.compacted),
    message: Schema.String,
    before_messages: Schema.Number,
    after_messages: Schema.Number,
    messages_compressed: Schema.Number
  })
])

export type ContextCompactionResponse = typeof ContextCompactionResponseSchema.Type
