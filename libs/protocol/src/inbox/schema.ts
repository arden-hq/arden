import { Schema } from "effect"
import { runApprovalFields } from "../runs/approval-schema.js"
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

const InboxSpaceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(INBOX_SPACE.loose) }),
  Schema.Struct({
    kind: Schema.Literal(INBOX_SPACE.space),
    space_id: Schema.String,
    title: Schema.String
  })
])

const InboxReadMarkSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unmarked") }),
  Schema.Struct({ kind: Schema.Literal("marked"), read_at: Schema.String })
])

const InboxTaskNumberingSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unnumbered") }),
  Schema.Struct({ kind: Schema.Literal("numbered"), seq: Schema.Number })
])

const InboxTaskAskSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unasked") }),
  Schema.Struct({ kind: Schema.Literal("asked"), text: Schema.String, at: Schema.String })
])

const InboxTaskReasonSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("none") }),
  Schema.Struct({ kind: Schema.Literal("stated"), text: Schema.String })
])

const InboxFailureRunSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unstarted") }),
  Schema.Struct({ kind: Schema.Literal("started"), run_id: Schema.String })
])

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
])

const InboxPlanLimitReachedSchema = Schema.Union([
  Schema.Struct({ level: Schema.Literal("used_up") }),
  Schema.Struct({
    level: Schema.Literals(["background", "arden"] as const),
    limit_percent: Schema.Number
  })
])

const inboxItemFields = {
  key: Schema.String,
  group_key: Schema.String,
  at: Schema.String,
  counted: Schema.Boolean,
  unread: Schema.Boolean,
  read_mark: InboxReadMarkSchema
} as const

const InboxBlockedTaskItemSchema = Schema.Struct({
  ...inboxItemFields,
  source: Schema.Literal(INBOX_ITEM_SOURCE.blocked_task),
  space: InboxSpaceSchema,
  item_id: Schema.String,
  stable_key: Schema.String,
  numbering: InboxTaskNumberingSchema,
  text: Schema.String,
  waiting_on: TaskWaitingOnSchema,
  ask: InboxTaskAskSchema,
  reason: InboxTaskReasonSchema
})

const InboxApprovalItemSchema = Schema.Struct({
  ...inboxItemFields,
  ...runApprovalFields,
  source: Schema.Literal(INBOX_ITEM_SOURCE.approval)
})

const InboxFailureGroupItemSchema = Schema.Struct({
  ...inboxItemFields,
  source: Schema.Literal(INBOX_ITEM_SOURCE.failure),
  space: InboxSpaceSchema,
  origin: InboxFailureOriginSchema,
  cause: Schema.String,
  run_count: Schema.Number,
  first_at: Schema.String,
  last_at: Schema.String,
  automation_paused: Schema.Boolean
})

const InboxQuestionItemSchema = Schema.Struct({
  ...inboxItemFields,
  source: Schema.Literal(INBOX_ITEM_SOURCE.question),
  question: RunQuestionSchema
})

const InboxIncidentItemSchema = Schema.Struct({
  ...inboxItemFields,
  source: Schema.Literal(INBOX_ITEM_SOURCE.incident),
  incident_id: Schema.String,
  code: Schema.Literal("delivery.unroutable"),
  summary: Schema.String,
  delivery_id: Schema.String,
  source_run_id: Schema.String
})

const InboxPlanLimitItemSchema = Schema.Struct({
  ...inboxItemFields,
  source: Schema.Literal(INBOX_ITEM_SOURCE.plan_limit),
  reached: InboxPlanLimitReachedSchema,
  used_percent: Schema.Number,
  window_seconds: Schema.Number,
  resets_at: Schema.String
})

const InboxItemSchema = Schema.Union([
  InboxQuestionItemSchema,
  InboxBlockedTaskItemSchema,
  InboxApprovalItemSchema,
  InboxIncidentItemSchema,
  InboxFailureGroupItemSchema,
  InboxPlanLimitItemSchema
])

const inboxGroupFields = {
  key: Schema.String,
  title: Schema.String,
  count: Schema.Number,
  items: Schema.Array(InboxItemSchema)
} as const

const InboxGroupSchema = Schema.Union([
  Schema.Struct({
    ...inboxGroupFields,
    kind: Schema.Literal("space"),
    space: InboxSpaceSchema
  }),
  Schema.Struct({
    ...inboxGroupFields,
    kind: Schema.Literals(["questions", "approvals", "incidents", "failures", "limits"] as const)
  })
])

export const InboxViewSchema = Schema.Struct({
  generated_at: Schema.String,
  count: Schema.Number,
  unread_count: Schema.Number,
  total_items: Schema.Number,
  truncated: Schema.Boolean,
  groups: Schema.Array(InboxGroupSchema)
})

export type InboxSpace = typeof InboxSpaceSchema.Type
export type InboxTaskNumbering = typeof InboxTaskNumberingSchema.Type
export type InboxTaskAsk = typeof InboxTaskAskSchema.Type
export type InboxTaskReason = typeof InboxTaskReasonSchema.Type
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
export type InboxGroup = typeof InboxGroupSchema.Type
export type InboxView = typeof InboxViewSchema.Type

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

export type DismissInboxRequest = typeof DismissInboxRequestSchema.Type
