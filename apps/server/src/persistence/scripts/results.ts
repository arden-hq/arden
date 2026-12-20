import { SETTLED_WORKFLOW_STATUSES } from "@arden-hq/protocol/workflows"
import { WorkflowSourceRefSchema } from "@arden-hq/protocol/effect/workflows"
import { IMAGE_MEDIA_TYPE } from "@arden-hq/std/message-vocabulary"
import { Context, Schema, type Effect } from "effect"
import { OUTBOX_MAX_ATTEMPTS } from "../../runtime/outbox.js"

export const MAX_SCRIPT_RESULT_ATTEMPTS = OUTBOX_MAX_ATTEMPTS

const SettledStatusSchema = Schema.Literals(SETTLED_WORKFLOW_STATUSES)
const ScriptImageSchema = Schema.Struct({
  mediaType: Schema.Literals(Object.values(IMAGE_MEDIA_TYPE)),
  data: Schema.String.check(Schema.isMinLength(1))
})

export const ScriptResultPayloadSchema = Schema.Struct({
  kind: Schema.Literal("script_result"),
  sessionId: Schema.NonEmptyString,
  sessionRef: Schema.NonEmptyString,
  originRunId: Schema.NonEmptyString,
  workflowRef: Schema.NonEmptyString,
  attempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  status: SettledStatusSchema,
  preview: Schema.NullOr(Schema.String),
  sourceRefs: Schema.Array(WorkflowSourceRefSchema),
  images: Schema.optionalKey(Schema.Array(ScriptImageSchema))
})
export type ScriptResultPayload = typeof ScriptResultPayloadSchema.Type

export interface ScriptResultDelivery {
  readonly deliveryId: string
  readonly body: string
  readonly payload: ScriptResultPayload
}

export const SCRIPT_DELIVERY_DEFERRAL = { retrying: "retrying", abandoned: "abandoned" } as const

export type ScriptResultDeferral =
  | {
      readonly kind: typeof SCRIPT_DELIVERY_DEFERRAL.retrying
      readonly attempts: number
      readonly nextAttemptAt: string
    }
  | { readonly kind: typeof SCRIPT_DELIVERY_DEFERRAL.abandoned; readonly attempts: number }

export class ScriptResultError extends Schema.TaggedError<ScriptResultError>()(
  "ScriptResultError",
  {
    reason: Schema.Literals(["storage", "corrupt"] as const),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

export class ScriptResults extends Context.Service<
  ScriptResults,
  {
    readonly pending: (
      limit: number
    ) => Effect.Effect<ReadonlyArray<ScriptResultDelivery>, ScriptResultError>
    readonly nextAttemptAt: (asOf: number) => Effect.Effect<number | undefined, ScriptResultError>
    readonly admitted: (delivery: ScriptResultDelivery) => Effect.Effect<boolean, ScriptResultError>
    readonly markDelivered: (deliveryId: string) => Effect.Effect<void, ScriptResultError>
    readonly text: (script: {
      readonly workflowRef: string
      readonly attempt: number
    }) => Effect.Effect<string | undefined, ScriptResultError>
    readonly defer: (input: {
      readonly deliveryId: string
      readonly error: string
      readonly permanent?: boolean
    }) => Effect.Effect<ScriptResultDeferral, ScriptResultError>
  }
>()("@arden-hq/server/persistence/scripts/ScriptResults") {}
