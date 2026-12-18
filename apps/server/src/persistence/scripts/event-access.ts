import { GoogleServiceIdSchema } from "@arden-hq/protocol/effect/google"
import { Schema } from "effect"

export const SCRIPT_EVENT_ACCESS = {
  session: "session",
  owner: "owner",
  space: "space",
  google: "google"
} as const

export const ScriptEventAccessSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(SCRIPT_EVENT_ACCESS.session),
    session_id: Schema.NonEmptyString
  }),
  Schema.Struct({ kind: Schema.Literal(SCRIPT_EVENT_ACCESS.owner) }),
  Schema.Struct({
    kind: Schema.Literal(SCRIPT_EVENT_ACCESS.space),
    space_id: Schema.NonEmptyString
  }),
  Schema.Struct({
    kind: Schema.Literal(SCRIPT_EVENT_ACCESS.google),
    service: GoogleServiceIdSchema,
    account_id: Schema.NonEmptyString
  })
])
export type ScriptEventAccess = typeof ScriptEventAccessSchema.Type

export const ScriptEventReachSchema = Schema.Struct({
  person: Schema.Boolean,
  space_id: Schema.NullOr(Schema.NonEmptyString),
  google: Schema.NullOr(
    Schema.Array(
      Schema.Struct({ service: GoogleServiceIdSchema, account_id: Schema.NonEmptyString })
    )
  )
})
export type ScriptEventReach = typeof ScriptEventReachSchema.Type

export const NO_EVENT_REACH: ScriptEventReach = { person: false, space_id: null, google: [] }

export const OWNER_EVENT_ACCESS: ScriptEventAccess = { kind: SCRIPT_EVENT_ACCESS.owner }

export const mayReadScriptEvent = (
  reach: ScriptEventReach,
  sessionId: string,
  access: ScriptEventAccess
): boolean => {
  switch (access.kind) {
    case SCRIPT_EVENT_ACCESS.session:
      return access.session_id === sessionId
    case SCRIPT_EVENT_ACCESS.owner:
      return reach.person && reach.space_id === null
    case SCRIPT_EVENT_ACCESS.space:
      return reach.space_id === null ? reach.person : reach.space_id === access.space_id
    case SCRIPT_EVENT_ACCESS.google:
      return (
        reach.google === null ||
        reach.google.some(
          (grant) => grant.service === access.service && grant.account_id === access.account_id
        )
      )
  }
}
