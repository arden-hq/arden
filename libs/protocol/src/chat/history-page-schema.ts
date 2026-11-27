import { Schema } from "effect"
import { NonNegativeIntSchema, withExtras } from "../common/schema.js"

export const PAGE_BOUNDS = { empty: "empty", bounded: "bounded" } as const
export const TOOL_COUNT_NAME = { unnamed: "unnamed", named: "named" } as const
export const TURN_ENDING = { ended: "ended", failed: "failed" } as const

const PageBoundsSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(PAGE_BOUNDS.empty) }),
  Schema.Struct({
    kind: Schema.Literal(PAGE_BOUNDS.bounded),
    before: Schema.String,
    after: Schema.String
  })
])

export const HistoryPageSchema = withExtras({
  has_more_before: Schema.Boolean,
  has_more_after: Schema.Boolean,
  bounds: PageBoundsSchema
})

const TurnToolCallCountSchema = withExtras({
  name: Schema.String,
  display_name: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TOOL_COUNT_NAME.unnamed) }),
    Schema.Struct({ kind: Schema.Literal(TOOL_COUNT_NAME.named), text: Schema.String })
  ]),
  count: NonNegativeIntSchema,
  rejected: NonNegativeIntSchema,
  seqs: Schema.Array(NonNegativeIntSchema)
})

const TurnEndingSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TURN_ENDING.ended) }),
  Schema.Struct({
    kind: Schema.Literal(TURN_ENDING.failed),
    code: Schema.String,
    message: Schema.String
  })
])

export const TurnShellSchema = withExtras({
  turn_id: Schema.NonEmptyString,
  message_start_seq: NonNegativeIntSchema,
  message_end_seq: NonNegativeIntSchema,
  started_at: Schema.String,
  ended_at: Schema.String,
  has_work: Schema.Boolean,
  has_tool_work: Schema.Boolean,
  tool_calls: Schema.Array(TurnToolCallCountSchema),
  ending: TurnEndingSchema
})

export type PageBounds = typeof PageBoundsSchema.Type
export type HistoryPage = typeof HistoryPageSchema.Type
export type ToolCountName = (typeof TurnToolCallCountSchema.Type)["display_name"]
export type TurnToolCallCount = typeof TurnToolCallCountSchema.Type
export type TurnEnding = typeof TurnEndingSchema.Type
export type TurnShell = typeof TurnShellSchema.Type

export const pageBounds = (before: string | undefined, after: string | undefined): PageBounds =>
  before === undefined || after === undefined
    ? { kind: PAGE_BOUNDS.empty }
    : { kind: PAGE_BOUNDS.bounded, before, after }
