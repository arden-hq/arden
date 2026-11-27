import { Schema } from "effect"
import type { RunApproval } from "../runs/approval-schema.js"
import type { RunQuestion } from "../runs/questions.js"
import type { SpaceTaskWaitingOn } from "../spaces/work/schema.js"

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

export type InboxSpace =
  | { readonly kind: typeof INBOX_SPACE.loose }
  | { readonly kind: typeof INBOX_SPACE.space; readonly space_id: string; readonly title: string }

type InboxReadMark =
  | { readonly kind: "unmarked" }
  | { readonly kind: "marked"; readonly read_at: string }

export type InboxTaskNumbering =
  | { readonly kind: "unnumbered" }
  | { readonly kind: "numbered"; readonly seq: number }

export type InboxTaskAsk =
  | { readonly kind: "unasked" }
  | { readonly kind: "asked"; readonly text: string; readonly at: string }

export type InboxFailureRun =
  | { readonly kind: "unstarted" }
  | { readonly kind: "started"; readonly run_id: string }

export type InboxFailureOrigin =
  | { readonly kind: "workflow"; readonly workflow_ref: string; readonly run_id: string }
  | {
      readonly kind: "automation"
      readonly automation_task_id: string
      readonly run: InboxFailureRun
    }
  | { readonly kind: "task"; readonly run: InboxFailureRun }

export type InboxPlanLimitReached =
  | { readonly level: "used_up" }
  | { readonly level: "background" | "arden"; readonly limit_percent: number }

interface InboxItemBase {
  readonly key: string
  readonly group_key: string
  readonly at: string
  readonly counted: boolean
  readonly unread: boolean
  readonly read_mark: InboxReadMark
}

export interface InboxBlockedTaskItem extends InboxItemBase {
  readonly source: typeof INBOX_ITEM_SOURCE.blocked_task
  readonly space: InboxSpace
  readonly item_id: string
  readonly stable_key: string
  readonly numbering: InboxTaskNumbering
  readonly text: string
  readonly waiting_on: SpaceTaskWaitingOn
  readonly ask: InboxTaskAsk
}

export type InboxApprovalItem = InboxItemBase & {
  readonly source: typeof INBOX_ITEM_SOURCE.approval
} & RunApproval

export interface InboxFailureGroupItem extends InboxItemBase {
  readonly source: typeof INBOX_ITEM_SOURCE.failure
  readonly space: InboxSpace
  readonly origin: InboxFailureOrigin
  readonly cause: string
  readonly run_count: number
  readonly first_at: string
  readonly last_at: string
  readonly automation_paused: boolean
}

export interface InboxQuestionItem extends InboxItemBase {
  readonly source: typeof INBOX_ITEM_SOURCE.question
  readonly question: RunQuestion
}

export interface InboxIncidentItem extends InboxItemBase {
  readonly source: typeof INBOX_ITEM_SOURCE.incident
  readonly incident_id: string
  readonly code: "delivery.unroutable"
  readonly summary: string
  readonly delivery_id: string
  readonly source_run_id: string
}

export interface InboxPlanLimitItem extends InboxItemBase {
  readonly source: typeof INBOX_ITEM_SOURCE.plan_limit
  readonly reached: InboxPlanLimitReached
  readonly used_percent: number
  readonly window_seconds: number
  readonly resets_at: string
}

export type InboxItem =
  | InboxQuestionItem
  | InboxBlockedTaskItem
  | InboxApprovalItem
  | InboxIncidentItem
  | InboxFailureGroupItem
  | InboxPlanLimitItem

interface InboxGroupBase {
  readonly key: string
  readonly title: string
  readonly count: number
  readonly items: ReadonlyArray<InboxItem>
}

export type InboxGroup =
  | (InboxGroupBase & { readonly kind: "space"; readonly space: InboxSpace })
  | (InboxGroupBase & {
      readonly kind: "questions" | "approvals" | "incidents" | "failures" | "limits"
    })

export interface InboxView {
  readonly generated_at: string
  readonly count: number
  readonly unread_count: number
  readonly total_items: number
  readonly truncated: boolean
  readonly groups: ReadonlyArray<InboxGroup>
}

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
