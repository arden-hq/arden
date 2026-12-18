import { CHANGE_ENTRY_OUTCOME } from "@arden-hq/protocol/chat"
import { Option, Schema } from "effect"
import {
  mutationOperationId,
  readOperationReceipt,
  type MutationOperationIdentity
} from "../tools/mutation-receipt.js"

const ResultSchema = Schema.Struct({
  is_error: Schema.optionalKey(Schema.Boolean),
  host: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json))
})

const decodeResult = Schema.decodeUnknownOption(Schema.fromJsonString(ResultSchema))

export const confirmsTaskWrite = (
  json: string | null,
  identity: MutationOperationIdentity
): boolean => {
  const result = Option.getOrUndefined(decodeResult(json))
  if (result === undefined || result.is_error) return false
  const receipt = readOperationReceipt(result.host, mutationOperationId(identity))
  return receipt !== undefined && receipt.outcome !== CHANGE_ENTRY_OUTCOME.unknown
}
