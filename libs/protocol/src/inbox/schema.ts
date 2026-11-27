import { Schema } from "effect"
import { IsoDateTimeStringSchema, NonNegativeIntSchema, withExtras } from "../common/schema.js"
import { checkRunApprovalConnection, runApprovalFields } from "../runs/approval-schema.js"
import { RunQuestionSchema } from "../runs/questions.js"
import { TaskWaitingOnSchema } from "../spaces/work/schema.js"

export const INBOX_SCOPE = { all: "all", items: "items", group: "group" } as const
export const INBOX_ITEM_LIMIT = 100
export const INBOX_SPACE = { loose: "loose", space: "space" } as const
export const INBOX_ITEM_SOURCE = {
  blocked_task: "blocked_task",
  approval: "approval",
  failure: "failure",
  question: "question",
  incident: "incident",
  plan_limit: "plan_limit"
} as const

export type InboxItemSource = (typeof INBOX_ITEM_SOURCE)[keyof typeof INBOX_ITEM_SOURCE]
export type InboxTaskWaitingOn = typeof TaskWaitingOnSchema.Type

export const InboxSpaceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(INBOX_SPACE.loose) }),
  Schema.Struct({
    kind: Schema.Literal(INBOX_SPACE.space),
    space_id: Schema.String,
    title: Schema.String
  })
]).pipe(Schema.toTaggedUnion("kind"))

const InboxReadMarkSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unmarked") }),
  Schema.Struct({ kind: Schema.Literal("marked"), read_at: IsoDateTimeStringSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const InboxTaskNumberingSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unnumbered") }),
  Schema.Struct({ kind: Schema.Literal("numbered"), seq: NonNegativeIntSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const InboxTaskAskSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unasked") }),
  Schema.Struct({
    kind: Schema.Literal("asked"),
    text: Schema.String,
    at: IsoDateTimeStringSchema
  })
]).pipe(Schema.toTaggedUnion("kind"))

const InboxFailureRunSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unstarted") }),
  Schema.Struct({ kind: Schema.Literal("started"), run_id: Schema.String })
]).pipe(Schema.toTaggedUnion("kind"))

const InboxFailureOriginSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("workflow"),
    workflow_ref: Schema.String,
    run_id: Schema.String
  }),
  Schema.Struct({
    kind: Schema.Literal("automation"),
    automation_task_id: Schema.String,
    run: InboxFailureRunSchema
  }),
  Schema.Struct({ kind: Schema.Literal("task"), run: InboxFailureRunSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const InboxPlanLimitReachedSchema = Schema.Union([
  Schema.Struct({ level: Schema.Literal("used_up") }),
  Schema.Struct({
    level: Schema.Literals(["background", "arden"] as const),
    limit_percent: Schema.Number
  })
])

const inboxItemBase = {
  key: Schema.String,
  group_key: Schema.String,
  at: IsoDateTimeStringSchema,
  counted: Schema.Boolean,
  unread: Schema.Boolean,
  read_mark: InboxReadMarkSchema
} as const

const InboxBlockedTaskItemSchema = withExtras({
  ...inboxItemBase,
  source: Schema.Literal(INBOX_ITEM_SOURCE.blocked_task),
  space: InboxSpaceSchema,
  item_id: Schema.String,
  stable_key: Schema.String,
  numbering: InboxTaskNumberingSchema,
  text: Schema.String,
  waiting_on: TaskWaitingOnSchema,
  ask: InboxTaskAskSchema
})

const InboxApprovalItemSchema = withExtras({
  ...inboxItemBase,
  source: Schema.Literal(INBOX_ITEM_SOURCE.approval),
  ...runApprovalFields
}).check(Schema.makeFilter(checkRunApprovalConnection))

const InboxFailureGroupItemSchema = withExtras({
  ...inboxItemBase,
  source: Schema.Literal(INBOX_ITEM_SOURCE.failure),
  space: InboxSpaceSchema,
  origin: InboxFailureOriginSchema,
  cause: Schema.String,
  run_count: NonNegativeIntSchema,
  first_at: IsoDateTimeStringSchema,
  last_at: IsoDateTimeStringSchema,
  automation_paused: Schema.Boolean
})

const InboxQuestionItemSchema = withExtras({
  ...inboxItemBase,
  source: Schema.Literal(INBOX_ITEM_SOURCE.question),
  question: RunQuestionSchema
})

const InboxIncidentItemSchema = withExtras({
  ...inboxItemBase,
  source: Schema.Literal(INBOX_ITEM_SOURCE.incident),
  incident_id: Schema.String,
  code: Schema.Literal("delivery.unroutable"),
  summary: Schema.String,
  delivery_id: Schema.String,
  source_run_id: Schema.String
})

const InboxPlanLimitItemSchema = withExtras({
  ...inboxItemBase,
  source: Schema.Literal(INBOX_ITEM_SOURCE.plan_limit),
  reached: InboxPlanLimitReachedSchema,
  used_percent: Schema.Number,
  window_seconds: Schema.Number,
  resets_at: IsoDateTimeStringSchema
})

const InboxItemSchema = Schema.Union([
  InboxQuestionItemSchema,
  InboxBlockedTaskItemSchema,
  InboxApprovalItemSchema,
  InboxIncidentItemSchema,
  InboxFailureGroupItemSchema,
  InboxPlanLimitItemSchema
]).pipe(Schema.toTaggedUnion("source"))

const SOURCE_BY_GROUP_KIND = {
  space: INBOX_ITEM_SOURCE.blocked_task,
  questions: INBOX_ITEM_SOURCE.question,
  approvals: INBOX_ITEM_SOURCE.approval,
  incidents: INBOX_ITEM_SOURCE.incident,
  failures: INBOX_ITEM_SOURCE.failure,
  limits: INBOX_ITEM_SOURCE.plan_limit
} as const

export type InboxGroupKind = keyof typeof SOURCE_BY_GROUP_KIND

const inboxGroupBase = {
  key: Schema.String,
  title: Schema.String,
  count: NonNegativeIntSchema,
  items: Schema.Array(InboxItemSchema)
} as const

const InboxSpaceGroupSchema = withExtras({
  ...inboxGroupBase,
  kind: Schema.Literal("space"),
  space: InboxSpaceSchema
})

const InboxSourceGroupSchema = withExtras({
  ...inboxGroupBase,
  kind: Schema.Literals(["questions", "approvals", "incidents", "failures", "limits"] as const)
})

const InboxGroupSchema = Schema.Union([InboxSpaceGroupSchema, InboxSourceGroupSchema]).check(
  Schema.makeFilter((group) =>
    group.items.every((item) => item.group_key === group.key)
      ? undefined
      : { path: ["items"], issue: "item group_key must match its group" }
  ),
  Schema.makeFilter((group) =>
    group.count === group.items.filter((item) => item.counted).length
      ? undefined
      : { path: ["count"], issue: "must equal the number of counted items" }
  ),
  Schema.makeFilter((group) =>
    group.items.every((item) => item.source === SOURCE_BY_GROUP_KIND[group.kind])
      ? undefined
      : { path: ["items"], issue: "item source does not match group kind" }
  )
)

export const InboxViewSchema = withExtras({
  generated_at: IsoDateTimeStringSchema,
  count: NonNegativeIntSchema,
  unread_count: NonNegativeIntSchema,
  total_items: NonNegativeIntSchema,
  truncated: Schema.Boolean,
  groups: Schema.Array(InboxGroupSchema)
}).check(
  Schema.makeFilter((view) => {
    const items = view.groups.flatMap((group) => group.items)
    const itemKeys = new Set(items.map((item) => item.key))
    const groupKeys = new Set(view.groups.map((group) => group.key))
    const renderedCount = view.groups.reduce((total, group) => total + group.count, 0)
    const renderedUnreadCount = items.filter((item) => item.counted && item.unread).length

    if (items.length > INBOX_ITEM_LIMIT)
      return { path: ["groups"], issue: "exceeds the Inbox item limit" }
    if (itemKeys.size !== items.length)
      return { path: ["groups"], issue: "contains duplicate item keys" }
    if (groupKeys.size !== view.groups.length)
      return { path: ["groups"], issue: "contains duplicate group keys" }
    if (view.unread_count > view.count)
      return { path: ["unread_count"], issue: "must not exceed count" }
    if (view.count > view.total_items)
      return { path: ["count"], issue: "must not exceed total_items" }
    if (view.count < renderedCount)
      return { path: ["count"], issue: "must cover rendered counted items" }
    if (view.unread_count < renderedUnreadCount) {
      return { path: ["unread_count"], issue: "must cover rendered unread counted items" }
    }
    if (view.total_items < items.length)
      return { path: ["total_items"], issue: "must cover rendered items" }
    if (!view.truncated && view.total_items !== items.length) {
      return { path: ["total_items"], issue: "must equal rendered items when not truncated" }
    }
    if (!view.truncated && view.count !== renderedCount) {
      return { path: ["count"], issue: "must equal rendered counted items when not truncated" }
    }
    if (!view.truncated && view.unread_count !== renderedUnreadCount) {
      return {
        path: ["unread_count"],
        issue: "must equal rendered unread counted items when not truncated"
      }
    }
    if (view.truncated && view.total_items <= items.length) {
      return { path: ["truncated"], issue: "requires omitted items" }
    }
    return undefined
  })
)

const MarkAllInboxReadRequestSchema = Schema.Struct({ scope: Schema.Literal(INBOX_SCOPE.all) })
const MarkInboxItemsReadRequestSchema = Schema.Struct({
  scope: Schema.Literal(INBOX_SCOPE.items),
  keys: Schema.Array(Schema.String).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(INBOX_ITEM_LIMIT)
  )
})

export const MarkInboxReadRequestSchema = Schema.Union([
  MarkAllInboxReadRequestSchema,
  MarkInboxItemsReadRequestSchema
]).pipe(Schema.toTaggedUnion("scope"))

const DismissAllInboxRequestSchema = Schema.Struct({ scope: Schema.Literal(INBOX_SCOPE.all) })
const DismissInboxItemsRequestSchema = Schema.Struct({
  scope: Schema.Literal(INBOX_SCOPE.items),
  keys: Schema.Array(Schema.String).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(INBOX_ITEM_LIMIT)
  )
})
const DismissInboxGroupRequestSchema = Schema.Struct({
  scope: Schema.Literal(INBOX_SCOPE.group),
  group_key: Schema.String.check(Schema.isMinLength(1))
})

