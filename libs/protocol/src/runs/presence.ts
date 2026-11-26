import { Effect, Schema } from "effect"

export const OwnerPresenceInputSchema = Schema.Struct({
  client_id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  sequence: Schema.Natural,
  active: Schema.Boolean
})
export type OwnerPresenceInput = typeof OwnerPresenceInputSchema.Type
export const OwnerPresenceResponseSchema = Schema.Struct({ ok: Schema.Literal(true) })
export const encodeOwnerPresenceEffect = (
  value: unknown
): Effect.Effect<string, Schema.SchemaError, never> =>
  Schema.decodeUnknownEffect(OwnerPresenceInputSchema)(value, { onExcessProperty: "error" }).pipe(
    Effect.map(JSON.stringify)
  )
