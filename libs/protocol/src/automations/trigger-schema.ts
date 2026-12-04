import { Schema } from "effect"
import type { JsonValue } from "../common/json.js"
import { NonNegativeIntSchema, PositiveIntSchema, withExtras } from "../common/schema.js"
import {
  AUTOMATION_EVENT_TYPE,
  MAX_EVENT_LEAD_MINUTES,
  type AutomationEventType
} from "./triggers.js"

export const CONDITION_OPERATOR = {
  eq: "eq",
  ne: "ne",
  gt: "gt",
  gte: "gte",
  lt: "lt",
  lte: "lte",
  contains: "contains",
  starts_with: "starts_with",
  ends_with: "ends_with",
  in: "in",
  exists: "exists"
} as const

export type AutomationConditionOperator =
  (typeof CONDITION_OPERATOR)[keyof typeof CONDITION_OPERATOR]

export type AutomationValueOperator = Exclude<
  AutomationConditionOperator,
  typeof CONDITION_OPERATOR.in | typeof CONDITION_OPERATOR.exists
>

export const AUTOMATION_CONDITION = {
  compare: "compare",
  and: "and",
  or: "or",
  not: "not"
} as const

export type AutomationComparisonCondition =
  | {
      readonly kind: typeof AUTOMATION_CONDITION.compare
      readonly field: string
      readonly op: AutomationValueOperator
      readonly value: JsonValue
    }
  | {
      readonly kind: typeof AUTOMATION_CONDITION.compare
      readonly field: string
      readonly op: typeof CONDITION_OPERATOR.in
      readonly value: ReadonlyArray<JsonValue>
    }
  | {
      readonly kind: typeof AUTOMATION_CONDITION.compare
      readonly field: string
      readonly op: typeof CONDITION_OPERATOR.exists
    }

export type AutomationCondition =
  | AutomationComparisonCondition
  | {
      readonly kind: typeof AUTOMATION_CONDITION.and
      readonly conditions: ReadonlyArray<AutomationCondition>
    }
  | {
      readonly kind: typeof AUTOMATION_CONDITION.or
      readonly conditions: ReadonlyArray<AutomationCondition>
    }
  | { readonly kind: typeof AUTOMATION_CONDITION.not; readonly condition: AutomationCondition }

export const TRIGGER_TYPE = {
  time: "time",
  event: "event",
  idle: "idle",
  count: "count"
} as const

export const TRIGGER_STATE = {
  next: "next",
  once: "once",
  daily: "daily",
  interval: "interval",
  every_day: "every_day",
  days: "days",
  all_day: "all_day",
  from: "from",
  until: "until",
  between: "between",
  default: "default",
  minutes: "minutes",
  any_event: "any_event",
  sentence: "sentence",
  none: "none",
  old: "old",
  kept: "kept",
  chosen: "chosen"
} as const

export const TRIGGER_INPUT = { new: "new", edit: "edit" } as const
export const LEAD_EVENT = AUTOMATION_EVENT_TYPE.event_approaching
export const APP_EVENT = AUTOMATION_EVENT_TYPE.mcp_event
export type PlainEventType = Exclude<AutomationEventType, typeof LEAD_EVENT | typeof APP_EVENT>

const TrimmedTextSchema = Schema.Trim.check(Schema.isMinLength(1))
const RunOnlyIfTextSchema = TrimmedTextSchema.check(Schema.isMaxLength(300))
export const TriggerIdSchema = Schema.String.check(Schema.isPattern(/^t[1-9]\d*$/u))

type StructOf = typeof Schema.Struct | typeof withExtras

const AutomationValueOperatorSchema = Schema.Literals(
  Object.values(CONDITION_OPERATOR).filter(
    (operator): operator is AutomationValueOperator =>
      operator !== CONDITION_OPERATOR.in && operator !== CONDITION_OPERATOR.exists
  )
)

const conditionSchema = (
  struct: StructOf,
  self: () => Schema.Codec<AutomationCondition>
): Schema.Codec<AutomationCondition> =>
  Schema.Union([
    struct({
      kind: Schema.Literal(AUTOMATION_CONDITION.compare),
      field: TrimmedTextSchema,
      op: AutomationValueOperatorSchema,
      value: Schema.Json
    }),
    struct({
      kind: Schema.Literal(AUTOMATION_CONDITION.compare),
      field: TrimmedTextSchema,
      op: Schema.Literal(CONDITION_OPERATOR.in),
      value: Schema.Array(Schema.Json)
    }),
    struct({
      kind: Schema.Literal(AUTOMATION_CONDITION.compare),
      field: TrimmedTextSchema,
      op: Schema.Literal(CONDITION_OPERATOR.exists)
    }),
    struct({
      kind: Schema.Literal(AUTOMATION_CONDITION.and),
      conditions: Schema.NonEmptyArray(Schema.suspend(self))
    }),
    struct({
      kind: Schema.Literal(AUTOMATION_CONDITION.or),
      conditions: Schema.NonEmptyArray(Schema.suspend(self))
    }),
    struct({ kind: Schema.Literal(AUTOMATION_CONDITION.not), condition: Schema.suspend(self) })
  ])

