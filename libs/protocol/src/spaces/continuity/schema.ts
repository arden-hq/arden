import { Schema } from "effect"
import type { ContinuitySourceCursor } from "../../chat/communication-schema.js"
import { NonNegativeIntSchema, PositiveIntSchema } from "../../common/schema.js"

export const SEEN_ACKNOWLEDGEMENT = { never: "never", acknowledged: "acknowledged" } as const
export const RENDERED_CONTINUITY_RECORD = { arrival: "arrival", question: "question" } as const

const IdentifierSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512))

type SeenAcknowledgement =
  | { readonly kind: typeof SEEN_ACKNOWLEDGEMENT.never }
  | { readonly kind: typeof SEEN_ACKNOWLEDGEMENT.acknowledged; readonly at: string }

export interface SpaceContinuitySeenState {
  readonly state_version: number
  readonly seen_through: ContinuitySourceCursor
  readonly acknowledgement: SeenAcknowledgement
}

export interface SpaceContinuityStateResponse {
  readonly seen: SpaceContinuitySeenState
}

const RenderedContinuityRecordSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(RENDERED_CONTINUITY_RECORD.arrival),
    arrival_id: IdentifierSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(RENDERED_CONTINUITY_RECORD.question),
    question_id: IdentifierSchema,
    revision: PositiveIntSchema
  })
]).pipe(Schema.toTaggedUnion("kind"))

export const AcknowledgeSpaceContinuityRequestSchema = Schema.Struct({
  expected_state_version: NonNegativeIntSchema,
  rendered: Schema.Array(RenderedContinuityRecordSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(100),
    Schema.makeFilter((records) => {
      const keys = records.map((record) => {
        switch (record.kind) {
          case RENDERED_CONTINUITY_RECORD.arrival:
            return `arrival:${record.arrival_id}`
          case RENDERED_CONTINUITY_RECORD.question:
            return `question:${record.question_id}:${record.revision}`
        }
      })
      return new Set(keys).size === keys.length ? undefined : "contains duplicate rendered records"
    })
  )
})
export type RenderedContinuityRecord = typeof RenderedContinuityRecordSchema.Type
export type AcknowledgeSpaceContinuityRequest = typeof AcknowledgeSpaceContinuityRequestSchema.Type
