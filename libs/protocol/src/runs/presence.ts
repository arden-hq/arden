import { Schema } from "effect"

export const OwnerPresenceInputSchema = Schema.Struct({
  client_id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  sequence: Schema.Natural,
  active: Schema.Boolean
})
export type OwnerPresenceInput = typeof OwnerPresenceInputSchema.Type

export const OwnerPresenceReceiptSchema = Schema.Struct({ ok: Schema.Literal(true) })