export const DismissInboxRequestSchema = Schema.Union([
  DismissAllInboxRequestSchema,
  DismissInboxGroupRequestSchema,
  DismissInboxItemsRequestSchema
]).pipe(Schema.toTaggedUnion("scope"))

export type InboxSpace = typeof InboxSpaceSchema.Type
export type InboxReadMark = typeof InboxReadMarkSchema.Type
export type InboxTaskNumbering = typeof InboxTaskNumberingSchema.Type
export type InboxTaskAsk = typeof InboxTaskAskSchema.Type
export type InboxFailureRun = typeof InboxFailureRunSchema.Type
export type InboxFailureOrigin = typeof InboxFailureOriginSchema.Type
export type InboxPlanLimitReached = typeof InboxPlanLimitReachedSchema.Type
export type InboxBlockedTaskItem = typeof InboxBlockedTaskItemSchema.Type
export type InboxApprovalItem = typeof InboxApprovalItemSchema.Type
export type InboxFailureGroupItem = typeof InboxFailureGroupItemSchema.Type
export type InboxQuestionItem = typeof InboxQuestionItemSchema.Type
export type InboxIncidentItem = typeof InboxIncidentItemSchema.Type
export type InboxPlanLimitItem = typeof InboxPlanLimitItemSchema.Type
export type InboxItem = typeof InboxItemSchema.Type
export type InboxSpaceGroup = typeof InboxSpaceGroupSchema.Type
export type InboxSourceGroup = typeof InboxSourceGroupSchema.Type
export type InboxGroup = typeof InboxGroupSchema.Type
export type InboxView = typeof InboxViewSchema.Type
export type MarkAllInboxReadRequest = typeof MarkAllInboxReadRequestSchema.Type
export type MarkInboxItemsReadRequest = typeof MarkInboxItemsReadRequestSchema.Type
export type MarkInboxReadRequest = typeof MarkInboxReadRequestSchema.Type
export type DismissAllInboxRequest = typeof DismissAllInboxRequestSchema.Type
export type DismissInboxGroupRequest = typeof DismissInboxGroupRequestSchema.Type
export type DismissInboxItemsRequest = typeof DismissInboxItemsRequestSchema.Type
export type DismissInboxRequest = typeof DismissInboxRequestSchema.Type
