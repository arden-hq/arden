import { Schema } from "effect"
import { NonNegativeIntSchema, withExtras } from "../common/schema.js"
import { APPROVAL_MODES } from "../permissions/modes.js"
import { AUTOMATION_RUN_STATUS } from "./outcome.js"
import {
  AutomationConditionOperatorSchema,
  AutomationTriggerInputSchema,
  AutomationTriggerSpecInputSchema,
  AutomationTriggerSpecSchema
} from "./trigger-schema.js"
import { AUTOMATION_EVENT_TYPE } from "./triggers.js"

export const AUTOMATION_HISTORY = { fresh: "fresh", chat: "chat" } as const
export const AUTOMATION_CHAT_CHOICE = { own: "own", yours: "yours" } as const
export const SYSTEM_AUTOMATION_SETTING = {
  triggers: "triggers",
  model: "model",
  prompt: "prompt",
  enabled: "enabled"
} as const

const TrimmedTextSchema = Schema.Trim.check(Schema.isMinLength(1))
const DescriptionSchema = TrimmedTextSchema.check(Schema.isMaxLength(220))
export const AutomationTextSchema = TrimmedTextSchema
export const AutomationDescriptionTextSchema = DescriptionSchema
const AutomationEventTypeSchema = Schema.Literals(Object.values(AUTOMATION_EVENT_TYPE))

const SettableAutomationToolScopeSchema = Schema.Literals([
  "read_only",
  "reports",
  "browser",
  "all"
] as const)

export const AutomationToolScopeSchema = Schema.Literals([
  "read_only",
  "reports",
  "browser",
  "all",
  "space",
  "memory_capture",
  "chat_summary"
] as const)

export const AutomationHistorySchema = Schema.Literals(Object.values(AUTOMATION_HISTORY))

const AutomationChatChoiceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(AUTOMATION_CHAT_CHOICE.own) }),
  Schema.Struct({
    kind: Schema.Literal(AUTOMATION_CHAT_CHOICE.yours),
    session_id: Schema.NonEmptyString
  })
]).pipe(Schema.toTaggedUnion("kind"))

const TriggerInputsSchema = Schema.Array(AutomationTriggerInputSchema).check(Schema.isMinLength(1))
const TriggerSpecsSchema = Schema.Array(AutomationTriggerSpecInputSchema).check(
  Schema.isMinLength(1)
)

const AutomationModelInputSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("inherited") }),
  Schema.Struct({ kind: Schema.Literal("chosen"), model_id: TrimmedTextSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const AutomationCooldownInputSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("none") }),
  Schema.Struct({ kind: Schema.Literal("minutes"), minutes: NonNegativeIntSchema })
]).pipe(Schema.toTaggedUnion("kind"))

export const AutomationDescriptionInputSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("none") }),
  Schema.Struct({ kind: Schema.Literal("manual"), text: DescriptionSchema })
]).pipe(Schema.toTaggedUnion("kind"))

const createAutomationInputFields = {
  chat: AutomationChatChoiceSchema,
  name: TrimmedTextSchema,
  prompt: TrimmedTextSchema,
  description: AutomationDescriptionInputSchema,
  model: AutomationModelInputSchema,
  history: AutomationHistorySchema,
  triggers: TriggerSpecsSchema,
  enabled: Schema.Boolean,
  approval_mode: Schema.Literals(APPROVAL_MODES),
  cooldown: AutomationCooldownInputSchema
} as const

export const CreateAutomationInputSchema = Schema.Struct(createAutomationInputFields)

export const AutomationChangeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("chat"), chat: AutomationChatChoiceSchema }),
  Schema.Struct({ kind: Schema.Literal("name"), name: TrimmedTextSchema }),
  Schema.Struct({ kind: Schema.Literal("prompt"), prompt: TrimmedTextSchema }),
  Schema.Struct({ kind: Schema.Literal("description"), description: DescriptionSchema }),
  Schema.Struct({ kind: Schema.Literal("model"), model: AutomationModelInputSchema }),
  Schema.Struct({ kind: Schema.Literal("history"), history: AutomationHistorySchema }),
  Schema.Struct({ kind: Schema.Literal("triggers"), triggers: TriggerInputsSchema }),
  Schema.Struct({ kind: Schema.Literal("enabled"), enabled: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("cooldown"), cooldown: AutomationCooldownInputSchema })
]).pipe(Schema.toTaggedUnion("kind"))

