import { Option, Schema } from "effect"
import { IsoDateTimeStringSchema } from "@arden-hq/protocol/effect/common"
import { isJsonObject } from "../json.js"

export const SessionForkOriginSchema = Schema.Struct({
  sourceSessionId: Schema.NonEmptyString,
  sourceSessionRef: Schema.NullOr(Schema.NonEmptyString),
  throughSequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(-1)),
  sourceMessageId: Schema.NullOr(Schema.NonEmptyString),
  createdAt: IsoDateTimeStringSchema
})

export type SessionForkOrigin = typeof SessionForkOriginSchema.Type

export const sessionForkOriginFromMetadata = (
  metadata: unknown
): (typeof SessionForkOriginSchema)["Type"] | undefined => {
  const current = Schema.decodeUnknownOption(SessionForkOriginSchema)(
    isJsonObject(metadata) ? metadata.fork_origin : undefined
  )
  return Option.getOrUndefined(current)
}
