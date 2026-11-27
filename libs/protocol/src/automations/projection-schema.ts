import { Schema } from "effect"
import { IsoDateTimeStringSchema, NonNegativeIntSchema, withExtras } from "../common/schema.js"
import {
  AUTOMATION_CHAT_CHOICE,
  AutomationHistorySchema,
  AutomationRunStatusSchema,
  AutomationToolScopeSchema,
  SystemAutomationSettingsSchema,
  type AutomationHistory
} from "./schema.js"
import { AutomationTriggerSchema, TriggerIdSchema } from "./trigger-schema.js"

export const AUTOMATION_DESCRIPTION = {
  none: "none",
  manual: "manual",
  generated: "generated"
} as const

const AutomationOwnChatSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("none") }),
  Schema.Struct({ kind: Schema.Literal("chat"), session_id: Schema.NonEmptyString })
]).pipe(Schema.toTaggedUnion("kind"))

const ownChatFields = {
  kind: Schema.Literal(AUTOMATION_CHAT_CHOICE.own),
  session_id: Schema.NonEmptyString
}
const yourChatFields = {
  kind: Schema.Literal(AUTOMATION_CHAT_CHOICE.yours),
  session_id: Schema.NonEmptyString,
  own_chat: AutomationOwnChatSchema
}

const AutomationChatSchema = Schema.Union([
  withExtras(ownChatFields),
  withExtras(yourChatFields)
]).pipe(Schema.toTaggedUnion("kind"))

export const SystemAutomationChatSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("none") }),
  withExtras(ownChatFields),
  withExtras(yourChatFields)
]).pipe(Schema.toTaggedUnion("kind"))

export const AutomationDescriptionSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(AUTOMATION_DESCRIPTION.none) }),
  Schema.Struct({ kind: Schema.Literal(AUTOMATION_DESCRIPTION.manual), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal(AUTOMATION_DESCRIPTION.generated), text: Schema.String })
]).pipe(Schema.toTaggedUnion("kind"))

export const AutomationModelSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("inherited") }),
  Schema.Struct({ kind: Schema.Literal("chosen"), model_id: Schema.String })
]).pipe(Schema.toTaggedUnion("kind"))

export const AutomationLastRunSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("never") }),
  Schema.Struct({ kind: Schema.Literal("ran"), at: IsoDateTimeStringSchema })
]).pipe(Schema.toTaggedUnion("kind"))

export const AutomationLastResultSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("none") }),
  Schema.Struct({ kind: Schema.Literal("text"), text: Schema.String })
]).pipe(Schema.toTaggedUnion("kind"))

export const AutomationNextRunSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unscheduled") }),
  Schema.Struct({ kind: Schema.Literal("scheduled"), at: IsoDateTimeStringSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const AutomationWaitingOnSchema = Schema.Literals(["approval", "connection"] as const)

export const AutomationActivitySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("idle") }),
  Schema.Struct({ kind: Schema.Literal("running"), since: IsoDateTimeStringSchema }),
  Schema.Struct({
    kind: Schema.Literal("waiting"),
    since: IsoDateTimeStringSchema,
    on: AutomationWaitingOnSchema
  })
]).pipe(Schema.toTaggedUnion("kind"))

const AutomationPendingCardSchema = withExtras({
  run_id: Schema.NonEmptyString,
  tool_call_id: Schema.NonEmptyString,
  session_id: Schema.NonEmptyString,
  destination_session_id: Schema.NonEmptyString
})

const AutomationPendingApprovalsSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("none") }),
  Schema.Struct({
    kind: Schema.Literal("pending"),
    count: NonNegativeIntSchema,
    first: AutomationPendingCardSchema
  })
]).pipe(Schema.toTaggedUnion("kind"))