const AutomationConditionInputSchema: Schema.Codec<AutomationCondition> = conditionSchema(
  Schema.Struct,
  () => AutomationConditionInputSchema
)

const AutomationConditionSchema: Schema.Codec<AutomationCondition> = conditionSchema(
  withExtras,
  () => AutomationConditionSchema
)

const TriggerDaysSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TRIGGER_STATE.every_day) }),
  Schema.Struct({ kind: Schema.Literal(TRIGGER_STATE.days), days: TrimmedTextSchema })
])

const IntervalWindowSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TRIGGER_STATE.all_day) }),
  Schema.Struct({ kind: Schema.Literal(TRIGGER_STATE.from), start: TrimmedTextSchema }),
  Schema.Struct({ kind: Schema.Literal(TRIGGER_STATE.until), end: TrimmedTextSchema }),
  Schema.Struct({
    kind: Schema.Literal(TRIGGER_STATE.between),
    start: TrimmedTextSchema,
    end: TrimmedTextSchema
  })
])

const TimeTriggerScheduleSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TRIGGER_STATE.next), at: TrimmedTextSchema }),
  Schema.Struct({
    kind: Schema.Literal(TRIGGER_STATE.once),
    at: TrimmedTextSchema,
    on: TrimmedTextSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(TRIGGER_STATE.daily),
    at: TrimmedTextSchema,
    days: TrimmedTextSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(TRIGGER_STATE.interval),
    every: TrimmedTextSchema,
    days: TriggerDaysSchema,
    window: IntervalWindowSchema
  })
])

export const EventLeadMinutesSchema = NonNegativeIntSchema.check(
  Schema.isLessThanOrEqualTo(MAX_EVENT_LEAD_MINUTES)
)

const eventLeadSchema = <M extends Schema.Codec<number>>(minutes: M) =>
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TRIGGER_STATE.default) }),
    Schema.Struct({ kind: Schema.Literal(TRIGGER_STATE.minutes), minutes })
  ])

const EventLeadSchema = eventLeadSchema(NonNegativeIntSchema)
const EventLeadInputSchema = eventLeadSchema(EventLeadMinutesSchema)

const RunOnlyIfSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(TRIGGER_STATE.any_event) }),
  Schema.Struct({ kind: Schema.Literal(TRIGGER_STATE.sentence), sentence: RunOnlyIfTextSchema })
])

const oldConditionSchema = (condition: Schema.Codec<AutomationCondition>) =>
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal(TRIGGER_STATE.none) }),
    Schema.Struct({ kind: Schema.Literal(TRIGGER_STATE.old), condition })
  ])

const OldEventConditionSchema = oldConditionSchema(AutomationConditionSchema)
const KeptSchema = Schema.Struct({ kind: Schema.Literal(TRIGGER_STATE.kept) })

const mcpEventSelectorFields = {
  server: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
  event: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  arguments: Schema.Record(Schema.String, Schema.Json)
} as const

const McpEventSelectorSchema = Schema.Struct(mcpEventSelectorFields)
const McpEventChoiceSchema = Schema.Union([
  KeptSchema,
  Schema.Struct({ kind: Schema.Literal(TRIGGER_STATE.chosen), ...mcpEventSelectorFields })
])

const PLAIN_EVENT_TYPES = Object.values(AUTOMATION_EVENT_TYPE).filter(
  (type): type is PlainEventType => type !== LEAD_EVENT && type !== APP_EVENT
)

const triggerFieldVariants = <
  const Id extends Schema.Struct.Fields,
  Filters extends Schema.Struct.Fields,
  Lead extends Schema.Top,
  App extends Schema.Top
>(
  id: Id,
  ev: { readonly filters: Filters; readonly lead: Lead; readonly app: App }
) =>
  [
    { ...id, type: Schema.Literal(TRIGGER_TYPE.time), schedule: TimeTriggerScheduleSchema },
    {
      ...id,
      type: Schema.Literal(TRIGGER_TYPE.event),
      event_type: Schema.Literal(LEAD_EVENT),
      lead: ev.lead,
      ...ev.filters
    },
    {
      ...id,
      type: Schema.Literal(TRIGGER_TYPE.event),
      event_type: Schema.Literal(APP_EVENT),
      mcp_event: ev.app,
      ...ev.filters
    },
    {
      ...id,
      type: Schema.Literal(TRIGGER_TYPE.event),
      event_type: Schema.Literals(PLAIN_EVENT_TYPES),
      ...ev.filters
    },
    { ...id, type: Schema.Literal(TRIGGER_TYPE.idle), idle_minutes: PositiveIntSchema },
    { ...id, type: Schema.Literal(TRIGGER_TYPE.count), every_n: PositiveIntSchema }
  ] as const