export const UpdateAutomationInputSchema = Schema.Struct({
  changes: Schema.Array(AutomationChangeSchema).check(
    Schema.makeFilter((changes) => {
      if (changes.length === 0) return "an automation update requires at least one change"
      const kinds = new Set(changes.map((change) => change.kind))
      return kinds.size === changes.length ? undefined : "each setting changes at most once"
    })
  )
})

export const InternalCreateAutomationRequestSchema = Schema.Struct({
  ...createAutomationInputFields,
  idempotency_key: Schema.String.check(Schema.isUUID(4)),
  idempotency_scope: Schema.Literal("global")
})

export const AutomationRunStatusSchema = Schema.Literals(Object.values(AUTOMATION_RUN_STATUS))

export const SystemAutomationSettingSchema = Schema.Literals(
  Object.values(SYSTEM_AUTOMATION_SETTING)
)

export const SystemAutomationSettingsSchema = withExtras({
  default_triggers: Schema.Array(AutomationTriggerSpecSchema),
  settable: Schema.Array(SystemAutomationSettingSchema),
  changed: Schema.Array(SystemAutomationSettingSchema)
})

export const ResetAutomationSettingInputSchema = Schema.Struct({
  setting: SystemAutomationSettingSchema
})

const AutomationCatalogFieldTypeSchema = Schema.Literals([
  "int",
  "float",
  "str",
  "bool",
  "list"
] as const)

const AutomationEventCatalogFieldSchema = withExtras({
  field: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  hint: Schema.String,
  type: AutomationCatalogFieldTypeSchema,
  operators: Schema.Array(AutomationConditionOperatorSchema)
})

const AutomationEventCatalogEntrySchema = withExtras({
  event_type: AutomationEventTypeSchema,
  label: Schema.NonEmptyString,
  fields: Schema.Array(AutomationEventCatalogFieldSchema)
})

export const AutomationEventCatalogResponseSchema = withExtras({
  events: Schema.Array(AutomationEventCatalogEntrySchema)
})

export const ToggleAutomationResponseSchema = withExtras({ enabled: Schema.Boolean })
export const RunAutomationResponseSchema = withExtras({ status: Schema.Literal("started") })
export const DeleteAutomationResponseSchema = withExtras({ status: Schema.Literal("deleted") })

export type SettableAutomationToolScope = typeof SettableAutomationToolScopeSchema.Type
export type AutomationToolScope = typeof AutomationToolScopeSchema.Type
export type AutomationHistory = typeof AutomationHistorySchema.Type
export type AutomationChatChoice = typeof AutomationChatChoiceSchema.Type
export type AutomationDescriptionInput = typeof AutomationDescriptionInputSchema.Type
export type CreateAutomationInput = typeof CreateAutomationInputSchema.Type
export type AutomationChange = typeof AutomationChangeSchema.Type
export type UpdateAutomationInput = typeof UpdateAutomationInputSchema.Type
export type SystemAutomationSetting = typeof SystemAutomationSettingSchema.Type
export type SystemAutomationSettings = typeof SystemAutomationSettingsSchema.Type
export type ResetAutomationSettingInput = typeof ResetAutomationSettingInputSchema.Type
export type AutomationCatalogFieldType = typeof AutomationCatalogFieldTypeSchema.Type
export type AutomationEventCatalogField = typeof AutomationEventCatalogFieldSchema.Type
export type AutomationEventCatalogEntry = typeof AutomationEventCatalogEntrySchema.Type
export type AutomationEventCatalogResponse = typeof AutomationEventCatalogResponseSchema.Type
export type ToggleAutomationResponse = typeof ToggleAutomationResponseSchema.Type
export type RunAutomationResponse = typeof RunAutomationResponseSchema.Type
export type DeleteAutomationResponse = typeof DeleteAutomationResponseSchema.Type
