import { Schema } from "effect"
import type { JsonValue } from "../../common/json.js"

const AnswerBlockValuesSchema = Schema.Record(Schema.String, Schema.Json)

export const SaveAnswerBlockInputSchema = Schema.Struct({ state: AnswerBlockValuesSchema })

export type AnswerBlockValues = Readonly<Record<string, JsonValue>>

export interface SavedAnswerBlock {
  readonly message_id: string
  readonly block_index: number
  readonly state: AnswerBlockValues
}

export interface AnswerBlockStates {
  readonly blocks: ReadonlyArray<SavedAnswerBlock>
}
