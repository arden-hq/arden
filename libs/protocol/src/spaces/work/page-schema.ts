import { Schema } from "effect"
import { WORK_PAGE_MAX_LIMIT } from "./schema.js"

export const WORK_PAGE_SCOPE = {
  all: "all",
  space: "space",
  chat: "chat",
  turn: "turn",
  item: "item"
} as const
export const WORK_PAGE_START = { first: "first", after: "after", with_item: "with_item" } as const

const NonEmptyStringSchema = Schema.String.check(Schema.isMinLength(1))
const pageLimit = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(WORK_PAGE_MAX_LIMIT)
)
const pageCursor = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1_024))

const WorkPageScopeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(WORK_PAGE_SCOPE.all) }),
  Schema.Struct({ kind: Schema.Literal(WORK_PAGE_SCOPE.space), space_id: NonEmptyStringSchema }),
  Schema.Struct({ kind: Schema.Literal(WORK_PAGE_SCOPE.chat), session_id: NonEmptyStringSchema }),
  Schema.Struct({
    kind: Schema.Literal(WORK_PAGE_SCOPE.turn),
    session_id: NonEmptyStringSchema,
    turn_id: NonEmptyStringSchema
  }),
  Schema.Struct({ kind: Schema.Literal(WORK_PAGE_SCOPE.item), item_id: NonEmptyStringSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const WorkPageStartSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(WORK_PAGE_START.first) }),
  Schema.Struct({ kind: Schema.Literal(WORK_PAGE_START.after), cursor: pageCursor }),
  Schema.Struct({ kind: Schema.Literal(WORK_PAGE_START.with_item), item_id: NonEmptyStringSchema })
]).pipe(Schema.toTaggedUnion("kind"))

export const SpaceWorkPageOptionsSchema = Schema.Struct({
  scope: WorkPageScopeSchema,
  start: WorkPageStartSchema,
  limit: pageLimit
})

const pageQueries = <Scope extends Schema.Struct.Fields>(scope: Scope) => {
  const limit = Schema.NumberFromString.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(WORK_PAGE_MAX_LIMIT)
  )
  return [
    Schema.Struct({ ...scope, limit, start: Schema.Literal(WORK_PAGE_START.first) }),
    Schema.Struct({
      ...scope,
      limit,
      start: Schema.Literal(WORK_PAGE_START.after),
      cursor: pageCursor
    }),
    Schema.Struct({
      ...scope,
      limit,
      start: Schema.Literal(WORK_PAGE_START.with_item),
      target_item_id: NonEmptyStringSchema
    })
  ] as const
}

export const SpaceWorkPageQuerySchema = Schema.Union([
  ...pageQueries({ scope: Schema.Literal(WORK_PAGE_SCOPE.all) }),
  ...pageQueries({ scope: Schema.Literal(WORK_PAGE_SCOPE.space), space_id: NonEmptyStringSchema }),
  ...pageQueries({ scope: Schema.Literal(WORK_PAGE_SCOPE.chat), session_id: NonEmptyStringSchema }),
  ...pageQueries({
    scope: Schema.Literal(WORK_PAGE_SCOPE.turn),
    session_id: NonEmptyStringSchema,
    turn_id: NonEmptyStringSchema
  }),
  ...pageQueries({ scope: Schema.Literal(WORK_PAGE_SCOPE.item), item_id: NonEmptyStringSchema })
])

export type WorkPageScope = typeof WorkPageScopeSchema.Type
export type WorkPageStart = typeof WorkPageStartSchema.Type
export type SpaceWorkPageOptions = typeof SpaceWorkPageOptionsSchema.Type
