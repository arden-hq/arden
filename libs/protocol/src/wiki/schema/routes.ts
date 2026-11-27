import { Schema } from "effect"
import { QueryBooleanTextSchema } from "../../common/routes.js"
import { NonNegativeIntSchema, PositiveIntSchema } from "../../common/schema.js"
import {
  WIKI_DIFF_BASE,
  WIKI_LIST_START,
  WIKI_PAGE_MAX_LIMIT,
  WikiDiffBaseSchema,
  WikiRevisionIdSchema,
  trimmedText
} from "./shared.js"

const ListLimitSchema = PositiveIntSchema.check(Schema.isLessThanOrEqualTo(WIKI_PAGE_MAX_LIMIT))
const HistoryLimitSchema = PositiveIntSchema.check(Schema.isLessThanOrEqualTo(200))
const DiffLimitSchema = PositiveIntSchema.check(Schema.isLessThanOrEqualTo(65_536))
const CursorSchema = trimmedText(1_024)

const WikiListStartSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(WIKI_LIST_START.first) }),
  Schema.Struct({ kind: Schema.Literal(WIKI_LIST_START.after), cursor: CursorSchema })
])

export const WikiPageListOptionsSchema = Schema.Struct({
  includeRedirects: Schema.Boolean,
  limit: ListLimitSchema,
  start: WikiListStartSchema
})

export const WikiHistoryRouteOptionsSchema = Schema.Struct({ limit: HistoryLimitSchema })

export const WikiDiffRouteOptionsSchema = Schema.Struct({
  base: WikiDiffBaseSchema,
  target: WikiRevisionIdSchema,
  offset: NonNegativeIntSchema,
  limit: DiffLimitSchema
})

export const WikiVersionDiffRouteOptionsSchema = Schema.Struct({
  before: WikiRevisionIdSchema,
  after: WikiRevisionIdSchema
})

const queryInt = (minimum: number, maximum: number) =>
  Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(minimum),
    Schema.isLessThanOrEqualTo(maximum)
  )

const listQueryFields = {
  include_redirects: QueryBooleanTextSchema,
  limit: queryInt(1, WIKI_PAGE_MAX_LIMIT)
} as const

export const WikiPageListQuerySchema = Schema.Union([
  Schema.Struct({ ...listQueryFields, start: Schema.Literal(WIKI_LIST_START.first) }),
  Schema.Struct({
    ...listQueryFields,
    start: Schema.Literal(WIKI_LIST_START.after),
    cursor: CursorSchema
  })
])

export const WikiHistoryQuerySchema = Schema.Struct({ limit: queryInt(1, 200) })

const diffQueryFields = {
  target: WikiRevisionIdSchema,
  offset: queryInt(0, Number.MAX_SAFE_INTEGER),
  limit: queryInt(1, 65_536)
} as const

export const WikiDiffQuerySchema = Schema.Union([
  Schema.Struct({ ...diffQueryFields, from: Schema.Literal(WIKI_DIFF_BASE.empty) }),
  Schema.Struct({
    ...diffQueryFields,
    from: Schema.Literal(WIKI_DIFF_BASE.version),
    base: WikiRevisionIdSchema
  })
])

export type WikiListStart = typeof WikiListStartSchema.Type
export type WikiPageListOptions = typeof WikiPageListOptionsSchema.Type
export type WikiHistoryRouteOptions = typeof WikiHistoryRouteOptionsSchema.Type
export type WikiDiffRouteOptions = typeof WikiDiffRouteOptionsSchema.Type
export type WikiVersionDiffRouteOptions = typeof WikiVersionDiffRouteOptionsSchema.Type
