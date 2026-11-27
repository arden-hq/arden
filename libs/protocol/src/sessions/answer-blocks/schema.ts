import { Schema } from "effect"
import type { JsonValue } from "../../common/json.js"
import { NonNegativeIntSchema, withExtras } from "../../common/schema.js"

const AnswerBlockValuesSchema = Schema.Record(Schema.String, Schema.Json)

export const SavedAnswerBlockSchema = withExtras({
  message_id: Schema.NonEmptyString,
  block_index: NonNegativeIntSchema,
  state: AnswerBlockValuesSchema
})

export const AnswerBlockStatesSchema = withExtras({
  blocks: Schema.Array(SavedAnswerBlockSchema)
})

export const SaveAnswerBlockInputSchema = Schema.Struct({ state: AnswerBlockValuesSchema })

export type AnswerBlockValues = Readonly<Record<string, JsonValue>>
export type SavedAnswerBlock = typeof SavedAnswerBlockSchema.Type
export type AnswerBlockStates = typeof AnswerBlockStatesSchema.Type
export type SaveAnswerBlockInput = typeof SaveAnswerBlockInputSchema.Type
