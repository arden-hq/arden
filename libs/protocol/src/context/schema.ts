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
