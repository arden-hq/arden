import { Schema } from "effect"
import { IsoDateTimeStringSchema, PositiveIntSchema, withExtras } from "../common/schema.js"
import { AUTOMATION_EVENT_TYPE } from "./triggers.js"

export const AUTOMATION_CONTEXT_MODE = {
  fresh: "fresh",
  continue: "continue",
  fork: "fork"
} as const
export const AUTOMATION_RUN_SKIP_REASON = { prefilter: "prefilter" } as const
export const AUTOMATION_EVENT_LINK = {
  none: "none",
  chat: "chat",
  memory_page: "memory_page",
  task: "task",
  connection_item: "connection_item",
  connection_item_with_page: "connection_item_with_page"
} as const

const AutomationEventTypeSchema = Schema.Literals(Object.values(AUTOMATION_EVENT_TYPE))

const QueryLimitSchema = Schema.Union([Schema.Number, Schema.NumberFromString]).check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: 200 })
)

export const AutomationRunsQuerySchema = withExtras({ limit: QueryLimitSchema })

export const AutomationEventLinkSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(AUTOMATION_EVENT_LINK.none) }),
  Schema.Struct({
    kind: Schema.Literal(AUTOMATION_EVENT_LINK.chat),
    session_id: Schema.NonEmptyString,
    session_ref: Schema.NonEmptyString
  }),
  Schema.Struct({
    kind: Schema.Literal(AUTOMATION_EVENT_LINK.memory_page),
    path: Schema.NonEmptyString
  }),
  Schema.Struct({
    kind: Schema.Literal(AUTOMATION_EVENT_LINK.task),
    item_id: Schema.NonEmptyString
  }),
  Schema.Struct({
    kind: Schema.Literal(AUTOMATION_EVENT_LINK.connection_item),
    item_id: Schema.NonEmptyString
  }),
  Schema.Struct({
    kind: Schema.Literal(AUTOMATION_EVENT_LINK.connection_item_with_page),
    item_id: Schema.NonEmptyString,
    url: Schema.NonEmptyString
  })
]).pipe(Schema.toTaggedUnion("kind"))

const AutomationSkippedEventSchema = Schema.Struct({
  event_type: AutomationEventTypeSchema,
  title: Schema.NonEmptyString,
  link: AutomationEventLinkSchema
})

export const AutomationSkipRunWithEventSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("not_asked") }),
  Schema.Struct({ kind: Schema.Literal("queued"), at: IsoDateTimeStringSchema }),
  Schema.Struct({
    kind: Schema.Literal("started"),
    at: IsoDateTimeStringSchema,
    run_id: PositiveIntSchema
  }),
  Schema.Struct({ kind: Schema.Literal("cancelled"), at: IsoDateTimeStringSchema })
]).pipe(Schema.toTaggedUnion("kind"))

export const AutomationRunSkipSchema = Schema.Struct({
  reason: Schema.Literal(AUTOMATION_RUN_SKIP_REASON.prefilter),
  backend: Schema.NonEmptyString,
  event: AutomationSkippedEventSchema,
  asked: Schema.Array(Schema.NonEmptyString),
  run_with_event: AutomationSkipRunWithEventSchema
})

export const AutomationRunChatSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("none") }),
  Schema.Struct({ kind: Schema.Literal("chat"), session_id: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("chat_run"),
    session_id: Schema.String,
    run_id: Schema.String
  })
]).pipe(Schema.toTaggedUnion("kind"))

export const AutomationRunOutputSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("none") }),
  Schema.Struct({ kind: Schema.Literal("result"), result: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("error"), error: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("result_and_error"),
    result: Schema.String,
    error: Schema.String
  })
]).pipe(Schema.toTaggedUnion("kind"))

export const AutomationContextModeSchema = Schema.Literals(Object.values(AUTOMATION_CONTEXT_MODE))

const automationRunFields = {
  id: PositiveIntSchema,
  task_id: Schema.NonEmptyString,
  context_mode: AutomationContextModeSchema,
  started_at: IsoDateTimeStringSchema
} as const

const endedAutomationRun = <
  const Status extends "completed" | "blocked" | "failed" | "cancelled" | "interrupted"
>(
  status: Status
) =>
  withExtras({
    ...automationRunFields,
    status: Schema.Literal(status),
    ended_at: IsoDateTimeStringSchema,
    chat: AutomationRunChatSchema,
    output: AutomationRunOutputSchema
  })

const RunningAutomationRunSchema = withExtras({
  ...automationRunFields,
  status: Schema.Literal("running"),
  chat: AutomationRunChatSchema,
  output: AutomationRunOutputSchema
})

const SkippedAutomationRunSchema = withExtras({
  ...automationRunFields,
  status: Schema.Literal("skipped"),
  ended_at: IsoDateTimeStringSchema,
  result: Schema.String,
  skip: AutomationRunSkipSchema
})

export const AutomationRunSchema = Schema.Union([
  RunningAutomationRunSchema,
  endedAutomationRun("completed"),
  endedAutomationRun("blocked"),
  endedAutomationRun("failed"),
  endedAutomationRun("cancelled"),
  endedAutomationRun("interrupted"),
  SkippedAutomationRunSchema
]).pipe(Schema.toTaggedUnion("status"))

export const AutomationRunsResponseSchema = withExtras({
  runs: Schema.Array(AutomationRunSchema)
})

export type AutomationContextMode = typeof AutomationContextModeSchema.Type
export type AutomationEventLink = typeof AutomationEventLinkSchema.Type
export type AutomationSkippedEvent = typeof AutomationSkippedEventSchema.Type
export type AutomationSkipRunWithEvent = typeof AutomationSkipRunWithEventSchema.Type
export type AutomationRunSkip = typeof AutomationRunSkipSchema.Type
export type AutomationRunChat = typeof AutomationRunChatSchema.Type
export type AutomationRunOutput = typeof AutomationRunOutputSchema.Type
export type RunningAutomationRun = typeof RunningAutomationRunSchema.Type
export type SkippedAutomationRun = typeof SkippedAutomationRunSchema.Type
export type AutomationRun = typeof AutomationRunSchema.Type
export type EndedAutomationRun = Exclude<AutomationRun, RunningAutomationRun | SkippedAutomationRun>
export type AutomationRunsResponse = typeof AutomationRunsResponseSchema.Type
