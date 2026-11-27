import { Schema } from "effect"
import { NonNegativeIntSchema, PositiveIntSchema, withExtras } from "../common/schema.js"

export const MEMORY_OUTCOME = {
  whole: "whole",
  passage: "passage",
  cut: "cut",
  dropped: "dropped"
} as const
export const MEMORY_SPACE_PAGE = { none: "none", page: "page" } as const
export const MEMORY_SOURCE = {
  space: "space",
  core: "core",
  recalled: "recalled",
  index: "index"
} as const
export const MEMORY_BUDGET_STATE = { unrecorded: "unrecorded", recorded: "recorded" } as const
export const MEMORY_REVISION = { unread: "unread", read: "read" } as const
export const MEMORY_RECALL = { none: "none", searched: "searched" } as const

const IdentifierSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(1_024))

const RunMemoryCutReasonSchema = Schema.Literals([
  "standing_page_allowance",
  "index_allowance",
  "space_page_allowance",
  "recall_allowance"
] as const)

const RunMemoryReaderSchema = Schema.Literals(["owner", "worker"] as const)
const RunMemoryRecallRoleSchema = Schema.Literals([
  "knowledge",
  "record",
  "contract",
  "unrecorded"
] as const)

const placements = [
  {
    bytes: NonNegativeIntSchema,
    outcome: Schema.Literals([MEMORY_OUTCOME.whole, MEMORY_OUTCOME.passage])
  },
  {
    bytes: NonNegativeIntSchema,
    outcome: Schema.Literals([MEMORY_OUTCOME.cut, MEMORY_OUTCOME.dropped]),
    reason: RunMemoryCutReasonSchema
  }
] as const

const RunMemoryPlacementSchema = Schema.Union([
  Schema.Struct(placements[0]),
  Schema.Struct(placements[1])
])

const pageFields = { page_id: IdentifierSchema, version: IdentifierSchema }

const RunMemorySpacePageSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MEMORY_SPACE_PAGE.none) }),
  Schema.Struct({ kind: Schema.Literal(MEMORY_SPACE_PAGE.page), ...pageFields })
])

const sourceKinds = [
  {
    kind: Schema.Literal(MEMORY_SOURCE.space),
    space_id: IdentifierSchema,
    page: RunMemorySpacePageSchema
  },
  { kind: Schema.Literal(MEMORY_SOURCE.core), ...pageFields },
  {
    kind: Schema.Literal(MEMORY_SOURCE.recalled),
    role: RunMemoryRecallRoleSchema,
    ...pageFields
  },
  {
    kind: Schema.Literal(MEMORY_SOURCE.index),
    root: Schema.String,
    listed: NonNegativeIntSchema,
    folded: Schema.Array(Schema.Struct({ folder: Schema.String, pages: PositiveIntSchema }))
  }
] as const

const RunMemorySourceSchema = Schema.Union(
  sourceKinds.flatMap((kind) =>
    placements.map((placement) => withExtras({ ...kind, ...placement }))
  )
)

const allowances = {
  standing_page: PositiveIntSchema,
  standing_frame: PositiveIntSchema,
  space: PositiveIntSchema,
  space_instructions: PositiveIntSchema,
  space_page: PositiveIntSchema,
  space_page_list: PositiveIntSchema,
  recall: PositiveIntSchema
}

const RunMemoryAllowancesSchema = withExtras(allowances)
const RunMemoryBudgetSchema = withExtras({
  kind: Schema.Literal(MEMORY_BUDGET_STATE.recorded),
  ...allowances
})

const RunMemoryRevisionSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MEMORY_REVISION.unread) }),
  Schema.Struct({ kind: Schema.Literal(MEMORY_REVISION.read), revision: IdentifierSchema })
])

const RunMemoryRecallSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(MEMORY_RECALL.none) }),
  Schema.Struct({ kind: Schema.Literal(MEMORY_RECALL.searched), query: Schema.String })
])

export const RunMemoryContextSchema = withExtras({
  reader: RunMemoryReaderSchema,
  revision: RunMemoryRevisionSchema,
  recall: RunMemoryRecallSchema,
  budget: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(MEMORY_BUDGET_STATE.unrecorded) }),
    RunMemoryBudgetSchema
  ]),
  sources: Schema.Array(RunMemorySourceSchema)
})

export type RunMemoryOutcome = (typeof MEMORY_OUTCOME)[keyof typeof MEMORY_OUTCOME]
export type RunMemoryCutReason = typeof RunMemoryCutReasonSchema.Type
export type RunMemoryReader = typeof RunMemoryReaderSchema.Type
export type RunMemoryPlacement = typeof RunMemoryPlacementSchema.Type
export type RunMemorySpacePage = typeof RunMemorySpacePageSchema.Type
export type RunMemoryRecallRole = typeof RunMemoryRecallRoleSchema.Type
export type RunMemorySource = typeof RunMemorySourceSchema.Type
export type RunMemorySpaceSource = Extract<
  RunMemorySource,
  { readonly kind: typeof MEMORY_SOURCE.space }
>
export type RunMemoryCoreSource = Extract<
  RunMemorySource,
  { readonly kind: typeof MEMORY_SOURCE.core }
>
export type RunMemoryRecalledSource = Extract<
  RunMemorySource,
  { readonly kind: typeof MEMORY_SOURCE.recalled }
>
export type RunMemoryIndexSource = Extract<
  RunMemorySource,
  { readonly kind: typeof MEMORY_SOURCE.index }
>
export type RunMemoryAllowances = typeof RunMemoryAllowancesSchema.Type
export type RunMemoryBudget = typeof RunMemoryBudgetSchema.Type
export type RunMemoryRevision = typeof RunMemoryRevisionSchema.Type
export type RunMemoryRecall = typeof RunMemoryRecallSchema.Type
export type RunMemoryContext = typeof RunMemoryContextSchema.Type
export type RunMemoryComposition = RunMemoryContext & { readonly budget: RunMemoryBudget }
