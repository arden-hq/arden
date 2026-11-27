import { Schema } from "effect"
import { ContinuitySourceCursorSchema } from "../../chat/communication-schema.js"
import {
  IsoDateTimeStringSchema,
  NonNegativeIntSchema,
  PositiveIntSchema,
  withExtras
} from "../../common/schema.js"

export const SEEN_ACKNOWLEDGEMENT = { never: "never", acknowledged: "acknowledged" } as const
export const RENDERED_CONTINUITY_RECORD = { arrival: "arrival", question: "question" } as const

const IdentifierSchema = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512))

const SeenAcknowledgementSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SEEN_ACKNOWLEDGEMENT.never) }),
  Schema.Struct({
    kind: Schema.Literal(SEEN_ACKNOWLEDGEMENT.acknowledged),
    at: IsoDateTimeStringSchema
  })
]).pipe(Schema.toTaggedUnion("kind"))

export const SpaceContinuitySeenStateSchema = withExtras({
  state_version: NonNegativeIntSchema,
  seen_through: ContinuitySourceCursorSchema,
  acknowledgement: SeenAcknowledgementSchema
})

export const SpaceContinuityStateResponseSchema = withExtras({
  seen: SpaceContinuitySeenStateSchema
})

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

export type SeenAcknowledgement = typeof SeenAcknowledgementSchema.Type
export type SpaceContinuitySeenState = typeof SpaceContinuitySeenStateSchema.Type
export type SpaceContinuityStateResponse = typeof SpaceContinuityStateResponseSchema.Type
export type RenderedContinuityRecord = typeof RenderedContinuityRecordSchema.Type
export type AcknowledgeSpaceContinuityRequest = typeof AcknowledgeSpaceContinuityRequestSchema.Type