const strictTriggers = <
  const Id extends Schema.Struct.Fields,
  Filters extends Schema.Struct.Fields,
  Lead extends Schema.Top,
  App extends Schema.Top
>(
  id: Id,
  ev: { readonly filters: Filters; readonly lead: Lead; readonly app: App }
) => {
  const [time, lead, app, plain, idle, count] = triggerFieldVariants(id, ev)
  return Schema.Union([
    Schema.Struct(time),
    Schema.Struct(lead),
    Schema.Struct(app),
    Schema.Struct(plain),
    Schema.Struct(idle),
    Schema.Struct(count)
  ])
}

const extraTriggers = <
  const Id extends Schema.Struct.Fields,
  Filters extends Schema.Struct.Fields,
  Lead extends Schema.Top,
  App extends Schema.Top
>(
  id: Id,
  ev: { readonly filters: Filters; readonly lead: Lead; readonly app: App }
) => {
  const [time, lead, app, plain, idle, count] = triggerFieldVariants(id, ev)
  return Schema.Union([
    withExtras(time),
    withExtras(lead),
    withExtras(app),
    withExtras(plain),
    withExtras(idle),
    withExtras(count)
  ])
}

const specEvent = <Lead extends Schema.Top>(
  condition: Schema.Codec<AutomationCondition>,
  lead: Lead
) => ({
  filters: { run_only_if: RunOnlyIfSchema, condition: oldConditionSchema(condition) },
  lead,
  app: McpEventSelectorSchema
})

export const AutomationTriggerSchema = extraTriggers(
  { id: TriggerIdSchema },
  specEvent(AutomationConditionSchema, EventLeadSchema)
)

export const AutomationTriggerSpecSchema = extraTriggers(
  {},
  specEvent(AutomationConditionSchema, EventLeadSchema)
)

export const AutomationTriggerSpecInputSchema = strictTriggers(
  {},
  specEvent(AutomationConditionInputSchema, EventLeadInputSchema)
)

const AutomationTriggerEditInputSchema = strictTriggers(
  {},
  {
    filters: {
      run_only_if: Schema.Union([RunOnlyIfSchema, KeptSchema]),
      condition: Schema.Union([oldConditionSchema(AutomationConditionInputSchema), KeptSchema])
    },
    lead: Schema.Union([EventLeadInputSchema, KeptSchema]),
    app: McpEventChoiceSchema
  }
)

export const AutomationTriggerInputSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(TRIGGER_INPUT.new),
    trigger: AutomationTriggerSpecInputSchema
  }),
  Schema.Struct({
    kind: Schema.Literal(TRIGGER_INPUT.edit),
    id: TriggerIdSchema,
    trigger: AutomationTriggerEditInputSchema
  })
])

export type TriggerDays = typeof TriggerDaysSchema.Type
export type IntervalWindow = typeof IntervalWindowSchema.Type
export type TimeTriggerSchedule = typeof TimeTriggerScheduleSchema.Type
export type EventLead = typeof EventLeadSchema.Type
export type RunOnlyIf = typeof RunOnlyIfSchema.Type
export type OldEventCondition = typeof OldEventConditionSchema.Type
export type McpEventSelector = typeof McpEventSelectorSchema.Type
export type KeptField = typeof KeptSchema.Type
export type AutomationTriggerSpec = typeof AutomationTriggerSpecInputSchema.Type
export type TimeTriggerSpec = Extract<
  AutomationTriggerSpec,
  { readonly type: typeof TRIGGER_TYPE.time }
>
export type EventTriggerSpec = Extract<
  AutomationTriggerSpec,
  { readonly type: typeof TRIGGER_TYPE.event }
>
export type IdleTriggerSpec = Extract<
  AutomationTriggerSpec,
  { readonly type: typeof TRIGGER_TYPE.idle }
>
export type CountTriggerSpec = Extract<
  AutomationTriggerSpec,
  { readonly type: typeof TRIGGER_TYPE.count }
>
export type AutomationTriggerEdit = typeof AutomationTriggerEditInputSchema.Type
export type EventTriggerEdit = Extract<
  AutomationTriggerEdit,
  { readonly type: typeof TRIGGER_TYPE.event }
>
type StoredTrigger<Spec> = Spec & { readonly id: string }
export type TimeAutomationTrigger = StoredTrigger<TimeTriggerSpec>
export type EventAutomationTrigger = StoredTrigger<EventTriggerSpec>
export type IdleAutomationTrigger = StoredTrigger<IdleTriggerSpec>
export type CountAutomationTrigger = StoredTrigger<CountTriggerSpec>
export type AutomationTrigger =
  | TimeAutomationTrigger
  | EventAutomationTrigger
  | IdleAutomationTrigger
  | CountAutomationTrigger
export type AutomationTriggerInput = typeof AutomationTriggerInputSchema.Type
