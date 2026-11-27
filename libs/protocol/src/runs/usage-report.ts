import { Schema } from "effect"
import { AutomationRunOutcomeSchema } from "../automations/outcome.js"
import { CONTEXT_SIZE } from "../chat/events/run.js"
import {
  AppDestinationSchema,
  IsoDateTimeStringSchema,
  NonNegativeIntSchema,
  PositiveIntSchema,
  ProviderCostSchema,
  RuntimeRunStatusSchema,
  SessionTypeSchema,
  withExtras
} from "../common/schema.js"
import { SessionNameSchema, type SessionType } from "../sessions/state-schema.js"
import { RUN_MODEL, RUN_REASONING } from "./run-states.js"
import { RunUsageSchema } from "./schema.js"
import { MODEL_CALL_KIND, USAGE_ORIGIN } from "./usage.js"

export type UsageSessionType = SessionType

export const USAGE_SPACE = { none: "none", space: "space", removed: "removed" } as const
export const USAGE_CHAT = { none: "none", chat: "chat" } as const
export const USAGE_LINK = { none: "none", linked: "linked" } as const
export const CALL_METER = { awaiting: "awaiting", metered: "metered" } as const
export const STAMP = { unrecorded: "unrecorded", at: "at" } as const
export const RUN_TIMING = { untimed: "untimed", timed: "timed" } as const
export const TURN_PLACE = { unindexed: "unindexed", indexed: "indexed" } as const
export const CONTEXT_WINDOW = { unknown: "unknown", known: "known" } as const

const IdentifierSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(1_024))
const DaySchema = Schema.String.check(Schema.isMinLength(10), Schema.isMaxLength(10))

const RunModelSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUN_MODEL.unrecorded) }),
  Schema.Struct({ kind: Schema.Literal(RUN_MODEL.model), model_id: Schema.NonEmptyString })
])

const UsageSpaceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(USAGE_SPACE.none) }),
  Schema.Struct({
    kind: Schema.Literal(USAGE_SPACE.space),
    space_id: Schema.NonEmptyString,
    name: Schema.String
  }),
  Schema.Struct({ kind: Schema.Literal(USAGE_SPACE.removed), space_id: Schema.NonEmptyString })
])

const UsageChatSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(USAGE_CHAT.none) }),
  Schema.Struct({ kind: Schema.Literal(USAGE_CHAT.chat), session_type: SessionTypeSchema })
])

const linked = <F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal(USAGE_LINK.none) }),
    Schema.Struct({ kind: Schema.Literal(USAGE_LINK.linked), ...fields })
  ])

const tokenFields = {
  total: NonNegativeIntSchema,
  output: NonNegativeIntSchema,
  cache_read: NonNegativeIntSchema,
  cache_write: NonNegativeIntSchema
}

const UsageDailyCellSchema = withExtras({
  day: DaySchema,
  space: UsageSpaceSchema,
  origin: Schema.Literals(Object.values(USAGE_ORIGIN)),
  chat: UsageChatSchema,
  model: RunModelSchema,
  kind: Schema.Literals(Object.values(MODEL_CALL_KIND)),
  ...tokenFields,
  cost: ProviderCostSchema,
  runs: NonNegativeIntSchema
})

const UsageTopSessionSchema = withExtras({
  session_id: IdentifierSchema,
  name: SessionNameSchema,
  space: UsageSpaceSchema,
  session_type: SessionTypeSchema,
  ...tokenFields,
  cost: ProviderCostSchema,
  runs: NonNegativeIntSchema,
  average_last_input: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(CONTEXT_SIZE.unmeasured) }),
    Schema.Struct({
      kind: Schema.Literal(CONTEXT_SIZE.measured),
      input_tokens: NonNegativeIntSchema
    })
  ])
})

const counts = {
  checks: NonNegativeIntSchema,
  runs: NonNegativeIntSchema,
  unaccounted_runs: NonNegativeIntSchema
}

const UsageAutomationSchema = linked({ task_id: Schema.NonEmptyString })
const UsageTaskSchema = linked({ item_id: Schema.NonEmptyString })
const UsageRowSpaceSchema = linked({ space_id: Schema.NonEmptyString })
const UsageDestinationSchema = linked({ destination: AppDestinationSchema })
const UsagePurposeSchema = Schema.Literals([
  "user_automation",
  "task_execution",
  "system",
  "unrecorded"
] as const)
const UsageHandlerSchema = linked({ handler: Schema.NonEmptyString })
const UsageOutcomeSchema = Schema.Union([AutomationRunOutcomeSchema, Schema.Literal("unrecorded")])

