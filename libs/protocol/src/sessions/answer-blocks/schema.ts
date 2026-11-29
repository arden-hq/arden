import { Schema } from "effect"
import type { JsonValue } from "../../common/json.js"

const AnswerBlockValuesSchema = Schema.Record(Schema.String, Schema.Json)

export const SaveAnswerBlockInputSchema = Schema.Struct({ state: AnswerBlockValuesSchema })

export type AnswerBlockValues = Readonly<Record<string, JsonValue>>

export const SavedAnswerBlockSchema = Schema.Struct({
  message_id: Schema.String,
  block_index: Schema.Number,
  state: AnswerBlockValuesSchema
})

export const AnswerBlockStatesSchema = Schema.Struct({
  blocks: Schema.Array(SavedAnswerBlockSchema)
})

export type SavedAnswerBlock = typeof SavedAnswerBlockSchema.Type
export type AnswerBlockStates = typeof AnswerBlockStatesSchema.Type