export const AutomationCooldownSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("none") }),
  Schema.Struct({ kind: Schema.Literal("minutes"), minutes: NonNegativeIntSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const AutomationOldConditionSchema = withExtras({
  trigger_id: TriggerIdSchema,
  words: Schema.NonEmptyString,
  readable: Schema.Boolean
})

const automationFields = {
  task_id: Schema.NonEmptyString,
  automation_ref: Schema.NonEmptyString,
  name: Schema.String,
  description: AutomationDescriptionSchema,
  prompt: Schema.String,
  model: AutomationModelSchema,
  triggers: Schema.Array(AutomationTriggerSchema),
  enabled: Schema.Boolean,
  created_at: IsoDateTimeStringSchema,
  last_run: AutomationLastRunSchema,
  next_run: AutomationNextRunSchema,
  recent_statuses: Schema.Array(AutomationRunStatusSchema),
  last_result: AutomationLastResultSchema,
  auto_approve: Schema.Boolean,
  activity: AutomationActivitySchema,
  waiting_events: NonNegativeIntSchema,
  pending_approvals: AutomationPendingApprovalsSchema,
  builtin: Schema.Boolean,
  cooldown: AutomationCooldownSchema,
  old_conditions: Schema.Array(AutomationOldConditionSchema),
  tool_scope: AutomationToolScopeSchema,
  tool_scope_label: Schema.String
} as const

const AutomationFieldsSchema = withExtras(automationFields)

const UserAutomationSchema = withExtras({
  ...automationFields,
  kind: Schema.Literal("user"),
  chat: AutomationChatSchema,
  history: AutomationHistorySchema
})

const SystemAutomationSchema = withExtras({
  ...automationFields,
  kind: Schema.Literal("system"),
  handler: Schema.NonEmptyString,
  chat: SystemAutomationChatSchema,
  manual_run: Schema.Boolean,
  settings: SystemAutomationSettingsSchema
})

export const AutomationSchema = Schema.Union([UserAutomationSchema, SystemAutomationSchema]).pipe(
  Schema.toTaggedUnion("kind")
)

export const AutomationListResponseSchema = withExtras({
  automations: Schema.Array(AutomationSchema)
})

export type AutomationWaitingOn = typeof AutomationWaitingOnSchema.Type
export type AutomationPendingCard = typeof AutomationPendingCardSchema.Type
export type AutomationPendingApprovals = typeof AutomationPendingApprovalsSchema.Type
export type AutomationOwnChat = typeof AutomationOwnChatSchema.Type
export type AutomationChat = typeof AutomationChatSchema.Type
export type SystemAutomationChat = typeof SystemAutomationChatSchema.Type
export type AutomationDescription = typeof AutomationDescriptionSchema.Type
export type AutomationModel = typeof AutomationModelSchema.Type
export type AutomationLastRun = typeof AutomationLastRunSchema.Type
export type AutomationLastResult = typeof AutomationLastResultSchema.Type
export type AutomationNextRun = typeof AutomationNextRunSchema.Type
export type AutomationActivity = typeof AutomationActivitySchema.Type
export type AutomationCooldown = typeof AutomationCooldownSchema.Type
export type AutomationOldCondition = typeof AutomationOldConditionSchema.Type
export type AutomationFields = typeof AutomationFieldsSchema.Type
export type UserAutomation = typeof UserAutomationSchema.Type
export type SystemAutomation = typeof SystemAutomationSchema.Type
export type Automation = typeof AutomationSchema.Type
export type AutomationListResponse = typeof AutomationListResponseSchema.Type

export const toAutomation = (automation: Automation): Automation => {
  const { idempotency_key: _key, idempotency_scope: _scope, ...rest } = automation
  return rest
}

export const toAutomationList = (response: AutomationListResponse): AutomationListResponse => ({
  ...response,
  automations: response.automations.map(toAutomation)
})

const READS_CHAT: Record<AutomationHistory, boolean> = { fresh: false, chat: true }

export const automationPermissionChat = (automation: Automation): string | null =>
  SystemAutomationChatSchema.match(automation.chat, {
    none: () => null,
    own: ({ session_id }) => session_id,
    yours: ({ session_id, own_chat }) =>
      AutomationSchema.guards.user(automation) && READS_CHAT[automation.history]
        ? session_id
        : AutomationOwnChatSchema.match(own_chat, {
            none: () => null,
            chat: (chat) => chat.session_id
          })
  })