const UsageAutomationOutcomeSchema = withExtras({
  outcome: UsageOutcomeSchema,
  ...counts,
  ...tokenFields
})

const UsageAutomationRowSchema = withExtras({
  automation: UsageAutomationSchema,
  task: UsageTaskSchema,
  space: UsageRowSpaceSchema,
  name: Schema.NonEmptyString,
  destination: UsageDestinationSchema,
  purpose: UsagePurposeSchema,
  handler: UsageHandlerSchema,
  ...counts,
  total: NonNegativeIntSchema,
  cache_read: NonNegativeIntSchema,
  outcomes: Schema.Array(UsageAutomationOutcomeSchema)
})

export const UsageReportSchema = withExtras({
  days: PositiveIntSchema,
  since: DaySchema,
  daily: Schema.Array(UsageDailyCellSchema),
  top_sessions: Schema.Array(UsageTopSessionSchema),
  automations: Schema.Array(UsageAutomationRowSchema)
})

const StampSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(STAMP.unrecorded) }),
  Schema.Struct({ kind: Schema.Literal(STAMP.at), at: IsoDateTimeStringSchema })
])

const RunCallMeterSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CALL_METER.awaiting) }),
  Schema.Struct({ kind: Schema.Literal(CALL_METER.metered), usage: RunUsageSchema })
])

const RunModelCallSchema = withExtras({
  usage: RunCallMeterSchema,
  admitted: StampSchema,
  responded: StampSchema
})

const RunTurnPlaceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TURN_PLACE.unindexed) }),
  Schema.Struct({ kind: Schema.Literal(TURN_PLACE.indexed), index: NonNegativeIntSchema })
])

const RunContextWindowSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CONTEXT_WINDOW.unknown) }),
  Schema.Struct({ kind: Schema.Literal(CONTEXT_WINDOW.known), tokens: PositiveIntSchema })
])

const RunTimingSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUN_TIMING.untimed) }),
  Schema.Struct({
    kind: Schema.Literal(RUN_TIMING.timed),
    duration_ms: NonNegativeIntSchema,
    tool_time_ms: NonNegativeIntSchema,
    steps: NonNegativeIntSchema
  })
])

const SessionRunUsageSchema = withExtras({
  run_id: IdentifierSchema,
  turn_id: IdentifierSchema,
  turn: RunTurnPlaceSchema,
  status: RuntimeRunStatusSchema,
  started_at: IsoDateTimeStringSchema,
  ended: StampSchema,
  model: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(RUN_MODEL.unrecorded) }),
    Schema.Struct({ kind: Schema.Literal(RUN_MODEL.model), model_id: IdentifierSchema })
  ]),
  reasoning: Schema.Union([
    Schema.Struct({ kind: Schema.Literal(RUN_REASONING.default) }),
    Schema.Struct({ kind: Schema.Literal(RUN_REASONING.effort), effort: Schema.NonEmptyString })
  ]),
  context_window: RunContextWindowSchema,
  timing: RunTimingSchema,
  calls: Schema.Array(RunModelCallSchema)
})

export const SessionUsageReportSchema = withExtras({
  session_id: IdentifierSchema,
  runs: Schema.Array(SessionRunUsageSchema)
})

export type UsageSpace = typeof UsageSpaceSchema.Type
export type UsageChat = typeof UsageChatSchema.Type
export type UsageDailyCell = typeof UsageDailyCellSchema.Type
export type UsageTopSession = typeof UsageTopSessionSchema.Type
export type UsageAutomation = typeof UsageAutomationSchema.Type
export type UsageTask = typeof UsageTaskSchema.Type
export type UsageRowSpace = typeof UsageRowSpaceSchema.Type
export type UsageHandler = typeof UsageHandlerSchema.Type
export type UsageDestination = typeof UsageDestinationSchema.Type
export type UsagePurpose = typeof UsagePurposeSchema.Type
export type UsageOutcome = typeof UsageOutcomeSchema.Type
export type UsageAutomationOutcome = typeof UsageAutomationOutcomeSchema.Type
export type UsageAutomationRow = typeof UsageAutomationRowSchema.Type
export type UsageReport = typeof UsageReportSchema.Type
export type RunCallMeter = typeof RunCallMeterSchema.Type
export type RunStamp = typeof StampSchema.Type
export type RunModelCall = typeof RunModelCallSchema.Type
export type RunTiming = typeof RunTimingSchema.Type
export type RunTurnPlace = typeof RunTurnPlaceSchema.Type
export type RunContextWindow = typeof RunContextWindowSchema.Type
export type SessionRunUsage = typeof SessionRunUsageSchema.Type
export type SessionUsageReport = typeof SessionUsageReportSchema.Type
