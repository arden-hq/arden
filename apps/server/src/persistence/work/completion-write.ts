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

export const TASK_WRITE_PROOF = {
  applied: "applied",
  unchanged: "unchanged",
  unproven: "unproven"
} as const
export type TaskWriteProof = (typeof TASK_WRITE_PROOF)[keyof typeof TASK_WRITE_PROOF]

export const isDraftResult = (json: string | null): boolean => {
  const result = Option.getOrUndefined(decodeResult(json))
  return result?.host?.["operation_draft"] === true
}

export const taskWriteProof = (
  json: string | null,
  identity: MutationOperationIdentity
): TaskWriteProof => {
  const result = Option.getOrUndefined(decodeResult(json))
  if (result === undefined || result.is_error === true) return TASK_WRITE_PROOF.unproven
  const receipt = readOperationReceipt(result.host, mutationOperationId(identity))
  switch (receipt?.outcome) {
    case CHANGE_ENTRY_OUTCOME.applied:
      return TASK_WRITE_PROOF.applied
    case CHANGE_ENTRY_OUTCOME.noOp:
      return TASK_WRITE_PROOF.unchanged
    case CHANGE_ENTRY_OUTCOME.failed:
    case CHANGE_ENTRY_OUTCOME.unconfirmed:
    case CHANGE_ENTRY_OUTCOME.unknown:
    case undefined:
      return TASK_WRITE_PROOF.unproven
  }
}
