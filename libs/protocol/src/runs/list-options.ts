import { Schema } from "effect"
import { routeSegment } from "../common/routes.js"
import { NonNegativeIntSchema, PositiveIntSchema } from "../common/schema.js"

export const RUN_PAGE = { first: "first", after: "after" } as const
export const RUN_PAGE_NEXT = { end: "end", more: "more" } as const
export const RUN_QUESTION_FILTER = {
  all: "all",
  space: "space",
  session: "session",
  task: "task"
} as const
export const RUN_LIST_FILTER = { all: "all", session: "session" } as const
export const RUN_QUESTION_STATE = { actionable: "actionable", all: "all" } as const
export const RUN_LIST_PAGE_MAX = 500
export const WORKER_ATTEMPT_PAGE_MAX = 100

export type RunPage<Cursor> =
  | { readonly kind: typeof RUN_PAGE.first }
  | { readonly kind: typeof RUN_PAGE.after; readonly cursor: Cursor }

export type RunPageNext<Cursor> =
  | { readonly kind: typeof RUN_PAGE_NEXT.end }
  | { readonly kind: typeof RUN_PAGE_NEXT.more; readonly cursor: Cursor }

const runPageSchema = <C extends Schema.Top>(cursor: C) =>
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal(RUN_PAGE.first) }),
    Schema.Struct({ kind: Schema.Literal(RUN_PAGE.after), cursor })
  ])

const runPageNextSchema = <C extends Schema.Top>(cursor: C) =>
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal(RUN_PAGE_NEXT.end) }),
    Schema.Struct({ kind: Schema.Literal(RUN_PAGE_NEXT.more), cursor })
  ])

export const RunCursorPageNextSchema = runPageNextSchema(Schema.NonEmptyString)
export const RunAttemptPageNextSchema = runPageNextSchema(PositiveIntSchema)

const identity = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(1024))

export const RunQuestionFilterSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUN_QUESTION_FILTER.all) }),
  Schema.Struct({ kind: Schema.Literal(RUN_QUESTION_FILTER.space), space_id: identity }),
  Schema.Struct({ kind: Schema.Literal(RUN_QUESTION_FILTER.session), session_id: identity }),
  Schema.Struct({ kind: Schema.Literal(RUN_QUESTION_FILTER.task), item_id: identity })
])

export const RunQuestionStateSchema = Schema.Literals(Object.values(RUN_QUESTION_STATE))

export const RunQuestionListOptionsSchema = Schema.Struct({
  filter: RunQuestionFilterSchema,
  state: RunQuestionStateSchema,
  page: runPageSchema(identity)
})

export const WorkerAttemptPageOptionsSchema = Schema.Struct({
  limit: PositiveIntSchema.check(Schema.isLessThanOrEqualTo(WORKER_ATTEMPT_PAGE_MAX)),
  page: runPageSchema(PositiveIntSchema)
})

const RunListFilterSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUN_LIST_FILTER.all) }),
  Schema.Struct({ kind: Schema.Literal(RUN_LIST_FILTER.session), session_id: routeSegment() })
])

export const RunListOptionsSchema = Schema.Struct({
  filter: RunListFilterSchema,
  active: Schema.Boolean,
  limit: PositiveIntSchema.check(Schema.isLessThanOrEqualTo(RUN_LIST_PAGE_MAX)),
  page: runPageSchema(Schema.NonEmptyString)
})

export const RunEventPageOptionsSchema = Schema.Struct({
  afterSequence: NonNegativeIntSchema,
  limit: PositiveIntSchema.check(Schema.isLessThanOrEqualTo(200))
})

export const UsageReportOptionsSchema = Schema.Struct({
  days: PositiveIntSchema.check(Schema.isLessThanOrEqualTo(365))
})

export const SessionUsageOptionsSchema = Schema.Struct({
  limit: PositiveIntSchema.check(Schema.isLessThanOrEqualTo(50))
})

export type RunQuestionFilter = typeof RunQuestionFilterSchema.Type
export type RunQuestionState = typeof RunQuestionStateSchema.Type
export type RunQuestionListOptions = typeof RunQuestionListOptionsSchema.Type
export type WorkerAttemptPageOptions = typeof WorkerAttemptPageOptionsSchema.Type
export type RunListFilter = typeof RunListFilterSchema.Type
export type RunListOptions = typeof RunListOptionsSchema.Type
export type RunEventPageOptions = typeof RunEventPageOptionsSchema.Type
export type UsageReportOptions = typeof UsageReportOptionsSchema.Type
export type SessionUsageOptions = typeof SessionUsageOptionsSchema.Type
